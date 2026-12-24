// Runs in the extension's isolated world. Page event details are untrusted.
(() => {
  const installed = Symbol.for('browser-x-ray.errors.bridge')
  if (window !== window.top || window[installed]) return
  window[installed] = true
  const controller = new AbortController()
  const options = { signal: controller.signal }

  // Strip URL credentials, query strings and fragments while retaining stack line/column.
  function scrub(text, maxLength) {
    return text.slice(0, maxLength).replace(/(?:https?:\/\/|\/\/|\/)[^\s<>"'`)]*/gi, (match) => {
      const url = match.replace(/^(https?:\/\/|\/\/)[^/?#]*@/i, '$1')
      const end = url.search(/[?#]/)
      if (end < 0) return url
      const position = url.slice(end).match(/:\d+(?::\d+)?$/)
      return url.slice(0, end) + (position ? position[0] : '')
    })
  }

  let windowStart = 0
  let count = 0
  window.addEventListener('browser-x-ray:page-error', (event) => {
    const timestamp = Date.now()
    if (timestamp - windowStart >= 10000) {
      windowStart = timestamp
      count = 0
    }
    if (count >= 30 || typeof event.detail !== 'string' || event.detail.length > 65536) return
    count++
    try {
      const data = JSON.parse(event.detail)
      if (!data || !['error', 'unhandledrejection'].includes(data.errorType)) return
      if (typeof data.message !== 'string' || typeof data.stack !== 'string') return
      const captured = {
        kind: 'error', timestamp, errorType: data.errorType,
        message: scrub(data.message, 1000), stack: scrub(data.stack, 8000)
      }
      if (data.rum) {
        const { appId, sessionId, viewId, actionId, site } = data.rum
        captured.rum = { appId, sessionId, viewId, actionId, site }
        if (typeof data.debugKey === 'string' && data.debugKey.length <= 47) captured.debugKey = data.debugKey
      }
      if (['异常对象 traceId', '异常对象 trace_id'].includes(data.traceSource) &&
          typeof data.traceId === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/.test(data.traceId)) {
        captured.traceId = data.traceId
        captured.traceSource = data.traceSource
      }
      chrome.runtime.sendMessage({
        type: 'page-error',
        // Chrome's sender.url can still point to the original document after pushState.
        pageUrl: location.href,
        event: captured
      }).catch(() => {})
    } catch {
      // Ignore malformed bridge messages and extension invalidation on update.
    }
  }, options)

  function announceReady() {
    window.dispatchEvent(new Event('browser-x-ray:bridge-ready'))
    refreshResponses()
  }
  const setTrail = window[Symbol.for('browser-x-ray.trail')]
  let revision = 0
  async function refreshResponses() {
    const version = ++revision
    const config = await chrome.runtime.sendMessage({ type: 'init-responses' }).catch(() => null)
    if (version === revision && !controller.signal.aborted) setTrail?.(config?.trailEnabled === true)
  }
  function handleCommand(message, _sender, respond) {
    if (message?.type === 'refresh-responses') {
      refreshResponses().then(respond)
      return true
    }
    if (message?.type !== 'stop-capture') return
    setTrail?.(false)
    window.dispatchEvent(new Event('browser-x-ray:stop-capture'))
    controller.abort()
    chrome.runtime.onMessage.removeListener(handleCommand)
    delete window[installed]
  }

  chrome.runtime.onMessage.addListener(handleCommand)
  window.addEventListener('pageshow', event => {
    if (event.persisted) void refreshResponses()
  }, options)
  window.addEventListener('browser-x-ray:main-ready', announceReady, { ...options, once: true })
  announceReady()
})()
