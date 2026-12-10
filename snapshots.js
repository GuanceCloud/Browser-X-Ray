import { redactText } from './responses.js'

// Keep saved incidents in extension-local IndexedDB. Live tab events stay in storage.session.
const retention = 7 * 24 * 60 * 60 * 1000
let database

function openDatabase() {
  if (!database) {
    database = new Promise((resolve, reject) => {
      const request = indexedDB.open('browser-x-ray', 1)
      request.onupgradeneeded = () => {
        const store = request.result.createObjectStore('snapshots', { keyPath: 'id' })
        store.createIndex('createdAt', 'createdAt')
      }
      request.onsuccess = () => {
        const db = request.result
        db.onclose = () => { database = undefined }
        resolve(db)
      }
      request.onerror = () => {
        database = undefined
        reject(request.error)
      }
    })
  }
  return database
}

async function transaction(mode, run) {
  const db = await openDatabase()
  return new Promise((resolve, reject) => {
    const tx = db.transaction('snapshots', mode)
    const result = run(tx.objectStore('snapshots'))
    tx.oncomplete = () => resolve(result?.result)
    tx.onabort = () => reject(tx.error || new Error('本地现场读写失败，请重试。'))
  })
}

export function saveSnapshot({ origin, page, note, events, includeResponses = false, includeTrail = false }) {
  if (!events.length) throw new Error('所选页面暂无可保存的记录。')
  const browser = navigator.userAgent.match(/(?:Edg|Chrome)\/[\d.]+/g)?.pop() ?? 'Chromium'
  const os = navigator.userAgentData?.platform || navigator.platform
  return transaction('readwrite', store => store.add({
    id: crypto.randomUUID(), createdAt: Date.now(), count: events.length,
    origin, page, note: note.trim().slice(0, 100),
    events: events.map(({ responseBody, trail, ...event }) => {
      if (responseBody && includeResponses) event.responseBody = responseBody
      else if (responseBody) event.responseReason = '保存现场时未包含响应正文'
      if (includeTrail && trail?.length) event.trail = trail
      return event
    }),
    environment: [browser.replace('Edg/', 'Edge/'), os].filter(Boolean).join(' · ')
  }))
}

export async function listSnapshots() {
  const summaries = []
  await transaction('readonly', store => {
    const range = IDBKeyRange.lowerBound(Date.now() - retention, true)
    const request = store.index('createdAt').openCursor(range, 'prev')
    request.onsuccess = () => {
      const cursor = request.result
      if (!cursor) return
      const { events, ...summary } = cursor.value
      summaries.push(summary)
      cursor.continue()
    }
  })
  return summaries
}

export async function getSnapshot(id) {
  const snapshot = await transaction('readonly', store => store.get(id))
  if (!snapshot || snapshot.createdAt <= Date.now() - retention) {
    throw new Error('该现场已过期或已删除。')
  }
  // Older snapshots can contain credentials in exception messages or XML.
  // Protect the displayed copy without rewriting the user's stored snapshot.
  for (const event of snapshot.events) {
    if (event.kind === 'error') {
      event.message = redactText(event.message)
      event.stack = redactText(event.stack || '')
    }
    if (/^\s*</.test(event.responseBody || '')) {
      delete event.responseBody
      event.responseReason = '仅预览文本和 JSON 响应'
    }
  }
  return snapshot
}

export function deleteSnapshot(id) {
  return transaction('readwrite', store => store.delete(id))
}

export function expireSnapshots() {
  return transaction('readwrite', store => {
    const expired = IDBKeyRange.upperBound(Date.now() - retention)
    const request = store.index('createdAt').openKeyCursor(expired)
    request.onsuccess = () => {
      const cursor = request.result
      if (!cursor) return
      store.delete(cursor.primaryKey)
      cursor.continue()
    }
  })
}
