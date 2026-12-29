import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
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
  await resource.locator('a.console-link[data-target=resource]').waitFor()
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
  const jump = search.locator('.console-link[data-target=action]')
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

test('hidden debug lists do no DOM work and catch up on return, including from saved snapshots', async t => {
  const { app, panel } = await open(t, page => page.evaluate(mockSdk))
  await panel.click('#rum-debug-tab')
  await panel.click('#debug-start')
  await panel.locator('#debug-live').waitFor()
  await app.evaluate(() => window.emit('keep-open'))
  await panel.locator('.debug-event summary').click()
  await panel.selectOption('#debug-type', 'action')
  await panel.click('#analysis-tab')
  await panel.locator('#analysis-list summary').first().waitFor()
  await panel.evaluate(() => {
    window.listWrites = 0
    const observer = new MutationObserver(() => window.listWrites++)
    for (const id of ['debug-events', 'debug-empty', 'debug-count']) {
      observer.observe(document.getElementById(id), { childList: true, subtree: true })
    }
  })
  await app.evaluate(() => { for (let i = 0; i < 20; i++) window.emit('background-' + i) })
  await panel.locator('#analysis-refresh.new').waitFor()
  await panel.click('#analysis-refresh')
  await panel.locator('#analysis-list summary', { hasText: 'background-19' }).waitFor()
  assert.equal(await panel.evaluate(() => window.listWrites), 0)
  await panel.click('#rum-debug-tab')
  assert.equal(await panel.locator('#debug-events .debug-event').count(), 21)
  assert.equal(await panel.inputValue('#debug-type'), 'action')
  assert.match(await panel.locator('.debug-event[open]').innerText(), /keep-open/)
  await panel.click('#history-toggle')
  await panel.locator('#history').waitFor()
  await panel.evaluate(() => { window.listWrites = 0 })
  await app.evaluate(() => { for (let i = 0; i < 105; i++) window.emit('recent-' + i) })
  await panel.waitForTimeout(550)
  assert.equal(await panel.evaluate(() => window.listWrites), 0)
  await panel.click('#history-toggle')
  await panel.locator('#debug-count').filter({ hasText: '已移除 26' }).waitFor()
  assert.equal(await panel.locator('.debug-event').count(), 100)
  assert.match(await panel.locator('#debug-events').innerText(), /recent-104/)
  assert.doesNotMatch(await panel.locator('#debug-events').innerText(), /keep-open|background-/)
})

test('hidden debugging forwards a matched resource before a quick reload, even behind a queued action', async t => {
  const { app, panel } = await open(t, page => page.evaluate(mockSdk))
  await panel.click('#recall-tab')
  await panel.click('#enable-recall')
  await panel.locator('#recall-controls').waitFor()
  await panel.click('#rum-debug-tab')
  await panel.click('#debug-start')
  await panel.locator('#debug-live').waitFor()
  await panel.click('#analysis-tab')
  await panel.locator('#analysis-refresh:enabled').waitFor()
  // Finish the first foreground read so the next batch starts hidden.
  await app.evaluate(() => window.emit('warmup'))
  await panel.locator('#analysis-refresh.new').waitFor()
  await panel.click('#incidents-tab')
  await app.evaluate(async () => {
    const response = await fetch('/api/failed-before-reload')
    window.emit('checkout')
    window.listener({
      type: 'resource', date: Date.now(), id: 'before-reload-id', status: response.status,
      appId: 'shop', sessionId: 'same', viewId: 'orders'
    }, value => value === response)
    // Reload between the normal 24 ms delivery and the deferred 400 ms batch.
    await new Promise(resolve => setTimeout(resolve, 180))
  })
  await app.reload()
  await panel.locator('#events .rum', { hasText: 'before-reload-id' }).waitFor({ state: 'attached' })
  await panel.click('#recall-tab')
  await panel.locator('#recall-events .rum', { hasText: 'before-reload-id' }).waitFor({ state: 'attached' })
})

