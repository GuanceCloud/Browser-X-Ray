import { consentPath, sites } from './cloud-sites.js'
import { diagnoseRum, validWorkspace } from './rum.js'

const scope = 'rum:event:check'
const capability = 'rum.event.check'
const types = ['action', 'resource', 'error', 'view', 'long_task']
const pending = new Map()
// undefined on worker wake-up, null when we know no grants exist.
let host

// Never broadcast a grant, including through storage.onChanged. Discover the
// existing offscreen client after a service-worker restart. Only a successful
// exchange creates one. Calls run under update(), including idle teardown.
async function memory(action, key, grant) {
  if (!host) {
    if (host === null && !grant) return
    const url = chrome.runtime.getURL('cloud-host.html')
    const matches = await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'], documentUrls: [url] })
    if (!matches.length) {
      if (!grant) {
        host = null
        return
      }
      await chrome.offscreen.createDocument({
        url, reasons: ['WORKERS'], justification: 'Keep active Browser X-Ray grants in a private, temporary worker.'
      })
    }
    const windows = await clients.matchAll({ type: 'window', includeUncontrolled: true })
    const targets = windows.filter(client => client.url === url)
    if (targets.length !== 1) fail('offline')
    host = targets[0]
  }
  const { port1, port2 } = new MessageChannel()
  let timeout
  try {
    const { value, empty } = await new Promise((resolve, reject) => {
      timeout = setTimeout(() => reject(new Error('offline')), 3000)
      port1.onmessage = event => resolve(event.data)
      // Only transfer a port through the document. Payloads go worker to worker.
      host.postMessage({ type: 'xray-memory' }, [port2])
      port1.postMessage({ action, key, grant })
    })
    if (empty) {
      // Local deletion is already acknowledged. A teardown failure must not
      // prevent remote revocation. The next cleanup can retry a stale document.
      try {
        await chrome.offscreen.closeDocument()
        host = null
      } catch { host = undefined }
    }
    return value
  } catch (error) {
    host = undefined
    throw error
  } finally {
    clearTimeout(timeout)
    port1.close()
  }
}
const issuer = site => site.api + '/api/v1/browser_xray'
const prefix = 'xray:cloud:'
const keyFor = ctx => prefix + JSON.stringify([ctx.origin, ctx.site, ctx.appId])
const known = ctx => sites.find(row => row.console === ctx.site)
const encode = bytes => btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
const random = () => encode(crypto.getRandomValues(new Uint8Array(32)))
const fail = error => { throw new Error(error) }
const errors = ['access_denied', 'invalid_token', 'unsupported_capability', 'unsupported_event_type',
  'event_time_out_of_range', 'query_incomplete', 'rate_limited', 'cancelled', 'changed', 'unavailable', 'busy', 'offline']

export function callbackCode(url, site, state) {
  if (typeof url !== 'string' || !url.startsWith(site.redirectUri + '?') || url.includes('#')) fail('cancelled')
  const params = new URL(url).searchParams
  if ([...params].length !== 3 || params.get('state') !== state || params.get('iss') !== issuer(site)) fail('cancelled')
  if (params.get('error') === 'access_denied') fail('cancelled')
  const code = params.get('code')
  if (!code || !/^[\w-]{32,128}$/.test(code)) fail('cancelled')
  return code
}

export function publicGrant(value, site, ctx) {
  const events = value?.capabilities?.[capability]?.eventTypes
  const eventTypes = types.filter(type => Array.isArray(events) && events.includes(type))
  if (!value || value.siteId !== site.siteId || value.appId !== ctx.appId || !eventTypes.length ||
      typeof value.access_token !== 'string' || !/^[\w-]{32,128}$/.test(value.access_token) ||
      value.scope !== scope || value.token_type !== 'Bearer' || !Number.isInteger(value.expires_in) ||
      value.expires_in < 1 || value.expires_in > 900 || !Number.isSafeInteger(value.expiresAtMs) ||
      !validWorkspace(value.workspaceUUID) ||
      ![value.appName, value.workspaceName].every(s => typeof s === 'string' && s.length > 0 && s.length <= 512)) {
    fail('unavailable')
  }
  const expiresAtMs = Math.min(value.expiresAtMs, Date.now() + value.expires_in * 1000)
  if (expiresAtMs <= Date.now()) fail('invalid_token')
  return { id: crypto.randomUUID(), workspace: value.workspaceUUID, workspaceName: value.workspaceName,
    appName: value.appName, expiresAtMs, eventTypes }
}

