import { eventRequest } from './cloud-sites.js'

// Only the panel's existing, validated debug list is inspected here. It is
// newest first. Pin one sample per type so a click cannot silently move to
// another request while the application is busy.
export function healthSnapshot(page, debug) {
  const active = !!(debug?.ready && page?.documentId && page.documentId === debug.documentId)
  const samples = new Map()
  const filters = new Map()
  const result = { active, samples, filters }
  if (!active) return result

  const ids = page.ids
  const context = ids && { ...ids, site: page.console }
  result.lost = debug.lost
  for (const event of debug.events) {
    if (event.reason) {
      // Dropped projections carry no app, session, view or event ID.
      // Keep their counts separate from all five identified samples.
      const group = filters.get(event.reason) ?? new Map()
      group.set(event.type, (group.get(event.type) ?? 0) + 1)
      filters.set(event.reason, group)
      continue
    }
    if (!event.ids || !ids) {
      result.incomplete = true
      continue
    }
    const { appId, sessionId, viewId, site } = event.ids
    if (appId !== ids.appId || (site && page.console && site !== page.console)) {
      result.otherApp = true
      continue
    }
    if (sessionId !== ids.sessionId || viewId !== ids.viewId) {
      result.otherView = true
      continue
    }
    if (samples.has(event.type)) continue
    const precise = !!eventRequest(event, context)
    samples.set(event.type, { event, precise })
    result.sampleRate ??= event.sampleRate
  }
  return result
}

export function intakeState(http) {
  if (http == null) return 'unseen'
  if (http === 0) return 'hidden'
  if (http >= 400) return 'failed'
  return http >= 200 && http < 300 ? 'ok' : 'unconfirmed'
}