test('SPA navigation preserves analysis filters and the open report, a new document clears both', async t => {
  const { app, panel } = await open(t)
  const preview = panel.locator('#analysis-preview textarea')
  for (const paused of [false, true]) {
    if (paused) {
      await panel.click('#pause-capture')
      await panel.locator('#pause-capture[title="继续采集"]').waitFor()
      await app.evaluate(() => {
        window.sdkReads = 0
        window.DATAFLUX_RUM = { getInternalContext() { window.sdkReads++ } }
      })
    }
    await panel.click('#analysis-tab')
    await panel.click('[data-filter=issue]')
    for (const op of ['pushState', 'replaceState', 'hash']) {
      await panel.click('#analysis-report')
      const text = await preview.inputValue()
      await app.evaluate(op => {
        if (op === 'hash') location.hash = '#/cart'
        else history[op]({}, '', op === 'pushState' ? '/cart' : '/checkout')
      }, op)
      await panel.locator('#analysis-refresh.new').waitFor()
      assert.equal(await preview.inputValue(), text)
      assert.equal(await panel.locator('[data-filter=issue]').getAttribute('aria-pressed'), 'true')
      if (op !== 'hash') {
        await panel.keyboard.press('Escape')
        await panel.click('#analysis-refresh')
        await panel.locator('#analysis-refresh:not(.new):enabled').waitFor()
      }
    }
    if (paused) assert.equal(await app.evaluate(() => window.sdkReads), 0)
    await app.reload()
    await panel.locator('#incidents-tab[aria-selected=true]').waitFor()
    assert.equal(await preview.count(), 0)
    assert.equal(await panel.locator('#analysis').textContent(), '')
  }
})

