// Runs in MAIN. Only the extension asks for a preview, using the browser's
// per-document ID. Neither the response nor its URL is broadcast on the DOM.
(() => {
  const key = Symbol.for('browser-x-ray.responses')
  if (window !== window.top || window[key]?.automatic) return
  // A 0.3.0 hook can survive an extension update in an already-open document.
  // Restore the page's original methods before installing the new hook.
  if (window[key]) window.dispatchEvent(new Event('browser-x-ray:stop-capture'))
  const maxBytes = 8192
  const tooLarge = '响应正文超过 8 KiB'
  const notText = '仅预览文本和 JSON 响应'
  const unavailable = '无法读取响应正文'
  const originalFetch = window.fetch
  const proto = XMLHttpRequest.prototype
  const originalOpen = proto.open
  const originalSend = proto.send
  const xhrRequests = new WeakMap()
  const active = new Set()
  let documentId
  let enabled

  function begin(method, address) {
    const url = new URL(address, document.baseURI)
    url.hash = ''
    // A document-start request can begin before the worker confirms this tab's state.
    if (enabled === false || !['http:', 'https:'].includes(url.protocol) || active.size >= 128) return
    const request = {
      method: method.toUpperCase(), url: url.href, start: Date.now()
    }
    for (const other of active) {
      if (other.method === request.method && other.url === request.url && !other.done) {
        other.ambiguous = request.ambiguous = true
      }
    }
    request.ready = new Promise(resolve => { request.resolve = resolve })
    active.add(request)
    return request
  }

  function discard(request) {
    active.delete(request)
    clearTimeout(request.expiry)
    request.cancel?.()
    request.resolve({ reason: unavailable })
  }

  function inspect(request, response, status, url, header, read) {
    if (!active.has(request)) return
    if (status < 400 || status > 599 || !enabled ||
        !url || request.url !== url.split('#')[0]) return discard(request)
    // webRequest completes after the last chunk, not when headers arrive.
    // Expire unmatched results after the preview is ready.
    request.ready.then(() => {
      request.done = true
      if (active.has(request)) request.expiry = setTimeout(() => discard(request), 3000)
    })
    request.status = status
    const type = (header('content-type') || '').split(';')[0].trim().toLowerCase()
    let preview
    if (request.ambiguous) preview = { reason: '同一接口存在并发请求，无法唯一匹配响应' }
    else if (type && !/^(text\/|application\/(?:[\w.-]+\+)?(?:json|xml)$)/.test(type)) preview = { reason: notText }
    else if (Number(header('content-length')) > maxBytes) preview = { reason: tooLarge }
    else preview = read(response, request)
    request.resolve(preview)
  }

  async function readFetch(response, request) {
    if (!response.body) return { reason: '响应正文为空' }
    const decoder = new TextDecoder('utf-8', { fatal: true })
    let bytes = 0
    let body = ''
    let timer
    try {
      const reader = response.clone().body.getReader()
      request.cancel = () => { reader.cancel().catch(() => {}) }
      timer = setTimeout(() => discard(request), 30000)
      while (true) {
        const { value, done } = await reader.read()
        if (done) return { body: body + decoder.decode() }
        bytes += value.byteLength
        if (bytes > maxBytes) return { reason: tooLarge }
        body += decoder.decode(value, { stream: true })
      }
    } catch {
      return { reason: unavailable }
    } finally {
      // Never wait on the other branch of the tee. That branch belongs to the page.
      clearTimeout(timer)
      request.cancel?.()
      delete request.cancel
    }
  }

  function readXHR(xhr, loaded) {
    if (loaded > maxBytes) return { reason: tooLarge }
    const format = xhr.responseType
    if (format && format !== 'text' && format !== 'json') return { reason: notText }
    const body = format === 'json' ? JSON.stringify(xhr.response) : xhr.responseText
    return body.length > maxBytes ? { reason: tooLarge } : { body }
  }

  function fetch(...args) {
    const [input, init] = args
    let request
    try {
      // Don't evaluate getters or consume a Request body just to identify it.
      const method = init && Object.getOwnPropertyDescriptor(init, 'method')
      if (!method || typeof method.value === 'string') {
        const address = input instanceof Request ? input.url : input instanceof URL ? input.href : input
        if (typeof address === 'string') request = begin(method?.value ?? (input instanceof Request ? input.method : 'GET'), address)
      }
    } catch {}
    let result
    try {
      result = Reflect.apply(originalFetch, this, args)
    } catch (error) {
      if (request) discard(request)
      throw error
    }
    if (!request) return result
    return result.then(response => {
      try {
        inspect(request, response, response.status, response.url, name => response.headers.get(name), readFetch)
      } catch { discard(request) }
      return response
    }, error => {
      discard(request)
      throw error
    })
  }

  function open(method, url) {
    const result = Reflect.apply(originalOpen, this, arguments)
    xhrRequests.delete(this)
    try {
      if (typeof method === 'string' && (typeof url === 'string' || url instanceof URL)) {
        xhrRequests.set(this, { method, url: new URL(url, document.baseURI).href })
      }
    } catch {}
    return result
  }

  function send(...args) {
    const meta = xhrRequests.get(this)
    if (!meta) return Reflect.apply(originalSend, this, args)
    const request = begin(meta.method, meta.url)
    if (!request) return Reflect.apply(originalSend, this, args)
    const finish = event => {
      try {
        inspect(request, this, this.status, this.responseURL, name => this.getResponseHeader(name),
          xhr => readXHR(xhr, event.loaded))
      } catch { discard(request) }
    }
    this.addEventListener('loadend', finish, { once: true, capture: true })
    try {
      return Reflect.apply(originalSend, this, args)
    } catch (error) {
      this.removeEventListener('loadend', finish, true)
      discard(request)
      throw error
    }
  }

  window[key] = async (id, options) => {
    if (documentId && id !== documentId) return
    if (typeof options.enabled === 'boolean') {
      documentId = id
      enabled = options.enabled
      if (!enabled) for (const request of active) discard(request)
      return
    }
    if (!documentId) return
    const matches = [...active].filter(r =>
      r.url === options.url && r.method === options.method &&
      (!r.status || r.status === options.status) && Math.abs(r.start - options.start) < 1500)
    if (!matches.length) return
    if (matches.length > 1) return { reason: '同一接口存在并发请求，无法唯一匹配响应' }
    const [request] = matches
    let timer
    const result = await Promise.race([request.ready, new Promise(resolve => { timer = setTimeout(resolve, 1000) })])
    clearTimeout(timer)
    discard(request)
    return result
  }
  window[key].automatic = true
  window.fetch = fetch
  proto.open = open
  proto.send = send
  window.addEventListener('browser-x-ray:stop-capture', () => {
    enabled = false
    for (const request of active) discard(request)
    if (window.fetch === fetch) window.fetch = originalFetch
    if (proto.open === open) proto.open = originalOpen
    if (proto.send === send) proto.send = originalSend
    delete window[key]
  }, { once: true })
})()
