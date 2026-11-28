// Soak: opens /?gallery=1&every=5 and logs JS heap, GPU object counts, errors and image changes every minute.
// Usage: SITE=http://localhost:8765/ MINUTES=30 node web_interface/tests/e2e/soak.js
const { launch, SITE } = require('./harness');
(async () => {
  const minutes = +(process.env.MINUTES || 30);
  const { browser, page, errors } = await launch({ phone: process.env.PHONE !== '0' });
  let lost = 0;
  await page.goto(`${SITE}?gallery=1&every=5`);
  await page.waitForFunction(() => window.PointGen);
  await page.evaluate(() => { window.__shown = 0; window.__last = null; window.__lost = 0;
    setInterval(() => { const s = window.PointGen.source && window.PointGen.source.url; if (s && s !== window.__last) { window.__last = s; window.__shown++; } }, 250);
    window.PointGen.renderer.domElement.addEventListener('webglcontextlost', () => { window.__lost++; }); });
  const rows = [];
  for (let m = 1; m <= minutes; m++) {
    await page.waitForTimeout(60000);
    const r = await page.evaluate(() => { const i = window.PointGen.renderer.info; return {
      heapMB: +(performance.memory.usedJSHeapSize / 1048576).toFixed(1), geom: i.memory.geometries, tex: i.memory.textures, prog: i.programs.length,
      shown: window.__shown, ctxLost: window.__lost, glLost: window.PointGen.renderer.getContext().isContextLost() }; }).catch((e) => ({ err: e.message }));
    r.min = m; r.errors = errors.length; rows.push(r);
    console.log(JSON.stringify(r)); if (r.err) break;
  }
  console.log('ERRORS', JSON.stringify([...new Set(errors)].slice(0, 10)));
  await browser.close();
})().catch((e) => { console.error('SOAK FAIL', e.message); process.exit(1); });
