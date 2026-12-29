import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import {
  activeSites, deployments, eventRequest, isConsentPage, nextAttempt, sites, validateDeployments
} from '../cloud-sites.js'
import { callbackCode, expireCloud, publicGrant, registerCloud } from '../cloud-worker.js'

const site = {
  siteId: 'cn3', api: 'https://api.example.test', console: 'https://cn3-console.guance.com',
  intakes: ['https://cn3-openway.guance.com'], clientId: 'test',
  redirectUri: 'https://' + 'b'.repeat(32) + '.chromiumapp.org/browser-xray'
}
const issuer = site.api + '/api/v1/browser_xray'
const ids = { appId: 'shop', sessionId: 'session', viewId: 'view' }
const ctx = { tabId: 3, documentId: 'doc', origin: 'https://shop.test', owner: 'owner', site: site.console, appId: ids.appId }
const code = 'c'.repeat(43)
const callback = state => site.redirectUri + '?' + new URLSearchParams({ iss: issuer, state, code })
const token = 't'.repeat(43)
const grant = () => ({
  token_type: 'Bearer', scope: 'rum:event:check', expires_in: 900, expiresAtMs: Date.now() + 900000,
  appId: ids.appId, siteId: site.siteId, workspaceUUID: 'wksp_b', workspaceName: 'B', appName: 'Shop',
  access_token: token, capabilities: { 'rum.event.check': { eventTypes: ['action', 'other'] } }
})

