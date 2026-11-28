// Shared Playwright harness: serves the site's CDN scripts from a local cache so the
// run needs no network, launches software-GL Chromium at a phone viewport.
// Usage: (python3 -m http.server 8765 -d web_interface &); node web_interface/tests/e2e/<test>.js
// Optional CDN_DIR=<dir with the 5 cached three.js scripts> to run offline.
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path');
const CDN_DIR = process.env.CDN_DIR || '';
const SITE = process.env.SITE || 'http://localhost:8765/';
const MAP = {
  'three.min.js': 'three.js', 'GLTFLoader.js': 'GLTFLoader.js', 'OrbitControls.js': 'OrbitControls.js',
  'RoomEnvironment.js': 'RoomEnvironment.js', 'GPUComputationRenderer.js': 'GPUComputationRenderer.js',
};
async function launch({ phone = true } = {}) {
  const browser = await chromium.launch({ args: ['--use-gl=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist', '--js-flags=--expose-gc', '--enable-precise-memory-info'] });
  const ctx = await browser.newContext(phone
    ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, hasTouch: true, isMobile: true }
    : { viewport: { width: 1280, height: 800 } });
  await ctx.route('**/*', (route) => {
    const u = new URL(route.request().url());
    const f = MAP[path.basename(u.pathname)];
    if (f && u.hostname.includes('cdn') && CDN_DIR && fs.existsSync(path.join(CDN_DIR, f))) return route.fulfill({ path: path.join(CDN_DIR, f), contentType: 'application/javascript' });
    if (u.hostname.includes('fonts.g') || u.hostname.includes('polyfork')) return route.abort();
    route.continue();
  });
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push('pageerror: ' + e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
  return { browser, page, errors };
}
const results = [];
function check(name, ok, detail) { results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? '  ' + JSON.stringify(detail) : ''}`); }
function finish() { process.exit(results.every(Boolean) ? 0 : 1); }
const mem = (page) => page.evaluate(() => ({ ...window.PointGen.renderer.info.memory, programs: window.PointGen.renderer.info.programs.length }));
async function open(page) { await page.goto(SITE); await page.waitForFunction(() => window.PointGen); await page.waitForTimeout(500); }
module.exports = { launch, SITE, check, finish, mem, open };
