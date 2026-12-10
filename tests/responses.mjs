import assert from 'node:assert/strict'
import test from 'node:test'
import { prepareUpload, readPageUpload, readResponse, requestPreview, sanitize, sanitizedQuery } from '../responses.js'

test('recall counts UTF-8 bytes independently of the 8 KiB incident preview', () => {
  const text = '中'.repeat(21845) + 'a'
  assert.deepEqual(sanitize(text, true), { responseBody: text, responseBytes: 65536 })
  assert.deepEqual(sanitize(text + 'b', true), { responseReason: '响应正文超过 64 KiB' })
  assert.deepEqual(sanitize(text), { responseReason: '响应正文超过 8 KiB' })
  const incident = 'z'.repeat(8192)
  assert.deepEqual(sanitize(incident), { responseBody: incident })
})

test('recall reports size before masking and refuses malformed JSON, markup and binary content', () => {
  const text = JSON.stringify({
    data: '订单', credentials: { password: 'PRIVATE' }, access_token: 'PRIVATE',
    nested: [{ apiKey: 'PRIVATE', jwt: 'PRIVATE' }], message: 'Bearer PRIVATE'
  })
  const { responseBody, responseBytes } = sanitize(text, true)
  assert.equal(responseBytes, Buffer.byteLength(text))
  assert.equal(JSON.parse(responseBody).data, '订单')
  assert.doesNotMatch(responseBody, /PRIVATE/)
  for (const body of ['{"token":"PRIVATE', '  <token>PRIVATE</token>', 'PRIVATE\0']) {
    assert.ok(sanitize(body, true).responseReason)
    assert.equal(sanitize(body, true).responseBody, undefined)
  }
})

test('a browser-only attachment header blocks cross-origin previews before the page is asked', async () => {
  const details = {
    documentId: 'doc', responseHeaders: [{ name: 'Content-Disposition', value: 'Attachment; filename=data.json' }]
  }
  assert.deepEqual(await readResponse(details, 1, true), { responseReason: '下载附件不预览' })
})

test('query opt-in retains duplicate filters but omits credentials and embedded payloads', () => {
  const url = new URL('https://site.test/orders?page=1&sort=desc&sort=asc&filter=%E8%AE%A2%E5%8D%95')
  for (const key of ['auth', 'Token', 'api_key', 'cookie', 'Password', 'sid', 'code', 'user[access-token]', '密码']) {
    url.searchParams.append(key, 'PRIVATE')
  }
  for (const value of ['https://site.test/?token=PRIVATE', 'x&sig=PRIVATE', 'token%3DPRIVATE', '{"k":"PRIVATE"}', 'x\nPRIVATE']) {
    url.searchParams.append('next', value)
  }
  assert.equal(sanitizedQuery(url), 'page = 1\nsort = desc\nsort = asc\nfilter = 订单')
})

test('query parsing and output stay bounded', () => {
  const url = new URL('https://site.test/?token=SECRET')
  assert.equal(sanitizedQuery(url), undefined)
  for (let i = 0; i < 40; i++) url.searchParams.append('id', String(i))
  assert.equal(sanitizedQuery(url).split('\n').length, 32)
  url.search = ('&keyName=' + 'x '.repeat(250)).repeat(6)
  assert.ok(sanitizedQuery(url).length <= 2048)
  url.search = '?page=1&payload=' + 'x'.repeat(8192)
  assert.equal(sanitizedQuery(url), undefined)
})

const api = 'https://site.test/api/'
const encode = text => new TextEncoder().encode(text).buffer
function preview(body, type, path = 'orders') {
  const upload = typeof body === 'string' ? { raw: [{ bytes: encode(body) }] } : body
  return requestPreview(prepareUpload(upload, api + path), [{ name: 'Content-Type', value: type }])
}

test('JSON previews preserve long identifiers and still mask numeric credentials', () => {
  const body = '{"id":1796810696443123456,"values":[9007199254740993],"token":9876543210123456789}'
  for (const text of [preview(body, 'application/json').requestBody, sanitize(body, true).responseBody]) {
    assert.match(text, /"id": 1796810696443123456/)
    assert.match(text, /9007199254740993/)
    assert.doesNotMatch(text, /9876543210/)
  }
})

test('uploads join split UTF-8 sequences and redact JSON credentials before display', () => {
  const text = '{"status":"已支付","nested":{"api_key":"PRIVATE"},"token":"PRIVATE"}'
  const bytes = encode(text)
  const raw = [{ bytes: bytes.slice(0, 12) }, { bytes: bytes.slice(12) }]
  const item = preview({ raw }, 'application/problem+json; charset=utf-8')
  assert.equal(item.requestBodyType, 'application/problem+json')
  assert.equal(item.requestBodyBytes, bytes.byteLength)
  assert.equal(JSON.parse(item.requestBody).status, '已支付')
  assert.doesNotMatch(item.requestBody, /PRIVATE/)
  assert.match(preview('Bearer PRIVATE', 'text/plain').requestBody, /^Bearer \[已隐藏\]$/)
})

