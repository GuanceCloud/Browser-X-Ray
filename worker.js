import { expireCloud, registerCloud } from './cloud-worker.js'
import { isConsentPage, sites as cloudSites, consentPaths } from './cloud-sites.js'
import { appendRecall, listRecall, clearRecall, expireRecall, linkRecall } from './recall.js'
import { saveEvents } from './session.js'
import { registerNetwork, isSlowRequest, SLOW_REQUEST_MS, SLOW_THRESHOLDS } from './network.js'
import { configureResponses, readResponse, requestPageContext, redactText } from './responses.js'
import { attachRumId, rumConsoles, rumContext, rumIds, rumViewKey, validDebugKey } from './rum.js'
import { saveSnapshot, listSnapshots, getSnapshot, deleteSnapshot, expireSnapshots, updateSnapshotNote } from './snapshots.js'
import { restoreTrails, rememberStep, trailAt, forgetTrails, expireTrails } from './trails.js'

const tabPrefix = 'tab:'
const eventLimit = 100
const scriptFiles = [
  { id: 'xray-bridge', world: 'ISOLATED', js: ['trail-content.js', 'errors-bridge.js'] },
  { id: 'xray-main', world: 'MAIN', js: ['responses-main.js', 'errors-main.js'] }
]

let sites, controls, enabledAt, trailSites, recallSites
let slowThresholdMs = SLOW_REQUEST_MS
let writeFailed = false
const ready = Promise.all([
  chrome.storage.local.get({ sites: {}, trailSites: {}, recallSites: {}, slowThresholdMs: SLOW_REQUEST_MS }),
  chrome.storage.session.get({ controls: {}, enabledAt: {} }),
  restoreTrails()
]).then(([local, session]) => {
  sites = local.sites
  trailSites = local.trailSites
  recallSites = local.recallSites
  slowThresholdMs = SLOW_THRESHOLDS.includes(local.slowThresholdMs) ? local.slowThresholdMs : SLOW_REQUEST_MS
  controls = session.controls
  enabledAt = session.enabledAt
})
// Sequence read–modify–write operations so simultaneous failures keep both records.
let lastWrite = ready
function serialize(task) {
  const result = lastWrite.then(task)
  lastWrite = result.catch(error => console.warn('Browser X-Ray:', error.message))
  return result
}

function siteOf(address) {
  try {
    const url = new URL(address)
    if (!['https:', 'http:'].includes(url.protocol) || (cloudSites.length && isConsentPage(url))) return null
    if (url.hostname === 'chromewebstore.google.com' ||
        (url.hostname === 'chrome.google.com' && url.pathname.startsWith('/webstore')) ||
        (url.hostname === 'microsoftedge.microsoft.com' && url.pathname.startsWith('/addons'))) return null
    return url.origin
  } catch {
    return null
  }
}

registerCloud(async ({ tabId, origin }) => {
  await ready
  const tab = await chrome.tabs.get(tabId)
  return tab.active && siteOf(tab.url) === origin && Object.hasOwn(sites, origin) && !controls[tabId]?.[origin]?.paused
})

function pageContext(address) {
  const url = new URL(address)
  // Keep hash-router paths while dropping query strings and document anchors.
  const route = /^#!?\/[^?#]*/.exec(url.hash)?.[0] ?? ''
  return { page: (url.pathname + route).slice(0, 2048) }
}

function hostPattern(origin) {
  const { protocol, hostname } = new URL(origin)
  return protocol + '//' + hostname + '/*'
}

function scriptPattern(origin) {
  const { protocol, hostname, port } = new URL(origin)
  return protocol + '//' + hostname + ':' + (port || (protocol === 'https:' ? '443' : '80')) + '/*'
}

function tracing(tabId, origin) {
  return !!(sites[origin] && trailSites[origin] && !controls[tabId]?.[origin]?.paused)
}

