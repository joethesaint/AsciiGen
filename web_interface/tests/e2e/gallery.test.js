// ?gallery=1 cycles the manifest's images with motion on, without errors, and loops.
const { launch, check, finish, SITE } = require('./harness');
(async () => {
  const { browser, page, errors } = await launch();
  const manifest = { images: [{ src: 'images/heart.jpg' }, { src: 'images/stamp.jpg' }, { src: 'images/trust.jpg' }] };
  await page.route('**/gallery/gallery.json*', (r) => r.fulfill({ json: manifest }));
  await page.goto(`${SITE}?gallery=1&seconds=3`);
  await page.waitForFunction(() => window.PointGen);
  const seen = [];
  const t0 = Date.now();
  while (Date.now() - t0 < 16000) {
    const u = await page.evaluate(() => window.PointGen.source && window.PointGen.source.url);
    if (u && seen[seen.length - 1] !== u) seen.push(u);
    await page.waitForTimeout(200);
  }
  const cfg = await page.evaluate(() => ({ render: window.PointGen.config.render, motion: window.PointGen.config.motion, orbit: window.PointGen.config.orbit }));
  check('cycles through the images in order and loops', seen.length >= 4 && seen[0].includes('heart') && seen[1].includes('stamp') && seen[2].includes('trust') && seen[3].includes('heart'), seen);
  check('motion is on', cfg.render === 'particles' && cfg.motion !== 'still' && cfg.orbit, cfg);
  check('no page errors', errors.filter((e) => e.startsWith('pageerror')).length === 0, errors);
  await browser.close(); finish();
})();
