// Runs in the page's world so Error objects keep their original stacks.
(() => {
  const installed = Symbol.for('browser-x-ray.errors.main')
  if (window !== window.top || window[installed]) return
  window[installed] = true
  const controller = new AbortController()
  const options = { capture: true, signal: controller.signal }
  const nativeStackGetter = Object.getOwnPropertyDescriptor(new Error(), 'stack')?.get
  const domExceptionMessage = Object.getOwnPropertyDescriptor(DOMException.prototype, 'message').get

  const pending = []
  let bridgeReady = false
  const deliver = (payload) => {
    window.dispatchEvent(new CustomEvent('browser-x-ray:page-error', { detail: payload }))
  }

  window.addEventListener('browser-x-ray:bridge-ready', () => {
    bridgeReady = true
    pending.splice(0).forEach(deliver)
  }, options)

  window.addEventListener('browser-x-ray:stop-capture', () => {
    controller.abort()
    pending.length = 0
    delete window[installed]
  }, options)

  function report(event, value, message, fallbackStack) {
    const errorType = event.type
    let stack = fallbackStack
    let traceId
    let traceSource
    // A promise can reject with any value, including objects with throwing getters.
    try {
      if (value !== Object(value)) {
        message = message || String(value)
      } else {
        for (const key of ['traceId', 'trace_id']) {
          const descriptor = Object.getOwnPropertyDescriptor(value, key)
          if (!descriptor || !Object.hasOwn(descriptor, 'value')) continue
          const id = descriptor.value
          if (typeof id !== 'string' || !/^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/.test(id)) continue
          traceId = id
          traceSource = '异常对象 ' + key
          break
        }
        const reason = Object.getOwnPropertyDescriptor(value, 'message')?.value
        if (typeof reason === 'string') message = message || reason
        if (!message && value instanceof DOMException) message = domExceptionMessage.call(value)
        const descriptor = Object.getOwnPropertyDescriptor(value, 'stack')
        let details = descriptor?.value
        // Chromium exposes Error.stack as a native accessor. Skip page-defined getters.
        if (nativeStackGetter && descriptor?.get === nativeStackGetter) details = nativeStackGetter.call(value)
        if (typeof details === 'string' && details) stack = details
      }
    } catch {
      // Keep the browser's own message/location when a thrown value is unreadable.
    }
    let rum
    let debugKey
    try {
      const hook = window[Symbol.for('browser-x-ray.responses')]
      rum = hook?.rumContext?.()
      if (rum && hook.debug) {
        debugKey = hook.debug.key()
        hook.debug.track('error', debugKey, value, event)
      }
    } catch {}
    const payload = JSON.stringify({
      errorType,
      rum,
      debugKey,
      traceId,
      traceSource,
      message: (message || (errorType === 'error' ? 'Uncaught error' : 'Unhandled promise rejection')).slice(0, 1000),
      stack: stack.slice(0, 8000)
    })
    if (bridgeReady) deliver(payload)
    else {
      if (pending.length === 20) pending.shift()
      pending.push(payload)
    }
  }

  window.addEventListener('error', (event) => {
    if (!event.isTrusted || event.target !== window || !(event instanceof ErrorEvent)) return
    const location = event.filename ? event.filename + ':' + event.lineno + ':' + event.colno : ''
    report(event, event.error, event.message, location)
  }, options)

  window.addEventListener('unhandledrejection', (event) => {
    if (event.isTrusted) report(event, event.reason, '', '')
  }, options)

  window.dispatchEvent(new Event('browser-x-ray:main-ready'))
})()
