// Rebuilding the GPU compute pass (a different particle count) must release the old one.
// Calls ParticleSystem.setData directly so image loading can't hide or add leaks.
const { launch, check, finish, mem, open } = require('./harness');
(async () => {
  const { browser, page } = await launch();
  await open(page);
  const rebuild = (n) => page.evaluate((n) => {
    const P = window.PointGen.particles;
    P.setData(new Float32Array(n * 3), new Float32Array(n * 3), new Float32Array(n));
  }, n);
  const sizes = [40, 50, 60, 70, 80, 90, 100, 110].map((s) => s * s);
  await rebuild(sizes[0]); await rebuild(sizes[1]);
  const a = await mem(page);
  for (let i = 0; i < 24; i++) await rebuild(sizes[i % sizes.length]);
  const b = await mem(page);
  check('textures stay bounded across 24 rebuilds', b.textures - a.textures <= 2, { before: a.textures, after: b.textures });
  await browser.close(); finish();
})();
