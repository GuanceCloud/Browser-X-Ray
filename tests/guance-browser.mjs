import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import test from 'node:test'
import { chromium } from 'playwright'

test('Guance links open from a customer site and workspace settings stay local to each app', async t => {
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
    return route.fulfill({
      status: url.endsWith('/failed') ? 500 : 200,
      headers: { 'Access-Control-Allow-Origin': '*', 'Timing-Allow-Origin': '*' },
      contentType: 'text/html', body: '<p>Local fixture</p>'
    })
  })
  async function loadSite(host, endpoint = intake) {
    await site.goto('https://' + host + '/orders?w=wksp_wrong')
    await site.evaluate(async endpoint => {
      window.app = 'orders'
      window.DATAFLUX_RUM = {
        getInternalContext: () => ({
          application: { id: window.app }, session: { id: window.sessionId || 'active-session' }, view: { id: 'list' }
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
  const link = diag.locator('.guance-link')
  const settings = diag.locator('.guance-edit')
  const form = panel.locator('#guance-form')
  const submit = form.locator('[type=submit]')
  const space = form.locator('#guance-workspace')
  async function enable() {
    await panel.click('#toggle-site')
    await diag.locator('summary').click()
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
  assert.equal(await link.textContent(), '打开观测云')
  assert.deepEqual(navigations, [])
  await follow(link)
  assert.deepEqual(navigations, [home])
  if (!await diag.evaluate(node => node.open)) await diag.locator('summary').click()
  await settings.click()
  assert.equal(await space.inputValue(), '')
  assert.equal(await form.locator('#guance-site').inputValue(), home.slice(0, -1))
  await space.fill('invalid')
  await submit.click()
  await form.locator('[role=alert]').waitFor()
  await space.fill(workspace)
  await submit.click()
  await form.waitFor({ state: 'hidden' })
  await link.filter({ hasText: '查看会话' }).waitFor()
  await site.evaluate(() => fetch('/failed').then(response => response.text()))
  const record = panel.locator('#events .failure').filter({ hasText: 'active-session' })
  await record.waitFor()
  if (!await record.evaluate(node => node.open)) await record.locator('summary').first().click()
  await record.locator('.rum summary').click()
  const eventLink = record.locator('.guance-link')
  const eventUrl = new URL(await eventLink.getAttribute('href'))
  assert.equal(eventUrl.pathname, '/rum/viewer')
  assert.equal(eventUrl.searchParams.get('w'), workspace)
  assert.equal(eventUrl.searchParams.get('appIds'), 'orders')
  assert.equal(Buffer.from(eventUrl.searchParams.get('query').slice(4), 'base64url').toString(), 'session_id:active-session')
  assert.doesNotMatch(eventUrl.href, /PRIVATE|wrong|customer|token|orders\?/)
  // Filtered-out cards stay cached. Clearing a workspace must also take
  // effect when a previously expanded card becomes visible again.
  await panel.fill('#keyword-filter', 'no-match')
  await record.waitFor({ state: 'detached' })
  await settings.click()
  await space.fill('')
  await submit.click()
  await link.filter({ hasText: '打开观测云' }).waitFor()
  await panel.fill('#keyword-filter', '')
  await eventLink.waitFor()
  assert.equal(await eventLink.getAttribute('href'), home)
  await record.locator('.guance-edit').click()
  await space.fill(workspace)
  await submit.click()
  await eventLink.filter({ hasText: '查看会话' }).waitFor()
  await follow(eventLink)
  assert.deepEqual(navigations, [home, eventUrl.href])
  await panel.reload()
  await site.bringToFront()
  await diag.locator('summary').click()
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
  await second.locator('.guance-link').waitFor()
  assert.equal(await second.locator('.guance-link').getAttribute('href'), home)
  await link.filter({ hasText: '打开观测云' }).waitFor()
  assert.equal(await link.getAttribute('href'), home)
  assert.equal(await eventLink.getAttribute('href'), eventUrl.href)
  await site.evaluate(() => { window.app = 'orders' })
  await panel.click('#check-rum')
  await link.filter({ hasText: '查看会话' }).waitFor()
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
  assert.equal(await next.locator('.guance-link').getAttribute('href'), nextHome)
  assert.equal(await eventLink.getAttribute('href'), eventUrl.href)
  await loadSite('other.test')
  await enable()
  assert.equal(await link.getAttribute('href'), home)
  await loadSite('private.test', 'https://proxy.test/v1/write/rum')
  await enable()
  await panel.selectOption('#language', 'en')
  await settings.filter({ hasText: 'Set Guance site' }).waitFor()
  assert.equal(await link.getAttribute('href'), null)
  await settings.click()
  await form.locator('#guance-site').fill('https://console.example.test/?token=PRIVATE')
  await submit.click()
  await form.locator('[role=alert]').waitFor()
  await form.locator('#guance-site').fill('https://console.example.test')
  await submit.click()
  await link.filter({ hasText: 'Open Guance' }).waitFor()
  assert.equal(await link.getAttribute('href'), 'https://console.example.test/')
  await settings.click()
  await form.locator('#reset-guance').click()
  await settings.filter({ hasText: 'Set Guance site' }).waitFor()
  await loadSite('customer.test')
  await diag.locator('summary').click()
  await link.filter({ hasText: 'View session' }).waitFor()
  await settings.click()
  await space.fill(' ')
  await submit.click()
  await link.filter({ hasText: 'Open Guance' }).waitFor()
  assert.equal(await link.getAttribute('href'), home)
  const stored = await worker.evaluate(() => chrome.storage.local.get('guanceTargets'))
  assert.doesNotMatch(JSON.stringify(stored), /PRIVATE|wksp_|active-session|proxy\.test/)
  assert.deepEqual(Object.keys(stored.guanceTargets), ['https://customer.test/orders'])
  await panel.click('#settings-toggle')
  await panel.click('#disable-site')
  assert.match(await panel.locator('#action-scope').textContent(), /clears Guance link settings/)
  await panel.click('#confirm-action')
  await panel.locator('#toggle-site').waitFor()
  assert.deepEqual(await worker.evaluate(() => chrome.storage.local.get('guanceTargets')), { guanceTargets: {} })
  assert.deepEqual(errors, [])
})
