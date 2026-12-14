// Page code and bridge messages are untrusted. Never spread an SDK context
// into an event: it can also contain URLs, query parameters and referrers.
export function rumIds(value) {
  const valid = id => typeof id === 'string' && /^[a-zA-Z0-9_][a-zA-Z0-9._:-]{0,127}$/.test(id)
  if (!valid(value?.appId) || !valid(value.sessionId) || !valid(value.viewId)) return
  const { appId, sessionId, viewId, actionId } = value
  return { appId, sessionId, viewId, ...(valid(actionId) && { actionId }) }
}

// Executed in the top document only. A probe must never start a session,
// change sampling, enable replay or return the site's SDK configuration.
function inspectPage(origin) {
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
      for (const entry of performance.getEntriesByType('resource').reverse()) {
        if (!entry.name.includes('/v1/write/rum')) continue
        if (!/\/v1\/write\/rum\/?$/.test(new URL(entry.name).pathname)) continue
        result.http = entry.responseStatus || 0
        break
      }
    } catch {}
    return result
  } catch {
    return { status: 'unavailable' }
  }
}

export async function diagnoseRum(tabId, origin) {
  try {
    const [frame] = await chrome.scripting.executeScript({
      target: { tabId }, world: 'MAIN', func: inspectPage, args: [origin]
    })
    const data = frame?.result
    if (data?.status === 'absent' || data?.status === 'pending') return { status: data.status }
    if (data?.status === 'detected') {
      const ids = rumIds(data.ids)
      const result = { status: ids ? 'linked' : 'detected', ids }
      if (typeof data.version === 'string' && /^v?\d+\.\d+\.\d+[\w.+-]{0,24}$/.test(data.version)) result.version = data.version
      if (typeof data.recording === 'boolean') result.recording = data.recording
      if (Number.isInteger(data.http) && (data.http === 0 || (data.http >= 100 && data.http < 600))) result.http = data.http
      return result
    }
  } catch {}
  return { status: 'unavailable' }
}
