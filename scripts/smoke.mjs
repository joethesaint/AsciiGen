// Browser smoke test (npm run check:browser): serve web_interface/ locally, open the gallery show
// (/?gallery=1&every=6) in software-GL Chromium for 20 s, and fail on any uncaught page error.
// Plain Node + Playwright, no Python or bash, so it runs the same on Windows and Linux.
// Env: SMOKE_SECONDS (default 20), SMOKE_PATH (default /?gallery=1&every=6).
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'web_interface')
const SECONDS = Number(process.env.SMOKE_SECONDS || 20)
const PAGE = process.env.SMOKE_PATH || '/?gallery=1&every=6'
const TYPES = {
  '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml',
  '.glb': 'model/gltf-binary', '.gltf': 'model/gltf+json', '.mp4': 'video/mp4', '.webm': 'video/webm', '.woff2': 'font/woff2', '.ico': 'image/x-icon'
}

// Tiny static server on a free port (no extra dependency).
const server = http.createServer((req, res) => {
  let rel = decodeURIComponent(new URL(req.url, 'http://x').pathname)
  if (rel.endsWith('/')) rel += 'index.html'
  const file = path.join(ROOT, rel)
  if (!file.startsWith(ROOT)) { res.writeHead(403).end(); return }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404).end(); return }
    res.writeHead(200, { 'content-type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream' }).end(data)
  })
})
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
const url = `http://127.0.0.1:${server.address().port}${PAGE}`

const args = ['--use-gl=swiftshader', '--enable-unsafe-swiftshader']
let browser
try {
  browser = await chromium.launch({ args })
} catch (e) {
  // No Playwright Chromium downloaded (e.g. a PC without `npx playwright install chromium`): use installed Chrome.
  console.log(`[smoke] Playwright Chromium unavailable (${e.message.split('\n')[0]}); trying installed Chrome.`)
  browser = await chromium.launch({ args, channel: 'chrome' })
}

const errors = []
let exitCode = 1
try {
  const page = await browser.newPage()
  page.on('pageerror', e => { errors.push(e.message); console.log(`[smoke] pageerror: ${e.message}`) })
  console.log(`[smoke] open ${url} for ${SECONDS} s`)
  await page.goto(url, { waitUntil: 'load', timeout: 60000 })
  await page.waitForTimeout(SECONDS * 1000)
  const booted = await page.evaluate(() => typeof window.PointGen === 'object' && window.PointGen !== null)
  if (!booted) errors.push('window.PointGen never appeared: the app did not start')
  exitCode = errors.length ? 1 : 0
  console.log(exitCode ? `[smoke] FAIL: ${errors.length} error(s)` : `[smoke] PASS: no page errors in ${SECONDS} s, app started`)
} catch (e) {
  console.log(`[smoke] FAIL: ${e.message}`)
} finally {
  await browser.close()
  server.close()
}
process.exit(exitCode)
