import { redactText } from './responses.js'
import { rumIds, validDebugKey } from './rum.js'

const types = ['view', 'action', 'resource', 'error', 'long_task']
const reasons = ['session', 'beforeSend', 'rateLimit']
const privateField = /user|visitor|session|(?:pass|pwd)|secret|token|key|credential|cookie|auth|jwt|sid$|query|url|body|headers?|phone|email|mobile|address|identity|signature|nonce|ticket|code$|pin$|密码|令牌|密钥|手机|邮箱|验证码/i

// Installed only on explicit request. No event is broadcast on window or the DOM.
// Keep the page queue and the extension's copy bounded independently.
function subscribe(origin, owner, values, sensitive) {
  if (location.origin !== origin) return 'changed'
  const hook = window[Symbol.for('browser-x-ray.responses')]
  const sdk = window.DATAFLUX_RUM
  if (!sdk) return 'absent'
  if (!hook?.supportsRumDebug) return 'refresh'
  if (typeof sdk.addDebugSession !== 'function' || typeof sdk.clearDebugSession !== 'function' ||
      typeof sdk.getDebugSession?.() !== 'boolean') return 'unsupported'
  if (hook.debug || sdk.getDebugSession()) return 'busy'
  const hidden = new RegExp(sensitive, 'i')
  const queue = []
  const sources = []
  const earlyErrors = new WeakMap()
  const text = (value, max) => typeof value === 'string' ? value.slice(0, max) : undefined
  let sequence = 0
  let lost = 0
  let lease
  let waiting
  let delivery
  const batchMs = 24
  let deferBatch = false

  function track(type, key, object, dispatch) {
    if (!key.startsWith(owner + '.') || !object || typeof object !== 'object') return
    const early = earlyErrors.get(dispatch)
    if (early) {
      early.key = key
      earlyErrors.delete(dispatch)
    }
    if (sources.length >= 128) sources.shift()
    sources.push({ type, key, ref: new WeakRef(object), used: !!early })
  }

  function match(row, predicate) {
    const { type } = row
    if (typeof predicate !== 'function' || (type !== 'resource' && type !== 'error')) return
    let result
    for (let i = sources.length - 1; i >= 0; i--) {
      const entry = sources[i]
      const value = entry.ref.deref()
      if (!value) sources.splice(i, 1)
      else if (entry.type === type && predicate(value)) {
        // A reused XHR or Error is not a unique identity.
        if (result || entry.used) return
        result = entry
      }
    }
    if (result) {
      result.used = true
      return result.key
    }
    // With the SDK already installed, its global handler can run first. Bind
    // only to this native dispatch and the exact SDK object, never its text.
    if (type === 'error') {
      const dispatch = window.event
      if (!dispatch?.isTrusted || dispatch.target !== window) return
      const value = dispatch.type === 'error' ? dispatch.error :
        dispatch.type === 'unhandledrejection' ? dispatch.reason : undefined
      if (value && predicate(value)) earlyErrors.set(dispatch, row)
    }
  }

  function fields(context) {
    const entries = []
    if (!context || typeof context !== 'object') return entries
    for (const key in context) {
      if (!Object.hasOwn(context, key) || !/^[\w.:\u4e00-\u9fff-]{1,60}$/.test(key) || hidden.test(key)) continue
      let value
      if (values) {
        const raw = context[key]
        if (['number', 'boolean', 'string'].includes(typeof raw)) {
          const part = String(raw).slice(0, 100)
          if (!/[@?#:=\n\r]|https?\/|bearer\s|basic\s|eyJ[\w-]+\./i.test(part)) value = part
        }
      }
      entries.push([key, value])
      if (entries.length === 12) break
    }
    return entries
  }

  function listen(event, predicate) {
    const type = event.type
    if (!['view', 'action', 'resource', 'error', 'long_task'].includes(type)) return
    const row = { type, date: event.date }
    if (event.reason) row.reason = text(event.reason, 20)
    else {
      for (const field of ['appId', 'sessionId', 'viewId', 'actionId', 'id', 'traceId', 'service', 'env', 'version', 'method']) {
        row[field] = text(event[field], 128)
      }
      row.key = match(row, predicate)
      row.site = hook.rumSite(row.appId, row.sessionId, row.viewId)
      row.name = text(event.name, 180)?.split(/[?#]/, 1)[0].replace(/^https?:\/\/[^/]*\/?/i, '/')
      if (Number.isFinite(event.status)) row.status = event.status
      if (Number.isFinite(event.sampleRate)) row.sampleRate = event.sampleRate
      if (Number.isFinite(event.duration)) row.duration = event.duration
      row.fields = fields(event.context)
    }
    if (queue.length >= 100) {
      queue.shift()
      lost++
    }
    queue.push(row)
    // Finish this native dispatch first (the error bridge can still bind its
    // key), and group bursts without waiting for a panel timer.
    if (!waiting) return
    // Do not hold back IDs needed by Records and Request history. A reload
    // drops the page queue, and an error can acquire its key after listen().
    if (deferBatch && (row.key || type === 'error' || queue.length >= 64)) {
      deferBatch = false
      schedule(queue.length >= 64 ? 0 : batchMs)
    } else if (queue.length === 1) schedule(deferBatch ? 400 : batchMs)
  }

  function stop() {
    clearTimeout(lease)
    cancelRead()
    window.removeEventListener('pagehide', stop)
    if (hook.debug?.owner === owner) delete hook.debug
    sources.length = queue.length = 0
    try { sdk.clearDebugSession(listen) } catch {}
  }

  function renew() {
    clearTimeout(lease)
    lease = setTimeout(stop, 6000)
  }

  function cancelRead() {
    clearTimeout(delivery)
    waiting?.()
    waiting = undefined
  }

  function active() {
    try {
      return hook.debug?.owner === owner && sdk === window.DATAFLUX_RUM && sdk.getDebugSession() === true
    } catch {
      return false
    }
  }

  function drain() {
    const result = { events: queue.splice(0), lost, intakeChanged: hook.debug.intakeChanged }
    hook.debug.intakeChanged = false
    lost = 0
    return result
  }

  function schedule(ms) {
    clearTimeout(delivery)
    delivery = setTimeout(() => {
      const resolve = waiting
      waiting = undefined
      if (!active()) {
        resolve()
        stop()
        return
      }
      resolve(drain())
    }, ms)
  }

  if (sdk.addDebugSession(listen) !== true) return 'unsupported'
  try {
    hook.debug = {
      owner, track, key: () => owner + '.' + (++sequence), stop,
      take(command, background) {
        // Keep the pending read and its event IDs. A newly visible panel
        // should not wait out a background batch, even on an idle page.
        if (command === 'foreground') {
          deferBatch = false
          if (waiting && queue.length) schedule(0)
          return
        }
        cancelRead()
        if (command === 'stop' || !active()) {
          stop()
          return
        }
        if (command === 'suspend') {
          const tail = drain()
          stop()
          return tail
        }
        renew()
        if (command === 'clear') {
          sources.length = queue.length = lost = 0
          return drain()
        }
        // executeScript awaits the result without a DOM event or page message.
        // Idle reads still check intake status and maintain the lease.
        return new Promise(resolve => {
          // A batch queued between reads may already contain a matching ID.
          deferBatch = background && !queue.length
          waiting = resolve
          if (background && queue.length >= 64) schedule(0)
          else schedule(queue.length ? batchMs : 2000)
        })
      }
    }
    window.addEventListener('pagehide', stop, { once: true })
    renew()
    return 'active'
  } catch {
    stop()
    return 'unsupported'
  }
}

// The page can replace its SDK or the hook. Validate every result on the
// extension side too. This object contains no arbitrary page-provided fields.
export function debugEvent(raw, owner, values = false) {
  if (!types.includes(raw?.type) || !Number.isFinite(raw.date) ||
      raw.date < 0 || raw.date > Date.now() + 60000) return
  const event = { type: raw.type, date: raw.date }
  if (raw.reason != null) return reasons.includes(raw.reason) ? { ...event, reason: raw.reason } : undefined
  const field = { resource: 'resourceId', error: 'errorId', long_task: 'longTaskId' }[raw.type]
  event.ids = rumIds({
    appId: raw.appId, sessionId: raw.sessionId, viewId: raw.viewId, actionId: raw.actionId,
    site: raw.site, traceId: raw.traceId, ...(field && { [field]: raw.id })
  })
  if (owner && validDebugKey(raw.key) && raw.key.startsWith(owner + '.') &&
      (event.ids?.resourceId || event.ids?.errorId)) event.key = raw.key
  const clean = text => redactText(text.slice(0, 180).split(/[?#]/, 1)[0])
    .replace(/[\w.%+-]+@[\w.-]+|\b1[3-9]\d{9}\b|\beyJ[\w-]+\.[\w.-]+/gi, '•••')
    .replace(/[\u0000-\u001f\u202a-\u202e\u2066-\u2069]/g, ' ')
  for (const key of ['name', 'service', 'env', 'version']) {
    if (typeof raw[key] === 'string' && raw[key]) event[key] = clean(raw[key])
  }
  if (typeof raw.traceId === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/.test(raw.traceId)) event.traceId = raw.traceId
  if (typeof raw.method === 'string' && /^[A-Z]{2,16}$/.test(raw.method)) event.method = raw.method
  if (Number.isInteger(raw.status) && raw.status >= 0 && raw.status <= 599) event.status = raw.status
  if (Number.isFinite(raw.sampleRate) && raw.sampleRate >= 0 && raw.sampleRate <= 100) event.sampleRate = raw.sampleRate
  if (Number.isFinite(raw.duration) && raw.duration >= 0 && raw.duration <= 86400e9) event.ms = Math.round(raw.duration / 1e6)
  event.fields = []
  if (Array.isArray(raw.fields)) {
    for (const pair of raw.fields.slice(0, 12)) {
      if (!Array.isArray(pair)) continue
      const [key, value] = pair
      if (typeof key !== 'string' || !/^[\w.:\u4e00-\u9fff-]{1,60}$/.test(key) || privateField.test(key)) continue
      const safe = values && typeof value === 'string' && !/[@?#:=\n\r]/.test(value)
      event.fields.push([key, safe ? clean(value.slice(0, 100)) : undefined])
    }
  }
  return event
}

export async function startDebug(session) {
  const { tabId, documentId, origin, owner, values } = session
  const [frame] = await chrome.scripting.executeScript({
    target: documentId ? { tabId, documentIds: [documentId] } : { tabId },
    world: 'MAIN', injectImmediately: true, func: subscribe, args: [origin, owner, values, privateField.source]
  })
  if (frame?.documentId) session.documentId = frame.documentId
  return frame?.result
}

export async function readDebug(session, command = 'take', background = false) {
  const { tabId, documentId, origin, owner, values } = session
  if (!documentId) return
  const [frame] = await chrome.scripting.executeScript({
    target: { tabId, documentIds: [documentId] }, world: 'MAIN', injectImmediately: true, args: [origin, owner, command, background],
    func: (origin, owner, command, background) => {
      const debug = window[Symbol.for('browser-x-ray.responses')]?.debug
      if (location.origin !== origin || debug?.owner !== owner) return
      return debug.take(command, background)
    }
  })
  const result = frame?.result
  if (!Array.isArray(result?.events)) return
  const lost = Number.isSafeInteger(result.lost) && result.lost > 0 ? result.lost : 0
  const events = result.events.slice(-100).map(row => debugEvent(row, owner, values)).filter(Boolean)
  return { lost, events, intakeChanged: result.intakeChanged === true }
}
