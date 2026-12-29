import assert from 'node:assert/strict'
import test from 'node:test'
import { analyze, checkBusiness } from '../analysis.js'
import { linksFor, report } from '../analysis-report.js'
import { pageVitals, summarizeVitals } from '../vitals.js'
import { consoleLink } from '../rum.js'


const origin = 'https://shop.test'
const site = 'https://cn3-console.guance.com'
const workspace = 'wksp_demo'
const target = () => ({ site, workspace })
const time = 1797500000123
const ids = { site, appId: 'shop', sessionId: 'session-abc', viewId: 'v1', actionId: 'click-1', resourceId: 'r1' }
const action = { action: 'click', label: 'PRIVATE_ACCOUNT', timestamp: time - 10 }
const request = {
  kind: 'request', method: 'POST', url: origin + '/orders/PRIVATE?token=PRIVATE', status: 200, origin,
  startedAt: time, timestamp: time + 800, durationMs: 800, recall: true, id: 'localId', rum: ids,
  trail: [action], traceId: 'a123', responseBody: '{"success":false,"code":410,"data":"PRIVATE"}'
}
const state = { origin, events: [], recallEvents: [request], recallEnabled: true, rule: 'success' }
const vitals = summarizeVitals({ shifts: [], events: [], tasks: [], paint: [] })

test('rules are type-aware, off by default and never inspect incident or unavailable bodies', () => {
  const unreadable = { ...request, get responseBody() { throw Error('must not read') } }
  assert.equal(checkBusiness(unreadable, ''), undefined)
  for (const patch of [{ recall: false }, { kind: 'error' }, { status: 403 }, { status: 201 },
    { responseReason: 'unavailable' }, { responseTruncated: true }, { networkError: 'net::ERR_ABORTED' }]) {
    assert.equal(checkBusiness(Object.defineProperty({ ...request, ...patch }, 'responseBody', {
      get() { throw Error('must not read') }
    }), 'success'), undefined)
  }
  assert.equal(checkBusiness(request, 'success'), 'success = false')
  assert.equal(checkBusiness(request, 'code0'), 'code = 410 ≠ 0')
  assert.equal(checkBusiness(request, 'code200'), 'code = 410 ≠ 200')
  assert.equal(checkBusiness({ ...request, responseBody: '{"success":true}' }, 'success'), null)
  for (const body of ['{"code":0}', '{"code":"0"}']) {
    assert.equal(checkBusiness({ ...request, responseBody: body }, 'code0'), null)
  }
  for (const body of ['{"data":{"success":false}}', '{"success":"false"}', '{"success":0}',
    '{"code":true}', '{"code":null}', '{"code":""}', '{"code":"001"}', '{"code":{},"success":null}',
    '{"code":"[已隐藏]"}', '{"code":10924245554545456666}', '{"__proto__":{"success":false}}',
    '', 'not JSON', '{"success":', '[{"success":false}]', '{"success":false,"x":"' + 'a'.repeat(65536) + '"}']) {
    for (const rule of ['success', 'code0', 'code200']) assert.equal(checkBusiness({ ...request, responseBody: body }, rule), undefined)
  }
  assert.equal(analyze({ ...state, recallEnabled: false, recallEvents: [unreadable] }, [], vitals).rows.length, 0)
})

test('merging requires an unambiguous ID in the same region, application, session and view', () => {
  const resource = { type: 'resource', date: time, ids, name: '/orders', fields: [['private', 'PRIVATE']] }
  const second = { ...request, id: 'two', rum: { ...ids, resourceId: 'r2' } }
  const original = { ...state, events: [{ ...request, recall: undefined, responseBody: undefined }],
    recallEvents: [request, second, { ...request, origin: 'https://other.test', id: 'other' }], steps: [action] }
  const before = structuredClone(original)
  const events = [resource, { type: 'action', date: time - 10, ids: { ...ids, resourceId: undefined } },
    { type: 'long_task', date: time + 1, ms: 195 }, { type: 'resource', date: time, reason: 'filtered' }]
  const result = analyze(original, events, vitals)
  assert.deepEqual(original, before)
  assert.equal(result.checked, 2)
  const requests = result.rows.filter(r => r.kind === 'request')
  assert.equal(requests.length, 2)
  assert.equal(requests.filter(r => r.source === 'both').length, 1)
  assert.ok(requests.every(r => r.links.includes('action') && r.status === 200 && r.business && !r.near))
  assert.ok(requests.every(r => !r.responseBody && !r.requestBody && !r.fields && !r.name.includes('?')))
  assert.equal(result.rows.filter(r => r.step).length, 1)
  assert.equal(result.rows.find(r => r.kind === 'long_task').near.at, action.timestamp)
  for (const patch of [{ site: 'https://cn4-console.guance.com' }, { sessionId: 'x' }, { appId: 'other' },
    { viewId: 'different' }, { resourceId: 'r9' }, { resourceId: undefined }]) {
    const rows = analyze(state, [{ ...resource, ids: { ...ids, ...patch } }], vitals).rows
    assert.equal(rows.filter(row => row.kind === 'request').length, 2)
    assert.ok(!rows.some(r => r.source === 'both'))
  }
  const duplicate = analyze({ ...state, recallEvents: [request, { ...request, id: 'three' }] }, [resource], vitals)
  assert.equal(duplicate.rows.filter(r => r.kind === 'request').length, 3)
  assert.ok(!duplicate.rows.some(r => r.source === 'both'))
})

