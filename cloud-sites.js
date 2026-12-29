// Only a registered distribution supplies these values. Ordinary installs,
// manual links and page-supplied URLs cannot opt into sending credentials.
export const deployments = []

const origin = value => {
  try {
    const url = new URL(value)
    return url.protocol === 'https:' && url.origin === value && url.port !== '0' &&
      url.hostname.length <= 253 && url.hostname.split('.').every(label =>
        /^[a-z0-9-]{1,63}$/.test(label) && !label.startsWith('-') && !label.endsWith('-'))
  } catch { return false }
}

export function validateDeployments(rows) {
  const consoles = new Set()
  const intakes = new Set()
  if (!Array.isArray(rows) || !rows.length) throw new Error('Missing Browser X-Ray site registrations')
  for (const row of rows) {
    if (!row || Object.keys(row).sort().join() !== 'api,clientId,console,intakes,redirectUri,siteId' ||
        ![row.clientId, row.siteId].every(id => typeof id === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(id)) ||
        /^all$/i.test(row.siteId) || !origin(row.console) || !origin(row.api) || consoles.has(row.console) ||
        typeof row.redirectUri !== 'string' ||
        !/^https:\/\/[a-p]{32}\.chromiumapp\.org\/browser-xray$/.test(row.redirectUri) ||
        !Array.isArray(row.intakes) || !row.intakes.length) throw new Error('Invalid Browser X-Ray site registration')
    consoles.add(row.console)
    for (const intake of row.intakes) {
      if (!origin(intake) || intakes.has(intake)) throw new Error('Invalid or ambiguous RUM intake')
      intakes.add(intake)
    }
  }
  return rows
}

export function activeSites() {
  if (!deployments.length) return []
  try {
    const callback = chrome.identity.getRedirectURL('browser-xray')
    return validateDeployments(deployments).filter(row => row.redirectUri === callback)
  } catch { return [] }
}

export const sites = activeSites()
export const consentPath = '/browser-xray/authorize'

// Keep exclusions limited to the console's actual authorization route and locales.
export const consentPaths = ['', '/zh', '/zh-Hant', '/en', '/id', '/ja', '/ko']
  .flatMap(prefix => [prefix + consentPath, prefix + consentPath + '/'])

const consentPathSet = new Set(consentPaths)
export function isConsentPage(url) {
  return consentPathSet.has(url.pathname) && sites.some(site => site.console === url.origin)
}

export function eventRequest(event, context) {
  const field = { view: 'viewId', action: 'actionId', resource: 'resourceId', error: 'errorId', long_task: 'longTaskId' }[event.type]
  const ids = event.ids
  const id = field && ids?.[field]
  if (event.reason || !ids || ids.appId !== context.appId ||
      (ids.site ? ids.site !== context.site : ids.sessionId !== context.sessionId || ids.viewId !== context.viewId) ||
      typeof id !== 'string' || !/^[a-zA-Z0-9_][a-zA-Z0-9._:-]{0,127}$/.test(id) ||
      !Number.isSafeInteger(event.date) || event.date < 1e12 || event.date >= 1e13) return
  return { capability: 'rum.event.check', eventType: event.type, eventId: id, occurredAtMs: event.date }
}

export const retryOffsets = [0, 15, 45, 90]
export function nextAttempt(start, now, afterSeconds = 0) {
  const earliest = now + afterSeconds * 1000
  return retryOffsets.map(seconds => start + seconds * 1000).find(at => at > now && at >= earliest)
}
