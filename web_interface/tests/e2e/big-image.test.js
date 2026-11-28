// A phone photo (12 MP) must not be uploaded to the GPU at full size (mipmaps ~ 64 MB each).
const { launch, check, finish, open } = require('./harness');
(async () => {
  const { browser, page } = await launch();
  await open(page);
  const size = await page.evaluate(async () => {
    const c = document.createElement('canvas'); c.width = 4000; c.height = 3000;
    const g = c.getContext('2d'); g.fillStyle = '#888'; g.fillRect(0, 0, 4000, 3000); g.fillStyle = '#fff'; g.fillRect(500, 500, 2000, 1500);
    const url = URL.createObjectURL(await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.8)));
    await window.PointGen.load(url, false);
    const o = window.PointGen.sourceObject;
    const img = o.material.map.image;
    return { w: img.width, h: img.height, status: document.getElementById('status-msg').textContent };
  });
  check('texture image is capped at 2048 px', Math.max(size.w, size.h) <= 2048, size);
  await browser.close(); finish();
})();
