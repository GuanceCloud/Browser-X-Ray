// Serialized by the worker alongside incident writes. Keep one small index
// across worker restarts and fetch bodies only for the tab being inspected.
const indexKey = 'recall:index'
const lifetime = 10 * 60 * 1000
const tabLimit = 200
const budget = 4 * 1024 * 1024
const reserve = 256 * 1024
const encoder = new TextEncoder()

async function readIndex() {
  return (await chrome.storage.session.get(indexKey))[indexKey] ?? []
}

async function removeEntries(index, remove) {
  if (!remove.length) return 0
  const keys = new Set(remove.map(row => row.key))
  const keep = index.filter(row => !keys.has(row.key))
  const storage = chrome.storage.session
  // Remove bodies first. An interrupted cleanup can leave a missing row in
  // the index, never an unindexed body that would evade the expiry alarm.
  if (keep.length) {
    await storage.remove([...keys])
    await storage.set({ [indexKey]: keep })
  } else await storage.remove([indexKey, ...keys])
  return keys.size
}

export async function appendRecall(tabId, event) {
  const cutoff = Date.now() - lifetime
  if (event.timestamp <= cutoff) return false
  const storage = chrome.storage.session
  const [index, used] = await Promise.all([readIndex(), storage.getBytesInUse(null)])
  const { origin, timestamp, id } = event
  const key = 'recall:' + tabId + ':' + id
  // Session storage charges each nested object separately. A flat string
  // bounds memory even for twenty-step trails, plus room for the index row.
  const value = JSON.stringify(event)
  const bytes = encoder.encode(value).length + 1024
  const row = { key, tabId, origin, timestamp, bytes }
  if (event.debugKey) row.debugKey = event.debugKey
  const total = index.reduce((sum, item) => sum + item.bytes, 0)
  const limit = Math.min(budget, total + storage.QUOTA_BYTES - used - reserve)
  if (bytes > limit) return false

  // Response inspection can complete out of order. Evict by browser time.
  const next = [row, ...index].sort((a, b) => b.timestamp - a.timestamp)
  let count = 0
  let size = 0
  const keep = []
  const remove = []
  for (const item of next) {
    if (item.timestamp <= cutoff || (item.tabId === tabId && ++count > tabLimit)) {
      remove.push(item)
    } else {
      size += item.bytes
      if (size <= limit) keep.push(item)
      else remove.push(item)
    }
  }
  if (remove.includes(row)) return false
  if (remove.length) await storage.remove(remove.map(item => item.key))
  try {
    await storage.set({ [indexKey]: keep, [key]: value })
    return true
  } catch (error) {
    if (remove.length) await storage.set({ [indexKey]: keep.filter(item => item !== row) })
    // The session can grow between measuring space and committing. A normal
    // request must never trigger eviction of a failure or a saved snapshot.
    if (/quota|storage.*limit/i.test(error.message)) return false
    throw error
  }
}

// Read only rows identified by an actual SDK object match. No body scan.
export async function linkRecall(tabId, origin, matches, attach) {
  const rows = (await readIndex()).filter(row =>
    row.tabId === tabId && row.origin === origin && matches.has(row.debugKey))
  if (!rows.length) return
  const storage = chrome.storage.session
  const data = await storage.get(rows.map(row => row.key))
  const changes = {}
  for (const row of rows) {
    const event = data[row.key] && JSON.parse(data[row.key])
    if (event && attach(event, matches.get(event.debugKey))) changes[row.key] = JSON.stringify(event)
  }
  if (Object.keys(changes).length) await storage.set(changes)
}

export async function listRecall(tabId, origin) {
  const cutoff = Date.now() - lifetime
  const rows = (await readIndex()).filter(item =>
    item.tabId === tabId && item.origin === origin && item.timestamp > cutoff)
  if (!rows.length) return []
  const data = await chrome.storage.session.get(rows.map(item => item.key))
  return rows.map(item => data[item.key]).filter(Boolean).map(value => JSON.parse(value))
}

export async function clearRecall({ tabId, origin, page = null, before = Infinity } = {}) {
  const index = await readIndex()
  let remove = index.filter(item =>
    (tabId == null || item.tabId === tabId) && (!origin || item.origin === origin))
  if (remove.length && (page !== null || before !== Infinity)) {
    const data = await chrome.storage.session.get(remove.map(item => item.key))
    remove = remove.filter(({ key }) => {
      const event = data[key] && JSON.parse(data[key])
      return !event || ((page === null || event.page === page) && (event.startedAt ?? event.timestamp) < before)
    })
  }
  return removeEntries(index, remove)
}

export async function expireRecall() {
  const index = await readIndex()
  const cutoff = Date.now() - lifetime
  return removeEntries(index, index.filter(item => item.timestamp <= cutoff))
}

// Called only after an incident write hits the browser's shared quota.
export async function reclaimRecall() {
  const index = await readIndex()
  let bytes = 0
  let start = index.length
  while (start && bytes < reserve) bytes += index[--start].bytes
  return removeEntries(index, index.slice(start))
}
