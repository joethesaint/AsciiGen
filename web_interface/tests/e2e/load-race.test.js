// A slow load that was superseded must not replace the newer source when it finally finishes.
const { launch, check, finish, open } = require('./harness');
(async () => {
  const { browser, page } = await launch();
  await page.route('**/images/event-artwork.jpg*', async (r) => { await new Promise((s) => setTimeout(s, 2500)); r.continue(); });
  await open(page);
  await page.evaluate(() => { window.PointGen.load('images/event-artwork.jpg', false); }); // slow, not awaited
  await page.evaluate(() => window.PointGen.load('images/heart.jpg', false));                // user taps another image
  await page.waitForTimeout(4000);                                                           // slow one finishes now
  const shown = await page.evaluate(() => window.PointGen.source.url);
  const tex = await page.evaluate(() => (window.PointGen.sourceObject.children[0] || window.PointGen.sourceObject).material.map.image.src);
  check('last requested image is the one on screen', shown === 'images/heart.jpg' && /heart/.test(tex), { shown, tex });
  await browser.close(); finish();
})();
