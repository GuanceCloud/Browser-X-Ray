import assert from 'node:assert/strict'
import test from 'node:test'
import { saveEvents } from '../session.js'

function withQuota(t, initial, bytes) {
  const state = structuredClone(initial)
  const session = {
    get: async () => structuredClone(state),
    async set(changes) {
      if (JSON.stringify({ ...state, ...changes }).length > bytes) throw new Error('Session storage quota exceeded')
      Object.assign(state, structuredClone(changes))
    }
  }
  globalThis.chrome = { storage: { session } }
  t.after(() => { delete globalThis.chrome })
  return state
}

const event = (id, timestamp) => ({ id, timestamp, responseBody: 'x'.repeat(8192) })

test('quota pressure frees older previews across tabs before dropping any records', async t => {
  const prior = Array.from({ length: 10 }, (_, i) => event(String(i), i))
  const input = { 'tab:1': prior, controls: { foo: true } }
  const store = withQuota(t, input, JSON.stringify(input).length + 100)
  const incoming = event('new', 11)
  await saveEvents('tab:2', [incoming], incoming.id)
  assert.deepEqual(store['tab:2'], [incoming])
  assert.equal(store['tab:1'].length, prior.length)
  assert.equal(store['tab:1'][0].responseBody, undefined)
  assert.match(store['tab:1'][0].responseReason, /存储/)
  assert.equal(store['tab:1'].at(-1).responseBody, prior.at(-1).responseBody)
  assert.deepEqual(store.controls, input.controls)
  assert.equal(store.storageWarning, true)
})

test('metadata eviction keeps the incoming event even when its timestamp is older', async t => {
  const old = { id: 'old', timestamp: 2, stack: 'a'.repeat(400) }
  const incoming = { id: 'new', timestamp: 1, stack: 'b'.repeat(400) }
  const store = withQuota(t, { 'tab:1': [old] }, 600)
  await saveEvents('tab:1', [old, incoming], incoming.id)
  assert.deepEqual(store['tab:1'], [incoming])
  assert.equal(store.storageWarning, true)
})

test('unrecoverable quota errors leave other session data intact', async t => {
  const initial = { 'tab:1': [event('old', 1)], controls: { foo: true } }
  const store = withQuota(t, initial, 100)
  await assert.rejects(saveEvents('tab:2', [event('new', 2)], 'new'), /存储/)
  assert.deepEqual(store, initial)
})

test('ordinary write failures do not trigger eviction', async t => {
  const store = withQuota(t, { 'tab:1': [event('old', 1)] }, 20000)
  chrome.storage.session.set = async () => { throw new Error('storage unavailable') }
  await assert.rejects(saveEvents('tab:2', [event('new', 2)], 'new'), /unavailable/)
  assert.ok(store['tab:1'][0].responseBody)
  assert.equal(store.storageWarning, undefined)
})
