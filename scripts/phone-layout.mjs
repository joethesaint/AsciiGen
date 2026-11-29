// Phone layout proof (npm run check:layout). Serves web_interface/, opens the gallery show
// (?gallery=1&drift=0&every=40) as a phone (isMobile, hasTouch, DPR 2.6) at three sizes, once with the
// Controls drawer closed and once open, and checks that the visible floating buttons, the caption,
// the header stats, the Controls button and the drawer never overlap. Also checks that the four
// floating buttons share one row when the drawer is closed, and that the page does not scroll
// sideways. Screenshots go to docs/shots/. Exit code 1 on any failure.
// Env: LAYOUT_PATH (default /?gallery=1&drift=0&every=40), LAYOUT_NO_SHOTS=1 to skip screenshots.
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

// require (not import) so Playwright resolves the same from the project's node_modules or a global install.
const { chromium } = createRequire(import.meta.url)('playwright')

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..', 'web_interface')
const SHOTS = path.resolve(HERE, '..', 'docs', 'shots')
const PAGE = process.env.LAYOUT_PATH || '/?gallery=1&drift=0&every=40'
const SHOOT = !process.env.LAYOUT_NO_SHOTS
const SIZES = [[412, 780], [360, 640], [430, 900]]
const TYPES = {
  '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.svg': 'image/svg+xml', '.glb': 'model/gltf-binary', '.mp4': 'video/mp4', '.webm': 'video/webm', '.ico': 'image/x-icon'
}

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
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const url = `http://127.0.0.1:${server.address().port}${PAGE}`

const launchArgs = ['--use-gl=swiftshader', '--enable-unsafe-swiftshader']
let browser
try { browser = await chromium.launch({ args: launchArgs }) } catch (e) {
  console.log(`[layout] Playwright Chromium unavailable (${e.message.split('\n')[0]}); trying installed Chrome.`)
  browser = await chromium.launch({ args: launchArgs, channel: 'chrome' })
}

// Everything the layout rule cares about. Each entry is measured only when it is actually painted
// (displayed, visible, non-zero box); a hidden element cannot overlap anything on screen.
const MEASURE = `(() => {
  const pick = (sel) => document.querySelector(sel)
  const shown = (el) => {
    if (!el) return null
    const cs = getComputedStyle(el)
    if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) return null
    const r = el.getBoundingClientRect()
    if (r.width < 1 || r.height < 1) return null
    return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }
  }
  const out = {}
  const add = (name, sel) => { const b = shown(pick(sel)); if (b) out[name] = b }
  add('show', '#show-fab'); add('tonight', '#event-fab'); add('fullscreen', '#fs-fab'); add('tour', '#tour-fab')
  add('controls', '#sidebar-toggle'); add('reset', '#reset-fab'); add('exit', '#fs-exit')
  for (const [k, sel] of [['show', '#show-fab'], ['tonight', '#event-fab'], ['fullscreen', '#fs-fab'], ['tour', '#tour-fab']]) {
    const el = pick(sel); if (el && out[k]) out['__over_' + k] = el.scrollWidth - el.clientWidth
  }
  const cap = pick('#caption'); if (cap && cap.classList.contains('on') && cap.textContent.trim()) add('caption', '#caption')
  add('stats', '.stat-row')
  if (!document.body.classList.contains('sidebar-collapsed')) add('drawer', '#sidebar')
  out.__scrollW = document.documentElement.scrollWidth
  out.__innerW = window.innerWidth
  out.__innerH = window.innerHeight
  out.__captionOn = !!(cap && cap.classList.contains('on'))
  return out
})()`

const overlap = (a, b, tol = 0.5) =>
  a.left < b.right - tol && b.left < a.right - tol && a.top < b.bottom - tol && b.top < a.bottom - tol

const failures = []
const report = []
const fail = (msg) => { failures.push(msg); console.log(`[layout] FAIL ${msg}`) }

