import test from 'node:test'
import assert from 'node:assert/strict'
import { healthSnapshot, intakeState } from '../rum-health.js'

const ids = { appId: 'shop', sessionId: 'session', viewId: 'orders' }
const page = { status: 'linked', ids, documentId: 'a', console: 'https://cn3-console.guance.com' }
const date = Date.now()
const session = events => ({ ready: true, documentId: 'a', events, lost: 0 })
const action = { date, type: 'action', ids: { ...ids, actionId: 'submit' }, sampleRate: 0 }

test('a missing or hidden upload status does not imply a failure and HTTP is independent of ingestion', () => {
  assert.equal(intakeState(), 'unseen')
  assert.equal(intakeState(0), 'hidden')
  for (const code of [100, 301, 399]) assert.equal(intakeState(code), 'unconfirmed')
  for (const code of [200, 202, 204]) assert.equal(intakeState(code), 'ok')
  for (const code of [400, 401, 403, 429, 500, 503]) assert.equal(intakeState(code), 'failed')
  const result = healthSnapshot({ ...page, http: 200, recording: true, traffic: { sampled: true } }, session([]))
  assert.equal(result.samples.size, 0)
  assert.equal(result.sampleRate, undefined)
})

test('the health snapshot picks one most recent sample per type with an exact ID and never sorts the live list', () => {
  const events = [
    action, { ...action, date: date - 1, ids: { ...ids, actionId: 'older' } },
    { date, type: 'view', ids }, { date, type: 'long_task', ids: { ...ids, longTaskId: 'long' } },
    { date, type: 'error', ids: { ...ids, errorId: 'error' } },
    { date, type: 'resource', ids: { ...ids, resourceId: 'resource' } }
  ]
  const previous = structuredClone(events)
  const result = healthSnapshot(page, session(events))
  assert.equal(result.samples.size, 5)
  assert.equal(result.samples.get('action').event, action)
  assert.ok([...result.samples.values()].every(sample => sample.precise))
  assert.equal(result.sampleRate, 0)
  assert.deepEqual(events, previous)
})

test('incomplete or old contexts and ambiguous IDs never become checkable samples', () => {
  const events = [
    ...[{ appId: 'other' }, { sessionId: 'old' }, { viewId: 'elsewhere' }, { site: 'https://cn4-console.guance.com' }]
      .map(extra => ({ ...action, ids: { ...action.ids, ...extra } })),
    { date, type: 'error' },
    { date, ids, type: 'resource' },
    { date: 1, ids, type: 'view' }
  ]
  const result = healthSnapshot(page, session(events))
  assert.equal(result.otherApp, true)
  assert.equal(result.otherView, true)
  assert.equal(result.incomplete, true)
  assert.deepEqual([...result.samples.keys()], ['resource', 'view'])
  assert.ok([...result.samples.values()].every(sample => !sample.precise))
  assert.equal(healthSnapshot({ ...page, ids: undefined }, session(events)).samples.size, 0)
})

test('filters without IDs stay separate from identified events and never imply a session sample rate', () => {
  const dropped = { type: 'action', date, reason: 'beforeSend' }
  const events = [dropped, dropped, { ...dropped, reason: 'session' }, { ...dropped, type: 'error', reason: 'rateLimit' }]
  const only = healthSnapshot(page, session(events))
  assert.equal(only.samples.size, 0)
  assert.equal(only.sampleRate, undefined)
  assert.equal(only.filters.get('beforeSend').get('action'), 2)
  assert.equal(only.filters.get('session').get('action'), 1)
  assert.equal(only.filters.get('rateLimit').get('error'), 1)
  const mixed = healthSnapshot(page, session([...events, action]))
  assert.equal(mixed.samples.get('action').event, action)
  assert.deepEqual(mixed.filters, only.filters)
})

test('inactive and foreign debug sessions never contribute samples or filter diagnostics', () => {
  const events = [action, { date, type: 'action', reason: 'session' }]
  for (const debug of [undefined, { ...session(events), ready: false }, { ...session(events), documentId: 'b' }]) {
    const result = healthSnapshot(page, debug)
    assert.equal(result.active, false)
    assert.equal(result.samples.size + result.filters.size, 0)
  }
  assert.equal(healthSnapshot({}, { ready: true, events }).active, false)
})
