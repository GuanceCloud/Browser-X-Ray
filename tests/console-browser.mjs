import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import test from 'node:test'
import { chromium } from 'playwright'

test('Console links open from a customer site and workspace settings stay local to each app', async t => {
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
  context.setDefaultTimeout(8000)
  const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker')
  const site = context.pages()[0] || await context.newPage()
  const home = 'https://cn3-console.guance.com/'
  const intake = 'https://cn3-rum-openway.guance.com/v1/write/rum?token=PRIVATE'
  const workspace = 'wksp_0123456789abcdef0123456789abcdef'
  const navigations = []
  // All requests, including the console tab, are fulfilled in this profile.
  await context.route(url => url.protocol === 'https:', route => {
    const url = route.request().url()
    if (url.startsWith(home) && route.request().isNavigationRequest()) navigations.push(url)
    const echo = route.request().headers()['x-gc-trace-id']
    return route.fulfill({
      status: url.endsWith('/failed') ? 500 : url.endsWith('?unavailable') ? 503 : 200,
      headers: { 'Access-Control-Allow-Origin': '*', 'Timing-Allow-Origin': '*', ...(echo && { 'X-Trace-Id': echo }) },
      contentType: 'text/html', body: '<p>Local fixture</p>'
    })
  })
  async function loadSite(host, endpoint = intake) {
    await site.goto('https://' + host + '/orders?w=wksp_wrong')
    await site.evaluate(async endpoint => {
      window.app = 'orders'
      window.DATAFLUX_RUM = {
        getInternalContext: () => ({
          application: { id: window.app }, session: { id: window.sessionId || 'active-session' }, view: { id: window.view || 'list' },
          userAction: window.action && { id: window.action }
        })
      }
      await fetch(endpoint, { method: 'POST' }).then(response => response.text())
    }, endpoint)
  }
  await loadSite('customer.test')
  await worker.evaluate(() => chrome.storage.local.set({ language: 'zh' }))
  const panel = await context.newPage()
  const errors = []
  panel.on('pageerror', error => errors.push(error.message))
  await panel.setViewportSize({ width: 340, height: 780 })
  await panel.goto('chrome-extension://' + new URL(worker.url()).host + '/panel.html')
  await site.bringToFront()
  const diag = panel.locator('#rum-diagnostics')
  const diagnosticToggle = diag.locator(':scope > summary')
  const link = diag.locator('.console-link')
  const settings = diag.locator('.console-edit')
  const form = panel.locator('#console-form')
  const submit = form.locator('[type=submit]')
  const space = form.locator('#console-workspace')
  async function enable() {
    await panel.click('#toggle-site')
    await diagnosticToggle.click()
    await settings.waitFor()
  }
  async function follow(locator) {
    const [dest] = await Promise.all([context.waitForEvent('page'), locator.click()])
    await dest.waitForURL(url => url.origin === new URL(home).origin)
    assert.equal(await dest.evaluate(() => window.opener === null && !document.referrer), true)
    await dest.close()
    await site.bringToFront()
  }
  await enable()
  assert.equal(await link.getAttribute('href'), home)
  assert.equal(await link.textContent(), '打开控制台')
  assert.equal(await diag.locator('a[href]').count(), 1)
  await diag.locator('.rum-check').filter({ hasText: '未观察到接口请求' }).waitFor()
  await t.test('SDK uploads including replay are not business API calls', async () => {
    const original = await diag.locator('.rum-check').first().elementHandle()
    await site.evaluate(async () => {
      for (const path of ['rum', 'rum/replay', 'logging']) {
        await fetch('/proxy/v1/write/' + path + '?precision=ms', { method: 'POST' }).then(r => r.text())
      }
    })
    await panel.click('#check-rum')
    await original.waitForElementState('hidden')
    assert.match(await diag.textContent(), /未观察到接口请求/)
    assert.doesNotMatch(await diag.textContent(), /allowedTracingUrls/)
    await site.evaluate(async endpoint => {
      performance.clearResourceTimings()
      await fetch(endpoint, { method: 'POST' }).then(r => r.text())
    }, intake)
  })
  await site.evaluate(() => fetch('/success').then(r => r.text()))
  await panel.click('#check-rum')
  await diag.locator('.rum-check').filter({ hasText: '未见追踪头' }).waitFor()
  assert.match(await diag.locator('.rum-tips').textContent(), /allowedTracingUrls/)
  // Success without request history can prove propagation, without recording the URL or ID.
  await site.evaluate(() => fetch('/success-private', {
    headers: { 'x-datadog-trace-id': '18446744073709551611' }
  }).then(r => r.text()))
  await panel.click('#check-rum')
  await diag.locator('.rum-check').filter({ hasText: 'DDTrace' }).waitFor()
  assert.doesNotMatch(JSON.stringify(await worker.evaluate(() => chrome.storage.session.get(null))),
    /success-private|18446744073709551611/)
  await panel.evaluate(() => Object.defineProperty(navigator.clipboard, 'writeText', {
    value: async text => { window.copied = text }
  }))
  await panel.click('#copy-rum-diagnostics')
  assert.match(await panel.evaluate(() => window.copied), /DDTrace/)
  assert.doesNotMatch(await panel.evaluate(() => window.copied), /18446744073709551611|PRIVATE|customer\.test|wksp_/)
  assert.deepEqual(navigations, [])
  await follow(link)
  assert.deepEqual(navigations, [home])
  if (!await diag.evaluate(node => node.open)) await diagnosticToggle.click()
  await settings.click()
  assert.equal(await space.inputValue(), '')
  assert.equal(await form.locator('#console-site').inputValue(), home.slice(0, -1))
  assert.equal(await form.locator('#console-site').getAttribute('placeholder'), 'https://console.example.com')
  assert.deepEqual(await form.locator('option').evaluateAll(options => options.map(o => o.value)), [home.slice(0, -1)])
  assert.doesNotMatch((await form.innerText()).replace(new URL(home).host, ''), /观测云|Guance|TrueWatch/i)
  await space.fill('invalid')
  await submit.click()
  await form.locator('[role=alert]').waitFor()
  await space.fill(workspace)
  await submit.click()
  await form.waitFor({ state: 'hidden' })
  await link.filter({ hasText: '查看会话' }).waitFor()
  assert.equal(await diag.locator('[data-target=action]').count(), 0)
  const padded = '0000000000000000ffffffffffffffff'
  await site.evaluate(async padded => {
    window.action = 'save-order'
    await fetch('/failed', { headers: {
      traceparent: '00-' + padded + '-0123456789abcdef-00', 'x-gc-trace-id': '18446744073709551615'
    } }).then(response => response.text())
    delete window.action
  }, padded)
  const record = panel.locator('#events .failure').filter({ hasText: 'active-session' })
  async function expandRecord() {
    await record.waitFor()
    if (!await record.evaluate(node => node.open)) await record.locator('summary').first().click()
    if (!await record.locator('.rum').evaluate(node => node.open)) await record.locator('.rum summary').click()
  }
  await expandRecord()
  const trace = record.locator('.trace')
  assert.match(await trace.textContent(), /W3C 64-bit.*未采样/)
  assert.match(await trace.textContent(), /请求头 x-gc-trace-id.*响应头 x-trace-id/)
  assert.equal(await trace.locator(':scope > code').textContent(), '18446744073709551615')
  await trace.locator('summary').press('Enter')
  await trace.locator('.trace-alt .copy').click()
  assert.equal(await panel.evaluate(() => window.copied), padded)
  await panel.fill('#keyword-filter', padded)
  await record.waitFor()
  await panel.fill('#keyword-filter', '')
  await panel.click('#check-rum')
  await diag.locator('.rum-check').filter({ hasText: 'W3C 64-bit · 未采样' }).waitFor()
  assert.match(await diag.locator('.rum-tips').textContent(), /RUM 资源记录可能没有 Trace ID/)
  await t.test('switching languages preserves the check time, replay seek and viewer window', async () => {
    const destinations = () => diag.locator('a[href]').evaluateAll(links => links.map(a => a.href))
    const initial = await destinations()
    assert.ok(initial.some(url => url.includes('/rum/sessionReplay')))
    await panel.selectOption('#language', 'en')
    await link.filter({ hasText: 'View session' }).waitFor()
    assert.deepEqual(await destinations(), initial)
    await panel.selectOption('#language', 'zh')
    await link.filter({ hasText: '查看会话' }).waitFor()
    assert.deepEqual(await destinations(), initial)
  })
  const eventLink = record.locator('.console-link')
  const eventUrl = new URL(await eventLink.getAttribute('href'))
  assert.equal(eventUrl.pathname, '/rum/viewer')
  assert.equal(eventUrl.searchParams.get('w'), workspace)
  assert.equal(eventUrl.searchParams.get('appIds'), 'orders')
  assert.equal(Buffer.from(eventUrl.searchParams.get('query').slice(4), 'base64url').toString(), 'session_id:active-session')
  assert.doesNotMatch(eventUrl.href, /PRIVATE|wrong|customer|token|orders\?/)
  const target = name => record.locator('[data-target=' + name + ']')
  const targetURL = async name => new URL(await target(name).getAttribute('href'))
  const resource = await targetURL('resource')
  const replay = await targetURL('replay')
  assert.equal(resource.searchParams.get('source'), 'resource')
  assert.equal(Buffer.from(resource.searchParams.get('query').slice(4), 'base64url').toString(), 'view_id:list')
  assert.equal(Buffer.from((await targetURL('action')).searchParams.get('query').slice(4), 'base64url').toString(), 'action_id:save-order')
  assert.equal((await targetURL('view')).searchParams.get('source'), 'view')
  assert.equal((await targetURL('long_task')).searchParams.get('source'), 'long_task')
  assert.equal(await target('error').count(), 0)
  assert.equal(replay.pathname, '/rum/sessionReplay')
  const [event] = await worker.evaluate(async () => Object.entries(await chrome.storage.session.get(null))
    .find(([key]) => key.startsWith('tab:'))[1])
  assert.equal(Number(replay.searchParams.get('ts')), event.timestamp - 10000)
  assert.equal(resource.searchParams.get('time'), [event.startedAt - 60000, event.startedAt + 60000].join(','))
  assert.doesNotMatch(resource.href + replay.href, /PRIVATE|customer|wrong|failed|184467|token/)
  assert.deepEqual(navigations, [home])
  await follow(target('resource'))
  // The panel follows the newly opened console tab. Expand the original
  // record again when returning to the customer tab.
  await expandRecord()
  await follow(target('replay'))
  if (!await diag.evaluate(node => node.open)) await diagnosticToggle.click()
  await expandRecord()
  // Filtered-out cards stay cached. Clearing a workspace must also take
  // effect when a previously expanded card becomes visible again.
  await panel.fill('#keyword-filter', 'no-match')
  await record.waitFor({ state: 'detached' })
  await settings.click()
  await space.fill('')
  await submit.click()
  await link.filter({ hasText: '打开控制台' }).waitFor()
  await panel.fill('#keyword-filter', '')
  await eventLink.waitFor()
  assert.equal(await eventLink.getAttribute('href'), home)
  assert.equal(await record.locator('a[href]').count(), 1)
  await record.locator('.console-edit').click()
  await space.fill(workspace)
  await submit.click()
  await eventLink.filter({ hasText: '查看会话' }).waitFor()
  await follow(eventLink)
  assert.deepEqual(navigations, [home, resource.href, replay.href, eventUrl.href])
  await panel.reload()
  await site.bringToFront()
  await diagnosticToggle.click()
  await panel.click('#check-rum')
  await panel.locator('#feedback').filter({ hasText: '已重新检测' }).waitFor()
  await link.filter({ hasText: '查看会话' }).waitFor()
  // A new SDK context can appear on the same route, without a browser
  // navigation or the user explicitly re-checking the top panel.
  await site.evaluate(() => {
    window.app = 'second'
    setTimeout(() => { throw new Error('Second app failed') })
  })
  const second = panel.locator('#events .exception')
  await second.locator('.rum summary').click()
  await second.locator('.console-link').waitFor()
  assert.equal(await second.locator('.console-link').getAttribute('href'), home)
  await link.filter({ hasText: '打开控制台' }).waitFor()
  assert.equal(await link.getAttribute('href'), home)
  assert.equal(await eventLink.getAttribute('href'), eventUrl.href)
  assert.match(await diag.textContent(), /未观察到接口请求/)
  await site.evaluate(() => { window.app = 'orders' })
  await panel.click('#check-rum')
  await link.filter({ hasText: '查看会话' }).waitFor()
  await site.evaluate(id => {
    setTimeout(() => { throw Object.assign(new Error('Save failed'), { traceId: id }) })
  }, padded)
  const js = panel.locator('#events .exception').filter({ hasText: 'Save failed' })
  assert.match(await js.locator('.related').textContent(), /关联请求 1 条/)
  assert.match(await record.locator('.related').textContent(), /关联异常 1 条/)
  const errorURL = new URL(await js.locator('[data-target=error]').getAttribute('href'))
  assert.equal(errorURL.searchParams.get('source'), 'error')
  assert.equal(await js.locator('[data-target=resource]').count(), 0)
  assert.equal(await js.locator('[data-target=action]').count(), 0)
  assert.doesNotMatch(errorURL.href, /Save|failed|PRIVATE|customer/)
  // Simulate upgrading a v0.8 setting. Saving a second region must retain it.
  await worker.evaluate(({ site, workspace }) => chrome.storage.local.set({
    guanceTargets: { 'https://customer.test/orders': { site, workspace, auto: true } }
  }), { site: new URL(home).origin, workspace })
  // The same app starts another session in a different region. Never
  // attach the first region's workspace to the new console.
  await site.evaluate(async endpoint => {
    performance.clearResourceTimings()
    window.sessionId = 'new-session'
    await fetch(endpoint, { method: 'POST' }).then(response => response.text())
    await fetch('/next/failed').then(response => response.text())
  }, intake.replace('cn3-', 'cn4-'))
  const nextHome = 'https://cn4-console.guance.com/'
  await diag.locator('.rum-rows').filter({ hasText: 'new-session' }).waitFor()
  assert.equal(await link.getAttribute('href'), nextHome)
  const next = panel.locator('#events .failure').filter({ hasText: 'new-session' })
  await next.waitFor()
  assert.equal(await next.locator('.console-link').getAttribute('href'), nextHome)
  assert.equal(await eventLink.getAttribute('href'), eventUrl.href)
  await t.test('CN3 and CN4 retain independent workspaces on live, restored and saved records', async () => {
    const secondWorkspace = 'wksp_cn4'
    const nextLink = next.locator('.console-link')
    const changeRegion = async (endpoint, session) => {
      await site.evaluate(async ({ endpoint, session }) => {
        performance.clearResourceTimings()
        window.sessionId = session
        await fetch(endpoint, { method: 'POST' }).then(r => r.text())
      }, { endpoint, session })
      await panel.click('#check-rum')
      await diag.locator('.rum-rows').filter({ hasText: session }).waitFor()
    }
    await changeRegion(intake, 'back-at-cn3')
    assert.equal(await nextLink.getAttribute('href'), nextHome)
    assert.equal(await next.locator('[data-target=replay]').getAttribute('href'), null)
    await changeRegion(intake.replace('cn3-', 'cn4-'), 'new-session')
    await settings.click()
    assert.equal(await space.inputValue(), '')
    await space.fill(secondWorkspace)
    await submit.click()
    await link.filter({ hasText: '查看会话' }).waitFor()
    const checkBothRegions = async () => {
      assert.equal(await eventLink.getAttribute('href'), eventUrl.href)
      assert.equal(await js.locator('[data-target=error]').getAttribute('href'), errorURL.href)
      const other = new URL(await next.locator('[data-target=replay]').getAttribute('href'))
      assert.equal(other.origin + '/', nextHome)
      assert.equal(other.searchParams.get('w'), secondWorkspace)
      assert.equal(other.searchParams.get('session_id'), 'new-session')
    }
    await checkBothRegions()
    // Hold a CN4 request while the customer switches back to CN3. Neither
    // the completion time nor the next SDK probe can change its destination.
    await changeRegion(intake.replace('cn3-', 'cn4-'), 'slow-session')
    let hold
    const started = new Promise(resolve => { hold = resolve })
    await site.route('**/pending/failed', route => hold(route), { times: 1 })
    await site.evaluate(() => { window.slow = fetch('/pending/failed').then(r => r.text()) })
    const delayed = await started
    await changeRegion(intake, 'cn3-again')
    await delayed.fulfill({ status: 500, contentType: 'application/json', body: '{}' })
    await site.evaluate(() => window.slow)
    const late = panel.locator('#events .failure').filter({ hasText: 'slow-session' })
    const lateURL = new URL(await late.locator('[data-target=resource]').getAttribute('href'))
    assert.equal(lateURL.origin + '/', nextHome)
    assert.equal(lateURL.searchParams.get('w'), secondWorkspace)
    assert.equal(new URL(await link.getAttribute('href')).searchParams.get('w'), workspace)
    await site.evaluate(endpoint => fetch(endpoint, { method: 'POST' }).then(r => r.text()), intake.replace('cn3-', 'cn4-'))
    await panel.click('#check-rum')
    await diag.locator('.rum-check').filter({ hasText: '多个上报地址' }).waitFor()
    assert.equal(await diag.locator('a[href]').count(), 0)
    await checkBothRegions()
    await panel.click('#save-snapshot')
    await panel.check('#include-rum')
    await panel.fill('#snapshot-note', 'Regions')
    await panel.click('#confirm-action')
    await panel.locator('#action-dialog').waitFor({ state: 'hidden' })
    await panel.reload()
    await site.bringToFront()
    await next.waitFor()
    await checkBothRegions()
    await panel.click('#history-toggle')
    await panel.locator('.open-snapshot').filter({ hasText: 'Regions' }).click()
    await panel.locator('#report-rum').waitFor()
    await checkBothRegions()
    await panel.click('#history-toggle')
    if (!await diag.evaluate(node => node.open)) await diagnosticToggle.click()
    await changeRegion(intake.replace('cn3-', 'cn4-'), 'cn4-reset')
    await settings.click()
    await form.locator('#reset-console').click()
    await link.filter({ hasText: '打开控制台' }).waitFor()
    assert.equal(await nextLink.getAttribute('href'), nextHome)
    assert.equal(await eventLink.getAttribute('href'), eventUrl.href)
  })
  await loadSite('other.test')
  await enable()
  assert.equal(await link.getAttribute('href'), home)
  await t.test('diagnostics show missing IDs and intake failures, and discard observations on pause', async () => {
    await site.evaluate(async () => {
      await fetch('/sent', { headers: { b3: '0011223344556677-0123456789abcdef-1' } })
      performance.clearResourceTimings()
      await fetch('/v1/write/rum?unavailable', { method: 'POST' }).then(r => r.text())
    })
    await panel.click('#check-rum')
    await diag.locator('.rum-check').filter({ hasText: 'HTTP 503' }).waitFor()
    assert.match(await diag.locator('.rum-tips').textContent(), /HTTP 503/)
    assert.match(await diag.locator('#rum-result').textContent(), /B3/)
    await site.evaluate(async () => {
      window.view = 'view-without-tracing'
      await fetch('/checkout/failed').then(r => r.text())
    })
    await diag.locator('.rum-rows').filter({ hasText: 'view-without-tracing' }).waitFor()
    assert.match(await diag.textContent(), /未见追踪头/)
    assert.doesNotMatch(await diag.textContent(), /B3/)
    await panel.click('#pause-capture')
    await diag.waitFor({ state: 'hidden' })
    await site.evaluate(() => fetch('/paused', { headers: { 'x-trace-id': 'private' } }).then(r => r.text()))
    await panel.click('#pause-capture')
    await diagnosticToggle.click()
    await diag.locator('.rum-check').filter({ hasText: '未观察到接口请求' }).waitFor()
    await site.evaluate(() => {
      performance.clearResourceTimings()
      window.DATAFLUX_RUM.getInternalContext = () => ({
        application: { id: 'orders' }, session: { id: 'active-session' }
      })
    })
    await panel.click('#check-rum')
    await diag.locator('.rum-check').filter({ hasText: '缺少 View ID' }).waitFor()
    assert.match(await diag.locator('.rum-tips').textContent(), /尚未看到上报/)
    assert.equal(await diag.locator('a[href]').count(), 0)
    assert.equal(await diag.locator('code').count(), 0)
  })
  await loadSite('private.test', 'https://proxy.test/v1/write/rum')
  await enable()
  await panel.selectOption('#language', 'en')
  await settings.filter({ hasText: 'Set console URL' }).waitFor()
  assert.equal(await link.getAttribute('href'), null)
  await settings.click()
  await form.locator('#console-site').fill('https://console.example.test/?token=PRIVATE')
  await submit.click()
  await form.locator('[role=alert]').waitFor()
  await form.locator('#console-site').fill('https://console.example.test')
  assert.doesNotMatch(await form.innerText(), /观测云|Guance|TrueWatch/i)
  await submit.click()
  await link.filter({ hasText: 'Open console' }).waitFor()
  assert.equal(await link.getAttribute('href'), 'https://console.example.test/')
  await settings.click()
  await form.locator('#reset-console').click()
  await settings.filter({ hasText: 'Set console URL' }).waitFor()
  await loadSite('customer.test')
  await diagnosticToggle.click()
  await link.filter({ hasText: 'View session' }).waitFor()
  await diag.locator('.rum-check').filter({ hasText: 'No API calls observed' }).waitFor()
  assert.equal(await diag.locator('[data-target=replay]').textContent(), 'Replay')
  await settings.click()
  await space.fill(' ')
  await submit.click()
  await link.filter({ hasText: 'Open console' }).waitFor()
  assert.equal(await link.getAttribute('href'), home)
  const stored = await worker.evaluate(() => chrome.storage.local.get('guanceTargets'))
  assert.doesNotMatch(JSON.stringify(stored), /PRIVATE|wksp_|active-session|proxy\.test/)
  assert.deepEqual(Object.keys(stored.guanceTargets), ['https://customer.test/orders'])
  await panel.click('#settings-toggle')
  await panel.click('#disable-site')
  assert.match(await panel.locator('#action-scope').textContent(), /clears console link settings/)
  await panel.click('#confirm-action')
  await panel.locator('#toggle-site').waitFor()
  assert.deepEqual(await worker.evaluate(() => chrome.storage.local.get('guanceTargets')), { guanceTargets: {} })
  assert.deepEqual(errors, [])
})