async function post(site, endpoint, body, { token, signal } = {}) {
  const control = new AbortController()
  if (signal?.aborted) fail('changed')
  const abort = () => control.abort()
  signal?.addEventListener('abort', abort)
  const timer = setTimeout(abort, 8000)
  try {
    const response = await fetch(issuer(site) + endpoint, {
      method: 'POST', cache: 'no-store', credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer',
      headers: token ? { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token } : {},
      body: token ? JSON.stringify(body) : new URLSearchParams(body), signal: control.signal
    })
    if (response.status === 429 && token) {
      const delay = Number(response.headers.get('Retry-After'))
      return { status: 'rate_limited', retryAfter: Number.isSafeInteger(delay) && delay > 0 ? delay : 60 }
    }
    if (response.status === 401 && token) fail('invalid_token')
    if (response.status === 403) fail('access_denied')
    if (response.status === 404) fail('unavailable')
    if (endpoint === '/oauth/revoke') {
      if (response.status !== 200) fail('offline')
      return
    }
    const data = await response.json()
    if (response.status !== 200) fail(errors.includes(data?.error) ? data.error : 'unavailable')
    return data
  } finally {
    signal?.removeEventListener('abort', abort)
    clearTimeout(timer)
  }
}

async function revoke(site, grant) {
  if (!grant || grant.info.expiresAtMs <= Date.now()) return true
  try {
    await post(site, '/oauth/revoke', { client_id: site.clientId, token: grant.token, token_type_hint: 'access_token' })
    return true
  } catch { return false }
}

// Only credential reads/writes are serialized. Browsing, SDK collection, user
// interaction and API timeouts never wait on the extension's capture queue.
let pendingWrite = Promise.resolve()
function update(task) {
  const result = pendingWrite.then(task)
  pendingWrite = result.catch(() => {})
  return result
}

async function read(key) {
  const grant = await memory('get', key)
  if (grant?.info.expiresAtMs > Date.now()) return grant
  if (grant) {
    await memory('replace', key)
    cancel(key, grant.info.id)
  }
}

const jobs = new Set()
function cancel(key, id) {
  // Other windows must drop results for this grant, too. Never broadcast a token or site.
  void chrome.runtime.sendMessage({ type: 'xray-grant-ended', id }).catch(() => {})
  for (const job of jobs) {
    if (job.key === key && job.id === id) job.controller.abort()
  }
}

function drop(key, id) {
  return update(async () => {
    const current = await read(key)
    if (!current) return
    if (current.info.id !== id) fail('changed')
    await memory('replace', key)
    pending.delete(key)
    cancel(key, id)
    return current
  })
}

async function authorize(site, ctx, verify, signal) {
  const key = keyFor(ctx)
  const state = random()
  const verifier = random()
  const challenge = encode(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))))
  const expires = Date.now() + 300000
  const client = { client_id: site.clientId, redirect_uri: site.redirectUri, resource: issuer(site) + '/diagnose' }
  const url = new URL(consentPath, site.console)
  url.hash = new URLSearchParams({ ...client, response_type: 'code', scope, state, code_challenge: challenge,
    code_challenge_method: 'S256', app_id: ctx.appId }).toString()
  if (pending.get(key)?.expires > Date.now()) fail('busy')
  pending.set(key, { state, expires, origin: ctx.origin })
  const current = () => !signal.aborted && Date.now() < expires && pending.get(key)?.state === state
  const clear = () => {
    if (pending.get(key)?.state === state) pending.delete(key)
  }
  signal.addEventListener('abort', clear, { once: true })
  let issued
  try {
    if (signal.aborted) fail('cancelled')
    const target = await chrome.identity.launchWebAuthFlow({ url: url.href, interactive: true }).catch(() => null)
    const code = callbackCode(target, site, state)
    if (!current()) fail('cancelled')
    await verify()
    const value = await post(site, '/oauth/token', { ...client, code, code_verifier: verifier, grant_type: 'authorization_code' }, { signal })
    const info = publicGrant(value, site, ctx)
    issued = { info, token: value.access_token }
    await verify()
    const previous = await update(async () => {
      if (!current()) fail('cancelled')
      const old = await memory('replace', key, issued)
      // The panel can close or the user can disable capture during the handoff.
      if (!current()) {
        await memory('replace', key, old?.info.expiresAtMs > Date.now() ? old : undefined)
        fail('cancelled')
      }
      issued = null
      if (old) cancel(key, old.info.id)
      return old
    })
    void revoke(site, previous)
    return { info }
  } finally {
    signal.removeEventListener('abort', clear)
    clear()
    if (issued) void revoke(site, issued)
  }
}

