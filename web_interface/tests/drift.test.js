const test = require('node:test');
const assert = require('node:assert');
const Drift = require('../engine/drift.js');

// Small deterministic RNG so the tests are repeatable.
const seeded = (seed = 1) => () => { seed = (seed * 16807) % 2147483647; return (seed - 1) / 2147483646; };
const baseConfig = () => ({ render: 'ascii', glyphs: 'classic', color: 'mono', sprite: 'dots', motion: 'still', cell: 8, contrast: 130, size: 10, count: 80, spring: 14 });

test('ease: clamped, smooth, monotonic', () => {
    assert.strictEqual(Drift.ease(-1), 0);
    assert.strictEqual(Drift.ease(0), 0);
    assert.strictEqual(Drift.ease(0.5), 0.5);
    assert.strictEqual(Drift.ease(1), 1);
    assert.strictEqual(Drift.ease(2), 1);
    let prev = 0;
    for (let t = 0; t <= 1; t += 0.05) { const v = Drift.ease(t); assert.ok(v >= prev); prev = v; }
});

test('ranges: sharp band at the fine end by default; wide mode never below the tier', () => {
    assert.deepStrictEqual(Drift.rangesFor({ cellMin: 8 }).cell, [6, 9]);
    assert.deepStrictEqual(Drift.rangesFor({ cellMin: 10 }).cell, [8, 11]);
    assert.deepStrictEqual(Drift.rangesFor({ cellMin: 4 }).cell, [4, 7], 'never below the slider minimum');
    assert.deepStrictEqual(Drift.rangesFor({ cellMin: 10, sharp: false }).cell, [10, 22]);
    assert.deepStrictEqual(Drift.rangesFor({ cellMin: 4, sharp: false }).cell, [8, 22]);
    assert.deepStrictEqual(Drift.rangesFor({ cellMin: 99, sharp: false }).cell, [22, 22]);
});

test('show start: sharpest cell and the tier max count, once; stop restores both', () => {
    const config = { ...baseConfig(), cell: 14, count: 40 }; const applied = [];
    const d = Drift.create({ config, rng: seeded(6), limits: () => ({ cellMin: 8 }), startValues: () => ({ count: 200 }), apply: (k) => applied.push(...k) });
    d.start(0);
    assert.strictEqual(config.cell, 6);
    assert.strictEqual(config.count, 200);
    for (let now = 0; now < 300000; now += 16) {
        d.tick(now);
        assert.ok(config.cell >= 6 && config.cell <= 9, `cell ${config.cell} left the sharp band`);
        assert.strictEqual(config.count, 200);
    }
    assert.strictEqual(applied.filter((k) => k === 'count').length, 1, 'count is set once, not repeatedly');
    d.stop();
    assert.strictEqual(config.cell, 14);
    assert.strictEqual(config.count, 40);
});

test('targets stay inside the ranges and are whole numbers', () => {
    const rng = seeded(7), r = Drift.rangesFor({ cellMin: 10 });
    let cur = { cell: 10, contrast: 130, size: 10 };
    for (let i = 0; i < 500; i++) {
        const t = Drift.pickTargets(cur, r, rng);
        for (const k of Object.keys(r)) { assert.ok(t[k] >= r[k][0] && t[k] <= r[k][1], `${k}=${t[k]}`); assert.ok(Number.isInteger(t[k])); }
        cur = t;
    }
});

test('tween never jumps: one frame moves a value by at most a small step', () => {
    const config = baseConfig();
    const d = Drift.create({ config, rng: seeded(3), limits: () => ({ cellMin: 8 }) });
    d.start(0);
    let prev = { ...config };
    for (let now = 0; now < 200000; now += 16) {
        d.tick(now);
        assert.ok(Math.abs(config.cell - prev.cell) <= 1, `cell jumped ${prev.cell} -> ${config.cell} at ${now}`);
        assert.ok(Math.abs(config.contrast - prev.contrast) <= 2);
        assert.ok(config.cell >= 6 && config.cell <= 9);
        prev = { ...config };
    }
    assert.strictEqual(config.count, 80, 'drift never touches the particle count');
});

test('changes come every 20-40 s (much rarer with reduced motion)', () => {
    const count = (reduced) => {
        const config = baseConfig(); let starts = 0, was = false;
        const d = Drift.create({ config, rng: seeded(5), reduced: () => reduced });
        d.start(0);
        let last = { ...config };
        for (let now = 0; now < 600000; now += 50) {
            d.tick(now);
            const moving = config.cell !== last.cell || config.contrast !== last.contrast || config.size !== last.size;
            if (moving && !was) starts++;
            was = moving; last = { ...config };
        }
        return starts;
    };
    const normal = count(false), reduced = count(true);
    assert.ok(normal > reduced * 2, `normal ${normal} vs reduced ${reduced}`);
});

