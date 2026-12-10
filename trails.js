// The rolling window belongs to a single top-level tab. It survives an MV3
// worker restart in session storage, never in local storage or the page.
const lifetime = 60000
const maxSteps = 20
const expiry = 'expire-trails'
let buffers = {}

export async function restoreTrails() {
  const { actionTrails } = await chrome.storage.session.get({ actionTrails: {} })
  buffers = actionTrails
  if (Object.keys(buffers).length) await expireTrails()
}

function recent(steps, at) {
  return steps.filter(step => step.timestamp <= at && at - step.timestamp <= lifetime).slice(-maxSteps)
}

// Do not duplicate query strings, account names or dynamic IDs in a trail.
function routeLabel(path) {
  return path.split('/').map((part, i, parts) => {
    if (!part || part === '#' || part === '#!') return part
    if (/^(users?|accounts?|profiles?|members?)$/i.test(parts[i - 1])) return ':id'
    return /^[a-z_-]{1,36}#?!?$/i.test(part) ? part : ':id'
  }).join('/').slice(0, 120)
}

async function persist() {
  if (Object.keys(buffers).length) await chrome.storage.session.set({ actionTrails: buffers })
  else await chrome.storage.session.remove('actionTrails')
}

export async function expireTrails() {
  const now = Date.now()
  for (const [id, buffer] of Object.entries(buffers)) {
    buffer.steps = recent(buffer.steps, now)
    if (!buffer.steps.length) delete buffers[id]
  }
  await persist()
  if (Object.keys(buffers).length) await chrome.alarms.create(expiry, { when: now + lifetime })
}

export async function forgetTrails(tabId, origin, before = Infinity) {
  let changed = false
  for (const [id, buffer] of Object.entries(buffers)) {
    if (tabId != null && id !== String(tabId)) continue
    if (origin && buffer.origin !== origin) continue
    buffer.steps = buffer.steps.filter(step => step.timestamp >= before)
    if (!buffer.steps.length) delete buffers[id]
    changed = true
  }
  if (changed) await persist()
}

export async function rememberStep(tabId, origin, page, step) {
  const previous = buffers[tabId]?.origin === origin ? buffers[tabId] : undefined
  const steps = previous ? recent(previous.steps, Date.now()) : []
  // A click can synchronously push a new route. Only a navigation notification
  // can introduce a page row, never the URL read after the click handler ran.
  const label = step ? previous?.page : routeLabel(page)
  if (step) {
    steps.push(step)
    steps.sort((a, b) => a.timestamp - b.timestamp)
  } else {
    if (steps.length && previous.page === label) return
    steps.push({ action: 'page', label, timestamp: Date.now() })
  }
  const empty = !Object.keys(buffers).length
  buffers[tabId] = { origin, page: label, steps: steps.slice(-maxSteps) }
  if (empty) await chrome.alarms.create(expiry, { when: Date.now() + lifetime })
  await persist()
}

export function trailAt(tabId, origin, at, pinned = []) {
  const buffer = buffers[tabId]
  const live = buffer?.origin === origin ? recent(buffer.steps, at) : []
  if (!pinned.length) return live
  // A redirect may have supplied a later context. A slow response may have
  // outlived the rolling window. Keep only steps at the original request start.
  const start = recent(pinned, at)
  if (!live.length) return start
  const last = start.at(-1)
  if (!last || live[0].timestamp <= start[0].timestamp) return live
  return start.concat(live.filter(step => step.timestamp > last.timestamp)).slice(-maxSteps)
}
