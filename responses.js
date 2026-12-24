import { rumConsoles, rumContext, validDebugKey } from './rum.js'

// Treat all MAIN-world values as untrusted. Only return plain, bounded text
// to the event store. Never persist the URL used to disambiguate requests.
const incidentLimit = 8192
const recallLimit = 64 * 1024
const requestLimit = 16 * 1024
const encoder = new TextEncoder()
const tooLarge = '响应正文超过 8 KiB'
const recallTooLarge = '响应正文超过 64 KiB'
const unavailable = '未获取到页面可读的响应正文'
const hidden = '[已隐藏]'
const sensitive = /password|passwd|passphrase|^pass$|pwd|token|secret|cookie|authorization|apikey|accesskey|privatekey|session|credential|authcode|csrf|^auth$|^sid$|jwt|signature|密码|口令|密钥|令牌/i
const privateField = /auth|^sig$|key$|^code$|otp|ticket|nonce|bearer|email|phone|mobile|验证码|签名|邮箱|手机/i
const login = /log[-_]?in|sign[-_]?in|oauth|password|passwd|passphrase|密码|口令|验证码|(?:^|[\/_.-])(?:auth|sso|token|pwd|pass|pin|otp|sessions?)(?:$|[\/_.-])/i
const passwordField = /password|passwd|passphrase|^pass$|pwd|密码|口令/i
// Match whole PIN/OTP fields (including user[pin]), never the "pin" in shipping.
const verificationField = /(?:^|[^a-z0-9])(?:pin|otp)(?:$|[^a-z0-9])|(?:sms|verification|verify|pin|otp)[_.-]?code\b|验证码/i
const requestOversize = '请求体超过 16 KiB'
const requestPrivate = '登录或密码等敏感请求不预览'
const requestUnsupported = '仅预览文本、JSON 和 URL 编码表单'
const requestMalformed = '请求体无法安全解析'
const requestMissing = '未获取到请求体'