async function updateTabBadge(tabId, knownUrl) {
  if (tabId == null || tabId < 0) return
  let url = knownUrl
  if (url === undefined) {
    const tab = await chrome.tabs.get(tabId).catch(() => null)
    if (!tab) return
    url = tab.url
  }
  const origin = siteOf(url)
  if (!origin || !Object.hasOwn(sites, origin)) {
    await chrome.action.setBadgeText({ tabId, text: '' }).catch(() => {})
    return
  }
  if (controls[tabId]?.[origin]?.paused) {
    await Promise.all([
      chrome.action.setBadgeText({ tabId, text: '||' }).catch(() => {}),
      chrome.action.setBadgeBackgroundColor({ tabId, color: '#a35a00' }).catch(() => {}),
      chrome.action.setBadgeTextColor?.({ tabId, color: '#ffffff' }).catch(() => {})
    ])
    return
  }
  const key = tabPrefix + tabId
  const events = ((await chrome.storage.session.get(key))[key] ?? []).filter(e => e.origin === origin)
  let problems = 0
  let slows = 0
  for (const event of events) {
    const isCancelled = event.networkError === 'net::ERR_ABORTED'
    if (isCancelled) continue
    if (event.kind === 'error' || event.status >= 400 || !!event.networkError) problems++
    else if (isSlowRequest(event)) slows++
  }
  const text = problems > 0 ? (problems > 99 ? '99+' : String(problems))
    : slows > 0 ? (slows > 99 ? '99+' : String(slows))
    : '•'
  const color = problems > 0 ? '#c71637' : slows > 0 ? '#a35a00' : '#078745'
  await Promise.all([
    chrome.action.setBadgeText({ tabId, text }).catch(() => {}),
    chrome.action.setBadgeBackgroundColor({ tabId, color }).catch(() => {}),
    chrome.action.setBadgeTextColor?.({ tabId, color: '#ffffff' }).catch(() => {})
  ])
}

async function updateOriginBadges(origin) {
  const tabs = await chrome.tabs.query({ url: hostPattern(origin) }).catch(() => [])
  await Promise.allSettled(tabs.filter(tab => siteOf(tab.url) === origin).map(tab => updateTabBadge(tab.id, tab.url)))
}

async function updateAllBadges() {
  const tabs = await chrome.tabs.query({}).catch(() => [])
  await Promise.allSettled(tabs.map(tab => updateTabBadge(tab.id, tab.url)))
}

async function visit(tabId, address) {
  const origin = siteOf(address)
  if (!tracing(tabId, origin)) return forgetTrails(tabId)
  await rememberStep(tabId, origin, pageContext(address).page)
}

async function setTrail(origin, enabled) {
  if (Boolean(trailSites[origin]) === enabled) return
  const next = { ...trailSites }
  if (enabled) next[origin] = Date.now()
  else delete next[origin]
  await chrome.storage.local.set({ trailSites: next })
  trailSites = next
  if (!enabled) {
    await forgetTrails(null, origin)
    await clearPending({ origin, trailOnly: true })
  }
  const tabs = await chrome.tabs.query({ url: hostPattern(origin) })
  for (const tab of tabs) {
    if (siteOf(tab.url) !== origin) continue
    if (enabled) await visit(tab.id, tab.url)
    await refreshResponses(tab.id)
  }
}

function isRecallEnabled(tabId, origin, at) {
  const control = controls[tabId]?.[origin]
  return !!(sites[origin] && recallSites[origin] && !control?.paused &&
    at >= Math.max(recallSites[origin].since, control?.recallSince ?? 0))
}

function isQueryEnabled(tabId, origin, at) {
  const since = recallSites[origin]?.querySince
  return !!since && at >= since && isRecallEnabled(tabId, origin, at)
}

async function setRecall(origin, enabled, queryEnabled) {
  const next = { ...recallSites }
  const previous = next[origin]
  if (enabled) {
    next[origin] = { since: previous?.since ?? Date.now() }
    if (queryEnabled) next[origin].querySince = previous?.querySince ?? Date.now()
    if (previous?.rule) next[origin].rule = previous.rule
  } else delete next[origin]
  await chrome.storage.local.set({ recallSites: next })
  recallSites = next
  if (!enabled) await clearRecall({ origin })
  if (Boolean(previous) === enabled) return
  const tabs = await chrome.tabs.query({ url: hostPattern(origin) })
  await Promise.all(tabs.filter(tab => siteOf(tab.url) === origin).map(tab => refreshResponses(tab.id)))
}

