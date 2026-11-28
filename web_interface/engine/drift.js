/**
 * Living drift: while the show runs, the look slowly changes on its own.
 * Continuous values (cell size, contrast, particle size) ease toward new random targets
 * every 20-40 s; discrete ones (glyph set, colour, sprite, motion, render mode) only
 * change at a cut (the image change), where the fade or particle burst hides them.
 * stop() puts every value back exactly as it was before start().
 * Pure logic here; app.js supplies config, the limits and an apply() callback.
 */
(function (root) {
    // Continuous keys: [min, max] in config units. Cell min is raised to the device tier (smaller cells cost more).
    const RANGES = { cell: [8, 22], contrast: [100, 180], size: [6, 16] };
    const CHOICES = {
        glyphs: ['classic', 'detailed', 'blocks'],
        color: ['mono', 'source'],
        sprite: ['dots', 'glyphs'],
        motion: ['still', 'drift'], // no vortex: it smears the image past recognition
        render: ['ascii', 'particles'],
    };
    // Set once at show start (from start()), restored on stop, never drifted: count rebuilds the GPU pass.
    const FIXED = ['count'];
    const KEYS = [...Object.keys(RANGES), ...Object.keys(CHOICES), ...FIXED];
    // Gallery show: keep the artist's colours. Source colour only (mono turned paintings into grey noise),
    // with block or fine glyphs, the closest look to a painting. Start values for that look.
    const COLOUR = { choices: { color: ['source'], glyphs: ['blocks', 'detailed'] }, start: { color: 'source', glyphs: 'blocks' } };
    // Sharp show: the ASCII cell stays in a narrow band at the fine end, never coarse.
    const SHARP = { floor: 4, below: 2, band: 3 };

    const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
    /** Smooth in and out, 0..1 -> 0..1. */
    const ease = (t) => { t = clamp(t, 0, 1); return t * t * (3 - 2 * t); };

    /** Ranges for this device. sharp (default): cell in [tier cell - 2, +3], at least 4; else [tier cell, 22]. */
    function rangesFor({ cellMin = RANGES.cell[0], sharp = true } = {}) {
        if (sharp) {
            const lo = clamp(cellMin - SHARP.below, SHARP.floor, RANGES.cell[1]);
            return { ...RANGES, cell: [lo, Math.min(RANGES.cell[1], lo + SHARP.band)] };
        }
        const lo = clamp(Math.max(RANGES.cell[0], cellMin), RANGES.cell[0], RANGES.cell[1]);
        return { ...RANGES, cell: [lo, RANGES.cell[1]] };
    }

    /** Random target inside each range, at least a third of the range away from the current value when possible. */
    function pickTargets(current, ranges, rng = Math.random) {
        const out = {};
        for (const k of Object.keys(ranges)) {
            const [lo, hi] = ranges[k];
            const cur = clamp(Number(current[k]) || lo, lo, hi);
            let v = lo + rng() * (hi - lo);
            if (Math.abs(v - cur) < (hi - lo) / 3) v = cur + (v >= cur ? 1 : -1) * (hi - lo) / 3;
            if (v > hi || v < lo) v = cur - (v - cur); // bounce back inside
            out[k] = Math.round(clamp(v, lo, hi));
        }
        return out;
    }

    /** Values between `from` and `to` at t (0..1, eased), rounded to whole steps like the sliders. */
    function lerpParams(from, to, t) {
        const e = ease(t), out = {};
        for (const k of Object.keys(to)) out[k] = Math.round(from[k] + (to[k] - from[k]) * e);
        return out;
    }

    /** One discrete change for a cut: a key (render only if allowed) and a value different from now. */
    function pickCut(current, { allowRender = true, rng = Math.random, choices = {} } = {}) {
        const all = { ...CHOICES, ...choices };
        // Only keys that have somewhere else to go (a one-value list, like colour in a show, never cuts).
        const keys = Object.keys(all).filter((k) => (k !== 'render' || allowRender) && all[k].some((v) => v !== current[k]));
        if (!keys.length) return null;
        const key = keys[Math.floor(rng() * keys.length) % keys.length];
        const opts = all[key].filter((v) => v !== current[key]);
        return { key, value: opts[Math.floor(rng() * opts.length) % opts.length] };
    }

    const snapshot = (config) => { const s = {}; KEYS.forEach((k) => { s[k] = config[k]; }); return s; };

    /**
     * create({ config, apply(changedKeys), limits() -> {cellMin, particlesOK}, reduced() -> bool, rng })
     * Call tick(nowMs) every frame and cut() at an image change.
     */
    function create({ config, apply = () => {}, limits = () => ({}), reduced = () => false, rng = Math.random, startValues = () => ({}), choices = () => ({}) }) {
        let base = null;            // values before start(), restored by stop()
        let tween = null;           // { from, to, t0, dur }
        let nextAt = 0;
        let cutsSkipped = 0;
        const pinned = new Set();   // keys the user moved during the show: left alone, kept on stop
        const gap = () => (reduced() ? 90000 + rng() * 60000 : 20000 + rng() * 20000);

        function ranges() {
            const r = rangesFor(limits());
            pinned.forEach((k) => { delete r[k]; });
            return r;
        }

        return {
            get active() { return !!base; },
            start(now = 0) {
                if (base) return;
                base = snapshot(config);
                pinned.clear();
                // Show starting point: sharpest cell of the band, plus any fixed values (e.g. the tier's max count).
                const first = { cell: ranges().cell[0], ...startValues() };
                const changed = Object.keys(first).filter((k) => KEYS.includes(k) && first[k] !== undefined && config[k] !== first[k]);
                changed.forEach((k) => { config[k] = first[k]; });
                if (changed.length) apply(changed);
                tween = null;
                nextAt = now + 8000; // a first change soon, so the show visibly lives
            },
            stop() {
                if (!base) return;
                const changed = KEYS.filter((k) => !pinned.has(k) && config[k] !== base[k]);
                changed.forEach((k) => { config[k] = base[k]; });
                base = null; tween = null;
                if (changed.length) apply(changed);
            },
            /** The user changed `key` by hand: keep their value now and after stop(). */
            pin(key) { if (base && KEYS.includes(key)) { pinned.add(key); base[key] = config[key]; } },
            /** Values to save as the user's settings (not the drifted ones). */
            saved() { return base ? { ...config, ...base } : { ...config }; },
            tick(now) {
                if (!base) return;
                const r = ranges();
                // The FPS guard may have raised the floor; never sit below it.
                if (r.cell && config.cell < r.cell[0]) { config.cell = r.cell[0]; apply(['cell']); }
                if (!tween && now >= nextAt) {
                    const from = {}; Object.keys(r).forEach((k) => { from[k] = config[k]; });
                    tween = { from, to: pickTargets(from, r, rng), t0: now, dur: 7000 + rng() * 5000 };
                }
                if (!tween) return;
                const t = (now - tween.t0) / tween.dur;
                const vals = lerpParams(tween.from, tween.to, t);
                const changed = Object.keys(vals).filter((k) => !pinned.has(k) && config[k] !== vals[k]);
                changed.forEach((k) => { config[k] = vals[k]; });
                if (changed.length) apply(changed);
                if (t >= 1) { tween = null; nextAt = now + gap(); }
            },
            /** At an image change (hidden by the fade/burst): maybe switch one discrete look. */
            cut() {
                if (!base) return null;
                // Reduced motion: one in four cuts; otherwise about every other cut.
                if (++cutsSkipped < (reduced() ? 4 : 2)) return null;
                cutsSkipped = 0;
                const { particlesOK = true } = limits();
                const c = pickCut(config, { allowRender: particlesOK, rng, choices: choices() });
                if (!c) return null;
                if (pinned.has(c.key)) return null;
                config[c.key] = c.value;
                apply([c.key]);
                return c;
            },
        };
    }

    const api = { RANGES, CHOICES, COLOUR, KEYS, FIXED, SHARP, ease, rangesFor, pickTargets, lerpParams, pickCut, snapshot, create };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else root.Drift = api;
})(this);
