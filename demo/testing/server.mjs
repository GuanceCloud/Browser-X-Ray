import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createServer } from 'node:http'
import { build } from 'esbuild'

const token = process.env.XRAY_TEST_CLIENT_TOKEN?.trim()
if (!token || !/^[\w-]+$/.test(token)) throw Error('Set XRAY_TEST_CLIENT_TOKEN')
const port = Number(process.env.PORT || 4196)
const host = '127.0.0.1:' + port
const origin = 'http://' + host
const appId = process.env.XRAY_TEST_APP_ID?.trim()
const intake = process.env.XRAY_TEST_INTAKE?.trim()
if (!appId) throw Error('Set XRAY_TEST_APP_ID')
if (!intake?.startsWith('https://') || new URL(intake).origin !== intake) throw Error('Set XRAY_TEST_INTAKE to an HTTPS origin')
const { outputFiles } = await build({
  entryPoints: [fileURLToPath(new URL('app.js', import.meta.url))], bundle: true, write: false,
  minify: true, platform: 'browser', target: 'chrome116', legalComments: 'inline',
  define: { TEST_APP_ID: JSON.stringify(appId), TEST_CLIENT_TOKEN: JSON.stringify(token), TEST_SITE: JSON.stringify(intake) }
})
const assets = new Map([
  ['/', ['text/html', readFileSync(new URL('index.html', import.meta.url))]],
  ['/app.js', ['text/javascript', outputFiles[0].contents]],
  ['/style.css', ['text/css', readFileSync(new URL('style.css', import.meta.url))]]
])
const orders = [
  [1028, '桂花拿铁', 2, 28, '制作中'],
  [1027, '冰美式', 1, 22, '待取餐'],
  [1026, '燕麦拿铁', 1, 26, '已完成'],
  [1025, '海盐焦糖拿铁', 3, 29, '已完成']
].map(([id, item, count, price, status]) => ({ id, item, count, price, status }))

createServer((req, res) => {
  const { url, method, headers } = req
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('Referrer-Policy', 'no-referrer')
  res.setHeader('Content-Security-Policy', "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; worker-src 'self' blob:; img-src 'self' data:; connect-src 'self' " + intake)
  if (headers.host !== host || (headers.origin && headers.origin !== origin) ||
      (headers['sec-fetch-site'] === 'cross-site' && headers['sec-fetch-mode'] !== 'navigate')) {
    return res.writeHead(403).end()
  }
  if (method === 'GET' && assets.has(url)) {
    const [type, content] = assets.get(url)
    return res.writeHead(200, { 'Content-Type': type + '; charset=utf-8' }).end(content)
  }
  const json = (status, body) => {
    res.writeHead(status, { 'Content-Type': 'application/json', 'X-Trace-Id': randomBytes(16).toString('hex') })
    res.end(JSON.stringify(body))
  }
  if (method === 'GET' && url === '/api/orders') return json(200, orders)
  if (method === 'POST' && headers.origin === origin) {
    if (url === '/api/orders') {
      const order = { id: orders[0].id + 1, item: '桂花拿铁', count: 1, price: 28, status: '制作中' }
      orders.unshift(order)
      orders.length = Math.min(orders.length, 30)
      return json(201, order)
    }
    if (url === '/api/orders/coupon') return json(200, { success: false, code: 410, message: '优惠券已失效，订单未变更' })
    if (url === '/api/orders/checkout') return json(503, { message: '结算服务暂时不可用', demo: true })
    const match = url.match(/^\/api\/orders\/(\d+)\/advance$/)
    if (match) {
      const order = orders.find(o => o.id === Number(match[1]))
      if (!order) return json(404, { message: '找不到这笔订单' })
      order.status = order.status === '制作中' ? '待取餐' : '已完成'
      return json(200, order)
    }
  }
  json(404, { message: '无此地址' })
}).listen(port, '127.0.0.1', () => console.log('Testing · ' + appId + ' · ' + origin))