// A request can appear in both views. Never carry opted-in query parameters,
// successful bodies or larger previews into the ordinary incident buffer.
function incidentRecord(event) {
  const { query, requestBody, requestBodyType, requestBodyBytes, requestBodyReason,
    responseBytes, responseBody, responseReason, ...record } = event
  if (event.status >= 400 && !event.networkError) {
    if (responseBytes > 8192 || (responseBody && new TextEncoder().encode(responseBody).length > 8192) ||
        responseReason === '响应正文超过 64 KiB') record.responseReason = '响应正文超过 8 KiB'
    else if (responseBody) record.responseBody = responseBody
    else if (responseReason) record.responseReason = responseReason
  }
  return record
}

// SDK delivery can precede the browser's completion callback (notably when
// reading a response preview). Keep only IDs briefly, never a debug payload.
const pendingLinks = new Map()
async function linkRumEvents(tabId, origin, batch) {
  if (!Array.isArray(batch) || batch.length > 100) return
  const matches = new Map()
  for (const item of batch) {
    if (!validDebugKey(item?.key)) continue
    const ids = rumIds(item.ids)
    if (ids?.resourceId || ids?.errorId) matches.set(item.key, ids)
  }
  if (!matches.size) return
  const key = tabPrefix + tabId
  const storage = chrome.storage.session
  const events = (await storage.get(key))[key] ?? []
  let changed = false
  for (const event of events) {
    if (event.origin === origin && attachRumId(event, matches.get(event.debugKey))) changed = true
  }
  // Adding optional metadata must never evict an incident to make space.
  if (changed) await storage.set({ [key]: events })
  if (recallSites[origin]) await linkRecall(tabId, origin, matches, attachRumId)
  for (const [token, ids] of matches) {
    pendingLinks.set(token, { tabId, origin, ids })
    if (pendingLinks.size > 128) pendingLinks.delete(pendingLinks.keys().next().value)
  }
  setTimeout(() => { for (const token of matches.keys()) pendingLinks.delete(token) }, 5000)
}

async function appendEvent(tabId, event, origin, { recall = false, incident = true } = {}) {
  await serialize(async () => {
    if (!Object.hasOwn(sites, origin)) return
    const control = controls[tabId]?.[origin]
    const at = event.startedAt ?? event.timestamp
    if (control?.paused || at < (enabledAt[origin] ?? 0)) return
    incident = incident && at >= (control?.cleared?.[event.page] ?? control?.since ?? 0)
    recall = recall && isRecallEnabled(tabId, origin, at) && at >= (control?.recallCleared?.[event.page] ?? 0)
    if (!incident && !recall) return
    // Chrome can deliver a final cancellation after the tab's removal event.
    if (!await chrome.tabs.get(tabId).catch(() => null)) return
    const { trail: pinned, ...data } = event
    const record = { ...data, origin, id: crypto.randomUUID() }
    if (record.debugKey) {
      const link = pendingLinks.get(record.debugKey)
      if (link?.tabId === tabId && link.origin === origin) attachRumId(record, link.ids)
    }
    const failed = event.kind === 'error' || (event.networkError
      ? event.networkError !== 'net::ERR_ABORTED' : event.status >= 400)
    if ((failed || recall) && tracing(tabId, origin) && at >= trailSites[origin]) {
      // Include late-delivered clicks up to the start, never actions during a wait.
      const steps = trailAt(tabId, origin, at, pinned)
      if (steps.length) record.trail = steps
    }
    if (incident) {
      const key = tabPrefix + tabId
      const previous = (await chrome.storage.session.get(key))[key] ?? []
      const item = incidentRecord(record)
      if (!failed) delete item.trail
      const events = [item, ...previous].sort((a, b) => b.timestamp - a.timestamp)
      try {
        await saveEvents(key, events.slice(0, eventLimit), record.id)
        writeFailed = false
        await updateTabBadge(tabId).catch(() => {})
      } catch (error) {
        writeFailed = true
        void chrome.runtime.sendMessage({ type: 'storage-warning' }).catch(() => {})
        throw error
      }
    }
    if (recall) {
      if (!isQueryEnabled(tabId, origin, at)) delete record.query
      const saved = await appendRecall(tabId, { ...record, recall: true }).catch(() => false)
      if (!saved) {
        void chrome.runtime.sendMessage({ type: 'recall-full', tabId, origin }).catch(() => {})
      }
    }
  })
}