test('stop restores every drifted value; saved() is the user values during the show', () => {
    const config = baseConfig(); const applied = [];
    const d = Drift.create({ config, rng: seeded(9), apply: (k) => applied.push(...k) });
    d.start(0);
    for (let now = 0; now < 120000; now += 16) d.tick(now);
    for (let i = 0; i < 10; i++) d.cut();
    assert.notDeepStrictEqual(Drift.snapshot(config), Drift.snapshot(baseConfig()));
    assert.deepStrictEqual(Drift.snapshot(d.saved()), Drift.snapshot(baseConfig()));
    d.stop();
    assert.deepStrictEqual(config, baseConfig());
    assert.ok(!d.active);
});

test('a value the user moves during the show is kept after stop', () => {
    const config = baseConfig();
    const d = Drift.create({ config, rng: seeded(2) });
    d.start(0);
    for (let now = 0; now < 30000; now += 16) d.tick(now);
    config.contrast = 200; d.pin('contrast');
    for (let now = 30000; now < 120000; now += 16) d.tick(now);
    assert.strictEqual(config.contrast, 200, 'pinned value is not drifted');
    d.stop();
    assert.strictEqual(config.contrast, 200);
    assert.strictEqual(config.cell, 8);
});

test('cuts: discrete switch only, never particles when the device cannot', () => {
    const config = baseConfig();
    const d = Drift.create({ config, rng: seeded(4), limits: () => ({ particlesOK: false }) });
    assert.strictEqual(d.cut(), null, 'nothing before start');
    d.start(0);
    for (let i = 0; i < 200; i++) {
        const c = d.cut();
        if (c) { assert.ok(Drift.CHOICES[c.key].includes(c.value)); assert.notStrictEqual(c.key, 'render'); }
    }
    assert.strictEqual(config.render, 'ascii');
});

test('the FPS guard raising the floor pulls the cell up', () => {
    const config = baseConfig(); let floor = 8;
    const d = Drift.create({ config, rng: seeded(1), limits: () => ({ cellMin: floor }) });
    d.start(0); assert.strictEqual(config.cell, 6); floor = 10; d.tick(1);
    assert.ok(config.cell >= 8, 'band floor follows the tier');
});

test('gallery colour: starts in source colour with blocks, never cuts to mono, restores on stop', () => {
    const config = baseConfig(); // mono, classic
    const d = Drift.create({ config, rng: seeded(11), startValues: () => Drift.COLOUR.start, choices: () => Drift.COLOUR.choices });
    d.start(0);
    assert.strictEqual(config.color, 'source');
    assert.strictEqual(config.glyphs, 'blocks');
    let cuts = 0, renders = new Set();
    for (let i = 0; i < 400; i++) {
        const c = d.cut();
        if (c) { cuts++; assert.notStrictEqual(c.key, 'color'); }
        assert.strictEqual(config.color, 'source', 'colour never leaves source');
        assert.ok(['blocks', 'detailed'].includes(config.glyphs), `glyphs ${config.glyphs}`);
        renders.add(config.render);
        if (i % 5 === 0) for (let t = 0; t < 40; t++) d.tick(i * 1000 + t * 100); // the motion keeps going
    }
    assert.ok(cuts > 50, 'cuts still happen (render, sprite, motion, glyphs)');
    assert.ok(renders.has('ascii') && renders.has('particles'), 'ascii is allowed, just never mono');
    assert.ok(config.cell >= 6 && config.cell <= 9, 'cell stays in the sharp band');
    d.stop();
    assert.deepStrictEqual(config, baseConfig());
});

test('pickCut: a key with only its current value is never picked; nothing to pick returns null', () => {
    const cur = { color: 'source', glyphs: 'blocks', sprite: 'dots', motion: 'still', render: 'ascii' };
    const only = { color: ['source'], glyphs: ['blocks'], sprite: ['dots'], motion: ['still'], render: ['ascii'] };
    assert.strictEqual(Drift.pickCut(cur, { choices: only }), null);
    const r = seeded(3);
    for (let i = 0; i < 100; i++) assert.strictEqual(Drift.pickCut(cur, { choices: { ...only, motion: ['still', 'drift'] }, rng: r }).key, 'motion');
});
