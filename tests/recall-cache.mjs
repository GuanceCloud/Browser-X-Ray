import assert from 'node:assert/strict'
import test from 'node:test'
import { appendRecall, clearRecall, expireRecall, listRecall } from '../recall.js'
import { saveEvents } from '../session.js'

const origin = 'https://app.test'
const other = 'https://other.test'

function fixture(t) {
  t.mock.timers.enable({ apis: ['Date'], now: 2_000_000 })
  const data = {}
  const reads = []
  const bytes = values => Buffer.byteLength(JSON.stringify(values))
  const session = {
    QUOTA_BYTES: 10 * 1024 * 1024,
    async get(keys) {
      reads.push(keys)
      if (keys == null) return structuredClone(data)
      return Object.fromEntries([keys].flat().filter(k => k in data).map(k => [k, structuredClone(data[k])]))
    },
    async set(changes) {
      if (bytes({ ...data, ...changes }) > this.QUOTA_BYTES) throw new Error('Session storage quota exceeded')
      Object.assign(data, structuredClone(changes))
    },
    async remove(keys) {
      for (const key of [keys].flat()) delete data[key]
    },
    async getBytesInUse() { return bytes(data) }
  }
  globalThis.chrome = { storage: { session } }
  t.after(() => { delete globalThis.chrome })
  return { session, data, reads }
}

const request = (id, extra) => ({
  id, origin, page: '/orders', timestamp: Date.now(), kind: 'request', status: 200, ...extra
})

test('recall survives worker restarts, isolates sites and tabs, and physically expires at ten minutes', async t => {
  const { data } = fixture(t)
  const first = request('old', { responseBody: 'expires', trail: [{ action: 'click', label: 'Save' }] })
  await appendRecall(1, first)
  t.mock.timers.tick(1)
  await appendRecall(2, request('tab2'))
  await appendRecall(1, request('other', { origin: other }))
  const worker = await import('../recall.js?restart')
  assert.deepEqual(await worker.listRecall(1, origin), [first])
  t.mock.timers.tick(599999)
  assert.deepEqual(await worker.listRecall(1, origin), [])
  assert.equal(await worker.expireRecall(), 1)
  assert.doesNotMatch(JSON.stringify(data), /expires|Save/)
  assert.equal((await worker.listRecall(1, other))[0].id, 'other')
  assert.equal((await worker.listRecall(2, origin))[0].id, 'tab2')
  t.mock.timers.tick(1)
  assert.equal(await expireRecall(), 2)
  assert.deepEqual(data, {})
  assert.equal(await appendRecall(1, first), false)
})

test('append reads only the index, keeping 200 newest requests per tab across origins', async t => {
  const { reads } = fixture(t)
  await appendRecall(2, request('other-tab'))
  await appendRecall(1, request('old-site', { origin: other }))
  for (let i = 0; i < 200; i++) {
    t.mock.timers.tick(1)
    await appendRecall(1, request('req-' + i))
  }
  assert.equal(await appendRecall(1, request('late', { timestamp: Date.now() - 4000 })), false)
  assert.ok(reads.every(key => key === 'recall:index'))
  const events = await listRecall(1, origin)
  assert.equal(events.length, 200)
  assert.equal(events[0].id, 'req-199')
  assert.equal(events.at(-1).id, 'req-0')
  assert.deepEqual(await listRecall(1, other), [])
  assert.equal((await listRecall(2, origin))[0].id, 'other-tab')
})

test('page clear honors the confirmation cutoff, site and tab cleanup preserve unrelated data', async t => {
  const { data } = fixture(t)
  data.controls = { enabled: true }
  await appendRecall(1, request('old'))
  await appendRecall(1, request('elsewhere', { page: '/tasks' }))
  await appendRecall(1, request('other', { origin: other }))
  await appendRecall(2, request('tab2'))
  t.mock.timers.tick(3)
  const before = Date.now()
  await appendRecall(1, request('new'))
  assert.equal(await clearRecall({ tabId: 1, page: '/orders', origin, before }), 1)
  assert.deepEqual((await listRecall(1, origin)).map(e => e.id), ['new', 'elsewhere'])
  assert.equal(await clearRecall({ origin }), 3)
  assert.equal((await listRecall(1, other))[0].id, 'other')
  assert.equal(await clearRecall({ tabId: 1 }), 1)
  assert.deepEqual(data, { controls: { enabled: true } })
})

test('large normal responses roll off within a separate 4 MiB budget', async t => {
  const { session } = fixture(t)
  const body = 'z'.repeat(64 * 1024)
  for (let i = 0; i < 68; i++) await appendRecall(1, request(i, { responseBody: body }))
  assert.ok(await session.getBytesInUse() <= 4 * 1024 * 1024)
  const events = await listRecall(1, origin)
  assert.equal(events[0].id, 67)
  assert.ok(events.length > 50 && events.length < 68)
  assert.equal(events[0].responseBody, body)
})

test('recall cannot displace incidents and is reclaimed first on an incident write', async t => {
  const { session, data } = fixture(t)
  const prior = [{ id: 'failure', responseBody: 'valuable' }]
  data['tab:1'] = prior
  await appendRecall(1, request('old', { responseBody: 'x'.repeat(8192) }))
  session.QUOTA_BYTES = (await session.getBytesInUse()) + 50
  assert.equal(await appendRecall(2, request('normal')), false)
  const failure = request('new', { status: 500, responseBody: 'y'.repeat(4096) })
  await saveEvents('tab:2', [failure], failure.id)
  assert.deepEqual(data['tab:1'], prior)
  assert.deepEqual(data['tab:2'], [failure])
  assert.deepEqual(await listRecall(1, origin), [])
})