// One observation per tab, in worker memory only. Even a successful request
// with recall off can confirm propagation. Never retain its URL or trace ID.
const traceChecks = new Map()
const consentApi = '/api/v1/browser_xray/oauth/authorize'
const clearPending = registerNetwork({
  appendEvent, isRecallEnabled, isQueryEnabled,
  observeTrace({ tabId, origin, context }, documentId, at, protocol, sampled) {
    if (controls[tabId]?.[origin]?.paused) return
    const previous = traceChecks.get(tabId)
    if (previous?.at > at) return
    const page = context.page
    const view = rumViewKey(context.rum)
    if (!protocol && previous?.documentId === documentId && previous.page === page && previous.view === view) return
    traceChecks.set(tabId, { origin, documentId, page, view, at, protocol, sampled })
  },
  getSlowThreshold: () => slowThresholdMs,
  async isEnabled(origin, tabId, url) {
    await ready
    if (!Object.hasOwn(sites, origin)) return false
    if (cloudSites.length && url.endsWith(consentApi) &&
        cloudSites.some(site => site.console === origin && url === site.api + consentApi)) {
      const tab = await chrome.tabs.get(tabId).catch(() => null)
      return !!tab && siteOf(tab.url) === origin
    }
    return true
  },
  async getRequestContext(details, origin) {
    if (controls[details.tabId]?.[origin]?.paused) return null
    const [{ url: address }, source] = await Promise.all([
      details.type === 'main_frame' ? details : chrome.tabs.get(details.tabId), requestPageContext(details)
    ])
    if (siteOf(address) !== origin) return null
    const context = source ?? pageContext(address)
    if (tracing(details.tabId, origin)) {
      await lastWrite
      const steps = trailAt(details.tabId, origin, Math.floor(details.timeStamp))
      if (steps.length) context.trail = steps
    }
    return context
  },
  getResponse(details, origin, startedAt, recall) {
    if (!controls[details.tabId]?.[origin]?.paused) return readResponse(details, startedAt, recall)
  }
})

function refreshResponses(tabId) {
  return chrome.tabs.sendMessage(tabId, { type: 'refresh-responses' }, { frameId: 0 }).catch(() => {})
}

async function syncScripts(settings) {
  const matches = Object.keys(settings).map(scriptPattern)
  const ids = scriptFiles.map(script => script.id)
  const registered = await chrome.scripting.getRegisteredContentScripts({ ids })
  if (!matches.length) {
    if (registered.length) await chrome.scripting.unregisterContentScripts({ ids: registered.map(s => s.id) })
    return
  }
  const excludeMatches = cloudSites.flatMap(site => {
    if (!Object.hasOwn(settings, site.console)) return []
    const base = scriptPattern(site.console).slice(0, -2)
    return consentPaths.flatMap(path => [base + path, base + path + '?*'])
  })
  const scripts = scriptFiles.map(script => ({
    ...script, matches, runAt: 'document_start', ...(excludeMatches.length && { excludeMatches })
  }))
  const exists = script => registered.some(other => other.id === script.id)
  const update = scripts.filter(exists)
  const add = scripts.filter(script => !exists(script))
  if (update.length) await chrome.scripting.updateContentScripts(update)
  if (add.length) await chrome.scripting.registerContentScripts(add)
}

async function applySettings(next) {
  await syncScripts(next)
  try {
    await chrome.storage.local.set({ sites: next })
  } catch (error) {
    await syncScripts(sites)
    throw error
  }
  sites = next
}

async function activateOpenPages(origin, enabled) {
  const tabs = await chrome.tabs.query({ url: hostPattern(origin) })
  await Promise.allSettled(tabs.filter(tab => siteOf(tab.url) === origin).map(async tab => {
    if (!enabled) {
      await chrome.tabs.sendMessage(tab.id, { type: 'stop-capture' }, { frameId: 0 })
      return
    }
    for (const script of scriptFiles) {
      await chrome.scripting.executeScript({
        target: { tabId: tab.id }, world: script.world, files: script.js, injectImmediately: true
      })
    }
    await refreshResponses(tab.id)
  }))
}

