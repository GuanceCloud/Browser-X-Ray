import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import test from 'node:test'
import { chromium } from 'playwright'

const origin = 'https://shop.test'
const site = 'https://cn3-console.guance.com'
const wksp = 'wksp_01234abc'
const sdkBundle = process.env.XRAY_RUM_SDK
const query = href => Buffer.from(new URL(href).searchParams.get('query').slice(4), 'base64url').toString()

async function open(t, beforeEnable) {
  const extension = resolve(process.env.XRAY_EXTENSION || '.')
  const executablePath = process.env.CHROME_PATH
  const context = await chromium.launchPersistentContext('', {
    ...(executablePath ? { executablePath } : { channel: 'chromium' }),
    ignoreDefaultArgs: ['--disable-extensions'],
    args: [
      '--disable-features=DisableLoadExtensionCommandLineSwitch,DisableDisableExtensionsExceptCommandLineSwitch,DisableExtensionsExceptCommandLineSwitch',
      '--disable-extensions-except=' + extension, '--load-extension=' + extension
    ]
  })
  t.after(() => context.close())
  context.setDefaultTimeout(7500)
  const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker')
  // No customer endpoints, authentication, or intake requests leave this profile.
  await context.route(/^https?:/, async route => {
    const req = route.request()
    const path = new URL(req.url()).pathname
    if (req.resourceType() === 'document') return route.fulfill({ contentType: 'text/html', body:
      '<!doctype html><title>Orders</title><button>Save</button>' })
    if (req.resourceType() === 'script') return route.fulfill({ contentType: 'application/javascript', body: '' })
    if (path === '/api/parallel') await new Promise(resolve => setTimeout(resolve, 110))
    return route.fulfill({ status: path.includes('failed') || path === '/api/parallel' ? 500 : 200,
      headers: { 'Access-Control-Allow-Origin': '*', 'Timing-Allow-Origin': '*' },
      contentType: 'application/json', body: '{"ok":true}' })
  })
  const app = context.pages()[0] || await context.newPage()
  await app.goto(origin + '/orders')
  await beforeEnable?.(app)
  await worker.evaluate(({ origin, site, wksp }) => chrome.storage.local.set({
    language: 'zh', guanceTargets: { [origin + '/shop']: { [site]: { site, workspace: wksp }, manual: { site, workspace: wksp } } }
  }), { origin, site, wksp })
  const panel = await context.newPage()
  const errors = []
  panel.on('pageerror', e => errors.push(e.message))
  t.after(() => assert.deepEqual(errors, []))
  await panel.setViewportSize({ width: 320, height: 800 })
  await panel.goto('chrome-extension://' + new URL(worker.url()).host + '/panel.html')
  await app.bringToFront()
  await panel.click('#toggle-site')
  await panel.locator('#pause-capture').waitFor()
  return { app, panel, worker, context }
}

