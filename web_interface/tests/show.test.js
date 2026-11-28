const test = require('node:test');
const assert = require('node:assert');
const { mulberry32 } = require('../engine/sampler.js');
const Show = require('../engine/show.js');

const BASE = { cell: 8, contrast: 130, size: 10, count: 100, glyphs: 'classic' };
const ENV = { particlesOK: true, countCap: 200, sinceCount: 1e9 };

test('same seed gives the same show; different seeds differ', () => {
    const run = (seed) => { const r = mulberry32(seed); return Array.from({ length: 20 }, () => Show.pickTargets(r, BASE, { render: 'ascii', glyphs: 'classic', motion: 'still', count: 100 }, ENV)); };
    assert.deepStrictEqual(run(7), run(7));
    assert.notDeepStrictEqual(run(7), run(8));
    assert.strictEqual(Show.seedFrom('abc'), Show.seedFrom('abc'));
    assert.notStrictEqual(Show.seedFrom('abc'), Show.seedFrom('abd'));
});

test('targets always stay inside the global limits and near the calibrated values', () => {
    const r = mulberry32(1);
    for (let i = 0; i < 2000; i++) {
        const base = { ...BASE, cell: 4 + r() * 24, contrast: 90 + r() * 140, size: 3 + r() * 30 };
        const t = Show.pickTargets(r, base, { render: 'ascii', glyphs: 'classic', motion: 'still', count: 100 }, ENV);
        for (const k of ['cell', 'contrast', 'size']) {
            const [lo, hi] = Show.LIMITS[k];
            assert.ok(t[k] >= Math.min(lo, base[k]) - 1e-9 && t[k] <= Math.max(hi, base[k]) + 1e-9, `${k}=${t[k]}`);
        }
        assert.ok(t.cell >= base.cell * 0.6 - 0.05 || base.cell * 0.6 < 6);
    }
});

test('clampTarget handles a calibrated value outside the limits', () => {
    assert.strictEqual(Show.clampTarget('cell', 20, 4), 9.6); // band tops out at 2.4x the calibrated cell
    assert.strictEqual(Show.clampTarget('cell', 3, 4), 6);
    assert.strictEqual(Show.clampTarget('contrast', 500, 130), 169);
});

test('glyph set only changes when fading in from particles; count only in particles, at most once a minute', () => {
    const r = mulberry32(3);
    for (let i = 0; i < 3000; i++) {
        const st = { render: i % 2 ? 'ascii' : 'particles', glyphs: 'classic', motion: 'still', count: 100 };
        const t = Show.pickTargets(r, BASE, st, { ...ENV, sinceCount: i % 3 ? 5 : 1e9 });
        if (t.glyphs !== st.glyphs) assert.ok(st.render === 'particles' && t.render === 'ascii');
        if (t.count !== null) assert.ok(st.render === 'particles' && t.render === 'particles' && ENV.sinceCount >= 60 && i % 3 === 0);
        assert.ok(t.count === null || (t.count >= 100 && t.count <= 200));
    }
});

test('no particles available: never switches render or count', () => {
    const r = mulberry32(5);
    for (let i = 0; i < 500; i++) {
        const t = Show.pickTargets(r, BASE, { render: 'ascii', glyphs: 'classic', motion: 'still', count: 100 }, { ...ENV, particlesOK: false });
        assert.strictEqual(t.render, 'ascii'); assert.strictEqual(t.count, null);
    }
});

test('camera pose is smooth and bounded', () => {
    const ph = [0.3, 1.1, 2.2, 3.3];
    let prev = Show.cameraPose(0, ph);
    for (let t = 0.05; t < 300; t += 0.05) {
        const p = Show.cameraPose(t, ph);
        assert.ok(Math.abs(p.pan[0]) <= 0.76 && Math.abs(p.pan[1]) <= 0.36 && p.dolly >= 0.55 && p.dolly <= 1.15);
        assert.ok(Math.abs(p.pan[0] - prev.pan[0]) < 0.05 && Math.abs(p.dolly - prev.dolly) < 0.02);
        prev = p;
    }
});

test('show eases (no jumps) and reloads at most once a minute', () => {
    const config = { ...BASE, render: 'particles', motion: 'still' };
    let reloads = 0; const reloadTimes = []; let clock = 0;
    const s = Show.create({ config, seed: 11, env: { particlesOK: () => true, countCap: () => 200 },
        hooks: { frame() {}, commit() {}, rebuildAtlas() {}, reload() { reloads++; reloadTimes.push(clock); } } });
    s.rebase();
    let prev = config.cell;
    for (; clock < 900; clock += 1 / 60) {
        s.update(1 / 60);
        assert.ok(Math.abs(config.cell - prev) < 0.5, `jump ${prev}->${config.cell}`);
        prev = config.cell;
        assert.ok(config.cell >= 6 && config.cell <= 25 && config.contrast >= 80 && config.contrast <= 220);
    }
    for (let i = 1; i < reloadTimes.length; i++) assert.ok(reloadTimes[i] - reloadTimes[i - 1] >= 60);
});