async function clearSiteEvents(origins) {
  for (const [tabId, check] of traceChecks) {
    if (origins.includes(check.origin)) traceChecks.delete(tabId)
  }
  const entries = Object.entries(await chrome.storage.session.get(null))
  for (const [key, events] of entries) {
    if (!key.startsWith(tabPrefix)) continue
    const remaining = events.filter(event => !origins.includes(event.origin))
    if (remaining.length === events.length) continue
    if (remaining.length) await chrome.storage.session.set({ [key]: remaining })
    else await chrome.storage.session.remove(key)
  }
  for (const origin of origins) {
    void expireCloud(origin).catch(() => {})
    await clearPending({ origin })
    await clearRecall({ origin })
    delete recallSites[origin]
    delete enabledAt[origin]
    delete trailSites[origin]
    await forgetTrails(null, origin)
    for (const settings of Object.values(controls)) delete settings[origin]
  }
  const { guanceTargets } = await chrome.storage.local.get({ guanceTargets: {} })
  for (const key of Object.keys(guanceTargets)) {
    if (origins.some(origin => key.startsWith(origin + '/'))) delete guanceTargets[key]
  }
  await chrome.storage.local.set({ trailSites, recallSites, guanceTargets })
  await chrome.storage.session.set({ controls, enabledAt })
}

async function setSite(origin, enabled) {
  if (Object.hasOwn(sites, origin) === enabled) return
  const next = { ...sites }
  if (enabled) {
    next[origin] = true
    enabledAt[origin] = Date.now()
    await chrome.storage.session.set({ enabledAt })
  } else delete next[origin]
  await applySettings(next)
  await activateOpenPages(origin, enabled)
  if (!enabled) await clearSiteEvents([origin])
  await updateOriginBadges(origin)
}

async function requireGrant(origin) {
  if (!await chrome.permissions.contains({ origins: [hostPattern(origin)] })) {
    throw new Error('请在浏览器的扩展设置中允许 Browser X-Ray 访问此网站。')
  }
}

async function updateControls(tabId, origin, control, changes = {}) {
  const updated = { ...controls, [tabId]: { ...controls[tabId], [origin]: control } }
  await chrome.storage.session.set({ controls: updated, ...changes })
  controls = updated
}

