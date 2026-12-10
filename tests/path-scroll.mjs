import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import test from 'node:test'
import { chromium } from 'playwright'

test('long request paths pan in a collapsed card without moving the status, method or time', async t => {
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
  await site.route('http://fixture.test/**', route => route.fulfill({ contentType: 'text/html', body: 'Orders' }))
  await site.goto('http://fixture.test/orders')
  const panel = await context.newPage()
  await panel.emulateMedia({ reducedMotion: 'no-preference' })
  await panel.goto('chrome-extension://' + new URL(worker.url()).host + '/panel.html')
  await site.bringToFront()
  await panel.locator('#toggle-site').click()
  await panel.locator('#pause-capture').waitFor()
  const path = '/api/v1/df/asynchronous/query_data'
  await worker.evaluate(async path => {
    const origin = 'http://fixture.test'
    const [tab] = await chrome.tabs.query({ url: origin + '/orders' })
    const events = [path, '/x'].map((url, i) => ({
      id: 'path' + i, kind: 'request', method: 'POST', url: origin + url, origin, page: '/orders',
      timestamp: Date.now() - i, durationMs: 7900, status: 200
    }))
    await chrome.storage.session.set({ ['tab:' + tab.id]: events })
  }, path)
  const long = panel.locator('[data-id="path0"] .event-meta')
  const short = panel.locator('[data-id="path1"] .event-meta')
  async function measure(card, seek = false) {
    return card.evaluate((el, seek) => {
      const endpoint = el.querySelector('.endpoint')
      const text = endpoint.querySelector('.path-text')
      const animation = text.getAnimations()[0]
      if (seek && animation) {
        // Inspect the pause at the end of the path without waiting for the animation.
        for (const motion of endpoint.getAnimations({ subtree: true })) {
          motion.pause()
          motion.currentTime = motion.effect.getTiming().duration * 0.65
        }
      }
      const box = endpoint.getBoundingClientRect()
      const content = text.getBoundingClientRect()
      return {
        panning: !!animation, shift: box.left - content.left, end: box.right - content.right,
        mask: getComputedStyle(endpoint).maskImage,
        singleLine: box.height <= parseFloat(getComputedStyle(endpoint).lineHeight) + 1,
        overflow: document.documentElement.scrollWidth - innerWidth,
        fixed: [...el.querySelectorAll('.event-type, .method, .elapsed')].map(node => node.getBoundingClientRect().x)
      }
    }, seek)
  }
  for (const [language, lang, width] of [['zh', 'zh-CN', 280], ['en', 'en', 320]]) {
    await panel.setViewportSize({ width, height: 760 })
    await worker.evaluate(language => chrome.storage.local.set({ language }), language)
    await panel.locator('html[lang="' + lang + '"]').waitFor()
    await long.waitFor()
    await panel.evaluate(() => document.querySelectorAll('.record').forEach(record => { record.open = false }))
    assert.equal(await long.locator('.endpoint').textContent(), path)
    const before = await measure(long)
    assert.ok(before.singleLine)
    assert.equal(before.fixed.length, 3)
    await long.hover()
    const atEnd = await measure(long, true)
    assert.ok(atEnd.shift > 0 && Math.abs(atEnd.end) < 1)
    assert.doesNotMatch(atEnd.mask, /to right/)
    assert.deepEqual(atEnd.fixed, before.fixed)
    assert.equal(atEnd.overflow, 0)
    await short.hover()
    assert.equal((await measure(long)).shift, 0)
    assert.equal((await measure(short)).panning, false)
  }
  await panel.mouse.move(0, 0)
  await short.focus()
  await panel.keyboard.press('Shift+Tab')
  assert.ok((await measure(long, true)).shift > 0)
  await panel.keyboard.press('Enter')
  assert.equal((await measure(long)).panning, false)
  assert.ok(await long.locator('.endpoint').evaluate(node => node.scrollWidth <= node.clientWidth))
  await panel.emulateMedia({ reducedMotion: 'reduce' })
  await panel.keyboard.press('Enter')
  await long.hover()
  assert.equal((await measure(long)).panning, false)
})
