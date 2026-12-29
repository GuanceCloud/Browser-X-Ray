import { sites } from './cloud-sites.js'

// Page code and bridge messages are untrusted. Never spread an SDK context
// into an event: it can also contain URLs, query parameters and referrers.
const valid = id => typeof id === 'string' && /^[a-zA-Z0-9_][a-zA-Z0-9._:-]{0,127}$/.test(id)
export function rumContext(value) {
  if (!valid(value?.appId) || !valid(value.sessionId) || !valid(value.viewId)) return
  const { appId, sessionId, viewId, actionId, site } = value
  return { appId, sessionId, viewId, ...(valid(actionId) && { actionId }), ...(publicConsoles.has(site) && { site }) }
}

// A plain getInternalContext() never identifies a resource or an error.
// Accept event IDs only from a debug projection, or a previously linked record.
export function rumIds(value) {
  const ids = rumContext(value)
  if (!ids) return
  for (const key of ['resourceId', 'errorId', 'longTaskId']) {
    if (valid(value[key])) ids[key] = value[key]
  }
  if (ids.resourceId && valid(value.traceId)) ids.traceId = value.traceId
  return ids
}

export function validDebugKey(value) {
  return typeof value === 'string' && /^[a-f0-9-]{36}\.\d{1,10}$/.test(value)
}

export function attachRumId(record, match) {
  if (!match || !record.rum || rumViewKey(record.rum) !== rumViewKey(match) ||
      (match.site && record.rum.site && match.site !== record.rum.site)) return false
  const field = record.kind === 'request' ? 'resourceId' : 'errorId'
  if (!match[field] || record.rum[field]) return false
  record.rum[field] = match[field]
  if (field === 'resourceId' && match.traceId) record.rum.traceId = match.traceId
  if (match.actionId) record.rum.actionId = match.actionId
  if (match.site) record.rum.site = match.site
  delete record.debugKey
  return true
}

// A SPA can change views, sessions or apps without replacing the document.
// Valid RUM IDs cannot contain a slash. An action change is still the same view.
export function rumViewKey(ids) {
  return ids && [ids.appId, ids.sessionId, ids.viewId].join('/')
}

// Only these public intake origins can suggest a destination. A proxy or
// private DataKit host is not necessarily a console, even on the same domain.
export const rumConsoles = new Map([
  ['https://rum-openway.guance.com', 'https://console.guance.com'],
  ['https://openway.guance.com', 'https://console.guance.com'],
  ['https://aws-openway.guance.com', 'https://aws-console.guance.com'],
  ['https://cn3-openway.guance.com', 'https://cn3-console.guance.com'],
  ['https://cn3-rum-openway.guance.com', 'https://cn3-console.guance.com'],
  ['https://cn4-openway.guance.com', 'https://cn4-console.guance.com'],
  ['https://cn4-rum-openway.guance.com', 'https://cn4-console.guance.com'],
  ['https://cn6-openway.guance.one', 'https://cn6-console.guance.one'],
  ['https://us1-openway.guance.com', 'https://us1-console.guance.com'],
  ['https://us1-rum-openway.guance.com', 'https://us1-console.guance.com'],
  ['https://eu1-openway.guance.one', 'https://eu1-console.guance.one'],
  ['https://ap1-openway.guance.one', 'https://ap1-console.guance.one'],
  ['https://ap2-openway.guance.com', 'https://ap2-console.guance.com'],
  ['https://za1-openway.guance.com', 'https://za1-console.guance.com'],
  ['https://id1-openway.guance.com', 'https://id1-console.guance.com']
])
for (const site of sites) {
  for (const intake of site.intakes) {
    if (!rumConsoles.has(intake)) rumConsoles.set(intake, site.console)
  }
}
const publicConsoles = new Set(rumConsoles.values())