try {
  for (const [w, h] of SIZES) {
    const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 2.6, isMobile: true, hasTouch: true })
    const page = await ctx.newPage()
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    await page.goto(url, { waitUntil: 'load', timeout: 60000 })
    // ?gallery=1 starts behind a "tap to start" overlay; the tap also starts the show.
    const tap = page.locator('#first-tap')
    if (await tap.isVisible().catch(() => false)) await tap.tap()
    await page.waitForTimeout(3200) // past the first tap's 3 s reveal timer, so it cannot remove fs-show below
    const showOn = await page.evaluate(() => document.getElementById('show-fab')?.getAttribute('aria-pressed') === 'true')
    if (!showOn) fail(`${w}x${h}: the show is not running (show button aria-pressed is not true)`)
    // Full screen fades the controls out until the visitor moves or taps (app.js revealChrome adds
    // body.fs-show for 3 s). Set the same class and keep it, so every measurement is the revealed state.

    const reveal = () => page.evaluate(() => document.body.classList.add('fs-show'))
    for (const state of ['closed', 'open']) {
      await reveal()
      const collapsed = await page.evaluate(() => document.body.classList.contains('sidebar-collapsed'))
      if ((state === 'open') === collapsed) await page.locator('#sidebar-toggle').tap()
      // The sheet slides for 0.5 s; let it settle before measuring.
      await page.waitForTimeout(900)
      await reveal() // every tap starts a 3 s reveal timer in app.js; re-apply so the measured state is the shown one
      // Captions only appear for titled pictures (the gallery's file names are not titled), so the check
      // fills the caption with a worst-case label and shows it, the same DOM and classes caption.js uses.
      await page.evaluate(() => {
        const cap = document.getElementById('caption')
        cap.replaceChildren(...[['cap-title', 'Untitled study in blue and bone, a long working title'], ['cap-artist', 'Artist Name Here'], ['cap-detail', '1998 · oil on canvas, 120 × 90 cm']].map(([c, t]) => { const d = document.createElement('div'); d.className = c; d.textContent = t; return d }))
        cap.classList.add('on')
      })
      await page.waitForTimeout(1300) // the caption fades in over 1.2 s
      await reveal()
      const m = await page.evaluate(MEASURE)
      const label = `${w}x${h} ${state}`
      report.push({ label, m })
      console.log(`[layout] ${label}: ${Object.keys(m).filter((k) => !k.startsWith('__')).join(', ')} (captionOn=${m.__captionOn})`)

      if (state === 'closed' && !m.caption) fail(`${label}: caption not measured (not shown)`)
      if (state === 'open' && m.caption) fail(`${label}: caption is showing while the drawer is open (it should step aside)`)
      if (m.__scrollW > m.__innerW) fail(`${label}: page scrolls sideways (${m.__scrollW} > ${m.__innerW})`)
      const keys = Object.keys(m).filter((k) => !k.startsWith('__'))
      for (let i = 0; i < keys.length; i++) {
        for (let j = i + 1; j < keys.length; j++) {
          const a = keys[i], b = keys[j]
          if (overlap(m[a], m[b])) fail(`${label}: ${a} overlaps ${b}`)
        }
      }
      for (const k of ['show', 'tonight', 'fullscreen', 'tour']) {
        if (m['__over_' + k] > 1) fail(`${label}: the ${k} label overflows its button by ${m['__over_' + k]} px`)
      }
      if (state === 'closed') {
        const dock = ['show', 'tonight', 'fullscreen', 'tour'].map((k) => m[k]).filter(Boolean)
        if (dock.length !== 4) fail(`${label}: expected 4 floating buttons on screen, found ${dock.length}`)
        const tops = dock.map((b) => Math.round(b.top))
        if (Math.max(...tops) - Math.min(...tops) > 1) fail(`${label}: floating buttons are not one row (tops ${tops.join(', ')})`)
        if (dock.some((b) => b.left < 15.5 || b.right > w - 15.5)) fail(`${label}: floating buttons go past the 16 px gutter`)
        dock.forEach((b, i) => { if (b.height < 43.5) fail(`${label}: floating button ${i} is ${b.height.toFixed(1)} px tall (< 44)`) })
      }
      if (SHOOT) {
        fs.mkdirSync(SHOTS, { recursive: true })
        const file = path.join(SHOTS, `phone-${w}x${h}-drawer-${state}.png`)
        await reveal()
        await page.screenshot({ path: file })
        console.log(`[layout] saved ${path.relative(process.cwd(), file)}`)
      }
    }
    if (errors.length) fail(`${w}x${h}: page errors: ${errors.join(' | ')}`)
    await ctx.close()
  }

  // Accordion behaviour (components/accordion.js): one group open, first open by default, remembered
  // per device across a reload, keyboard operable, every header at least 44 px tall.
  {
    const ctx = await browser.newContext({ viewport: { width: 412, height: 780 }, deviceScaleFactor: 2.6, isMobile: true, hasTouch: true })
    const page = await ctx.newPage()
    const pageErrors = []
    page.on('pageerror', (e) => pageErrors.push(e.message))
    const openHeads = () => page.evaluate(() => [...document.querySelectorAll('.acc-head[aria-expanded="true"]')].map((b) => b.textContent.trim()))
    await page.goto(url, { waitUntil: 'load', timeout: 60000 })
    await page.waitForTimeout(1500)
    const first = await openHeads()
    if (first.length !== 1 || first[0] !== 'Source') fail(`accordion: expected Source open by default, got [${first.join(', ')}]`)
    // Groups hidden for the current render mode (e.g. ASCII while Particles is on) have no box; check the shown ones.
    const heads = (await page.evaluate(() => [...document.querySelectorAll('.acc-head')].filter((b) => !b.closest('.section').hidden).map((b) => ({ t: b.textContent.trim(), h: b.getBoundingClientRect().height }))))
    if (heads.length < 5) fail(`accordion: only ${heads.length} groups found`)
    heads.forEach((x) => { if (x.h < 43.5) fail(`accordion: "${x.t}" header is ${x.h.toFixed(1)} px tall (< 44)`) })
    await page.evaluate(() => [...document.querySelectorAll('.acc-head')].find((b) => b.textContent.trim() === 'Isometric studies').click())
    const second = await openHeads()
    if (second.length !== 1 || second[0] !== 'Isometric studies') fail(`accordion: opening a second group left [${second.join(', ')}] open`)
    await page.reload({ waitUntil: 'load', timeout: 60000 })
    await page.waitForTimeout(1500)
    const remembered = await openHeads()
    if (remembered.length !== 1 || remembered[0] !== 'Isometric studies') fail(`accordion: open group not remembered after reload, got [${remembered.join(', ')}]`)
    // Keyboard: Tab to the Render header and press Enter.
    await page.evaluate(() => [...document.querySelectorAll('.acc-head')].find((b) => b.textContent.trim() === 'Render').focus())
    await page.keyboard.press('Enter')
    const viaKeys = await openHeads()
    if (viaKeys.length !== 1 || viaKeys[0] !== 'Render') fail(`accordion: Enter on Render left [${viaKeys.join(', ')}] open`)
    const ariaOk = await page.evaluate(() => [...document.querySelectorAll('.acc-head')].every((b) => b.getAttribute('aria-controls') && document.getElementById(b.getAttribute('aria-controls'))))
    if (!ariaOk) fail('accordion: a header is missing aria-controls or its panel')
    if (pageErrors.length) fail(`accordion: page errors: ${pageErrors.join(' | ')}`)
    console.log(`[layout] accordion: ${heads.length} groups, default ${first[0]}, remembers and opens by keyboard`)
    await ctx.close()
  }
} finally {
  await browser.close()
  server.close()
}

console.log(failures.length
  ? `[layout] FAIL: ${failures.length} problem(s) across ${SIZES.length} sizes x 2 drawer states`
  : `[layout] PASS: no overlaps at ${SIZES.map(([w, h]) => `${w}x${h}`).join(', ')}, drawer closed and open`)
process.exit(failures.length ? 1 : 0)