async function panelMessage(message) {
  if (message.type === 'list-snapshots') return { ok: true, snapshots: await listSnapshots() }
  if (message.type === 'get-snapshot') return { ok: true, snapshot: await getSnapshot(message.id) }
  if (message.type === 'delete-snapshot') {
    await deleteSnapshot(message.id)
    return { ok: true }
  }
  if (message.type === 'update-snapshot-note') {
    const note = await updateSnapshotNote(message.id, message.note)
    return { ok: true, note }
  }
  if (message.type === 'set-slow-threshold') {
    if (!SLOW_THRESHOLDS.includes(message.thresholdMs)) throw new Error('无效的慢请求阈值。')
    await chrome.storage.local.set({ slowThresholdMs: message.thresholdMs })
    slowThresholdMs = message.thresholdMs
    return { ok: true }
  }
  if (message.type === 'dismiss-storage-warning') {
    writeFailed = false
    await chrome.storage.session.remove('storageWarning')
    return { ok: true }
  }
  if (message.type === 'disable-origin') {
    if (typeof message.targetOrigin !== 'string' || !Object.hasOwn(sites, message.targetOrigin)) {
      throw new Error('无效的站点地址。')
    }
    await setSite(message.targetOrigin, false)
    return { ok: true }
  }
  const tab = await chrome.tabs.get(message.tabId)
  const origin = siteOf(tab.url)
  const enabled = Object.hasOwn(sites, origin)
  const control = controls[tab.id]?.[origin] ?? {}
  const key = tabPrefix + tab.id
  if (message.type === 'panel-state') {
    if (message.analysis && message.origin !== origin) throw new Error('页面已切换，请在当前页面重试。')
    const session = enabled ? await chrome.storage.session.get([key, 'storageWarning']) : {}
    const events = session[key] ?? []
    const enabledSites = Object.keys(sites).sort().map(site => ({ origin: site, trailEnabled: !!trailSites[site], recallEnabled: !!recallSites[site] }))
    return {
      ok: true, origin, enabled, paused: Boolean(control.paused), trailEnabled: !!trailSites[origin],
      slowThresholdMs, enabledSites,
      recallEnabled: enabled && !!recallSites[origin],
      queryEnabled: enabled && !!recallSites[origin]?.querySince,
      ...(message.analysis && enabled && {
        rule: recallSites[origin]?.rule || '',
        taskWindows: control.taskWindows,
        steps: tracing(tab.id, origin) ? trailAt(tab.id, origin, Date.now()) : []
      }),
      ...(message.includeRecall && { recallEvents: enabled && recallSites[origin] ? await listRecall(tab.id, origin) : [] }),
      storageWarning: session.storageWarning, writeFailed,
      ...(origin && pageContext(tab.url)),
      events: events.filter(e => e.origin === origin)
    }
  }
  if (!origin || origin !== message.origin) throw new Error('页面已切换，请在当前页面重试。')
  if (message.type === 'set-site' && typeof message.enabled === 'boolean') {
    if (message.enabled) await requireGrant(origin)
    await setSite(origin, message.enabled)
    if (message.enabled && message.trailEnabled === true) await setTrail(origin, true)
  } else if (!enabled) {
    throw new Error('请先启用当前站点的采集。')
  } else if (message.type === 'link-rum-events') {
    if (!control.paused) await linkRumEvents(tab.id, origin, message.matches)
  } else if (message.type === 'rum-traffic') {
    const check = traceChecks.get(tab.id)
    const observed = !control.paused && check?.origin === origin && check.documentId === message.documentId &&
      check.view === message.view && check.page === pageContext(tab.url).page
    return { ok: true, observed, ...(observed && { protocol: check.protocol, sampled: check.sampled }) }
  } else if (message.type === 'set-trail' && typeof message.enabled === 'boolean') {
    await setTrail(origin, message.enabled)
  } else if (message.type === 'set-recall' && typeof message.enabled === 'boolean') {
    if (message.enabled && message.trailEnabled === true) await setTrail(origin, true)
    await setRecall(origin, message.enabled, message.queryEnabled === true)
  } else if (message.type === 'set-recall-query' && recallSites[origin] && typeof message.enabled === 'boolean') {
    await setRecall(origin, true, message.enabled)
  } else if (message.type === 'set-analysis-rule' && recallSites[origin] &&
      ['', 'success', 'code0', 'code200'].includes(message.rule)) {
    // A side-panel preference only. Never reinstall page hooks or change
    // the capture window. Turning off recall also forgets this preference.
    const entry = { ...recallSites[origin] }
    if (message.rule) entry.rule = message.rule
    else delete entry.rule
    const next = { ...recallSites, [origin]: entry }
    await chrome.storage.local.set({ recallSites: next })
    recallSites = next
  } else if (message.type === 'clear-recall' && recallSites[origin]) {
    const { page, openedAt } = message
    if ((page !== null && typeof page !== 'string') || !Number.isFinite(openedAt) || openedAt > Date.now()) {
      throw new Error('清空范围已失效，请重新选择记录。')
    }
    const updated = { ...control }
    if (page === null) {
      updated.recallSince = openedAt
      delete updated.recallCleared
    } else updated.recallCleared = { ...control.recallCleared, [page]: openedAt }
    await updateControls(tab.id, origin, updated)
    const count = await clearRecall({ tabId: tab.id, origin, page, before: openedAt })
    return { ok: true, count }
  } else if (message.type === 'set-paused' && typeof message.paused === 'boolean') {
    if (Boolean(control.paused) !== message.paused) {
      // The browser keeps long tasks across pauses. Save only alternating start/end
      // times with the existing control write. Retain 64 completed windows and
      // the current start, so an older pause can never turn into a visible task.
      const now = Date.now()
      const taskWindows = message.paused
        ? [...(control.taskWindows ?? [0]), now].slice(-128)
        : [...(control.taskWindows ?? []), now]
      await updateControls(tab.id, origin, { paused: message.paused, since: now, recallSince: now, taskWindows })
      if (message.paused) {
        traceChecks.delete(tab.id)
        await clearPending({ tabId: tab.id, origin })
      }
      await visit(tab.id, tab.url)
      await refreshResponses(tab.id)
      await updateTabBadge(tab.id, tab.url)
    }
  } else if (message.type === 'clear-events' || message.type === 'save-snapshot') {
    const page = message.page
    if (page !== null && typeof page !== 'string') throw new Error('请选择页面范围。')
    const matches = event => event.origin === origin && (page === null || page === event.page)
    if (message.type === 'save-snapshot') {
      // Only panel.html can submit a selection. It may include records that
      // have since aged out of this tab's 100-event session buffer.
      const events = message.events
      if (!Array.isArray(events) || events.length > (message.recall ? 200 : eventLimit) || !events.every(matches) ||
          (message.recall && (!recallSites[origin] || !events.every(e => e.kind === 'request' && e.recall)))) {
        throw new Error('保存范围已失效，请重新选择记录。')
      }
      const id = await saveSnapshot({
        origin, page, note: message.note ?? '', events,
        includeResponses: message.includeResponses === true, includeTrail: message.includeTrail === true,
        includeRum: message.includeRum === true,
        includeQuery: message.recall === true && message.includeQuery === true,
        includeRequestBody: message.recall === true && message.includeRequestBody === true
      })
      return { ok: true, id }
    }
    const { eventIds, openedAt } = message
    if (!Array.isArray(eventIds) || !eventIds.length || eventIds.length > eventLimit ||
        !Number.isFinite(openedAt) || openedAt > Date.now()) {
      throw new Error('清空范围已失效，请重新选择记录。')
    }
    const ids = new Set(eventIds)
    const events = (await chrome.storage.session.get(key))[key] ?? []
    const remaining = events.filter(event => !matches(event) || !ids.has(event.id))
    // Keep requests started while the confirmation was open, including
    // requests that finish only after the user confirms.
    const cleared = page === null
      ? { ...control, cleared: {}, since: openedAt }
      : { ...control, cleared: { ...control.cleared, [page]: openedAt } }
    await updateControls(tab.id, origin, cleared, { [key]: remaining })
    if (!recallSites[origin]) await clearPending({ tabId: tab.id, origin, page, before: openedAt })
    if (page === null || page === pageContext(tab.url).page) await forgetTrails(tab.id, origin, openedAt)
    await updateTabBadge(tab.id, tab.url)
    return { ok: true, count: events.length - remaining.length }
  } else {
    throw new Error('无效的采集操作。')
  }
  return { ok: true }
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  let result
  if (message?.type === 'init-responses' && sender.tab && sender.frameId === 0 && sender.documentId) {
    result = ready.then(async () => {
      const origin = siteOf(sender.url)
      const enabled = origin && Object.hasOwn(sites, origin) && !controls[sender.tab.id]?.[origin]?.paused
      await configureResponses(sender.tab.id, sender.documentId, Boolean(enabled), !!(enabled && recallSites[origin]))
      return { ok: true, trailEnabled: tracing(sender.tab.id, origin) }
    })
  } else if (message?.type === 'trail-step' && sender.tab && sender.frameId === 0) {
    const origin = siteOf(sender.url)
    const { action, label, timestamp } = message
    if (!origin || !['click', 'change', 'input', 'tab'].includes(action) ||
        typeof label !== 'string' || !label || label.length > 40 ||
        !Number.isFinite(timestamp) || timestamp > Date.now() || timestamp < Date.now() - 60000) return
    result = serialize(async () => {
      const tabId = sender.tab.id
      if (!tracing(tabId, origin) || timestamp < trailSites[origin]) return
      if (siteOf(sender.tab.url) !== origin) return
      await rememberStep(tabId, origin, null, { timestamp, action, label })
      return { ok: true }
    })
  } else if (message?.type === 'page-error' && sender.tab && sender.frameId === 0) {
    const origin = siteOf(sender.url)
    const e = message.event
    if (!origin || !['error', 'unhandledrejection'].includes(e?.errorType) || !Number.isFinite(e.timestamp) ||
        typeof e.message !== 'string' || typeof e.stack !== 'string') return
    const tagged = ['异常对象 traceId', '异常对象 trace_id'].includes(e.traceSource) &&
      typeof e.traceId === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(e.traceId)
    const rum = rumContext(e.rum)
    result = appendEvent(sender.tab.id, {
      ...pageContext(siteOf(message.pageUrl) === origin ? message.pageUrl : sender.url),
      ...(rum && { rum }),
      ...(rum && validDebugKey(e.debugKey) && { debugKey: e.debugKey }),
      kind: 'error', timestamp: e.timestamp, errorType: e.errorType,
      message: redactText(e.message.slice(0, 1000)), stack: redactText(e.stack.slice(0, 8000)),
      ...(tagged && { traceId: e.traceId, traceSource: e.traceSource })
    }, origin).then(() => ({ ok: true }))
  } else if (sender.url === chrome.runtime.getURL('panel.html')) {
    result = serialize(() => panelMessage(message))
  } else {
    return
  }
  result.then(respond, error => respond({ ok: false, error: error.message }))
  return true
})

