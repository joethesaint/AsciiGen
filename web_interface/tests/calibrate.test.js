const test = require('node:test');
const assert = require('node:assert');
const { imageStats, autoCalibrate } = require('../engine/calibrate.js');

const W = 128, H = 128, TV = { width: 1920, height: 1080 }, PHONE = { width: 390, height: 800 };
function make(fn) {
    const d = new Uint8ClampedArray(W * H * 4);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
        const [r, g, b] = fn(x, y); const i = (y * W + x) * 4;
        d[i] = r; d[i + 1] = g; d[i + 2] = b; d[i + 3] = 255;
    }
    return d;
}
const run = (fn, vp = TV) => autoCalibrate(imageStats(make(fn), W, H), vp);

const flat = () => [128, 128, 128];
const bw = (x, y) => ((x >> 3) + (y >> 3)) % 2 ? [255, 255, 255] : [0, 0, 0];
const vivid = (x, y) => [(x * 2) % 256, 255 - (y * 2) % 256, (x + y) % 2 ? 40 : 220];
const dark = (x, y) => (Math.hypot(x - 64, y - 64) < 25 ? [230, 220, 200] : [8, 8, 10]);
const light = (x, y) => (Math.hypot(x - 64, y - 64) < 25 ? [40, 40, 40] : [245, 245, 240]);
const lowContrast = (x) => { const v = 110 + (x % 32); return [v, v, v]; };

test('flat grey: mono, no edges, no invert', () => {
    const s = run(flat);
    assert.strictEqual(s.color, 'mono'); assert.strictEqual(s.edges, false); assert.strictEqual(s.invert, false);
});
test('high-contrast B/W: mono, edge lines on, finer cells than a flat image', () => {
    const s = run(bw);
    assert.strictEqual(s.color, 'mono'); assert.strictEqual(s.edges, true);
    assert.ok(s.cell <= run(flat).cell);
});
test('very colourful picture uses source colour', () => {
    assert.strictEqual(run(vivid).color, 'source');
});
test('dark background is not inverted; light background is', () => {
    assert.strictEqual(run(dark).invert, false);
    assert.strictEqual(run(light).invert, true);
});
test('narrow tonal range gets more contrast than a full range', () => {
    assert.ok(run(lowContrast).contrast > run(bw).contrast);
});
test('settings stay inside the slider ranges, on TV and phone', () => {
    for (const fn of [flat, bw, vivid, dark, light, lowContrast]) for (const vp of [TV, PHONE]) {
        const s = run(fn, vp);
        assert.ok(s.cell >= 4 && s.cell <= 28); assert.ok(s.contrast >= 50 && s.contrast <= 250);
    }
});
test('a phone gets a smaller cell than the TV for the same picture', () => {
    assert.ok(run(vivid, PHONE).cell <= run(vivid, TV).cell);
});

test('cell size is biased fine on a 1080p TV: never coarse, never below the floor', () => {
    const { autoCalibrate } = require('../engine/calibrate.js');
    const base = { p2: 0.05, p50: 0.5, p98: 0.95, mean: 0.5, colorfulness: 10, borderLuma: 0.2, aspect: 1 };
    for (const edgeDensity of [0, 0.05, 0.1, 0.3]) {
        const { cell } = autoCalibrate({ ...base, edgeDensity }, { width: 1920, height: 1080 });
        assert.ok(cell >= 4 && cell <= 8, `edgeDensity ${edgeDensity}: cell ${cell}`);
        assert.ok(autoCalibrate({ ...base, edgeDensity }, { width: 1920, height: 1080, minCell: 8 }).cell >= 8);
    }
    assert.ok(autoCalibrate({ ...base, edgeDensity: 0, aspect: 1.8 }, { width: 3840, height: 2160 }).cell <= 12);
});
