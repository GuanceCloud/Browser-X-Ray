import assert from 'node:assert/strict'
import test from 'node:test'
import { attachRumId, consoleLink, rumContext, rumIds, validDebugKey } from '../rum.js'
import { debugEvent } from '../rum-debug.js'
const site = 'https://cn3-console.guance.com'
const ids = { appId: 'orders', sessionId: 'session', viewId: 'list', site }
const at = 1796898901234
const owner = crypto.randomUUID()
const key = owner + '.3'
const decode = url => Buffer.from(url.searchParams.get('query').slice(4), 'base64url').toString()
const raw = { ...ids, key, type: 'resource', id: 'req-22', date: at, status: 500, traceId: '3210',
  duration: 60031000000, method: 'POST', name: '/api/save?apiKey=PRIVATE', sampleRate: 100, env: 'prod',
  fields: [['order', 'example'], ['token', 'PRIVATE'], ['user_id', 'PRIVATE'], ['data', { password: 'PRIVATE' }]],
  context: { extra: 'PRIVATE' }, __docid: 'not-a-doc' }

test('SDK projection is bounded, redacted and authorizes only the current debug session key', () => {
  const row = debugEvent(raw, owner)
  assert.deepEqual(row.ids, { ...ids, resourceId: raw.id, traceId: raw.traceId })
  assert.equal(row.key, key)
  assert.equal(row.ms, 60031)
  assert.equal(row.sampleRate, 100)
  assert.equal(row.name, '/api/save')
  assert.deepEqual(row.fields, [['order', undefined], ['data', undefined]])
  assert.doesNotMatch(JSON.stringify(row), /PRIVATE|example|__docid/)
  const preview = debugEvent(raw, crypto.randomUUID(), true)
  assert.equal(preview.key, undefined)
  assert.deepEqual(preview.fields, [['order', 'example'], ['data', undefined]])
  assert.doesNotMatch(JSON.stringify(preview), /PRIVATE|__docid/)
  assert.deepEqual(rumContext(row.ids), ids)
  assert.deepEqual(rumIds({ ...ids, resourceId: 'id OR other', traceId: 'missing-resource' }), ids)
  assert.equal(validDebugKey('injected'), false)
  assert.equal(debugEvent({ ...raw, date: Infinity }), undefined)
  assert.equal(debugEvent({ ...raw, type: 'telemetry' }), undefined)
  assert.equal(debugEvent({ ...raw, type: 'constructor' }), undefined)
  assert.equal(debugEvent({ ...raw, fields: Array(100).fill(['demo', 'ok']) }).fields.length, 12)
})

test('discard reasons have no identifiers, context or source binding', () => {
  for (const reason of ['beforeSend', 'rateLimit', 'session']) {
    assert.deepEqual(debugEvent({ ...raw, reason }, owner, true), { type: raw.type, date: raw.date, reason })
  }
  assert.equal(debugEvent({ ...raw, reason: 'invalid' }, owner), undefined)
})

test('exact event IDs are scoped to the correct viewer and cannot replace the fallback for another kind', () => {
  const ctx = { ...ids, actionId: 'click', resourceId: 'rid', errorId: 'eid', longTaskId: 'task' }
  for (const [type, field] of [['resource', 'resource_id:rid'], ['error', 'error_id:eid'],
    ['long_task', 'long_task_id:task'], ['action', 'action_id:click'], ['view', 'view_id:list']]) {
    const url = new URL(consoleLink(site, 'wksp_123', ctx, at, type))
    assert.equal(decode(url), field)
    assert.equal(url.searchParams.get('source'), type)
    assert.equal(url.searchParams.get('appIds'), 'orders')
    assert.equal(url.searchParams.has('__docid'), false)
    assert.equal(consoleLink(site, '', ctx, at, type), site + '/')
  }
  assert.equal(decode(new URL(consoleLink(site, 'wksp_123', { ...ids, errorId: 'err' }, at, 'resource'))), 'view_id:list')
})

test('APM uses a scoped trace search and prefers the SDK trace over conflicting headers', () => {
  const ctx = { ...ids, resourceId: 'req', traceId: 'abc:123' }
  const url = new URL(consoleLink(site, 'wksp_123', ctx, at, 'trace', 'header'))
  assert.equal(url.origin, site)
  assert.equal(url.pathname, '/tracing/link/all')
  assert.equal(url.searchParams.get('w'), 'wksp_123')
  assert.equal(url.searchParams.get('time'), [at - 300000, at + 300000].join(','))
  assert.equal(decode(url), 'trace_id:abc\\:123')
  assert.equal(consoleLink(site, '', ctx, at, 'trace'), site + '/')
  for (const value of [undefined, '', '000', 'term OR *', 'foo#bar']) {
    assert.equal(consoleLink(site, 'wksp_123', ids, at, 'trace', value), undefined)
  }
})

test('an ID is applied once to the same application, session, view, region and kind only', () => {
  const record = { debugKey: key, kind: 'request', rum: { ...ids } }
  const link = debugEvent(raw, owner).ids
  for (const bad of [{ appId: 'other' }, { viewId: 'other' }, { sessionId: 'other' },
    { site: 'https://cn4-console.guance.com' }, { resourceId: undefined, errorId: 'other' }]) {
    assert.equal(attachRumId(record, { ...link, ...bad }), false)
  }
  assert.equal(attachRumId(record, link), true)
  assert.equal(attachRumId(record, { ...link, resourceId: 'other' }), false)
  assert.deepEqual(record.rum, link)
  assert.equal('debugKey' in record, false)
})
