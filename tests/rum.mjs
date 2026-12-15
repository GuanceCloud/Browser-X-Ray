import assert from 'node:assert/strict'
import test from 'node:test'
import { consoleOrigin, diagnoseRum, guanceLink, validWorkspace } from '../rum.js'

const ids = { appId: 'my-app', sessionId: 'test:abc-123', viewId: 'detail' }
const at = 1796898901234
const consoleSite = 'https://cn3-console.guance.com'

test('Guance links without a workspace go to the bare console home page', () => {
  for (const workspace of ['', undefined, null, '  ', 'bad&id=other']) {
    assert.equal(guanceLink(consoleSite, workspace, ids, at), consoleSite + '/')
  }
  for (const value of ['wksp_', 'wksp_foo&token=123', 'https://site.test', 'myworkspace', 'wksp_123 456']) {
    assert.equal(validWorkspace(value), false)
  }
})

test('manual console addresses must be explicit HTTPS origins before URL normalization', () => {
  assert.equal(consoleOrigin('https://Example.test:443/'), 'https://example.test')
  assert.equal(consoleOrigin('https://example.test:8443'), 'https://example.test:8443')
  for (const site of ['https://abc:password@site.test', 'https://site.test/rum/viewer', 'https://site.test/?token=x',
    'https://site.test/#/any', 'http://site.test', 'data:text/plain,hi', 'javascript:void(0)', null,
    'https:site.test', 'https://@site.test', 'https://site.test/path/..', 'https://\\site.test']) {
    assert.equal(guanceLink(site, 'wksp_abc', ids, at), undefined, String(site))
  }
})

test('Guance session filter uses the event time and escapes search syntax, omitting unrelated fields', () => {
  const url = new URL(guanceLink(consoleSite, 'wksp_123', { ...ids, token: 'PRIVATE' }, at))
  assert.equal(url.origin, consoleSite)
  assert.equal(url.pathname, '/rum/viewer')
  const params = url.searchParams
  assert.equal(params.get('w'), 'wksp_123')
  assert.equal(params.get('workspaceUUID'), 'wksp_123')
  assert.equal(params.get('appIds'), ids.appId)
  assert.equal(params.get('viewer_source'), 'session')
  assert.equal(params.get('time'), [at - 14400000, at + 60000].join(','))
  assert.match(params.get('query'), /^b64-[A-Za-z0-9_-]+$/)
  assert.equal(Buffer.from(params.get('query').slice(4), 'base64url').toString(), 'session_id:test\\:abc-123')
  assert.doesNotMatch(url.href, /__docid|detail|PRIVATE|token/)
})

test('only one known public RUM intake can suggest a site, independent of the customer URL', async t => {
  const origin = 'https://customer.test'
  const entry = name => ({ name, responseStatus: 202 })
  let entries = []
  const page = {
    [Symbol.for('browser-x-ray.responses')]: { rumContext: () => ids },
    DATAFLUX_RUM: { getInternalContext: () => ids, getInitConfiguration: () => assert.fail('No SDK secrets') }
  }
  const browser = { scripting: { async executeScript({ func, args }) {
    const result = func(...args)
    assert.doesNotMatch(JSON.stringify(result), /PRIVATE|customer\.test|proxy\.test/)
    return [{ result }]
  } } }
  const properties = { window: page, location: { origin }, chrome: browser }
  for (const [key, value] of Object.entries(properties)) {
    globalThis[key] = value
    t.after(() => { delete globalThis[key] })
  }
  t.mock.method(performance, 'getEntriesByType', () => entries)
  const detect = async () => (await diagnoseRum(1, origin)).console
  const intake = entry('https://cn3-openway.guance.com/v1/write/rum?token=PRIVATE')
  for (const url of ['https://proxy.test/v1/write/rum', 'https://cn3-openway.guance.com.proxy.test/v1/write/rum',
    'https://cn3-openway.guance.com:444/v1/write/rum', 'https://customer.test/?p=/v1/write/rum',
    'http://cn3-openway.guance.com/v1/write/rum', 'blob:https://cn3-openway.guance.com/v1/write/rum',
    'https://cn3-openway.guance.com/v1/write/rum-fake']) {
    entries = [entry(url)]
    assert.equal(await detect(), undefined)
  }
  entries = [intake, intake]
  assert.equal(await detect(), consoleSite)
  entries.push(entry('https://rum-openway.guance.com/v1/write/rum'))
  assert.equal(await detect(), undefined)
  entries.shift()
  entries.shift()
  assert.equal(await detect(), 'https://console.guance.com')
  // Some live SDK deployments use a separate RUM intake for the region.
  for (const region of ['cn3', 'cn4', 'us1']) {
    entries = [entry('https://' + region + '-rum-openway.guance.com/v1/write/rum?token=PRIVATE')]
    assert.equal(await detect(), 'https://' + region + '-console.guance.com')
    entries = [entry('https://' + region + '-rum-openway.guance.com.proxy.test/v1/write/rum')]
    assert.equal(await detect(), undefined)
  }
})