export function redactText(text) {
  const plain = text
    .replace(/\b(?:set-cookie|cookie|authorization|proxy-authorization)\s*[:=][^\r\n]*/gi, value => value.split(/[:=]/, 1)[0] + ': ' + hidden)
    .replace(/\b(Bearer|Basic)\s+[a-z\d._~+\/=:-]+/gi, '$1 ' + hidden)
    .replace(/(https?:\/\/)[^\s/?#@]*@/gi, '$1' + hidden + '@')
    .replace(/(?:https?:\/\/|\/)[^\s<>"']*/gi, url => url.split('?', 1)[0])
    .replace(/((?:password|passwd|passphrase|pwd|密码|口令)["']?[ \t]*[:=][ \t]*)[^\r\n]*/gi, '$1' + hidden)
  if (!/[:=：]/.test(plain)) return plain
  // A prefix such as "Error: " must not consume a following token=... as
  // its value. Only advance over a value when its own key is sensitive.
  const fields = /["']?[\w.\-[\]\u4e00-\u9fff]{1,80}["']?[ \t]*[:=：][ \t]*/g
  const value = /"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|[^,;\s&}]+/y
  let result = ''
  let offset = 0
  let field
  while ((field = fields.exec(plain))) {
    if (!verificationField.test(field[0]) && !sensitive.test(field[0].replace(/[^a-z\u4e00-\u9fff]/gi, ''))) continue
    value.lastIndex = fields.lastIndex
    if (!value.test(plain)) continue
    result += plain.slice(offset, fields.lastIndex) + hidden
    offset = fields.lastIndex = value.lastIndex
  }
  return result + plain.slice(offset)
}

// Query values are optional, independent of response recording. Omit
// credential, identity and signed URL fields altogether, including duplicates.
export function sanitizedQuery(url) {
  if (!url.search || url.search.length > 8192) return
  const fields = []
  let length = 0
  for (const [name, value] of url.searchParams) {
    if (!/^[\p{L}_][\p{L}\d_.[\]-]{0,63}$/u.test(name) || value.length > 512) continue
    const normalized = name.normalize('NFKC')
    const key = normalized.replace(/[^a-z\u4e00-\u9fff]/gi, '')
    if (!key || sensitive.test(key) || privateField.test(key) || verificationField.test(normalized)) continue
    // Don't recursively interpret embedded query strings or encoded payloads.
    if (/[\x00-\x1f\x7f?&=]|^\s*[\[{<]|^[\w-]{24,}|%[0-9a-f]{2}|^eyJ[\w-]+\.[\w-]+\./i.test(value)) continue
    const line = name + ' = ' + redactText(value)
    length += line.length + 1
    if (length > 2048 || fields.length === 32) break
    fields.push(line)
  }
  if (fields.length) return fields.join('\n')
}

// Chrome exposes the upload and its Content-Type in two different events.
// Only a bounded candidate stays in memory until onSendHeaders, never in a
// pending-request checkpoint. Don't inspect file names or open page streams.
export function prepareUpload(upload, url) {
  if (!upload || upload.error) return { reason: requestMissing }
  try {
    if (login.test(decodeURIComponent(new URL(url).pathname))) return { reason: requestPrivate }
    if (upload.formData) {
      const form = new URLSearchParams()
      let size = 0
      for (const name in upload.formData) {
        if (!Object.hasOwn(upload.formData, name)) continue
        for (const value of upload.formData[name]) {
          if (typeof value !== 'string') return { reason: requestUnsupported }
          size += name.length + value.length + 1 + Number(size > 0)
          if (size > requestLimit) return { reason: requestOversize }
          form.append(name, value)
        }
      }
      // Chrome already parsed the form. Its original wire size isn't known.
      return form.toString().length > requestLimit ? { reason: requestOversize } : { form }
    }
    if (!upload.raw?.length) return { reason: requestMissing }
    let size = 0
    for (const part of upload.raw) {
      if (part.file != null || !(part.bytes instanceof ArrayBuffer)) return { reason: requestUnsupported }
      size += part.bytes.byteLength
      if (size > requestLimit) return { reason: requestOversize }
    }
    return { raw: upload.raw, size }
  } catch {
    return { reason: requestMalformed }
  }
}

// Use the original numeric token only after its field has passed redaction.
// Older engines cannot safely reconstruct a rounded integer from a Number.
function previewValue(value, context) {
  if (typeof value === 'string') return redactText(value)
  if (typeof value !== 'number') return value
  if (context?.source && typeof JSON.rawJSON === 'function') return JSON.rawJSON(context.source)
  if (!Number.isFinite(value) || (Number.isInteger(value) && !Number.isSafeInteger(value))) {
    throw new RangeError('Unsafe JSON number')
  }
  return value
}

function uploadType(headers) {
  const type = headers.find(h => h.name.toLowerCase() === 'content-type')?.value?.split(';')[0].trim().toLowerCase()
  if (headers.some(h => h.name.toLowerCase() === 'content-encoding' && h.value !== 'identity')) return
  if (type === 'text/plain' || type === 'application/x-www-form-urlencoded' ||
      /^application\/(?:[\w.-]{1,64}\+)?json$/.test(type)) return type
}

export function requestPreview(upload, headers = []) {
  if (upload?.reason) return { requestBodyReason: upload.reason }
  if (!upload) return { requestBodyReason: requestMissing }
  const type = uploadType(headers)
  const form = type === 'application/x-www-form-urlencoded'
  if (!type || (upload.form && !form)) return { requestBodyReason: requestUnsupported }
  try {
    let text = ''
    if (upload.raw) {
      const decoder = new TextDecoder('utf-8', { fatal: true })
      for (const part of upload.raw) text += decoder.decode(part.bytes, { stream: true })
      text += decoder.decode()
      if (!text.trim()) return { requestBodyReason: requestMissing }
      if (/^\s*<|[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(text)) return { requestBodyReason: requestUnsupported }
    }
    let isPrivate = false
    function mask(name, value, context) {
      const normalized = name.normalize('NFKC')
      const key = normalized.replace(/[^a-z\u4e00-\u9fff]/gi, '')
      if (passwordField.test(key) || verificationField.test(normalized)) isPrivate = true
      if (sensitive.test(key) || privateField.test(key)) return hidden
      return previewValue(value, context)
    }
    let body
    if (form) {
      const fields = []
      for (const [name, value] of upload.form ?? new URLSearchParams(text)) {
        if (!/^[\p{L}_][\p{L}\d_.[\]-]{0,63}$/u.test(name) || /[\x00-\x1f\ufffd]/.test(value)) {
          return { requestBodyReason: requestMalformed }
        }
        fields.push(name + ' = ' + mask(name, value))
      }
      body = fields.join('\n')
    } else if (type.endsWith('json') || /^\s*[{[]/.test(text)) {
      const data = JSON.parse(text, mask)
      body = JSON.stringify(data, null, 2)
      if (body.length > requestLimit || encoder.encode(body).length > requestLimit) body = JSON.stringify(data)
    } else {
      if (login.test(text) || verificationField.test(text) || /(?:^|\W)(?:pass|pwd)\s*[:=]/i.test(text)) isPrivate = true
      body = redactText(text)
    }
    if (isPrivate) return { requestBodyReason: requestPrivate }
    if (!body) return { requestBodyReason: requestMissing }
    if (encoder.encode(body).length > requestLimit) return { requestBodyReason: requestOversize }
    return { requestBody: body, requestBodyType: type, ...(upload.size && { requestBodyBytes: upload.size }) }
  } catch {
    return { requestBodyReason: requestMalformed }
  }
}

export function sanitize(body, recall = false) {
  const limit = recall ? recallLimit : incidentLimit
  const oversize = recall ? recallTooLarge : tooLarge
  if (typeof body !== 'string' || !body.trim()) return { responseReason: '响应正文为空' }
  if (body.length > limit) return { responseReason: oversize }
  const bytes = encoder.encode(body).byteLength
  if (bytes > limit) return { responseReason: oversize }
  // A server can return XML even with a missing or incorrect Content-Type.
  // Plain-text key/value redaction cannot safely bound values in markup.
  if (/^\s*</.test(body) || /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(body)) return { responseReason: '仅预览文本和 JSON 响应' }
  let responseBody
  if (/^\s*[{[]/.test(body)) {
    try {
      const data = JSON.parse(body, (key, value, context) => {
        const normalized = key.normalize('NFKC')
        if (verificationField.test(normalized) || sensitive.test(normalized.replace(/[^a-z\u4e00-\u9fff]/gi, ''))) return hidden
        return previewValue(value, context)
      })
      responseBody = JSON.stringify(data, null, 2)
      if (responseBody.length > limit || encoder.encode(responseBody).byteLength > limit) responseBody = JSON.stringify(data)
    } catch {
      // Broken JSON can contain an incomplete credential value. Do not show it.
      return { responseReason: '响应内容无法安全解析' }
    }
  } else responseBody = redactText(body)
  if (encoder.encode(responseBody).byteLength > limit) return { responseReason: oversize }
  return recall ? { responseBody, responseBytes: bytes } : { responseBody }
}

async function callPage(tabId, documentId, options) {
  const [frame] = await chrome.scripting.executeScript({
    target: { tabId, documentIds: [documentId] }, world: 'MAIN', injectImmediately: true,
    func: (id, args) => window[Symbol.for('browser-x-ray.responses')]?.(id, args),
    args: [documentId, options]
  })
  return frame?.result
}

export async function configureResponses(tabId, documentId, enabled, recallEnabled = false) {
  await callPage(tabId, documentId, { enabled, recallEnabled, consoles: enabled ? [...rumConsoles] : [] })
}

// Ask only after requestPageContext has matched exactly one invocation. The page
// supplies no headers or metadata and cannot opt itself into capture.
export async function readPageUpload(details, startedAt, headers) {
  if (!details.documentId || !startedAt || !/^(PATCH|DELETE)$/i.test(details.method)) return
  try {
    if (login.test(decodeURIComponent(new URL(details.url).pathname))) return { requestBodyReason: requestPrivate }
    if (!uploadType(headers)) return { requestBodyReason: requestUnsupported }
    const upload = await callPage(details.tabId, details.documentId, {
      uploadOnly: true, requestId: details.requestId, url: details.url.split('#')[0], method: details.method, start: startedAt
    })
    if (upload?.tooLarge === true) return { requestBodyReason: requestOversize }
    if (typeof upload?.body !== 'string') return
    if (upload.body.length > requestLimit) return { requestBodyReason: requestOversize }
    const bytes = encoder.encode(upload.body)
    return requestPreview(prepareUpload({ raw: [{ bytes: bytes.buffer }] }, details.url), headers)
  } catch {
    // The document may have navigated or the extension may have been disabled.
  }
}

// A fetch reference cached before injection bypasses the page hook. If the
// browser sees more identical calls than the hook, none of the outstanding
// lookups can safely claim another call's page or RUM IDs.
const contextLookups = new Map()
export async function requestPageContext(details) {
  if (details.type !== 'xmlhttprequest' || details.frameId !== 0 || !details.documentId) return
  const url = details.url.split('#')[0]
  const key = [details.documentId, details.method.toUpperCase(), url].join(' ')
  const group = contextLookups.get(key) ?? { pending: 0 }
  contextLookups.set(key, group)
  group.pending++
  try {
    const source = await callPage(details.tabId, details.documentId, {
      contextOnly: true, requestId: details.requestId, url, method: details.method, start: details.timeStamp
    })
    if (!Number.isInteger(source?.candidates) || source.candidates < group.pending) group.incomplete = true
    if (group.incomplete) return
    // Only accept a relative route from the page hook. Never trust its origin.
    if (typeof source?.page === 'string' && source.page.startsWith('/') &&
        !/[?\x00-\x1f]/.test(source.page)) {
      const rum = rumContext(source.rum)
      const unique = rum && source.candidates === 1 && validDebugKey(source.debugKey)
      return { page: source.page.slice(0, 2048), ...(rum && { rum }), ...(unique && { debugKey: source.debugKey }) }
    }
  } catch {
    group.incomplete = true
  } finally {
    if (--group.pending === 0) contextLookups.delete(key)
  }
}

export async function readResponse(details, startedAt, recall = false) {
  if (!details.documentId || !startedAt) return { responseReason: unavailable }
  // Content-Disposition is not always exposed by the cross-origin page API.
  if (details.responseHeaders?.some(h => h.name.toLowerCase() === 'content-disposition' &&
      /^\s*attachment\b/i.test(h.value))) return { responseReason: '下载附件不预览' }
  try {
    const preview = await callPage(details.tabId, details.documentId, {
      requestId: details.requestId, url: details.url.split('#')[0], method: details.method, status: details.statusCode, start: startedAt
    })
    if (typeof preview?.body === 'string') return sanitize(preview.body, recall)
    if (preview?.reason === recallTooLarge && !recall) return { responseReason: tooLarge }
    if (['响应正文为空', tooLarge, recallTooLarge, '仅预览文本和 JSON 响应', '无法读取响应正文', '流式响应不预览', '下载附件不预览',
         '浏览器已解析 JSON，无法确认长数字的精度',
         '同一接口存在并发请求，无法唯一匹配响应'].includes(preview?.reason)) return { responseReason: preview.reason }
  } catch {
    // The frame may have navigated, or its access grant may have been revoked.
  }
  return { responseReason: unavailable }
}
