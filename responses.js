// Treat all MAIN-world values as untrusted. Only return plain, bounded text
// to the event store. Never persist the URL used to disambiguate requests.
const limit = 8192
const encoder = new TextEncoder()
const tooLarge = '响应正文超过 8 KiB'
const unavailable = '未获取到页面可读的响应正文'
const hidden = '[已隐藏]'
const sensitive = /password|passwd|passphrase|^pass$|pwd|token|secret|cookie|authorization|apikey|accesskey|privatekey|session|credential|authcode|csrf|密码|口令|密钥|令牌/i

export function redactText(text) {
  const plain = text
    .replace(/\b(?:set-cookie|cookie|authorization|proxy-authorization)\s*[:=][^\r\n]*/gi, value => value.split(/[:=]/, 1)[0] + ': ' + hidden)
    .replace(/\b(Bearer|Basic)\s+[a-z\d._~+\/=:-]+/gi, '$1 ' + hidden)
    .replace(/(https?:\/\/)[^\s/?#@]*@/gi, '$1' + hidden + '@')
    .replace(/((?:https?:\/\/|\/)[^\s<>"'?#]*)\?[^\s<>"']*/gi, '$1')
    .replace(/((?:password|passwd|passphrase|pwd|密码|口令)["']?[ \t]*[:=][ \t]*)[^\r\n]*/gi, '$1' + hidden)
  // A prefix such as "Error: " must not consume a following token=... as
  // its value. Only advance over a value when its own key is sensitive.
  const fields = /["']?[\w.\-\u4e00-\u9fff]{1,80}["']?[ \t]*[:=][ \t]*/g
  const value = /"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|[^,;\s&}]+/y
  let result = ''
  let offset = 0
  let field
  while ((field = fields.exec(plain))) {
    if (!sensitive.test(field[0].replace(/[^a-z\u4e00-\u9fff]/gi, ''))) continue
    value.lastIndex = fields.lastIndex
    if (!value.test(plain)) continue
    result += plain.slice(offset, fields.lastIndex) + hidden
    offset = fields.lastIndex = value.lastIndex
  }
  return result + plain.slice(offset)
}

export function sanitize(body) {
  if (typeof body !== 'string' || !body.trim()) return { responseReason: '响应正文为空' }
  if (body.length > limit || encoder.encode(body).byteLength > limit) return { responseReason: tooLarge }
  // A server can return XML even with a missing or incorrect Content-Type.
  // Plain-text key/value redaction cannot safely bound values in markup.
  if (/^\s*</.test(body) || /[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(body)) return { responseReason: '仅预览文本和 JSON 响应' }
  let responseBody
  if (/^\s*[{[]/.test(body)) {
    try {
      const data = JSON.parse(body, (key, value) => {
        if (sensitive.test(key.replace(/[^a-z\u4e00-\u9fff]/gi, ''))) return hidden
        return typeof value === 'string' ? redactText(value) : value
      })
      responseBody = JSON.stringify(data, null, 2)
      if (responseBody.length > limit || encoder.encode(responseBody).byteLength > limit) responseBody = JSON.stringify(data)
    } catch {
      // Broken JSON can contain an incomplete credential value. Do not show it.
      return { responseReason: '响应内容无法安全解析' }
    }
  } else responseBody = redactText(body)
  if (encoder.encode(responseBody).byteLength > limit) return { responseReason: tooLarge }
  return { responseBody }
}

async function callPage(tabId, documentId, options) {
  const [frame] = await chrome.scripting.executeScript({
    target: { tabId, documentIds: [documentId] }, world: 'MAIN', injectImmediately: true,
    func: (id, args) => window[Symbol.for('browser-x-ray.responses')]?.(id, args),
    args: [documentId, options]
  })
  return frame?.result
}

export async function configureResponses(tabId, documentId, enabled) {
  await callPage(tabId, documentId, { enabled })
}

export async function requestPage(details) {
  if (details.type !== 'xmlhttprequest' || details.frameId !== 0 || !details.documentId) return
  try {
    const source = await callPage(details.tabId, details.documentId, {
      contextOnly: true, requestId: details.requestId, url: details.url.split('#')[0], method: details.method, start: details.timeStamp
    })
    // Only accept a relative route from the page hook. Never trust its origin.
    if (typeof source?.page === 'string' && source.page.startsWith('/') &&
        !/[?\x00-\x1f]/.test(source.page)) return source.page.slice(0, 2048)
  } catch {
    // The frame can disappear before the hook answers.
  }
}

export async function readResponse(details, startedAt) {
  if (!details.documentId || !startedAt) return { responseReason: unavailable }
  try {
    const preview = await callPage(details.tabId, details.documentId, {
      requestId: details.requestId, url: details.url.split('#')[0], method: details.method, status: details.statusCode, start: startedAt
    })
    if (typeof preview?.body === 'string') return sanitize(preview.body)
    if (['响应正文为空', tooLarge, '仅预览文本和 JSON 响应', '无法读取响应正文',
         '同一接口存在并发请求，无法唯一匹配响应'].includes(preview?.reason)) return { responseReason: preview.reason }
  } catch {
    // The frame may have navigated, or its access grant may have been revoked.
  }
  return { responseReason: unavailable }
}