test('parsed forms retain duplicate fields without retaining sensitive values or guessing wire size', () => {
  const formData = { page: ['1', '3'], order: ['订单'], token: ['PRIVATE'] }
  const type = 'application/x-www-form-urlencoded'
  const item = preview({ formData }, type)
  assert.equal(item.requestBody, 'page = 1\npage = 3\norder = 订单\ntoken = [已隐藏]')
  assert.equal(item.requestBodyBytes, undefined)
  assert.equal(preview('page=1&page=3&order=%E8%AE%A2%E5%8D%95&token=PRIVATE', type).requestBody, item.requestBody)
  assert.equal(preview({ formData }, 'multipart/form-data').requestBody, undefined)
})

test('verification codes stay out of queries, uploads and response previews', () => {
  const url = new URL(api + 'verify?shipping=express&status=ok')
  for (const name of ['pin', 'OTP', 'pin_code', 'smsCode', 'verification_code', 'verify-code', '验证码', 'user[pin]']) {
    url.searchParams.append(name, '123456')
    const json = JSON.stringify({ user: 'alice', authInfo: { [name]: '123456' }, code: 200, shipping: 'express' })
    assert.match(preview(json, 'application/json').requestBodyReason, /敏感/)
    assert.match(preview({ formData: { [name]: ['123456'] } }, 'application/x-www-form-urlencoded').requestBodyReason, /敏感/)
    assert.match(preview(name + '=123456', 'text/plain').requestBodyReason, /敏感/)
    const response = JSON.parse(sanitize(json, true).responseBody)
    assert.equal(response.authInfo[name], '[已隐藏]')
    assert.equal(response.code, 200)
    assert.equal(response.shipping, 'express')
    assert.doesNotMatch(sanitize('Error: ' + name + '=123456', true).responseBody, /123456/)
  }
  assert.equal(sanitizedQuery(url), 'shipping = express\nstatus = ok')
  assert.equal(sanitize('验证码：123456').responseBody, '验证码：[已隐藏]')
  assert.equal(preview('shipping=express&status=paid', 'text/plain').requestBody, 'shipping=express&status=paid')
})

test('authentication, password, file, binary and malformed uploads yield a reason only', () => {
  for (const input of [
    ['PRIVATE', 'text/plain', 'auth/login'],
    ['PRIVATE', 'text/plain', '%73ign-in'],
    ['{"user":"PRIVATE","account":{"new_password":"PRIVATE"}}', 'application/json'],
    [{ formData: { account: ['PRIVATE'], pwd: ['PRIVATE'] } }, 'application/x-www-form-urlencoded'],
    ['{"token":"PRIVATE"', 'application/json'],
    ['PRIVATE', 'application/pdf'],
    ['PRIVATE'],
    ['PRIVATE\0', 'text/plain'],
    [{ raw: [{ bytes: encode('PRIVATE') }, { file: 'PRIVATE' }] }, 'text/plain'],
    [{ raw: [{ bytes: new Uint8Array([0xff]).buffer }] }, 'text/plain'],
    [{ error: 'PRIVATE' }, 'text/plain']
  ]) {
    const item = preview(...input)
    assert.deepEqual(Object.keys(item), ['requestBodyReason'])
    assert.doesNotMatch(item.requestBodyReason, /PRIVATE/)
  }
})

test('the request limit is 16 KiB before and after redaction', () => {
  const exact = '中'.repeat(5461) + 'a'
  assert.equal(preview(exact, 'text/plain').requestBodyBytes, 16384)
  assert.match(preview(exact + 'b', 'text/plain').requestBodyReason, /16 KiB/)
  assert.match(preview({ formData: { id: [exact] } }, 'application/x-www-form-urlencoded').requestBodyReason, /16 KiB/)
  assert.match(preview('{"token":"x","data":"' + 'z'.repeat(16358) + '"}', 'application/json').requestBodyReason, /16 KiB/)
})

test('PATCH/DELETE fallback uses only browser metadata and revalidates page strings', async t => {
  const details = { documentId: 'doc', tabId: 1, requestId: '123', method: 'PATCH', url: api + 'orders' }
  const headers = [{ name: 'Content-Type', value: 'application/merge-patch+json' }]
  const calls = []
  let result = { body: '{"order":2,"token":"PRIVATE"}', type: 'text/plain', requestBody: 'PRIVATE' }
  globalThis.chrome = { scripting: { async executeScript(options) {
    calls.push(options)
    return [{ result }]
  } } }
  t.after(() => { delete globalThis.chrome })
  for (const method of ['POST', 'GET']) assert.equal(await readPageUpload({ ...details, method }, 1, headers), undefined)
  assert.ok((await readPageUpload({ ...details, url: api + 'login' }, 1, headers)).requestBodyReason)
  assert.ok((await readPageUpload(details, 1, [])).requestBodyReason)
  assert.equal(calls.length, 0)
  const item = await readPageUpload(details, 1, headers)
  assert.equal(calls[0].args[1].requestId, details.requestId)
  assert.equal(calls[0].args[1].uploadOnly, true)
  assert.equal(item.requestBodyType, headers[0].value)
  assert.equal(JSON.parse(item.requestBody).order, 2)
  assert.doesNotMatch(JSON.stringify(item), /PRIVATE/)
  result = { body: '中'.repeat(5462) }
  assert.match((await readPageUpload({ ...details, method: 'DELETE' }, 1, headers)).requestBodyReason, /16 KiB/)
  result = { body: { text: 'PRIVATE' } }
  assert.equal(await readPageUpload(details, 1, headers), undefined)
})
