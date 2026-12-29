import assert from 'node:assert/strict'
import test from 'node:test'
import { consoleOrigin, diagnoseRum, consoleLink, rumIds, validWorkspace } from '../rum.js'

const ids = { appId: 'my-app', sessionId: 'test:abc-123', viewId: 'detail' }
const at = 1796898901234
const consoleSite = 'https://cn3-console.guance.com'

test('captured RUM context retains only an exact public console, never an intake or a private URL', () => {
  const context = { ...ids, actionId: 'save' }
  assert.deepEqual(rumIds({ ...context, site: consoleSite, token: 'PRIVATE', workspace: 'wksp_abc' }),
    { ...context, site: consoleSite })
  for (const site of ['https://proxy.test', 'https://cn3-openway.guance.com', consoleSite + ':444',
    consoleSite + '/v1/write/rum?token=PRIVATE', consoleSite + '.proxy.test', 'https://user@cn3-console.guance.com']) {
    assert.deepEqual(rumIds({ ...context, site }), context)
  }
})

test('Console links without a workspace go to the bare console home page', () => {
  for (const workspace of ['', undefined, null, '  ', 'bad&id=other']) {
    for (const type of ['session', 'resource', 'error', 'action', 'view', 'long_task', 'replay']) {
      assert.equal(consoleLink(consoleSite, workspace, ids, at, type), consoleSite + '/')
    }
  }
  for (const value of ['wksp_', 'wksp_foo&token=123', 'https://site.test', 'myworkspace', 'wksp_123 456']) {
    assert.equal(validWorkspace(value), false)
  }
})

test('Console viewer targets use the captured context and never manufacture a resource or error ID', () => {
  const captured = { ...ids, viewId: 'v:123', actionId: 'a:456', url: 'https://PRIVATE', token: 'SECRET' }
  for (const type of ['resource', 'error', 'action', 'view', 'long_task']) {
    const url = new URL(consoleLink(consoleSite, 'wksp_123', captured, at, type))
    assert.equal(url.pathname, '/rum/viewer')
    const params = url.searchParams
    assert.equal(params.get('viewer_source'), type)
    assert.equal(params.get('source'), type)
    assert.equal(params.get('appIds'), ids.appId)
    assert.equal(params.get('time'), [at - (type === 'view' ? 14400000 : 60000), at + 60000].join(','))
    assert.equal(Buffer.from(params.get('query').slice(4), 'base64url').toString(),
      type === 'action' ? 'action_id:a\\:456' : 'view_id:v\\:123')
    assert.doesNotMatch(url.href, /__docid|PRIVATE|SECRET|token|url/)
  }
  assert.equal(consoleLink(consoleSite, 'wksp_123', ids, at, 'action'), undefined)
  assert.equal(consoleLink(consoleSite, 'wksp_123', ids, at, 'arbitrary'), undefined)
})

test('Console replay seeks ten seconds before the event and only includes replay scope', () => {
  const replay = timestamp => new URL(consoleLink(consoleSite, 'wksp_123', { ...ids, actionId: 'private-action' }, timestamp, 'replay'))
  assert.equal(replay(at).pathname, '/rum/sessionReplay')
  assert.deepEqual(Object.fromEntries(replay(at).searchParams), {
    w: 'wksp_123', workspaceUUID: 'wksp_123', app_id: ids.appId, view_id: ids.viewId,
    session_id: ids.sessionId, ts: String(at - 10000)
  })
  assert.equal(replay(5000).searchParams.get('ts'), '0')
  assert.equal(replay(NaN).href, consoleSite + '/')
})

test('manual console addresses must be explicit HTTPS origins before URL normalization', () => {
  assert.equal(consoleOrigin('https://Example.test:443/'), 'https://example.test')
  assert.equal(consoleOrigin('https://example.test:8443'), 'https://example.test:8443')
  for (const site of ['https://abc:password@site.test', 'https://site.test/rum/viewer', 'https://site.test/?token=x',
    'https://site.test/#/any', 'http://site.test', 'data:text/plain,hi', 'javascript:void(0)', null,
    'https:site.test', 'https://@site.test', 'https://site.test/path/..', 'https://\\site.test']) {
    assert.equal(consoleLink(site, 'wksp_abc', ids, at), undefined, String(site))
  }
})

test('Console session filter uses the event time and escapes search syntax, omitting unrelated fields', () => {
  const url = new URL(consoleLink(consoleSite, 'wksp_123', { ...ids, token: 'PRIVATE' }, at))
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
  page[Symbol.for('browser-x-ray.responses')].rumContext = () => ({ ...ids, site: consoleSite })
  const mixed = await diagnoseRum(1, origin)
  assert.equal(mixed.multipleIntakes, true)
  assert.deepEqual(mixed.ids, ids)
  assert.equal(mixed.console, undefined)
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
  page[Symbol.for('browser-x-ray.responses')].rumContext = () => ({ appId: 'orders', sessionId: 'bad value' })
  const partial = await diagnoseRum(1, origin)
  assert.equal(partial.status, 'detected')
  assert.deepEqual(partial.missing, ['sessionId', 'viewId'])
  assert.equal(partial.ids, undefined)
  assert.doesNotMatch(JSON.stringify(partial), /bad value|orders/)
})