chrome.tabs.onUpdated.addListener((tabId, change, tab) => {
  if (change.url) {
    void serialize(async () => {
      await visit(tabId, change.url)
      await updateTabBadge(tabId, change.url)
    })
  } else if (change.status === 'complete' && tab?.url) {
    void serialize(() => updateTabBadge(tabId, tab.url))
  }
})

chrome.tabs.onActivated.addListener(({ tabId }) => {
  void serialize(() => updateTabBadge(tabId))
})

chrome.tabs.onRemoved.addListener(tabId => {
  traceChecks.delete(tabId)
  void serialize(async () => {
    await clearPending({ tabId })
    await clearRecall({ tabId })
    await forgetTrails(tabId)
    await chrome.storage.session.remove(tabPrefix + tabId)
    if (controls[tabId]) {
      delete controls[tabId]
      await chrome.storage.session.set({ controls })
    }
  })
})

// Host grants can also change through the browser's extension settings.
async function reconcilePermissions() {
  const next = {}
  // Older releases stored a list of manually authorized APIs under each site.
  // Retain the enabled sites and discard those obsolete lists on upgrade.
  for (const origin of Object.keys(sites)) {
    if (await chrome.permissions.contains({ origins: [hostPattern(origin)] })) next[origin] = true
  }
  const removed = Object.keys(sites).filter(site => !Object.hasOwn(next, site))
  if (JSON.stringify(sites) !== JSON.stringify(next)) {
    await applySettings(next)
  } else await syncScripts(sites)
  if (removed.length) {
    await clearSiteEvents(removed)
    for (const site of removed) await activateOpenPages(site, false)
  }
  await updateAllBadges()
}

