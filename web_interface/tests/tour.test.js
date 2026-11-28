const test = require('node:test');
const assert = require('node:assert');
const Tour = require('../engine/tour.js');

const D = [{ x: 0.5, y: 0.3 }, { x: -0.4, y: -0.2 }];

function img(w, h, fn) {
    const d = new Uint8ClampedArray(w * h * 4);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const v = fn(x, y), i = (y * w + x) * 4; d[i] = d[i + 1] = d[i + 2] = v; d[i + 3] = 255; }
    return d;
}

test('pickDetails finds the bright, high-contrast patch and a second one far from it', () => {
    const W = 96, H = 96;
    // dim, flat picture with a bright checkerboard patch around (0.7, 0.35)
    const px = img(W, H, (x, y) => (Math.abs(x / W - 0.7) < 0.1 && Math.abs(y / H - 0.35) < 0.1 ? ((x + y) % 4 < 2 ? 255 : 120) : 40));
    const [a, b] = Tour.pickDetails(px, W, H);
    assert.ok(Math.abs(a.u - 0.7) < 0.15 && Math.abs(a.v - 0.35) < 0.15, JSON.stringify(a));
    assert.ok(Math.hypot(a.u - b.u, a.v - b.v) >= 0.3);
    for (const p of [a, b]) assert.ok(p.u > 0.1 && p.u < 0.9 && p.v > 0.1 && p.v < 0.9);
});

test('pickDetails copes with a flat image', () => {
    const px = img(96, 96, () => 128);
    const d = Tour.pickDetails(px, 96, 96);
    assert.strictEqual(d.length, 2);
});

test('loop starts and ends wide, and is continuous at the loop point', () => {
    for (const reduced of [false, true]) {
        const T = Tour.shots(reduced).total;
        const s = Tour.poseAt(0, D, reduced), e = Tour.poseAt(T - 1e-6, D, reduced);
        assert.ok(Math.abs(s.dolly - 1) < 1e-9 && s.pan[0] === 0 && s.pan[1] === 0);
        assert.ok(Math.abs(e.dolly - 1) < 1e-3 && Math.abs(e.pan[0]) < 1e-3 && Math.abs(e.azimuth - s.azimuth) < 1e-3);
    }
});

test('camera never jerks: bounded speed and acceleration over three loops', () => {
    for (const [reduced, loop] of [[false, 40], [true, 40], [false, 12], [true, 12]]) {
        const sc = 40 / loop / (reduced ? 1 : 1), lim = 0.25 * sc * (loop < 40 ? 1 : 1);
        const dt = 1 / 60, N = Math.round(3 * Tour.shots(reduced, loop).total / dt);
        let p0 = Tour.poseAt(0, D, reduced, loop), v0 = null;
        for (let i = 1; i < N; i++) {
            const p = Tour.poseAt(i * dt, D, reduced, loop);
            const v = [(p.pan[0] - p0.pan[0]) / dt, (p.pan[1] - p0.pan[1]) / dt, (p.dolly - p0.dolly) / dt, (p.azimuth - p0.azimuth) / dt];
            assert.ok(v.every((x) => Math.abs(x) < lim), `speed ${v} (loop ${loop})`);
            if (v0) assert.ok(v.every((x, k) => Math.abs(x - v0[k]) / dt < 2.5 * sc * sc), `accel at ${i}`);
            p0 = p; v0 = v;
        }
    }
});

test('push-in actually zooms in on the detail; reduced motion is gentler', () => {
    const S = Tour.shots(false);
    const mid = Tour.poseAt(S.hold + S.push + 1, D, false);
    assert.ok(mid.dolly < 0.5 && mid.pan[0] > 0.4);
    const S2 = Tour.shots(true), mid2 = Tour.poseAt(S2.hold + S2.push + 1, D, true);
    assert.ok(mid2.dolly > mid.dolly && Math.abs(mid2.pan[0]) < Math.abs(mid.pan[0]));
    assert.ok(S2.total > S.total);
    let maxAz = 0, maxAz2 = 0;
    for (let t = 0; t < S.total; t += 0.1) maxAz = Math.max(maxAz, Math.abs(Tour.poseAt(t, D, false).azimuth));
    for (let t = 0; t < S2.total; t += 0.1) maxAz2 = Math.max(maxAz2, Math.abs(Tour.poseAt(t, D, true).azimuth));
    assert.ok(maxAz2 < maxAz / 2);
});

test('breathe is a soft pulse up to 0.3 about every 6 s, and never negative', () => {
    let max = 0, peaks = 0, prev = 0, prev2 = 0;
    for (let t = 0; t < 60; t += 0.05) {
        const v = Tour.breathe(t, false); assert.ok(v >= 0 && v <= 0.3 + 1e-9); max = Math.max(max, v);
        if (prev > prev2 && prev > v && prev > 0.1) peaks++;
        prev2 = prev; prev = v;
    }
    assert.ok(max > 0.29); assert.strictEqual(peaks, 10);
    assert.ok(Tour.breathe(1.2, true) <= 0.15 + 1e-9);
});

test('tour: new image fades in from the old pose; returnToWide eases back without jumps', () => {
    const tour = Tour.create({});
    tour.setImage(D);
    let prev = tour.update(0), maxStep = 0;
    for (let i = 0; i < 60 * 15; i++) { const p = tour.update(1 / 60); maxStep = Math.max(maxStep, Math.abs(p.dolly - prev.dolly)); prev = p; } // deep in the push-in
    assert.ok(prev.dolly < 1);
    tour.returnToWide(1);
    for (let i = 0; i < 90; i++) { const p = tour.update(1 / 60); maxStep = Math.max(maxStep, Math.abs(p.dolly - prev.dolly), Math.abs(p.pan[0] - prev.pan[0])); prev = p; }
    assert.ok(Math.abs(prev.dolly - 1) < 1e-6 && Math.abs(prev.pan[0]) < 1e-6);
    assert.ok(maxStep < 0.02, `step ${maxStep}`);
    // a new image while zoomed: no jump
    for (let i = 0; i < 60 * 12; i++) prev = tour.update(1 / 60);
    tour.setImage(D);
    const p = tour.update(1 / 60);
    assert.ok(Math.abs(p.dolly - prev.dolly) < 0.02 && Math.abs(p.pan[0] - prev.pan[0]) < 0.02);
});
