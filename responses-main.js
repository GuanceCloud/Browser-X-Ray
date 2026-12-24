// Runs in MAIN. Only the extension asks for a preview, using the browser's
// per-document ID. Neither the response nor its URL is broadcast on the DOM.
(() => {
  const key = Symbol.for('browser-x-ray.responses')
  if (window !== window.top || window[key]?.supportsRumDebug) return
  // A previous hook can survive an extension update in an already-open document.
  // Restore the page's original methods before installing the new hook.
  if (window[key]) window.dispatchEvent(new Event('browser-x-ray:stop-capture'))
  const incidentLimit = 8192
  const recallLimit = 64 * 1024
  const requestLimit = 16 * 1024
  const notText = '仅预览文本和 JSON 响应'
  const unavailable = '无法读取响应正文'
  const originalFetch = window.fetch
  const proto = XMLHttpRequest.prototype
  const originalOpen = proto.open
  const originalSend = proto.send
  const xhrRequests = new WeakMap()
  const active = new Set()
  const starts = []
  const matchWindow = 1500
  let expiry
  let documentId
  let enabled
  let recallEnabled

  // Freeze only a known public console at the call site. Never send an
  // intake URL, token or a private host through the page bridge.
  let consoles
  let intakeObserver
  let siteScope
  let site
  function invalidateSite(entries) {
    if (!entries.some(entry => entry.name.includes('/v1/write/rum'))) return
    siteScope = undefined
    const debug = window[key]?.debug
    if (debug) debug.intakeChanged = true
  }
  function captureSite(appId, sessionId, viewId) {
    if (!consoles?.size) return
    try {
      // Do not rescan Resource Timing on every Fetch/XHR in the same view.
      if (!intakeObserver) {
        intakeObserver = new PerformanceObserver(list => invalidateSite(list.getEntries()))
        intakeObserver.observe({ type: 'resource' })
      }
      invalidateSite(intakeObserver.takeRecords())
      const scope = JSON.stringify([appId, sessionId, viewId])
      if (siteScope === scope) return site
      siteScope = scope
      site = undefined
      let intake
      for (const entry of performance.getEntriesByType('resource')) {
        if (!entry.name.includes('/v1/write/rum')) continue
        const url = new URL(entry.name)
        if (!/^https?:$/.test(url.protocol) || !/\/v1\/write\/rum\/?$/.test(url.pathname)) continue
        if (intake && intake !== url.origin) return
        intake = url.origin
      }
      site = consoles.get(intake)
      return site
    } catch {}
  }

  // Read synchronously at the call site. A response may arrive in a
  // different SPA view or after the SDK has ended the initiating action.
  let readingRum = false
  function rumContext(includePartial = false) {
    if (enabled === false || readingRum) return
    readingRum = true
    try {
      const ctx = window.DATAFLUX_RUM?.getInternalContext?.()
      if (!ctx) return
      const id = value => typeof value === 'string' && value.length <= 128 ? value : undefined
      const appId = id(ctx.application?.id)
      const sessionId = id(ctx.session?.id)
      const viewId = id(ctx.view?.id)
      if (appId && sessionId && viewId) {
        const result = { appId, sessionId, viewId, actionId: id(ctx.userAction?.id) }
        if (includePartial) siteScope = undefined
        else result.site = captureSite(appId, sessionId, viewId)
        return result
      }
      if (includePartial) return { appId, sessionId, viewId }
    } catch {
      // An unavailable or broken SDK cannot interfere with page requests.
    } finally {
      readingRum = false
    }
  }

  // The worker may ask after a synchronous XHR or a fast response has already
  // completed. Store only short-lived entry metadata, never the response here.
  function rememberStart({ method, url, start }) {
    const route = /^#!?\/[^?#]*/.exec(location.hash)?.[0] ?? ''
    const page = (location.pathname + route).slice(0, 2048)
    while (starts.length && (starts.length >= 128 || start - starts[0].start >= matchWindow)) starts.shift()
    const entry = { method, url, start, page, rum: rumContext() }
    if (entry.rum) {
      try { entry.debugKey = window[key]?.debug?.key() } catch {}
    }
    starts.push(entry)
    clearTimeout(expiry)
    expiry = setTimeout(() => { starts.length = 0 }, matchWindow)
    return entry
  }

  function reset() {
    try { window[key]?.debug?.stop() } catch {}
    clearTimeout(expiry)
    intakeObserver?.disconnect()
    intakeObserver = siteScope = site = undefined
    starts.length = 0
    for (const request of active) discard(request)
  }

  function begin(method, address) {
    const url = new URL(address, document.baseURI)
    url.hash = ''
    // A document-start request can begin before the worker confirms this tab's state.
    if (enabled === false || !['http:', 'https:'].includes(url.protocol) || active.size >= 128) return
    const request = {
      method: method.toUpperCase(), url: url.href, start: Date.now(), recall: recallEnabled
    }
    request.entry = rememberStart(request)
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
    forgetUpload(request)
    clearTimeout(request.expiry)
    request.cancel?.()
    request.resolve({ reason: unavailable })
  }

  // Chrome omits PATCH/DELETE from webRequest.requestBody. Keep only a
  // bounded string until the worker binds the real browser request ID.
  function rememberUpload(request, body) {
    if (typeof body !== 'string' || !body) return
    request.upload = body.length > requestLimit || new TextEncoder().encode(body).length > requestLimit
      ? { tooLarge: true } : { body }
    request.uploadExpiry = setTimeout(() => forgetUpload(request), 3000)
  }

  function forgetUpload(request) {
    if (!request.upload) return
    clearTimeout(request.uploadExpiry)
    delete request.upload
  }

  function inspect(request, response, status, url, header, read) {
    if (!active.has(request)) return
    const recall = recallEnabled && request.recall !== false
    if (status < (recall ? 200 : 400) || status > 599 || !enabled ||
        !url || request.url !== url.split('#')[0]) return discard(request)
    // webRequest completes after the last chunk, not when headers arrive.
    // Expire unmatched results after the preview is ready.
    request.ready.then(() => {
      request.done = true
      if (active.has(request)) request.expiry = setTimeout(() => discard(request), 3000)
    })
    request.status = status
    request.limit = recall ? recallLimit : incidentLimit
    request.tooLarge = recall ? '响应正文超过 64 KiB' : '响应正文超过 8 KiB'
    const type = (header('content-type') || '').split(';')[0].trim().toLowerCase()
    const text = type.startsWith('text/') && !/[/+](?:xml|html)$/.test(type)
    const json = /^application\/(?:[\w.-]+\+)?json$/.test(type)
    // Asking XHR for a non-exposed cross-origin header logs a console error.
    // The worker checks Content-Disposition against browser headers as well.
    const attachment = new URL(url).origin === location.origin && /^\s*attachment\b/i.test(header('content-disposition'))
    let preview
    if (request.ambiguous) preview = { reason: '同一接口存在并发请求，无法唯一匹配响应' }
    else if (attachment) preview = { reason: '下载附件不预览' }
    else if (/\/(?:event-stream|(?:x-)?ndjson|stream\+json|json-seq)$/.test(type)) preview = { reason: '流式响应不预览' }
    else if (type && !text && !json) preview = { reason: notText }
    else if (Number(header('content-length')) > request.limit) preview = { reason: request.tooLarge }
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
        if (bytes > request.limit) return { reason: request.tooLarge }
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

  function readXHR(xhr, loaded, request) {
    if (loaded > request.limit) return { reason: request.tooLarge }
    const format = xhr.responseType
    if (format && format !== 'text' && format !== 'json') return { reason: notText }
    // With responseType=json the browser has already parsed the numbers.
    // Never present a rounded order or trace ID as the original response.
    let unsafe = false
    const body = format === 'json' ? JSON.stringify(xhr.response, (_, value) => {
      if (typeof value === 'number' && (!Number.isFinite(value) ||
          (Number.isInteger(value) && !Number.isSafeInteger(value)))) unsafe = true
      return value
    }) : xhr.responseText
    if (unsafe) return { reason: '浏览器已解析 JSON，无法确认长数字的精度' }
    return body.length > request.limit ? { reason: request.tooLarge } : { body }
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
        if (request?.recall && init && /^(PATCH|DELETE)$/.test(request.method)) {
          const body = Object.getOwnPropertyDescriptor(init, 'body')
          if (body && Object.hasOwn(body, 'value')) rememberUpload(request, body.value)
        }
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
    // A fetch wrapper may return a custom thenable or add methods like abort().
    // Chaining would lose them. Observing a rejection on the side would also
    // suppress the page's unhandledrejection, so leave that result untouched.
    let plain = false
    try {
      plain = Object.getPrototypeOf(result) === Promise.prototype && !Reflect.ownKeys(result).length
    } catch {}
    if (!plain) {
      discard(request)
      return result
    }
    return result.then(response => {
      track(request, response)
      try {
        inspect(request, response, response.status, response.url, name => response.headers.get(name), readFetch)
      } catch { discard(request) }
      return response
    }, error => {
      track(request, error)
      discard(request)
      throw error
    })
  }

  function track(request, value) {
    if (!request.entry.debugKey) return
    try { window[key]?.debug?.track('resource', request.entry.debugKey, value) } catch {}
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
    track(request, this)
    if (request.recall && /^(PATCH|DELETE)$/.test(request.method)) {
      try { rememberUpload(request, args[0]) } catch {}
    }
    const finish = event => {
      try {
        inspect(request, this, this.status, this.responseURL, name => this.getResponseHeader(name),
          xhr => readXHR(xhr, event.loaded, request))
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
      consoles = new Map(options.consoles)
      siteScope = undefined
      recallEnabled = enabled && options.recallEnabled === true
      if (!enabled) reset()
      else if (!recallEnabled) {
        // End any in-flight success preview, including an already cloned
        // stream. Existing failures remain eligible for the smaller preview.
        for (const request of active) {
          request.recall = false
          forgetUpload(request)
          if (request.status < 400) discard(request)
          else if (request.limit) {
            request.limit = incidentLimit
            request.tooLarge = '响应正文超过 8 KiB'
          }
        }
      }
      return
    }
    const sameCall = r => r.url === options.url && r.method === options.method.toUpperCase() &&
      Math.abs(r.start - options.start) < matchWindow
    if (options.contextOnly === true) {
      // Bind a page invocation to at most one browser request. An unclaimed
      // native call must not pick up a previous response after a burst.
      const candidates = starts.filter(r => sameCall(r) && r.requestId === undefined)
      const first = candidates[0]
      if (!first) return
      if (candidates.length > 1) {
        // Identical concurrent calls may share a view, but never guess an
        // action or bind a body to one of the ambiguous invocations.
        const { page, rum } = first
        const sharedView = rum && candidates.every(r => r.page === page &&
          r.rum?.appId === rum.appId && r.rum.sessionId === rum.sessionId && r.rum.viewId === rum.viewId)
        const sharedAction = sharedView && candidates.every(r => r.rum.actionId === rum.actionId)
        const sharedSite = sharedView && candidates.every(r => r.rum.site === rum.site)
        for (const item of candidates) {
          item.ambiguous = true
          item.rum = sharedView ? {
            ...rum, actionId: sharedAction ? rum.actionId : undefined, site: sharedSite ? rum.site : undefined
          } : undefined
        }
      }
      first.requestId = first.ambiguous ? null : options.requestId
      if (!first.ambiguous || first.rum) return {
        page: first.page, rum: first.rum, candidates: candidates.length,
        debugKey: first.ambiguous ? undefined : first.debugKey
      }
      return
    }
    if (!documentId || !options.requestId) return
    const matches = [...active].filter(r => r.entry.requestId === options.requestId &&
      sameCall(r) && (options.uploadOnly || !r.status || r.status === options.status))
    if (options.uploadOnly === true) {
      if (!recallEnabled || matches.length !== 1 || matches[0].ambiguous || !matches[0].recall) return
      const { upload } = matches[0]
      forgetUpload(matches[0])
      return upload
    }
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
  window[key].capturesPage = true
  window[key].capturesRecall = true
  window[key].capturesUploads = true
  window[key].capturesRumSite = true
  window[key].supportsRumDebug = true
  window[key].rumSite = captureSite
  window[key].rumContext = rumContext
  window.fetch = fetch
  proto.open = open
  proto.send = send
  window.addEventListener('browser-x-ray:stop-capture', () => {
    enabled = false
    reset()
    if (window.fetch === fetch) window.fetch = originalFetch
    if (proto.open === open) proto.open = originalOpen
    if (proto.send === send) proto.send = originalSend
    delete window[key]
  }, { once: true })
})()