export function consoleOrigin(value) {
  // Reject missing slashes, backslashes and paths before URL repairs them.
  if (typeof value !== 'string' || !/^https:\/\/[^/\\@?#\s]+\/?$/i.test(value)) return
  try {
    const url = new URL(value)
    if (url.protocol === 'https:' && url.href === url.origin + '/') return url.origin
  } catch {}
}

export function validWorkspace(value) {
  return typeof value === 'string' && /^wksp_[a-zA-Z0-9]{1,123}$/.test(value)
}

function queryFor(field, id) {
  const filter = field + ':' + id.replaceAll(':', '\\:')
  return 'b64-' + btoa(filter).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
}

export function consoleLink(site, workspace, context, timestamp, target = 'session', traceId) {
  const origin = consoleOrigin(site)
  if (!origin) return
  const url = new URL(origin)
  // With no workspace the destination is the bare site. Never pass IDs,
  // filters or even an empty workspace parameter to the default workspace.
  if (!validWorkspace(workspace)) return url.href
  const ids = rumIds(context)
  if (!ids || !Number.isFinite(timestamp)) return url.href
  const at = Math.floor(timestamp)
  const scope = { w: workspace, workspaceUUID: workspace }
  if (target === 'trace' || target === 'logs') {
    const id = ids.traceId || traceId
    if (!valid(id) || /^0+$/.test(id)) return
    const logs = target === 'logs'
    url.pathname = logs ? '/logIndi/log/all' : '/tracing/link/all'
    url.search = new URLSearchParams({
      ...scope, ...(logs ? { lak: 'LogIndi', activeName: 'Log', classic: 'logging', source: '*' } : { classic: 'tracing' }),
      time: [Math.max(0, at - 300_000), at + 300_000].join(','),
      query: queryFor('trace_id', id)
    })
    return url.href
  }
  // A RUM error ID is neither an issue UUID nor a source map ID.
  if (target === 'error_center') {
    url.pathname = '/error/list'
    url.search = new URLSearchParams({
      ...scope, source: 'rum', time: [Math.max(0, at - 300_000), at + 300_000].join(',')
    })
    return url.href
  }
  if (target === 'sourcemap') {
    url.pathname = '/rum/sourcemap/' + encodeURIComponent(ids.appId)
    url.search = new URLSearchParams(scope)
    return url.href
  }
  if (target === 'replay') {
    url.pathname = '/rum/sessionReplay'
    url.search = new URLSearchParams({
      ...scope, app_id: ids.appId, session_id: ids.sessionId, view_id: ids.viewId,
      ts: String(Math.max(0, at - 10_000))
    })
    return url.href
  }
  if (!['session', 'view', 'action', 'resource', 'error', 'long_task'].includes(target)) return
  if (target === 'action' && !ids.actionId) return
  // A RUM event ID is a searchable field, not the backend's __docid.
  // Older SDKs and ambiguous matches keep the View-scoped time window.
  const [field, id] = target === 'session' ? ['session_id', ids.sessionId] :
    target === 'action' ? ['action_id', ids.actionId] :
    target === 'resource' && ids.resourceId ? ['resource_id', ids.resourceId] :
    target === 'error' && ids.errorId ? ['error_id', ids.errorId] :
    target === 'long_task' && ids.longTaskId ? ['long_task_id', ids.longTaskId] : ['view_id', ids.viewId]
  const before = target === 'session' || target === 'view' ? 4 * 3600_000 : 60_000
  url.pathname = '/rum/viewer'
  url.search = new URLSearchParams({
    ...scope, appIds: ids.appId,
    rumType: 'web', viewer_source: target, source: target, lak: 'Rum',
    time: [Math.max(0, at - before), at + 60_000].join(','), query: queryFor(field, id)
  })
  return url.href
}

// Executed in the top document only. A probe must never start a session,
// change sampling, enable replay or return the site's SDK configuration.
function inspectPage(origin, knownIntakes, debugOwner) {
  if (location.origin !== origin) return
  try {
    const sdk = window.DATAFLUX_RUM
    if (!sdk) return { status: 'absent' }
    if (typeof sdk.getInternalContext !== 'function') return { status: 'pending' }
    const hook = window[Symbol.for('browser-x-ray.responses')]
    if (!hook?.rumContext || (debugOwner && (hook.debug?.owner !== debugOwner || sdk.getDebugSession?.() !== true))) return
    const result = { status: 'detected', ids: hook.rumContext(true) }
    try {
      const version = sdk.sdkVersion ?? sdk.version ?? sdk.VERSION
      if (typeof version === 'string') result.version = version.slice(0, 40)
    } catch {}
    try {
      const recording = sdk.isRecording?.()
      if (typeof recording === 'boolean') result.recording = recording
    } catch {}
    // Resource Timing may hide cross-origin status codes. A visible HTTP
    // response is evidence of transport only, never proof of ingestion.
    try {
      const intakes = new Set()
      for (const entry of performance.getEntriesByType('resource')) {
        if (!entry.name.includes('/v1/write/rum')) continue
        const url = new URL(entry.name)
        if (url.protocol !== 'https:' && url.protocol !== 'http:') continue
        if (!/\/v1\/write\/rum\/?$/.test(url.pathname)) continue
        result.http = entry.responseStatus || 0
        intakes.add(url.origin)
      }
      // Do not return private hosts, paths or URL parameters from MAIN.
      if (intakes.size === 1) result.intake = knownIntakes.find(site => intakes.has(site))
      if (intakes.size > 1) result.multipleIntakes = true
    } catch {}
    return result
  } catch {
    return { status: 'unavailable' }
  }
}

export async function diagnoseRum(tabId, origin, debugOwner) {
  try {
    const [frame] = await chrome.scripting.executeScript({
      target: { tabId }, world: 'MAIN', func: inspectPage, args: [origin, [...rumConsoles.keys()], debugOwner ?? null]
    })
    const data = frame?.result
    if (data?.status === 'absent' || data?.status === 'pending') {
      return { status: data.status, documentId: frame.documentId }
    }
    if (data?.status === 'detected') {
      const ids = rumContext(data.ids)
      // The live check uses the intakes found in this scan, never a site
      // suggested by page code or by an earlier request.
      if (ids) delete ids.site
      const result = { status: ids ? 'linked' : 'detected', ids }
      if (!ids) result.missing = ['appId', 'sessionId', 'viewId'].filter(key => !valid(data.ids?.[key]))
      if (frame.documentId) result.documentId = frame.documentId
      if (data.multipleIntakes === true) result.multipleIntakes = true
      else if (rumConsoles.has(data.intake)) result.console = rumConsoles.get(data.intake)
      if (typeof data.version === 'string' && /^v?\d+\.\d+\.\d+[\w.+-]{0,24}$/.test(data.version)) result.version = data.version
      if (typeof data.recording === 'boolean') result.recording = data.recording
      if (Number.isInteger(data.http) && (data.http === 0 || (data.http >= 100 && data.http < 600))) result.http = data.http
      return result
    }
    // The top frame can be identified even when the page has no usable hook.
    return { status: 'unavailable', documentId: frame?.documentId }
  } catch {}
  return { status: 'unavailable' }
}
