import { reclaimRecall } from './recall.js'

// Event writes are serialized by the worker. Only scan the other tabs if
// Chrome rejects the normal single-tab update for exceeding the session quota.
export async function saveEvents(key, events, incomingId) {
  const storage = chrome.storage.session
  async function tryWrite(changes) {
    try {
      await storage.set(changes)
      return true
    } catch (error) {
      if (!/quota|storage.*limit/i.test(error.message)) throw error
      return false
    }
  }
  if (await tryWrite({ [key]: events })) return
  // Request recall is best-effort. Make room there before discarding any
  // error previews or incidents, including records from other tabs.
  while (await reclaimRecall()) {
    if (await tryWrite({ [key]: events, storageWarning: true })) return
  }

  const tabs = await storage.get(null)
  tabs[key] = events
  const older = []
  for (const [tab, records] of Object.entries(tabs)) {
    if (!tab.startsWith('tab:')) continue
    for (const event of records) {
      if (event.id !== incomingId) older.push({ tab, event })
    }
  }
  older.sort((a, b) => a.event.timestamp - b.event.timestamp)

  // Commit reclamation and the new event atomically, keeping saved snapshots
  // and non-event state untouched. Batch retries to leave room for controls.
  const changes = { [key]: events, storageWarning: true }
  for (const previewsOnly of [true, false]) {
    let freed = 0
    for (const { tab, event } of older) {
      if (previewsOnly) {
        if (!event.responseBody) continue
        freed += event.responseBody.length
        delete event.responseBody
        event.responseReason = '临时存储空间不足，已移除响应正文'
      } else {
        freed += JSON.stringify(event).length
        tabs[tab].splice(tabs[tab].indexOf(event), 1)
      }
      changes[tab] = tabs[tab]
      if (freed >= 64 * 1024) {
        if (await tryWrite(changes)) return
        freed = 0
      }
    }
    if (freed && await tryWrite(changes)) return
  }
  throw new Error('临时存储空间不足，无法记录新的错误。')
}