test('RUM debug is opt-in, document-bound and temporary', async t => {
  const { app, panel, worker, context } = await open(t)
  await panel.focus('#incidents-tab')
  await panel.keyboard.press('End')
  await panel.locator('#debug-intro').waitFor()
  await panel.click('#debug-start')
  await panel.locator('#debug-notice').filter({ hasText: '未检测到' }).waitFor()
  await app.evaluate(() => {
    const ctx = { appId: 'shop', sessionId: 'session', viewId: 'list' }
    window.DATAFLUX_RUM = {
      getInternalContext: () => ({ application: { id: ctx.appId }, session: { id: ctx.sessionId }, view: { id: ctx.viewId } }),
      getDebugSession() {}, addDebugSession() { throw Error('legacy method called') }, clearDebugSession() {}
    }
    window.emit = (event, value) => window.listener?.({ ...ctx, date: Date.now(), ...event }, obj => value === obj)
  })
  await panel.click('#debug-start')
  await panel.locator('#debug-notice').filter({ hasText: '旧版 SDK' }).waitFor()
  await app.evaluate(() => {
    Object.assign(window.DATAFLUX_RUM, {
      getDebugSession: () => !!window.listener,
      addDebugSession: fn => { if (!window.listener) { window.listener = fn; return true } },
      clearDebugSession: fn => { if (window.listener === fn) window.listener = undefined }
    })
    window.listener = () => {}
  })
  await panel.click('#debug-start')
  await panel.locator('#debug-notice').filter({ hasText: '已有调试会话' }).waitFor()
  assert.equal(await app.evaluate(() => window.DATAFLUX_RUM.getDebugSession()), true)
  await app.evaluate(() => { window.listener = null })
  await panel.click('#debug-start')
  await panel.locator('#debug-live').waitFor()
  await app.evaluate(async () => {
    window.emit({ type: 'view', id: 'list', name: '/orders?password=PRIVATE' })
    window.emit({ type: 'long_task', id: 'task', duration: 75000000 })
    window.emit({ type: 'action', id: 'click', actionId: 'click', name: 'Save', context: { coupon: 'NOT_OPTED_IN', token: 'PRIVATE' } })
    window.emit({ type: 'action', id: 'hidden', name: 'PRIVATE', reason: 'beforeSend' })
    window.emit({ type: 'error', id: 'hidden', reason: 'session', context: { key: 'PRIVATE' } })
    const response = await fetch('/api/failed?type=one')
    window.emit({ type: 'resource', id: 'order-resource', name: '/api/failed', status: 500,
      traceId: 'trace-1', actionId: 'click', duration: 60031000000, method: 'GET' }, response)
    const error = new TypeError('synthetic')
    setTimeout(() => { throw error }, 10)
    setTimeout(() => window.emit({ type: 'error', id: 'error-1', name: 'TypeError' }, error), 30)
  })
  const resource = panel.locator('.debug-event[data-type=resource]')
  await resource.locator('summary').click()
  await resource.locator('a.guance-link[data-target=resource]').waitFor()
  await panel.locator('#debug-app').filter({ hasText: 'shop' }).waitFor()
  await app.evaluate(() => fetch('/v1/write/rum', { method: 'POST' }).then(r => r.text()))
  await panel.locator('#debug-intake').filter({ hasText: 'HTTP 200' }).waitFor()
  assert.match(await resource.innerText(), /60\.031 s/)
  assert.equal(query(await resource.locator('a[data-target=resource]').getAttribute('href')), 'resource_id:order-resource')
  assert.equal(query(await resource.locator('a[data-target=trace]').getAttribute('href')), 'trace_id:trace-1')
  assert.equal(query(await resource.locator('a[data-target=action]').getAttribute('href')), 'action_id:click')
  await panel.locator('.debug-event[data-type=action] summary').click()
  await panel.locator('.debug-event .debug-fields').filter({ hasText: 'coupon' }).waitFor()
  assert.doesNotMatch(await panel.locator('#debug-live').innerText(), /PRIVATE|NOT_OPTED_IN|token/)
  await panel.selectOption('#debug-type', 'filtered')
  assert.equal(await panel.locator('#debug-events .filtered').count(), 2)
  await panel.selectOption('#debug-type', '')
  await panel.fill('#debug-search', 'order-resource')
  assert.equal(await panel.locator('#debug-events > *').count(), 1)
  await worker.evaluate(() => chrome.storage.local.set({ language: 'en' }))
  await resource.locator('a[data-target=resource]').filter({ hasText: 'This resource' }).waitFor()
  assert.equal(await panel.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
  await panel.click('#incidents-tab')
  const request = panel.locator('#events .rum').filter({ hasText: 'order-resource' })
  await request.locator('summary').click()
  assert.equal(query(await request.locator('a[data-target=resource]').getAttribute('href')), 'resource_id:order-resource')
  await panel.locator('#events .rum').filter({ hasText: 'error-1' }).locator('summary').click()
  assert.equal(query(await panel.locator('#events a[data-target=error]').getAttribute('href')), 'error_id:error-1')
  const stored = await worker.evaluate(async () => [await chrome.storage.session.get(null), await chrome.storage.local.get(null)])
  assert.doesNotMatch(JSON.stringify(stored), /coupon|PRIVATE|NOT_OPTED_IN|beforeSend|sampleRate/)
  await panel.click('#rum-debug-tab')
  await panel.fill('#debug-search', '')
  await panel.click('#debug-clear')
  await panel.locator('#debug-empty').waitFor()
  await app.evaluate(() => {
    for (let n = 0; n < 105; n++) window.emit({ type: 'action', id: 'step' + n, name: 'step' + n })
  })
  await panel.locator('#debug-count').filter({ hasText: '5 evicted' }).waitFor()
  assert.equal(await panel.locator('#debug-events .debug-event').count(), 100)
  await panel.click('#debug-stop')
  await app.waitForFunction(() => !window.listener)
  assert.equal(await panel.locator('#debug-events > *').count(), 0)
  await panel.check('#debug-values')
  await panel.click('#debug-start')
  await panel.locator('#debug-live').waitFor()
  await app.evaluate(() => window.emit({ type: 'action', name: 'Buy', context: {
    amount: 4, stage: 'checkout', nested: { value: 'PRIVATE' }, secret: 'PRIVATE', accessToken: 'PRIVATE', link: 'https://test/?q=PRIVATE'
  } }))
  await panel.locator('.debug-event summary').click()
  await panel.locator('.debug-fields').filter({ hasText: 'checkout' }).waitFor()
  assert.doesNotMatch(await panel.locator('#debug-live').innerText(), /PRIVATE|accessToken|secret/)
  await panel.click('#pause-capture')
  await app.waitForFunction(() => !window.listener)
  await panel.locator('#debug-start:disabled').waitFor()
  await panel.click('#pause-capture')
  await panel.click('#debug-start')
  await app.waitForFunction(() => !!window.listener)
  await app.evaluate(() => window.emit({ type: 'action', name: 'Search', actionId: 'search-id' }))
  await panel.selectOption('#debug-type', 'action')
  await panel.fill('#debug-search', 'search-id')
  const search = panel.locator('.debug-event[data-type=action]')
  await search.locator('summary').click()
  const jump = search.locator('.guance-link[data-target=action]')
  const href = await jump.getAttribute('href')
  const [viewer] = await Promise.all([context.waitForEvent('page'), jump.click()])
  await viewer.waitForURL(href)
  await viewer.bringToFront()
  await panel.locator('#site').filter({ hasText: new URL(site).host }).waitFor()
  await app.waitForFunction(() => !window.listener)
  assert.equal(await panel.locator('#debug-events > *').count(), 0)
  assert.equal(await panel.inputValue('#debug-search'), '')
  assert.equal(await panel.inputValue('#debug-type'), '')
  await worker.evaluate(() => chrome.storage.local.set({ language: 'zh' }))
  await app.bringToFront()
  await jump.filter({ hasText: '操作' }).waitFor()
  assert.equal(await jump.getAttribute('href'), href)
  assert.equal(await panel.inputValue('#debug-search'), 'search-id')
  assert.equal(await panel.inputValue('#debug-type'), 'action')
  assert.equal(await panel.locator('#rum-debug-tab').getAttribute('aria-selected'), 'true')
  await app.evaluate(() => window.emit({ type: 'resource', name: '/returned', id: 'returned' }))
  await panel.locator('#debug-count').filter({ hasText: '已采集 2' }).waitFor()
  assert.equal(await panel.locator('#debug-events > *').count(), 1)
  await panel.fill('#debug-search', '')
  await panel.selectOption('#debug-type', '')
  await panel.locator('.debug-event').filter({ hasText: '/returned' }).waitFor()
  assert.doesNotMatch(JSON.stringify(await worker.evaluate(() => chrome.storage.session.get(null))), /search-id|returned/)
  const other = await context.newPage()
  await other.goto('https://another.test/')
  await app.waitForFunction(() => !window.listener)
  assert.equal(await panel.locator('#debug-events > *').count(), 0)
  await app.bringToFront()
  await jump.waitFor()
  await app.waitForFunction(() => !!window.listener)
  await panel.close()
  await app.waitForFunction(() => !window.listener, null, { timeout: 9000 })
})

function mockSdk() {
  window.DATAFLUX_RUM = {
    getInternalContext: () => ({ application: { id: 'shop' }, session: { id: 'same' }, view: { id: 'orders' } }),
    getDebugSession: () => !!window.listener,
    addDebugSession: fn => { window.listener = fn; return true },
    clearDebugSession: fn => { if (window.listener === fn) window.listener = undefined }
  }
  window.emit = name => window.listener?.({
    type: 'action', date: Date.now(), name, appId: 'shop', sessionId: 'same', viewId: 'orders', actionId: name
  })
}

test('same-URL tabs keep separate lists and a replaced document cannot inherit debugging', async t => {
  const { app, panel, context } = await open(t, page => page.evaluate(mockSdk))
  await panel.click('#rum-debug-tab')
  await panel.click('#debug-start')
  await panel.locator('#debug-live').waitFor()
  await app.evaluate(() => window.emit('first-tab'))
  // Switch before the SDK micro-batch has necessarily reached the panel.
  const second = await context.newPage()
  await second.addInitScript(mockSdk)
  await second.goto(app.url())
  await app.waitForFunction(() => !window.listener)
  await panel.locator('#site').filter({ hasText: 'shop.test' }).waitFor()
  await panel.click('#rum-debug-tab')
  await panel.locator('#debug-intro').waitFor()
  assert.equal(await second.evaluate(() => !!window.listener), false)
  await panel.click('#debug-start')
  await panel.locator('#debug-live').waitFor()
  await second.evaluate(() => window.emit('second-tab'))
  const events = panel.locator('#debug-events')
  await events.filter({ hasText: 'second-tab' }).waitFor()
  assert.doesNotMatch(await events.innerText(), /first-tab/)
  await app.bringToFront()
  await events.filter({ hasText: 'first-tab' }).waitFor()
  assert.doesNotMatch(await events.innerText(), /second-tab/)
  await second.waitForFunction(() => !window.listener)
  await second.reload()
  await second.bringToFront()
  await panel.locator('#debug-notice').filter({ hasText: '页面已更新' }).waitFor()
  assert.equal(await second.evaluate(() => !!window.listener), false)
  assert.equal(await events.locator('> *').count(), 0)
  await app.bringToFront()
  await events.filter({ hasText: 'first-tab' }).waitFor()
  await panel.click('#debug-stop')
  await second.bringToFront()
  await panel.locator('#incidents-tab[aria-selected=true]').waitFor()
  await app.bringToFront()
  await panel.click('#rum-debug-tab')
  await panel.locator('#debug-start').waitFor()
  assert.equal(await app.evaluate(() => !!window.listener), false)
})

test('SDK events wake the panel even when its own timers are throttled', async t => {
  const { app, panel } = await open(t, page => page.evaluate(mockSdk))
  await panel.click('#rum-debug-tab')
  await panel.click('#debug-start')
  await panel.locator('#debug-live').waitFor()
  // No panel timeout can fire during this sequence. A fixed poll loop stalls
  // after its first read, even if the SDK delivers the next event immediately.
  await panel.evaluate(() => {
    window.resumeTimers = window.setTimeout
    window.setTimeout = () => 0
    window.delays = []
    const list = document.querySelector('#debug-events')
    new MutationObserver(() => {
      const stamp = Number(list.querySelector('.debug-name')?.textContent)
      if (stamp) window.delays.push(Date.now() - stamp)
    }).observe(list, { childList: true })
  })
  for (let n = 1; n <= 5; n++) {
    await app.evaluate(() => window.emit(String(Date.now())))
    await panel.locator('#debug-count').filter({ hasText: '已采集 ' + n + ' · 已过滤 0 · 最近收到' }).waitFor()
  }
  const delays = await panel.evaluate(() => {
    window.setTimeout = window.resumeTimers
    return window.delays
  })
  assert.equal(delays.length, 5)
  t.diagnostic('SDK callback to panel DOM (ms): ' + delays.join(', '))
  await panel.click('#debug-clear')
  await panel.locator('#debug-empty').waitFor()
  assert.doesNotMatch(await panel.locator('#debug-count').innerText(), /最近收到/)
  await app.evaluate(() => window.emit('after-clear'))
  await panel.locator('.debug-event').filter({ hasText: 'after-clear' }).waitFor()
  assert.equal(await panel.locator('.debug-event').count(), 1)
})

// Run against an actual local production build with XRAY_RUM_SDK=/.../dataflux-rum.js.
// The extension itself never bundles, downloads or initializes the customer's SDK.
async function initSdk(app) {
  await app.addScriptTag({ path: resolve(sdkBundle) })
  await app.evaluate(() => {
    window.observed = []
    window.DATAFLUX_RUM.init({
      applicationId: 'shop', datakitOrigin: location.origin, service: 'web-store', env: 'staging', version: '1.7',
      sessionSampleRate: 100, sessionReplaySampleRate: 0, sessionReplayOnErrorSampleRate: 0,
      allowedTracingUrls: [location.origin + '/api/'], tracingSampleRate: 100, compressIntakeRequests: false,
      beforeSend(event) {
        const part = event[event.type]
        window.observed.push({ type: event.type, id: part.id, path: part.url_path, trace: event._gc.trace_id,
          name: part.target?.name, error: part.type, view: event.view.id })
        if (part.target?.name === 'filter-me') return false
      }
    })
  })
  await app.waitForFunction(() => !!window.DATAFLUX_RUM.getInternalContext()?.view?.id)
}

if (sdkBundle) {
  test('Browser SDK and X-Ray agree on event IDs, with no path-based guesses', t => checkSdk(t, false))
  test('Browser SDK and X-Ray also agree when capture starts after SDK init', t => checkSdk(t, true))
}

async function checkSdk(t, sdkFirst) {
  const { app, panel, worker } = await open(t, sdkFirst ? initSdk : undefined)
  await panel.click('#recall-tab')
  await panel.click('#enable-recall')
  await panel.locator('#recall-controls').waitFor()
  if (!sdkFirst) await initSdk(app)
  assert.equal(await app.evaluate(() => window.DATAFLUX_RUM.getDebugSession()), false)
  await panel.click('#rum-debug-tab')
  await panel.check('#debug-values')
  await panel.click('#debug-start')
  await panel.locator('#debug-live').waitFor()
  await app.evaluate(async () => {
    const sdk = window.DATAFLUX_RUM
    sdk.addAction('Save order', { stage: 'checkout', password: 'PRIVATE', nested: { data: 'PRIVATE' } })
    sdk.addAction('filter-me', { tag: 'PRIVATE' })
    await fetch('/api/failed?token=PRIVATE', { method: 'POST', body: '{}' }).then(r => r.text())
    await fetch('/api/success').then(r => r.json())
    await new Promise(resolve => {
      const xhr = new XMLHttpRequest()
      xhr.open('GET', '/api/failed-xhr')
      xhr.addEventListener('loadend', resolve)
      xhr.send()
    })
    await Promise.all([1, 2].map(() => fetch('/api/parallel').then(r => r.text())))
    setTimeout(() => { throw new TypeError('synthetic') }, 10)
    setTimeout(() => { Promise.reject(new RangeError('promise failed')) }, 20)
    setTimeout(() => { const now = performance.now(); while (performance.now() - now < 80) {} }, 50)
  })
  await panel.locator('.debug-event[data-type=error]').first().waitFor()
  await panel.locator('.debug-event[data-type=long_task]').first().waitFor()
  await app.evaluate(() => history.pushState({}, '', '/details'))
  await panel.locator('.debug-event[data-type=view]').filter({ hasText: '/details' }).first().waitFor()
  const observed = await app.evaluate(() => window.observed)
  const byPath = path => observed.find(e => e.path === path)
  const failure = byPath('/api/failed')
  const incident = observed.find(e => e.type === 'error' && e.error === 'TypeError')
  const rejection = observed.find(e => e.type === 'error' && e.error === 'RangeError')
  const records = await worker.evaluate(async () => {
    const all = await chrome.storage.session.get(null)
    const events = Object.entries(all).filter(([k]) => k.startsWith('tab:')).flatMap(([, v]) => v)
    const recall = Object.entries(all).filter(([k]) => k.startsWith('recall:') && k !== 'recall:index').map(([, v]) => JSON.parse(v))
    return { events, recall }
  })
  for (const path of ['/api/failed', '/api/failed-xhr', '/api/success']) {
    const expected = byPath(path).id
    assert.equal(records.recall.find(e => e.url.endsWith(path))?.rum.resourceId, expected, path)
    if (!path.endsWith('success')) assert.equal(records.events.find(e => e.url?.endsWith(path))?.rum.resourceId, expected)
  }
  assert.equal(records.events.find(e => e.kind === 'error' && e.message.includes('synthetic'))?.rum.errorId, incident.id)
  assert.equal(records.events.find(e => e.errorType === 'unhandledrejection')?.rum.errorId, rejection.id)
  const parallel = records.recall.filter(e => e.url.endsWith('/api/parallel'))
  assert.equal(parallel.length, 2)
  assert.ok(parallel.every(e => !e.rum?.resourceId))
  const targets = [
    ['resource', failure, 'resource_id'], ['error', incident, 'error_id'],
    ['view', observed.find(e => e.type === 'view' && e.id !== failure.view), 'view_id'],
    ['action', observed.find(e => e.name === 'Save order'), 'action_id'],
    ['long_task', observed.find(e => e.type === 'long_task'), 'long_task_id']
  ]
  for (const [type, event, field] of targets) {
    await panel.fill('#debug-search', event.id)
    const card = panel.locator('.debug-event[data-type=' + type + ']').first()
    await card.locator('summary').click()
    const link = card.locator('a.guance-link[data-target=' + type + ']')
    await link.waitFor()
    assert.equal(query(await link.getAttribute('href')), field + ':' + event.id)
    assert.match(await card.innerText(), /web-store/)
    assert.match(await card.innerText(), /100%/)
    if (type === 'resource') {
      assert.ok(failure.trace)
      assert.equal(query(await card.locator('a[data-target=trace]').getAttribute('href')), 'trace_id:' + failure.trace)
    }
    if (type === 'action') assert.match(await card.innerText(), /checkout/)
  }
  await panel.fill('#debug-search', '')
  assert.match(await panel.locator('#debug-events').innerText(), /beforeSend/)
  assert.doesNotMatch(await panel.locator('#debug-events').innerText(), /PRIVATE|filter-me/)
  await panel.click('#debug-stop')
  await app.waitForFunction(() => !window.DATAFLUX_RUM.getDebugSession())
  await app.evaluate(() => window.DATAFLUX_RUM.addAction('after-stop'))
  assert.equal(await app.evaluate(() => window.observed.some(e => e.name === 'after-stop')), true)
}
