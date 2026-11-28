// Every load must free the previous source's GPU objects (geometry, material, texture).
const { launch, check, finish, mem, open } = require('./harness');
(async () => {
  const { browser, page } = await launch();
  await open(page);
  const imgs = ['images/heart.jpg', 'images/stamp.jpg', 'images/trust.jpg', 'images/blonde.jpg'];
  const load = (u) => page.evaluate((u) => window.PointGen.load(u, false), u);
  for (const u of imgs) await load(u); // warm up: shaders and particle buffers exist now
  const a = await mem(page);
  for (let i = 0; i < 24; i++) await load(imgs[i % imgs.length]);
  const b = await mem(page);
  check('geometries do not grow over 24 loads', b.geometries - a.geometries <= 2, { before: a.geometries, after: b.geometries });
  check('textures do not grow over 24 loads', b.textures - a.textures <= 2, { before: a.textures, after: b.textures });
  await browser.close(); finish();
})();
