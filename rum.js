// Page code and bridge messages are untrusted. Never spread an SDK context
// into an event: it can also contain URLs, query parameters and referrers.
export function rumIds(value) {
  const valid = id => typeof id === 'string' && /^[a-zA-Z0-9_][a-zA-Z0-9._:-]{0,127}$/.test(id)
  if (!valid(value?.appId) || !valid(value.sessionId) || !valid(value.viewId)) return
  const { appId, sessionId, viewId, actionId } = value
  return { appId, sessionId, viewId, ...(valid(actionId) && { actionId }) }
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

export function guanceLink(site, workspace, context, timestamp) {
  const origin = consoleOrigin(site)
  if (!origin) return
  const url = new URL(origin)
  // With no workspace the destination is the bare site. Never pass IDs,
  // filters or even an empty workspace parameter to the default workspace.
  if (!validWorkspace(workspace)) return url.href
  const ids = rumIds(context)
  if (!ids || !Number.isFinite(timestamp)) return url.href
  const at = Math.floor(timestamp)
  // Guance's Web session lookup covers the four hours before the event.
  // A session ID is a search filter, not a document ID.
  const filter = 'session_id:' + ids.sessionId.replaceAll(':', '\\:')
  const query = 'b64-' + btoa(filter).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')
  url.pathname = '/rum/viewer'
  url.search = new URLSearchParams({
    w: workspace, workspaceUUID: workspace, appIds: ids.appId,
    rumType: 'web', viewer_source: 'session', source: 'session', lak: 'Rum',
    time: [at - 4 * 3600_000, at + 60_000].join(','), query
  })
  return url.href
}

// Executed in the top document only. A probe must never start a session,
// change sampling, enable replay or return the site's SDK configuration.
function inspectPage(origin, knownIntakes) {
  if (location.origin !== origin) return
  try {
    const sdk = window.DATAFLUX_RUM
    if (!sdk) return { status: 'absent' }
    if (typeof sdk.getInternalContext !== 'function') return { status: 'pending' }
    const hook = window[Symbol.for('browser-x-ray.responses')]
    if (!hook?.rumContext) return
    const result = { status: 'detected', ids: hook.rumContext() }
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
    } catch {}
    return result
  } catch {
    return { status: 'unavailable' }
  }
}

export async function diagnoseRum(tabId, origin) {
  try {
    const [frame] = await chrome.scripting.executeScript({
      target: { tabId }, world: 'MAIN', func: inspectPage, args: [origin, [...rumConsoles.keys()]]
    })
    const data = frame?.result
    if (data?.status === 'absent' || data?.status === 'pending') return { status: data.status }
    if (data?.status === 'detected') {
      const ids = rumIds(data.ids)
      const result = { status: ids ? 'linked' : 'detected', ids }
      if (rumConsoles.has(data.intake)) result.console = rumConsoles.get(data.intake)
      if (typeof data.version === 'string' && /^v?\d+\.\d+\.\d+[\w.+-]{0,24}$/.test(data.version)) result.version = data.version
      if (typeof data.recording === 'boolean') result.recording = data.recording
      if (Number.isInteger(data.http) && (data.http === 0 || (data.http >= 100 && data.http < 600))) result.http = data.http
      return result
    }
  } catch {}
  return { status: 'unavailable' }
}