test('shared traces and temporal proximity are distinct, with no causal guesses for later actions', () => {
  const error = { origin, kind: 'error', timestamp: time + 120, traceId: 'a123', id: 'error' }
  const { rows } = analyze({ ...state, events: [error], recallEvents: [{ ...request, rum: undefined }] }, [], vitals)
  assert.deepEqual(rows[0].links, ['trace'])
  assert.deepEqual(rows[1].links, ['trace'])
  assert.equal(rows[0].near, undefined)
  const data = analyze({ ...state, steps: [{ ...action, timestamp: time + 20 }], events: [
    { ...error, timestamp: time + 2040, traceId: undefined }] }, [], vitals)
  assert.equal(data.rows[0].near, undefined)
  assert.equal(data.rows.find(r => r.kind === 'request').near.at, time - 10)
})

test('a shared action and a shared trace are independent filters', () => {
  const second = { ...request, id: 'two', rum: { ...ids, resourceId: 'r2' }, traceId: 'b456' }
  const third = { ...request, id: 'three', rum: { ...ids, resourceId: 'r3', actionId: 'click-2' } }
  const { rows } = analyze({ ...state, recallEvents: [request, second, third] }, [], vitals)
  const byId = id => rows.find(row => row.ids?.resourceId === id)
  assert.deepEqual(byId('r1').links, ['action', 'trace'])
  assert.deepEqual(byId('r2').links, ['action'])
  assert.deepEqual(byId('r3').links, ['trace'])
  assert.equal(byId('r1').traceKey, byId('r3').traceKey)
  assert.notEqual(byId('r1').actionKey, byId('r3').actionKey)
})

test('unknown status, network failure, HTTP failure and cancellation stay distinct in reports', () => {
  const pick = (_, en) => en
  const opaque = { type: 'resource', date: time, status: 0, ids }
  const onlyRum = analyze({ ...state, recallEnabled: false }, [opaque], vitals)
  assert.equal(onlyRum.rows[0].issue, false)
  assert.match(report({ ...onlyRum, time, pick }), /Status hidden/)
  for (const [status, networkError, issue, label] of [
    [200, undefined, false, 'HTTP 200'], [503, undefined, true, 'HTTP 503'],
    [0, 'net::ERR_FAILED', true, 'Network error'], [null, 'net::ERR_ABORTED', false, 'Canceled']
  ]) {
    const result = analyze({ ...state, rule: '', recallEvents: [{ ...request, status, networkError }] }, [opaque], vitals)
    const row = result.rows.find(row => row.kind === 'request')
    assert.equal(row.source, 'both')
    assert.equal(row.issue, issue)
    const text = report({ ...result, time, pick })
    assert.ok(text.includes(label))
    assert.doesNotMatch(text, /Status hidden/)
  }
})

test('the first eligible layout shift defines the CLS window even within the first second', () => {
  for (const offset of [0, 900, 1000]) {
    const shifts = Array.from({ length: 6 }, (_, i) => [offset + 900 * i, 0.02])
    assert.equal(summarizeVitals({ shifts: [[0, 0], ...shifts] }).cls.toFixed(3), '0.120')
  }
})

test('paused long tasks are excluded before counting, slicing, SDK merging and exporting', () => {
  const taskWindows = [time, time + 100, time + 200, time + 300, time + 1000]
  const tasks = [[-1, 50], [0, 52], [100, 90], [200, 56], ...Array(105).fill([300, 95]), [1000, 59]]
  const data = summarizeVitals({ originTime: time, tasks }, undefined, taskWindows)
  assert.equal(data.taskCount, 3)
  assert.deepEqual(data.tasks.map(t => t.ms), [52, 56, 59])
  const debug = [100, 200, 350].map(offset => ({ type: 'long_task', date: time + offset, ms: offset === 200 ? 56 : 88 }))
  const result = analyze({ ...state, taskWindows }, debug, data)
  assert.equal(result.rows.filter(row => row.kind === 'long_task').length, 3)
  assert.doesNotMatch(report({ ...result, time, pick: (_, en) => en }), /(?:88|90|95) ms/)
})