test('a request can be filtered independently by action and by trace', async t => {
  const { app, panel } = await open(t, page => page.evaluate(mockSdk))
  await panel.click('#rum-debug-tab')
  await panel.click('#debug-start')
  await panel.locator('#debug-live').waitFor()
  await app.evaluate(() => {
    const resource = (id, actionId, traceId) => window.listener({
      appId: 'shop', sessionId: 'same', viewId: 'orders', type: 'resource', date: Date.now(),
      id, name: '/' + id, status: 200, actionId, traceId
    })
    resource('first', 'cart', 'trace-a')
    resource('second', 'cart', 'trace-b')
    resource('third', 'checkout', 'trace-a')
  })
  await panel.locator('#debug-count').filter({ hasText: '已采集 3' }).waitFor()
  await panel.click('#analysis-tab')
  const requests = panel.locator('#analysis-list [data-kind=request]')
  const first = requests.filter({ hasText: '/first' })
  for (const [key, name] of [['Action', '/second'], ['Trace', '/third']]) {
    await first.locator('summary').click()
    assert.equal(await panel.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
    await first.getByText('只看相同 ' + key + ' ID').click()
    assert.deepEqual((await requests.locator('.analysis-name').allTextContents()).sort(), ['/first', name])
    await panel.locator('.analysis-filters .analysis-text').click()
  }
})

test('browser long tasks during a pause stay out of the timeline and Markdown after resume', async t => {
  const { app, panel } = await open(t)
  const task = async ms => {
    await app.evaluate(ms => {
      document.querySelector('button').onclick = () => {
        const start = performance.now()
        while (performance.now() - start < ms) { /* one controlled browser long task */ }
      }
    }, ms)
    await app.click('button')
    return app.evaluate(ms => {
      const observer = new PerformanceObserver(() => {})
      observer.observe({ type: 'longtask', buffered: true })
      const entry = observer.takeRecords().findLast(item => item.duration >= ms)
      observer.disconnect()
      return new Date(performance.timeOrigin + entry.startTime).toISOString()
    }, ms)
  }
  const before = await task(80)
  await panel.click('#pause-capture')
  await panel.locator('#pause-capture[title="继续采集"]').waitFor()
  const paused = await task(215)
  await panel.click('#pause-capture')
  await panel.locator('#pause-capture[title="暂停采集"]').waitFor()
  const after = await task(125)
  await panel.click('#analysis-tab')
  await panel.click('[data-filter=long]')
  await panel.click('#analysis-report')
  const report = await panel.locator('#analysis-preview textarea').inputValue()
  assert.ok(report.includes(before) && report.includes(after))
  assert.ok(!report.includes(paused))
  assert.equal(await panel.locator('#analysis-list [data-kind=long_task]').count(),
    (report.match(/ · 长任务 · /g) || []).length)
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
  test('a real opaque HTTP 200 is neutral and hidden debugging still links failed requests', async t => {
    const { app, panel } = await open(t, initSdk)
    await panel.click('#rum-debug-tab')
    await panel.click('#debug-start')
    await panel.locator('#debug-live').waitFor()
    assert.deepEqual(await app.evaluate(async () => {
      const response = await fetch('https://cdn.test/opaque', { mode: 'no-cors' })
      return [response.type, response.status]
    }), ['opaque', 0])
    const resource = panel.locator('.debug-event', { hasText: '/opaque' })
    await resource.getByText('状态不可见').waitFor()
    assert.equal(await resource.locator('.debug-failed').count(), 0)
    await panel.click('#analysis-tab')
    const row = panel.locator('#analysis-list [data-kind=request]', { hasText: '/opaque' })
    await row.getByText('状态不可见').waitFor()
    assert.equal(await row.evaluate(el => el.classList.contains('issue')), false)
    await panel.click('#analysis-report')
    const text = await panel.locator('#analysis-preview textarea').inputValue()
    assert.match(text, /状态不可见/)
    assert.doesNotMatch(text, /网络错误/)
    await panel.keyboard.press('Escape')
    await panel.click('#incidents-tab')
    assert.equal(await app.evaluate(async () => (await fetch('/api/failed-hidden')).status), 500)
    await app.waitForFunction(() => window.observed.some(e => e.path === '/api/failed-hidden'))
    const id = await app.evaluate(() => window.observed.find(e => e.path === '/api/failed-hidden').id)
    await panel.locator('#events .rum', { hasText: id }).waitFor({ state: 'attached' })
    await panel.click('#rum-debug-tab')
    await panel.locator('.debug-event', { hasText: '/api/failed-hidden' }).waitFor()
  })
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
    const link = card.locator('a.console-link[data-target=' + type + ']')
    await link.waitFor()
    assert.equal(query(await link.getAttribute('href')), field + ':' + event.id)
    assert.match(await card.innerText(), /web-store/)
    assert.match(await card.innerText(), /100%/)
    if (type === 'resource') {
      assert.ok(failure.trace)
      assert.equal(query(await card.locator('a[data-target=trace]').getAttribute('href')), 'trace_id:' + failure.trace)
      assert.equal(query(await card.locator('a[data-target=logs]').getAttribute('href')), 'trace_id:' + failure.trace)
    }
    if (type === 'action') assert.match(await card.innerText(), /checkout/)
  }
  await panel.fill('#debug-search', '')
  assert.match(await panel.locator('#debug-events').innerText(), /beforeSend/)
  assert.doesNotMatch(await panel.locator('#debug-events').innerText(), /PRIVATE|filter-me/)
  await panel.click('#analysis-tab')
  const timeline = panel.locator('#analysis-list')
  await timeline.locator('.analysis-event').first().waitFor()
  const failed = timeline.locator('[data-kind=request]').filter({ has: panel.locator('.analysis-name', { hasText: /\/api\/failed$/ }) })
  assert.equal(await failed.count(), 1)
  await failed.locator('summary').click()
  assert.equal(query(await failed.locator('a[data-target=resource]').getAttribute('href')), 'resource_id:' + failure.id)
  assert.match(await failed.innerText(), /事件 ID 一致/)
  assert.match(await timeline.innerText(), /Save order/)
  assert.doesNotMatch(await timeline.innerText(), /PRIVATE|filter-me|beforeSend/)
  const js = timeline.locator('[data-kind=error]').filter({ hasText: 'synthetic' }).first()
  await js.locator('summary').click()
  assert.equal(query(await js.locator('a[data-target=error]').getAttribute('href')), 'error_id:' + incident.id)
  assert.equal(new URL(await js.locator('a[data-target=error_center]').getAttribute('href')).pathname, '/error/list')
  assert.equal(new URL(await js.locator('a[data-target=sourcemap]').getAttribute('href')).pathname, '/rum/sourcemap/shop')
  await panel.click('#analysis-report')
  const output = panel.locator('#analysis-preview textarea')
  assert.doesNotMatch(await output.inputValue(), /PRIVATE|synthetic|shop|click-1|guance\.com|wksp_/)
  await panel.check('#analysis-links')
  const linked = await output.inputValue()
  assert.match(linked, /wksp_01234abc/)
  assert.match(linked, /logIndi\/log\/all/)
  assert.match(linked, /rum\/sessionReplay/)
  assert.doesNotMatch(linked, /PRIVATE|synthetic|shop\.test/)
  await panel.uncheck('#analysis-links')
  assert.doesNotMatch(await output.inputValue(), /guance\.com|wksp_/)
  await panel.keyboard.press('Escape')
  await panel.click('#rum-debug-tab')
  assert.equal(await app.evaluate(() => !!window.DATAFLUX_RUM.getDebugSession()), true)
  await panel.click('#debug-stop')
  await app.waitForFunction(() => !window.DATAFLUX_RUM.getDebugSession())
  await app.evaluate(() => window.DATAFLUX_RUM.addAction('after-stop'))
  assert.equal(await app.evaluate(() => window.observed.some(e => e.name === 'after-stop')), true)
}

test('analysis is opt-in and site scoped; it leaves the page and incident semantics intact without an SDK', async t => {
  const { app, panel, worker, context } = await open(t)
  const sent = []
  await context.route('**/api/quote*', async route => {
    sent.push(route.request().postData())
    return route.fulfill({ contentType: 'application/json', status: 200, headers: { 'X-Trace-Id': 'trace-abc' },
      body: '{"success":false,"code":410,"message":"PRIVATE_RESULT"}' })
  })
  const styles = panel.locator('link[href$="analysis.css"]')
  assert.equal(await styles.count(), 0)
  await panel.click('#analysis-tab')
  await panel.locator('.metric-cells').waitFor()
  await panel.locator('.analysis-rule button').click()
  await panel.check('#recall-trail-option')
  await panel.click('#enable-recall')
  await panel.locator('#recall-controls').waitFor()
  const call = async () => app.evaluate(async () => {
    const response = await fetch('/api/quote?x=PRIVATE', { method: 'POST', body: 'PRIVATE_PAYLOAD' })
    return [response.status, await response.json()]
  })
  await app.evaluate(() => {
    window.savedFetch = window.fetch
    window.savedXHR = window.XMLHttpRequest.prototype.send
    document.querySelector('button').onclick = () => {
      const t = performance.now()
      while (performance.now() - t < 130) { /* controlled long task */ }
      document.querySelector('button').textContent = 'Done'
    }
  })
  await app.locator('button').click()
  assert.deepEqual(await call(), [200, { success: false, code: 410, message: 'PRIVATE_RESULT' }])
  await panel.locator('#recall-events .event').first().waitFor()
  await panel.click('#analysis-tab')
  const quote = panel.locator('#analysis-list [data-kind=request]', { hasText: '/api/quote' })
  await quote.waitFor()
  assert.match(await quote.innerText(), /HTTP 200/)
  assert.doesNotMatch(await quote.innerText(), /业务异常|PRIVATE/)
  await panel.locator('#analysis-rule').selectOption('success')
  await quote.locator('.business-match').waitFor()
  assert.match(await quote.innerText(), /业务异常.*HTTP 200/s)
  assert.match(await quote.innerText(), /success = false/)
  assert.equal(await panel.locator('#analysis-list [data-kind=action]').filter({ hasText: /Save|Done/ }).count(), 1)
  assert.ok(await panel.locator('#analysis-list [data-kind=long_task]').count() >= 1)
  assert.match(await panel.locator('[data-metric=inp]').innerText(), /\d+ ms|[\d.]+ s/)
  assert.match(await panel.locator('[data-metric=cls]').innerText(), /\d\.\d{3}/)
  assert.equal(await panel.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0)
  assert.equal(await styles.count(), 1)
  await quote.locator('summary').click()
  await quote.locator('.rum-rows').waitFor()
  assert.match(await quote.innerText(), /trace-abc/)
  assert.equal(await quote.locator('a').count(), 0)
  await panel.locator('[data-filter=business]').click()
  assert.equal(await panel.locator('#analysis-list details').count(), 1)
  await panel.click('#analysis-report')
  const dialog = panel.locator('#analysis-preview')
  const plain = await dialog.locator('textarea').inputValue()
  assert.match(plain, /HTTP 200.*success = false/)
  assert.doesNotMatch(plain, /shop\.test|quote|PRIVATE|trace-abc|orders|https?:/)
  assert.ok(await dialog.locator('#analysis-links').isHidden())
  await panel.evaluate(() => Object.defineProperty(navigator.clipboard, 'writeText', {
    configurable: true, value: async text => { window.copiedReport = text }
  }))
  await dialog.getByText('复制', { exact: true }).click()
  assert.equal(await panel.evaluate(() => window.copiedReport), plain)
  const [download] = await Promise.all([panel.waitForEvent('download'), dialog.getByText('下载', { exact: true }).click()])
  assert.equal(await readFile(await download.path(), 'utf8'), plain)
  await panel.keyboard.press('Escape')
  await panel.click('#incidents-tab')
  assert.equal(await panel.locator('#events .event').count(), 0)
  await panel.click('#analysis-tab')
  await quote.locator('.business-match').waitFor()
  await panel.locator('#analysis-rule').selectOption('code200')
  await quote.locator('.business-match', { hasText: 'code = 410 ≠ 200' }).waitFor()
  await panel.emulateMedia({ colorScheme: 'dark' })
  await panel.selectOption('#language', 'en')
  await panel.locator('#analysis').getByText('Page performance', { exact: true }).waitFor()
  assert.equal(await panel.evaluate(() => document.documentElement.scrollWidth - innerWidth), 0)
  assert.doesNotMatch(await panel.locator('#analysis').innerText(), /业务异常|时间线|生成报告|良好/)
  assert.equal(await app.evaluate(() => window.savedFetch === window.fetch && window.savedXHR === XMLHttpRequest.prototype.send), true)
  assert.deepEqual(sent, ['PRIVATE_PAYLOAD'])
  await call()
  await panel.locator('#analysis-refresh.new').waitFor()
  assert.equal(await quote.count(), 1)
  await panel.click('#analysis-refresh')
  await quote.nth(1).waitFor()
  assert.equal(await quote.count(), 2)
  await panel.click('#pause-capture')
  await panel.locator('#analysis').waitFor({ state: 'hidden' })
  await panel.click('#analysis-tab')
  await panel.locator('.metric-cells').waitFor()
  assert.match(await panel.locator('[data-metric=lcp]').innerText(), /Paused/)
  await panel.click('#pause-capture')
  await panel.locator('#analysis').waitFor({ state: 'hidden' })
  await panel.click('#analysis-tab')
  await quote.first().waitFor()
  await panel.click('#analysis-report')
  const next = await context.newPage()
  await next.goto('https://other.test/shop')
  await next.bringToFront()
  await panel.locator('#toggle-site').waitFor()
  assert.equal(await panel.locator('#analysis').textContent(), '')
  await panel.click('#toggle-site')
  await panel.click('#recall-tab')
  await panel.click('#enable-recall')
  await panel.click('#analysis-tab')
  assert.equal(await panel.locator('#analysis-rule').inputValue(), '')
  assert.equal(await quote.count(), 0)
  await app.bringToFront()
  await panel.locator('#site').filter({ hasText: 'shop.test' }).waitFor()
  await panel.click('#analysis-tab')
  await quote.first().waitFor()
  assert.equal(await panel.locator('#analysis-rule').inputValue(), 'code200')
  await panel.click('#recall-tab')
  await panel.locator('#recall-options summary').click()
  await panel.click('#disable-recall')
  await panel.click('#confirm-action')
  await panel.locator('#recall-intro').waitFor()
  const local = await worker.evaluate(() => chrome.storage.local.get(null))
  assert.equal(local.recallSites[origin], undefined)
  assert.doesNotMatch(JSON.stringify(local), /PRIVATE|trace-abc|quote/)
  assert.deepEqual(sent, ['PRIVATE_PAYLOAD', 'PRIVATE_PAYLOAD'])
})

test('health is an on-demand local check and never enables debug or infers ingestion from transport', async t => {
  const { app, panel, worker } = await open(t)
  const styles = panel.locator('link[href$="health.css"]')
  assert.equal(await styles.count(), 0)
  await panel.click('#rum-debug-tab')
  assert.equal(await styles.count(), 0)
  await panel.click('#rum-health > summary')
  const health = panel.locator('#health-result')
  await health.locator('[data-check=sdk]').filter({ hasText: '未检测到' }).waitFor()
  await health.getByText(/顶层页面未发现兼容的 Web RUM SDK/).waitFor()
  assert.equal(await health.locator('button').count(), 1)
  assert.equal(await styles.count(), 1)
  const stylesheet = await styles.elementHandle()
  await panel.click('#rum-health > summary')
  await health.locator('#health-refresh').waitFor({ state: 'detached' })
  await panel.click('#rum-health > summary')
  await health.locator('#health-refresh').waitFor()
  assert.equal(await styles.count(), 1)
  assert.equal(await stylesheet.evaluate(link => link.isConnected), true)
  await app.evaluate(() => { window.DATAFLUX_RUM = {} })
  await panel.click('#health-refresh')
  await health.locator('[data-check=sdk]').filter({ hasText: '接口未就绪' }).waitFor()
  await app.evaluate(() => { window.DATAFLUX_RUM.getInternalContext = () => undefined })
  await panel.click('#health-refresh')
  await health.locator('[data-check=sdk]').filter({ hasText: '上下文不完整' }).waitFor()
  assert.doesNotMatch(await health.innerText(), /未采样|上报失败|已入库/)
  await app.evaluate(mockSdk)
  await app.evaluate(() => fetch('/v1/write/rum').then(r => r.text()))
  await panel.click('#health-refresh')
  await health.locator('[data-check=intake]').filter({ hasText: 'HTTP 200' }).waitFor()
  assert.match(await health.innerText(), /采样待确认/)
  assert.doesNotMatch(await health.innerText(), /已入库|已采集|与授权一致/)
  assert.equal(await app.evaluate(() => window.DATAFLUX_RUM.getDebugSession()), false)
  await app.route('**/v1/write/rum', route => route.fulfill({ status: 503, body: 'error' }))
  await app.evaluate(() => fetch('/v1/write/rum').then(r => r.text()))
  await panel.click('#health-refresh')
  await health.locator('[data-check=intake] .bad').filter({ hasText: 'HTTP 503' }).waitFor()
  assert.match(await health.textContent(), /Network/)
  await worker.evaluate(() => chrome.storage.local.set({ language: 'en' }))
  await health.getByText('Recheck', { exact: true }).waitFor()
  assert.match(await health.textContent(), /Upload returned HTTP 503/)
  assert.equal(await panel.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true)
  await panel.click('#pause-capture')
  await panel.locator('#rum-health').waitFor({ state: 'hidden' })
  assert.equal(await health.textContent(), '')
  assert.equal(await app.evaluate(() => !!window.listener), false)
})

test('health keeps filters separate from samples and drops stale evidence on clear, switch, pause and eviction', async t => {
  const { app, panel, worker } = await open(t, page => page.evaluate(mockSdk))
  await panel.click('#rum-debug-tab')
  await panel.click('#debug-start')
  await panel.locator('#debug-live').waitFor()
  await app.evaluate(() => {
    window.emit('first')
    window.listener({ type: 'resource', date: Date.now(), appId: 'foreign', sessionId: 'same', viewId: 'orders', id: 'SECRET' })
    for (const reason of ['session', 'beforeSend', 'rateLimit']) {
      window.listener({ type: 'error', date: Date.now(), name: 'PRIVATE', reason })
    }
  })
  await panel.locator('#debug-count').filter({ hasText: '已过滤 3' }).waitFor()
  await panel.click('#rum-health > summary')
  const health = panel.locator('#health-result')
  await health.locator('.health-filters').waitFor()
  assert.equal(await health.locator('.health-sample').count(), 5)
  assert.equal(await health.locator('.health-sample button, .health-sample a').count(), 0)
  assert.match(await health.innerText(), /会话未采集.*Error × 1/)
  assert.match(await health.innerText(), /beforeSend 过滤.*Error × 1/)
  assert.match(await health.innerText(), /SDK 限流.*Error × 1/)
  assert.match(await health.textContent(), /其他应用/)
  assert.doesNotMatch(await health.textContent(), /PRIVATE|SECRET|foreign/)
  assert.equal(await health.locator('.health-sample[data-type=action] .health-value').textContent(), '已采集')
  assert.equal(await health.locator('.health-sample[data-type=error] .health-value').textContent(), '未观察到')
  await app.evaluate(() => window.emit('next'))
  await health.getByText('有新事件').waitFor()
  await panel.evaluate(() => {
    window.healthMutations = 0
    new MutationObserver(() => { window.healthMutations++ })
      .observe(document.getElementById('health-result'), { attributes: true, childList: true, subtree: true })
  })
  await app.evaluate(() => { for (let i = 0; i < 70; ++i) window.emit('action-' + i) })
  await panel.locator('#debug-count').filter({ hasText: '已采集 73' }).waitFor()
  assert.equal(await panel.evaluate(() => window.healthMutations), 0)
  await app.evaluate(() => { for (let i = 0; i < 60; ++i) window.emit('more-' + i) })
  await health.getByText('已移出').waitFor()
  await panel.click('#health-refresh')
  await health.locator('.health-sample[data-type=action]').filter({ hasText: '已采集' }).waitFor()
  assert.doesNotMatch(await health.innerText(), /beforeSend|有新事件|已移出/)
  await panel.click('#debug-clear')
  await panel.locator('#debug-empty').waitFor()
  assert.equal(await health.locator('.health-sample .health-value').filter({ hasText: '未观察到' }).count(), 5)
  await panel.click('#incidents-tab')
  assert.equal(await health.textContent(), '')
  await panel.click('#rum-debug-tab')
  await panel.click('#rum-health > summary')
  await health.locator('#health-refresh').waitFor()
  await panel.click('#debug-stop')
  assert.equal(await health.textContent(), '')
  const storage = await worker.evaluate(async () => [await chrome.storage.session.get(null), await chrome.storage.local.get(null)])
  assert.doesNotMatch(JSON.stringify(storage), /health|beforeSend|PRIVATE|SECRET|more-59/)
})

test('live batches keep stable UI, focus and ordering through ties, late arrivals and filtering', async t => {
  const { app, panel, worker } = await open(t, page => page.evaluate(mockSdk))
  await panel.click('#rum-debug-tab')
  await panel.click('#debug-start')
  await panel.locator('#debug-live').waitFor()
  await app.evaluate(() => {
    const base = Date.now() - 10000
    window.timed = (name, offset) => window.listener({
      type: 'action', date: base + offset, name, actionId: name, appId: 'shop', sessionId: 'same', viewId: 'orders'
    })
    window.timed('anchor', 0)
    window.timed('tail', -10)
  })
  const names = panel.locator('#debug-events .debug-name')
  const anchor = panel.locator('#debug-events details').filter({ hasText: 'anchor' })
  await anchor.locator('summary').click()
  await anchor.locator('.debug-body').waitFor()
  await panel.click('#rum-health > summary')
  await panel.locator('#health-refresh').waitFor()
  await anchor.locator('summary').focus()
  await panel.evaluate(() => {
    window.focused = document.activeElement
    window.refreshIcon = document.querySelector('#health-refresh svg')
    window.rewrites = []
    for (const id of ['debug-app', 'debug-intro', 'debug-empty', 'debug-intake', 'health-refresh']) {
      new MutationObserver(() => window.rewrites.push(id)).observe(document.getElementById(id),
        { childList: true, subtree: true, attributes: true, characterData: true })
    }
  })
  await app.evaluate(() => {
    window.timed('same-a', 0)
    window.timed('same-b', 0)
    window.timed('latest', 20)
  })
  await panel.locator('#health-result').getByText('有新事件', { exact: true }).waitFor()
  assert.deepEqual(await names.allTextContents(), ['latest', 'same-b', 'same-a', 'anchor', 'tail'])
  await app.evaluate(() => {
    window.timed('late', -5)
    window.timed('middle', 10)
  })
  await names.filter({ hasText: 'middle' }).waitFor()
  const order = ['latest', 'middle', 'same-b', 'same-a', 'anchor', 'late', 'tail']
  assert.deepEqual(await names.allTextContents(), order)
  assert.equal(await panel.evaluate(() => document.activeElement === window.focused), true)
  assert.equal(await panel.locator('#debug-events .debug-line .icon').count(), order.length)
  assert.equal(await panel.locator('#debug-events .debug-line use[href$="ui.svg#chevron-right"]').count(), 0)
  assert.deepEqual(await panel.evaluate(() => window.rewrites), [])
  await panel.fill('#debug-search', 'next')
  await panel.locator('#debug-empty').filter({ hasText: '没有匹配' }).waitFor()
  await app.evaluate(() => window.timed('next', 30))
  await names.filter({ hasText: 'next' }).waitFor()
  assert.deepEqual(await names.allTextContents(), ['next'])
  await panel.fill('#debug-search', '')
  assert.deepEqual(await names.allTextContents(), ['next', ...order])
  await anchor.locator('.debug-body').waitFor()
  await worker.evaluate(() => chrome.storage.local.set({ language: 'en' }))
  await panel.locator('#health-refresh').filter({ hasText: 'Recheck' }).waitFor()
  assert.equal(await panel.evaluate(() => document.querySelector('#health-refresh svg') === window.refreshIcon), true)
  await anchor.locator('.debug-body').waitFor()
  assert.deepEqual(await names.allTextContents(), ['next', ...order])
  await app.evaluate(() => window.listener({
    type: 'view', date: Date.now(), appId: 'other-app', sessionId: 'other', viewId: 'next'
  }))
  const appLabel = panel.locator('#debug-app')
  await appLabel.filter({ hasText: 'other-app' }).waitFor()
  assert.equal(await appLabel.getAttribute('title'), 'other-app')
  await panel.click('#debug-clear')
  await appLabel.filter({ hasText: 'shop' }).waitFor()
  await panel.locator('#debug-empty').filter({ hasText: 'Listening' }).waitFor()
})

test('an unavailable health view cannot interrupt the live SDK reader', async t => {
  const { app, panel } = await open(t, page => page.evaluate(mockSdk))
  await panel.click('#rum-debug-tab')
  await panel.click('#debug-start')
  await panel.locator('#debug-live').waitFor()
  await panel.click('#rum-health > summary')
  await panel.locator('.health-bar [role=status]').evaluate(stamp => {
    stamp.classList.toggle = () => { throw Error('simulated rendering error') }
  })
  await app.evaluate(() => window.emit('still-collected'))
  await panel.locator('#health-result').filter({ hasText: '检查暂不可用' }).waitFor()
  await panel.locator('#debug-events').filter({ hasText: 'still-collected' }).waitFor()
  await app.evaluate(() => window.emit('next-batch'))
  await panel.locator('#debug-events').filter({ hasText: 'next-batch' }).waitFor()
  await panel.click('#rum-health > summary')
  await panel.click('#rum-health > summary')
  await panel.locator('#health-result .health-sample[data-type=action]').filter({ hasText: '已采集' }).waitFor()
  assert.equal(await app.evaluate(() => window.DATAFLUX_RUM.getDebugSession()), true)
})

if (sdkBundle) test('real SDK health separates a beforeSend drop from an accepted Action without changing the app', async t => {
  const { app, panel } = await open(t, initSdk)
  await panel.click('#rum-debug-tab')
  await panel.click('#debug-start')
  await panel.locator('#debug-live').waitFor()
  await app.evaluate(() => {
    window.original = [fetch, XMLHttpRequest.prototype.send, DATAFLUX_RUM.addAction]
    DATAFLUX_RUM.addAction('filter-me', { hidden: 'PRIVATE' })
    DATAFLUX_RUM.addAction('order', { label: 'PRIVATE' })
  })
  await panel.locator('.debug-event.filtered').filter({ hasText: 'beforeSend' }).first().waitFor()
  await panel.locator('.debug-event[data-type=action]:not(.filtered)').first().waitFor()
  await panel.click('#rum-health > summary')
  const health = panel.locator('#health-result')
  await health.locator('.health-filters').filter({ hasText: 'beforeSend 过滤 · Action × 1' }).waitFor()
  await health.locator('[data-check=session]').filter({ hasText: '100%' }).waitFor()
  assert.equal(await health.locator('[data-type=action] .health-value').textContent(), '已采集')
  assert.doesNotMatch(await health.textContent(), /PRIVATE|filter-me|已入库/)
  await panel.click('#health-refresh')
  await panel.locator('#health-refresh:enabled').waitFor()
  assert.deepEqual(await app.evaluate(() => ({
    unchanged: [fetch, XMLHttpRequest.prototype.send, DATAFLUX_RUM.addAction].every((v, i) => original[i] === v),
    actions: observed.filter(e => e.type === 'action').map(e => e.name)
  })), { unchanged: true, actions: ['filter-me', 'order'] })
})