// This listener only answers the console's installation check. It is independent
// of site recording, including when the user hasn't enabled any sites.
async function syncConsolePresence(installed) {
  const origins = new Set([...rumConsoles.values(), ...cloudSites.map(site => site.console),
    'https://testing-ft2x-saas.dataflux.cn'])
  const loopback = ['localhost', '127.0.0.1']
  const script = {
    id: 'xray-console-presence',
    matches: [...Array.from(origins, scriptPattern), ...loopback.map(host => '*://' + host + '/*')],
    excludeMatches: ['*://*/browser-xray/authorize*', '*://*/*/browser-xray/authorize*'],
    js: ['console-presence.js'],
    runAt: 'document_start'
  }
  const registered = await chrome.scripting.getRegisteredContentScripts({ ids: [script.id] })
  if (registered.length) await chrome.scripting.updateContentScripts([script])
  else await chrome.scripting.registerContentScripts([script])

  // Installing from the guide leaves that console tab open.
  if (!installed) return
  const tabs = await chrome.tabs.query({ url: script.matches })
  await Promise.allSettled(tabs.map(tab => {
    if (!tab.url) return
    const url = new URL(tab.url)
    if (consentPaths.includes(url.pathname) || !(origins.has(url.origin) || loopback.includes(url.hostname))) return
    return chrome.scripting.executeScript({ target: { tabId: tab.id }, files: script.js })
  }))
}

function configure(installed = false) {
  void syncConsolePresence(installed).catch(error => console.warn('Browser X-Ray console:', error.message))
  void chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true })
  void serialize(async () => {
    await reconcilePermissions()
    if (installed) {
      // Remove the destination setting stored by version 0.2.
      await chrome.storage.local.remove('apmTargets')
      for (const origin of Object.keys(sites)) await activateOpenPages(origin, true)
    }
  })
  void chrome.alarms.create('expire-recall', { periodInMinutes: 1 })
  void chrome.alarms.create('expire-snapshots', { periodInMinutes: 60 })
  void serialize(expireSnapshots)
}
chrome.alarms.onAlarm.addListener(alarm => {
  if (alarm.name === 'expire-snapshots') void serialize(expireSnapshots)
  if (alarm.name === 'expire-recall') {
    void serialize(expireRecall)
    void expireCloud().catch(() => {})
  }
  if (alarm.name === 'expire-trails') void serialize(expireTrails)
})
chrome.runtime.onInstalled.addListener(() => configure(true))
chrome.runtime.onStartup.addListener(() => configure())
chrome.permissions.onRemoved.addListener(() => { void serialize(reconcilePermissions) })
