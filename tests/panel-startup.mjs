import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import test from 'node:test'
import { chromium } from 'playwright'

test('the side panel starts and reopens in both languages without a blank screen', async t => {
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
  const panelUrl = 'chrome-extension://' + new URL(worker.url()).host + '/panel.html'
  await context.route('http://*.test/**', route => route.fulfill({ contentType: 'text/html', body: '<p>Local fixture</p>' }))
  const site = context.pages()[0] || await context.newPage()
  const other = await context.newPage()
  await other.goto('http://other.test/')
  const errors = []

  for (const [language, lang, off, on] of [['zh', 'zh-CN', '未采集', '采集中'], ['en', 'en', 'Off', 'Capturing']]) {
    const host = language + '.test'
    await site.goto('http://' + host + '/')
    await worker.evaluate(language => chrome.storage.local.set({ language }), language)
    async function openPanel() {
      const panel = await context.newPage()
      panel.on('pageerror', error => errors.push(error.message))
      panel.on('console', message => {
        if (message.type() === 'error' && message.text().includes('Could not initialize the side panel')) errors.push(message.text())
      })
      await panel.goto(panelUrl)
      await site.bringToFront()
      return panel
    }
    async function check(panel, domain, enabled) {
      const body = panel.locator('html[lang="' + lang + '"] body:not([hidden])')
      await body.locator('#site').filter({ hasText: domain }).waitFor()
      await body.locator('#capture-status').filter({ hasText: enabled ? on : off }).waitFor()
      await body.locator(enabled ? '#pause-capture' : '#toggle-site').waitFor()
      assert.deepEqual(errors, [])
    }
    const initial = await openPanel()
    await check(initial, host, false)
    await initial.locator('#toggle-site').click()
    await check(initial, host, true)
    await initial.close()

    const reopened = await openPanel()
    await check(reopened, host, true)
    await other.bringToFront()
    await check(reopened, 'other.test', false)
    await site.bringToFront()
    await check(reopened, host, true)
    await reopened.close()
  }
  assert.deepEqual(errors, [])
})