async function check(site, job, event, verify) {
  const { key, id, controller } = job
  const grant = await update(() => read(key))
  if (!grant || grant.info.id !== id) fail('invalid_token')
  const { eventType, eventId, occurredAtMs } = event
  if (!grant.info.eventTypes.includes(eventType) || typeof eventId !== 'string' ||
      !/^[a-zA-Z0-9_][a-zA-Z0-9._:-]{0,127}$/.test(eventId)) fail('unsupported_event_type')
  if (!Number.isSafeInteger(occurredAtMs) || occurredAtMs < Date.now() - 86400000 || occurredAtMs > Date.now() + 60000) {
    fail('event_time_out_of_range')
  }
  const body = { capability, eventType, eventId, occurredAtMs }
  try {
    const response = await post(site, '/diagnose', body, { token: grant.token, signal: controller.signal })
    await verify()
    if (controller.signal.aborted || (await update(() => read(key)))?.info.id !== id) fail('changed')
    if (response?.status === 'rate_limited' && Number.isSafeInteger(response.retryAfter)) {
      return { status: 'rate_limited', retryAfter: response.retryAfter }
    }
    if (!['found', 'not_found_yet'].includes(response?.status) || !Number.isSafeInteger(response.checkedAtMs)) fail('query_incomplete')
    return { status: response.status, checkedAtMs: response.checkedAtMs }
  } catch (error) {
    if (error.message === 'invalid_token') await drop(key, id)
    throw error
  }
}

export function registerCloud(isEnabled) {
  if (!sites.length) return
  chrome.runtime.onConnect.addListener(port => {
    if (port.name !== 'xray-cloud' || port.sender?.url !== chrome.runtime.getURL('panel.html') ||
        port.sender.id !== chrome.runtime.id) return
    const controller = new AbortController()
    let closed = false
    port.onDisconnect.addListener(() => {
      closed = true
      controller.abort()
    })
    async function handle({ action, ctx, id, event }) {
      const site = known(ctx)
      if (!site || !/^[\w-]{1,128}$/.test(ctx.appId) || /^all$/i.test(ctx.appId)) fail('unavailable')
      const key = keyFor(ctx)
      const verify = async () => {
        if (controller.signal.aborted || !await isEnabled(ctx)) fail('changed')
        const page = await diagnoseRum(ctx.tabId, ctx.origin, ctx.owner)
        if (page.documentId !== ctx.documentId || page.console !== ctx.site || page.ids?.appId !== ctx.appId) fail('changed')
      }
      if (action === 'disconnect') {
        const old = await drop(key, id)
        return { localCleared: true, revoked: !!old && await revoke(site, old) }
      }
      await verify()
      if (action === 'status') return { info: (await update(() => read(key)))?.info }
      if (action === 'connect') return authorize(site, ctx, verify, controller.signal)
      if (action !== 'check') fail('unavailable')
      const job = { key, id, controller }
      jobs.add(job)
      try { return await check(site, job, event, verify) } finally { jobs.delete(job) }
    }
    const receive = message => {
      port.onMessage.removeListener(receive)
      handle(message).catch(error => ({ error: errors.includes(error.message) ? error.message : 'offline' }))
        // Invalidating a grant also aborts its jobs. A live port still needs the 401 result.
        .then(data => { if (!closed) port.postMessage(data) }).catch(() => {})
    }
    port.onMessage.addListener(receive)
  })
}

// Reuse the existing local cleanup alarm. Never poll the site in the background.
export async function expireCloud(origin) {
  if (!sites.length) return
  for (const [key, value] of pending) {
    if (value.expires <= Date.now() || value.origin === origin) pending.delete(key)
  }
  if (host === null && !origin) return
  const entries = await update(() => memory('entries'))
  for (const [key, info] of entries ?? []) {
    if (!origin) {
      if (info.expiresAtMs <= Date.now()) await update(() => read(key))
    } else {
      const [source, console] = JSON.parse(key.slice(prefix.length))
      const site = sites.find(s => s.console === console)
      if (source === origin && site) void revoke(site, await drop(key, info.id))
    }
  }
}