test('only the registered unpacked build uses the shared public key', t => {
  const dir = mkdtempSync(join(tmpdir(), 'xray-build-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const root = new URL('../', import.meta.url)
  const example = JSON.parse(readFileSync(new URL('docs/cloud-registration.example.json', root)))
  const build = rows => {
    const input = join(dir, 'registrations.json')
    writeFileSync(input, JSON.stringify(rows))
    execFileSync(process.execPath, ['scripts/register-cloud.mjs', input, dir], { cwd: root, stdio: 'pipe' })
    return JSON.parse(readFileSync(join(dir, 'manifest.json')))
  }
  const manifest = build(example)
  const digest = createHash('sha256').update(Buffer.from(manifest.key, 'base64')).digest().subarray(0, 16)
  const id = Array.from(digest, n => String.fromCharCode(97 + (n >> 4), 97 + (n & 15))).join('')
  assert.equal(example[0].redirectUri, 'https://' + id + '.chromiumapp.org/browser-xray')
  const legacy = { ...example[0], redirectUri: example[0].redirectUri.replace('/browser-xray', '/guance') }
  assert.throws(() => build([legacy]), /Invalid Browser X-Ray site registration/)
  assert.throws(() => build([legacy, { ...site, redirectUri: example[0].redirectUri }]), /Invalid Browser X-Ray site registration/)
  assert.equal(build([site]).key, undefined)
  assert.throws(() => build([...example, site]), /Mixed extension IDs/)
  assert.equal(JSON.parse(readFileSync(new URL('manifest.json', root))).key, undefined)
})

test('ordinary installs cannot open a cloud flow, registrations are bound to a specific extension', t => {
  assert.deepEqual(activeSites(), [])
  assert.ok(!JSON.parse(readFileSync(new URL('../manifest.json', import.meta.url))).permissions.includes('identity'))
  assert.ok(!JSON.parse(readFileSync(new URL('../manifest.json', import.meta.url))).permissions.includes('offscreen'))
  registerCloud(() => { throw new Error('unexpected listener') })
  for (const invalid of [
    [], [site, site], [{ ...site, api: site.api + '/' }], [{ ...site, api: 'http://plain.test' }],
    [{ ...site, redirectUri: site.redirectUri + '?extra' }], [{ ...site, secret: 'unexpected' }],
    [{ ...site, redirectUri: site.redirectUri.replace('/browser-xray', '/other') }],
    [{ ...site, redirectUri: site.redirectUri + '/' }],
    [{ ...site, redirectUri: [site.redirectUri] }], [{ ...site, siteId: 'ALL' }],
    [{ ...site, api: 'https://bad..host' }], [{ ...site, console: 'https://invalid.test:0' }],
    [site, { ...site, console: 'https://elsewhere.test' }]
  ]) assert.throws(() => validateDeployments(invalid))
  t.after(() => { deployments.length = sites.length = 0; delete globalThis.chrome })
  deployments.push(site)
  globalThis.chrome = { identity: { getRedirectURL: () => site.redirectUri.replace('bb', 'aa') } }
  assert.deepEqual(activeSites(), [])
  chrome.identity.getRedirectURL = path => new URL(path, site.redirectUri).href
  deployments[0] = { ...site, redirectUri: site.redirectUri.replace('/browser-xray', '/guance') }
  assert.deepEqual(activeSites(), [])
  deployments[0] = site
  sites.push(...activeSites())
  assert.deepEqual(sites, [site])
  for (const prefix of ['', '/zh', '/zh-Hant', '/en', '/id', '/ja', '/ko']) {
    assert.equal(isConsentPage(new URL(site.console + prefix + '/browser-xray/authorize/#request')), true)
  }
  for (const path of ['/rum/viewer', '/logs/browser-xray/authorize', '/browser-xray/authorize-report']) {
    assert.equal(isConsentPage(new URL(site.console + path)), false)
  }
  assert.equal(isConsentPage(new URL(ctx.origin + '/browser-xray/authorize')), false)
})

test('each cloud request carries exactly one typed SDK ID and the event timestamp', () => {
  const date = Date.now()
  for (const [type, field] of Object.entries({
    action: 'actionId', error: 'errorId', view: 'viewId', long_task: 'longTaskId', resource: 'resourceId'
  })) {
    const event = { type, date, url: 'private', fields: [['private', 'value']], ids: { ...ids, site: ctx.site, [field]: 'id:1' } }
    assert.deepEqual(eventRequest(event, ctx), {
      capability: 'rum.event.check', eventType: type, eventId: 'id:1', occurredAtMs: date
    })
    for (const changes of [{ reason: 'beforeSend' }, { type: 'session' }, { date: 3 }, { ids: { ...event.ids, [field]: null } },
      { ids: { ...event.ids, site: 'other' } }, { ids: { ...event.ids, appId: 'other' } }]) {
      assert.equal(eventRequest({ ...event, ...changes }, ctx), undefined)
    }
  }
  const view = { type: 'view', date, ids }
  assert.ok(eventRequest(view, { ...ctx, ...ids }))
  assert.equal(eventRequest(view, { ...ids, sessionId: 'other' }), undefined)
})

test('retry schedule never adds attempts or advances an existing rate limit', () => {
  const start = Date.now()
  assert.equal(nextAttempt(start, start), start + 15000)
  assert.equal(nextAttempt(start, start + 15000), start + 45000)
  assert.equal(nextAttempt(start, start + 12000, 34), start + 90000)
  assert.equal(nextAttempt(start, start + 45000, 45), start + 90000)
  assert.equal(nextAttempt(start, start + 45001, 45), undefined)
  assert.equal(nextAttempt(start, start + 90000), undefined)
})

test('only a matching single-use callback and a bounded, metadata-only grant reach the panel', () => {
  const url = callback('state')
  assert.equal(callbackCode(url, site, 'state'), code)
  for (const invalid of [url + '#fragment', url + '&code=two', url.replace('state=state', 'state=old'),
    url.replace('api.example', 'other.example'), url.replace('browser-xray?', 'browser-xray/other?'),
    url.replace('browser-xray?', 'guance?')]) {
    assert.throws(() => callbackCode(invalid, site, 'state'), /cancelled/)
  }
  const info = publicGrant(grant(), site, ctx)
  assert.deepEqual(info.eventTypes, ['action'])
  assert.deepEqual(Object.keys(info).sort(), ['appName', 'eventTypes', 'expiresAtMs', 'id', 'workspace', 'workspaceName'])
  for (const changes of [{ expires_in: 901 }, { scope: 'other' }, { expiresAtMs: 0 }, { siteId: 'other' },
    { appId: 'other' }, { workspaceUUID: 'invalid' }, { capabilities: {} }]) {
    assert.throws(() => publicGrant({ ...grant(), ...changes }, site, ctx))
  }
})

// Exercise the real worker in isolation. The browser APIs, network and the SDK probe are test doubles.
function simulate(t) {
  const oldFetch = globalThis.fetch
  let connect, challenge, memory
  const events = []
  const sent = []
  const api = {
    sent,
    enabled: true,
    frame: { documentId: ctx.documentId, result: { status: 'detected', intake: site.intakes[0], ids } },
    check: () => Response.json({ status: 'found', checkedAtMs: Date.now(), extra: 'private' }),
    invoke(action, id, event) {
      return new Promise(resolve => {
        let listener
        connect({
          name: 'xray-cloud', sender: { id: 'test', url: 'panel.html' }, postMessage: resolve,
          onDisconnect: { addListener() {} }, onMessage: { addListener(fn) { listener = fn }, removeListener() {} }
        })
        listener({ action, ctx, id, event })
      })
    },
    active: () => !!memory,
    events
  }
  t.after(() => { sites.length = 0; delete globalThis.chrome; delete globalThis.clients; globalThis.fetch = oldFetch })
  sites.push(site)
  const host = {
    url: 'cloud-host.html',
    postMessage(data, ports) {
      events.push(data)
      api.onTransfer?.()
      if (api.failLocal) throw new Error('offscreen interrupted')
      memory.onmessage({ ports })
    }
  }
  globalThis.clients = { matchAll: async () => memory ? [host] : [] }
  globalThis.chrome = {
    runtime: {
      id: 'test', getURL: name => name, onConnect: { addListener(fn) { connect = fn } },
      sendMessage: async data => { events.push(data) }, getContexts: async () => memory ? [{}] : []
    },
    offscreen: {
      async createDocument(options) {
        assert.equal(memory, undefined)
        assert.deepEqual(options.reasons, ['WORKERS'])
        memory = {}
        const script = readFileSync(new URL('../cloud-memory.js', import.meta.url), 'utf8')
        runInNewContext(script, { self: memory, clearTimeout, setTimeout: (...args) => setTimeout(...args).unref() })
      },
      async closeDocument() { memory = undefined }
    },
    identity: { launchWebAuthFlow: async ({ url }) => {
      const params = new URLSearchParams(new URL(url).hash.slice(1))
      challenge = params.get('code_challenge')
      return callback(params.get('state'))
    } },
    scripting: { executeScript: async () => [api.frame] }
  }
  globalThis.fetch = async (url, options) => {
    sent.push({ url, options, challenge })
    if (url === issuer + '/oauth/token') return Response.json(grant())
    if (url === issuer + '/oauth/revoke') return new Response(null, { status: api.offline ? 503 : 200 })
    if (url === issuer + '/diagnose') return api.check(options.signal)
    throw new Error('unregistered endpoint')
  }
  registerCloud(() => api.enabled)
  return api
}

const request = () => ({ capability: 'rum.event.check', eventType: 'action', eventId: 'save', occurredAtMs: Date.now() })

test('the worker can verify after consent closes, only for the active app and document', async t => {
  const api = simulate(t)
  assert.deepEqual(await api.invoke('status'), { info: undefined })
  assert.equal(api.active(), false)
  const { info } = await api.invoke('connect')
  assert.equal(api.active(), true)
  const { options, challenge } = api.sent[0]
  assert.equal(createHash('sha256').update(options.body.get('code_verifier')).digest('base64url'), challenge)
  assert.equal(options.body.get('code'), code)
  assert.deepEqual(await api.invoke('status'), { info })
  const event = request()
  const response = await api.invoke('check', info.id, { ...event, url: 'private', workspace: 'wksp_a' })
  assert.deepEqual(Object.keys(response).sort(), ['checkedAtMs', 'status'])
  assert.equal(response.status, 'found')
  assert.deepEqual(JSON.parse(api.sent[1].options.body), event)
  assert.equal(api.sent[1].options.headers.Authorization, 'Bearer ' + token)
  assert.ok(api.sent.every(({ options: o }) => o.credentials === 'omit' && o.cache === 'no-store' && o.redirect === 'error'))
  assert.equal((await api.invoke('check', info.id, { ...event, eventType: 'error' })).error, 'unsupported_event_type')
  api.frame.documentId = 'other'
  assert.equal((await api.invoke('check', info.id, event)).error, 'changed')
  api.frame.documentId = ctx.documentId
  api.enabled = false
  assert.equal((await api.invoke('check', info.id, event)).error, 'changed')
  assert.equal(api.sent.length, 2)
  await expireCloud(ctx.origin)
  assert.equal(api.active(), false)
  assert.equal(JSON.stringify(api.events).includes(token), false)
  assert.equal(JSON.stringify(info).includes(token), false)
  assert.equal(api.sent.at(-1).url, issuer + '/oauth/revoke')
})

test('a 401 clears the connection and still resolves the requesting panel port', { timeout: 2500 }, async t => {
  const api = simulate(t)
  const { info } = await api.invoke('connect')
  api.check = () => new Response(null, { status: 429, headers: { 'Retry-After': '17' } })
  assert.deepEqual(await api.invoke('check', info.id, request()), { status: 'rate_limited', retryAfter: 17 })
  api.check = () => new Response(null, { status: 401 })
  assert.deepEqual(await api.invoke('check', info.id, request()), { error: 'invalid_token' })
  assert.equal(api.active(), false)
  assert.deepEqual(await api.invoke('status'), { info: undefined })
})

test('disconnect wins over a pending query even when server revocation is unavailable', { timeout: 2500 }, async t => {
  const api = simulate(t)
  const { info } = await api.invoke('connect')
  let started, finish
  const inFlight = new Promise(resolve => { started = resolve })
  api.check = () => new Promise(resolve => { finish = resolve; started() })
  const result = api.invoke('check', info.id, request())
  await inFlight
  api.offline = true
  assert.deepEqual(await api.invoke('disconnect', info.id), { localCleared: true, revoked: false })
  assert.equal(api.active(), false)
  finish(Response.json({ status: 'found', checkedAtMs: Date.now() }))
  assert.deepEqual(await result, { error: 'changed' })
})

test('disabling capture during handoff cancels the connection and revokes the issued grant', async t => {
  const api = simulate(t)
  let cleanup
  api.onTransfer = () => {
    api.onTransfer = undefined
    cleanup = expireCloud(ctx.origin)
  }
  const result = await api.invoke('connect')
  await cleanup
  assert.deepEqual(result, { error: 'cancelled' })
  assert.equal(api.active(), false)
  assert.deepEqual(api.sent.map(request => request.url), [issuer + '/oauth/token', issuer + '/oauth/revoke'])
})

test('disconnect only acknowledges successful local deletion and never drops a newer grant', async t => {
  const api = simulate(t)
  const { info } = await api.invoke('connect')
  api.failLocal = true
  assert.deepEqual(await api.invoke('disconnect', info.id), { error: 'offline' })
  assert.equal(api.active(), true)
  assert.equal(api.sent.length, 1)
  api.failLocal = false
  assert.deepEqual(await api.invoke('status'), { info })
  const replacement = await api.invoke('connect')
  assert.deepEqual(await api.invoke('disconnect', info.id), { error: 'changed' })
  assert.deepEqual(await api.invoke('status'), replacement)
  assert.deepEqual(await api.invoke('disconnect', replacement.info.id), { localCleared: true, revoked: true })
  assert.equal(api.active(), false)
  assert.equal(JSON.stringify(api.events).includes(token), false)
})