test('document estimates use foreground paint, worst CLS window and the interaction percentile', async () => {
  const raw = { originTime: time, activation: 120, hiddenAt: 600, paint: [24, 420, 810],
    events: [[0, 600], [40, 104], [40, 120], [41, 176]], count: 50, first: [[40, 140]],
    shifts: [[1, 0.04], [75, 0.08], [1075, 0.02], [1100, 0], [1200, 0.09]],
    tasks: [[12.5, 125.3]] }
  const data = summarizeVitals(raw)
  assert.equal(data.lcp, 300)
  assert.equal(data.cls, 0.12)
  assert.equal(data.inp, 140)
  assert.equal(summarizeVitals({ ...raw, count: 49 }).inp, 176)
  assert.equal(summarizeVitals({ ...raw, count: 100 }).inp, undefined)
  assert.equal(summarizeVitals({ ...raw, hiddenAt: 0 }).lcp, undefined)
  assert.equal(summarizeVitals({ ...raw, shifts: [0, 800, 1600, 2400, 3200, 4000, 4800, 5000].map(at => [at, 1]) }).cls, 7)
  assert.deepEqual(data.tasks[0], { at: time + 12, ms: 125, kind: 'long_task', source: 'browser' })
  assert.equal(summarizeVitals({}).cls, undefined)
  assert.equal(vitals.cls, 0)
  assert.equal(vitals.inp, undefined)
  assert.equal(vitals.taskCount, 0)
  assert.equal(summarizeVitals({ tasks: Array(150).fill([0, 60]), originTime: time }).tasks.length, 100)
  assert.equal((await pageVitals({ paused: true })).unavailable, 'paused')
  assert.equal((await pageVitals({ origin })).unavailable, 'unavailable')
})

test('one overlapping task is labeled as a timing match without attaching an ID to browser data', () => {
  const data = summarizeVitals({ tasks: [[10, 85], [120, 92]], originTime: time })
  const debug = [{ type: 'long_task', date: time + 11, ms: 85, ids: { ...ids, longTaskId: 't1' } }]
  const tasks = analyze(state, debug, data).rows.filter(r => r.kind === 'long_task')
  assert.equal(tasks.length, 2)
  assert.equal(tasks[1].overlap, true)
  assert.equal(tasks[1].ids.longTaskId, 't1')
  assert.equal(tasks[0].source, 'browser')
  assert.ok(!data.tasks.some(r => r.ids || r.overlap))
})

test('links only include a configured workspace, supported identifiers and bounded query windows', () => {
  const logs = new URL(consoleLink(site, workspace, ids, time, 'logs', 'trace-123'))
  assert.equal(logs.pathname, '/logIndi/log/all')
  assert.equal(logs.searchParams.get('classic'), 'logging')
  assert.equal(logs.searchParams.get('w'), workspace)
  assert.equal(logs.searchParams.get('time'), [time - 300000, time + 300000].join(','))
  assert.equal(Buffer.from(logs.searchParams.get('query').slice(4), 'base64url').toString(), 'trace_id:trace-123')
  const error = { ...ids, errorId: 'event-id' }
  const center = new URL(consoleLink(site, workspace, error, time, 'error_center'))
  assert.equal(center.pathname, '/error/list')
  assert.equal(center.searchParams.get('source'), 'rum')
  assert.ok(!center.href.includes('event-id') && !center.searchParams.has('uuid'))
  assert.equal(new URL(consoleLink(site, workspace, ids, time, 'sourcemap')).pathname, '/rum/sourcemap/shop')
  assert.equal(consoleLink(site, workspace, ids, time, 'logs', 'x&bad=true'), undefined)
  for (const type of ['logs', 'sourcemap', 'error_center']) {
    assert.equal(consoleLink(site, '', ids, time, type, 'x'), site + '/')
  }
  assert.deepEqual(linksFor({ ids, at: time, kind: 'error' }, () => ({ site })), [])
})

test('default Markdown uses only fixed text, numbers and aliases. Optional links never carry the page or payload', () => {
  const error = { origin, kind: 'error', id: 'js', timestamp: time, message: 'TypeError: PRIVATE [x](https://evil.test)',
    stack: 'TypeError: PRIVATE\n at PRIVATE (https://evil.test/PRIVATE.js:51:2)', rum: { ...ids, errorId: 'error-1' } }
  const result = analyze({ ...state, events: [error] }, [], vitals)
  for (const pick of [(zh, en) => en, zh => zh]) {
    const plain = report({ ...result, pick, time })
    assert.doesNotMatch(plain, /PRIVATE|session-abc|orders|a123|https?:|wksp_|shop|click-1|error-1|evil/)
    assert.match(plain, /TypeError · 51:2/)
    assert.match(plain, /HTTP 200 · .+success = false/)
    const linked = report({ ...result, time, pick, target })
    assert.match(linked, /\/logIndi\/log\/all/)
    assert.match(linked, /\/error\/list/)
    assert.match(linked, /\/rum\/sourcemap\/shop/)
    assert.match(linked, /wksp_demo/)
    assert.doesNotMatch(linked, /PRIVATE|evil|token|orders/)
    assert.equal(report({ ...result, time, pick, target: () => ({ site }) }), plain)
  }
})
