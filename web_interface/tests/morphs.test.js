const test = require('node:test');
const assert = require('node:assert');
const M = require('../engine/morphs.js');

const close = (a, b, eps = 1e-6) => assert.ok(Math.abs(a - b) < eps, `${a} != ${b}`);

test('transition: ramps 0 -> 1, holds until release, falls back to 0', () => {
    close(M.transitionAt(0, null), 0);
    close(M.transitionAt(M.RISE, null), 1);
    close(M.transitionAt(2.0, null), 1);             // still holding (image loading)
    close(M.transitionAt(1.0, 1.0), 1);
    close(M.transitionAt(1.0 + M.FALL, 1.0), 0);
    close(M.transitionEnd(1.0), 1.0 + M.FALL);
    close(M.transitionEnd(10), M.MAX_HOLD + M.FALL);   // a slow load never holds forever
});

test('transition is continuous (no jerks), also from a partial start', () => {
    for (const rel of [0.2, 1.0, 2.5, 9]) for (const from of [0, 0.25]) {
        let prev = M.transitionAt(0, rel, from);
        close(prev, from);
        for (let t = 0.01; t < 6; t += 0.01) {
            const v = M.transitionAt(t, rel, from);
            assert.ok(v >= 0 && v <= 1);
            assert.ok(Math.abs(v - prev) < 0.05, `jump at t=${t} rel=${rel}`);
            prev = v;
        }
    }
});

test('breathe: gentle partial pulse that returns to 0', () => {
    close(M.breatheAt(0), 0);
    close(M.breatheAt(M.BREATHE_LEN / 2), M.BREATHE_AMP);
    close(M.breatheAt(M.BREATHE_LEN), 0);
    for (let t = 0; t < 3; t += 0.05) assert.ok(M.breatheAt(t) <= M.BREATHE_AMP + 1e-9);
});

test('reduced-motion fade: down while loading, back to 1 after release', () => {
    close(M.fadeAt(0, null), 1);
    close(M.fadeAt(5, null), 0);
    close(M.fadeAt(1 + 0.45, 1), 1);
    assert.ok(M.fadeAt(0.2, 0.2) > 0 && M.fadeAt(0.2, 0.2) < 1);
});

test('pickStyle covers all four styles and never repeats the previous one', () => {
    const seen = new Set();
    for (let i = 0; i < 4; i++) seen.add(M.pickStyle(() => i / 4 + 0.01));
    assert.strictEqual(seen.size, 4);
    for (let p = 0; p < 4; p++) assert.notStrictEqual(M.pickStyle(() => p / 4 + 0.01, p), p);
});
