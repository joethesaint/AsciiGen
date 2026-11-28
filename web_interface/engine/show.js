/**
 * Live show: the page wanders through its own settings like a living thing.
 *
 * Every 6-12 s it picks new random targets (cell size, contrast, particle size, motion, sometimes
 * ASCII <-> particles, character set, rarely particle count) near the auto-calibrated values and
 * EASES to them. Meanwhile the camera drifts, pans and dollies across the picture.
 * Everything runs off a seeded RNG, so "?seed=N" replays the same show.
 *
 * This module only decides numbers; app.js applies them through its existing setters. The pure
 * parts (rng, bounds, picking) run in Node tests.
 */
(function (root) {
    const mulberry32 = typeof require !== 'undefined' ? require('./sampler.js').mulberry32 : root.Sampler.mulberry32;
    const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
    const smooth = (t) => t * t * (3 - 2 * t);

    const LIMITS = { cell: [6, 25], contrast: [80, 220], size: [5, 22] };
    const MOTIONS = ['still', 'drift', 'vortex'];
    const GLYPH_SETS = ['classic', 'detailed', 'blocks'];
    const COUNT_COOLDOWN = 60; // s: a count change rebuilds GPU buffers, so at most once a minute

    // "?seed=abc" or "?seed=42" -> a number. Same text, same show.
    function seedFrom(text) {
        let h = 2166136261;
        for (const ch of String(text)) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
        return h >>> 0;
    }

    /** Keeps a numeric target inside the global limits AND a band around the calibrated value. */
    function clampTarget(key, value, base) {
        const [lo, hi] = LIMITS[key];
        let a = lo, b = hi;
        const band = { cell: [0.6, 2.4], contrast: [0.75, 1.3], size: [0.5, 1.6] }[key];
        if (band && base) {
            a = Math.max(lo, base * band[0]);
            b = Math.min(hi, base * band[1]);
            if (a > b) return clamp(base, lo, hi); // calibrated value sits outside the global limits
        }
        return clamp(value, a, b);
    }

    /**
     * Picks the next targets. base: auto-calibrated { cell, contrast, size, count, glyphs }.
     * state: current { render, glyphs, motion, count }. env: { particlesOK, countCap, sinceCount (s) }.
     * Discrete changes (render, glyphs, count) are returned only when they should happen now.
     */
    function pickTargets(rng, base, state, env) {
        const lerp = (a, b) => a + (b - a) * rng();
        const t = {
            cell: clampTarget('cell', lerp(LIMITS.cell[0], LIMITS.cell[1]), base.cell),
            contrast: clampTarget('contrast', lerp(LIMITS.contrast[0], LIMITS.contrast[1]), base.contrast),
            size: clampTarget('size', lerp(LIMITS.size[0], LIMITS.size[1]), base.size),
            motion: MOTIONS[Math.floor(rng() * MOTIONS.length)],
            render: state.render, glyphs: state.glyphs, count: null,
        };
        t.cell = Math.round(t.cell * 10) / 10;
        t.contrast = Math.round(t.contrast);
        t.size = Math.round(t.size * 10) / 10;
        if (env.particlesOK && rng() < 0.3) t.render = state.render === 'ascii' ? 'particles' : 'ascii';
        // Character set changes only while it is invisible: when particles are on screen, or when
        // fading in from particles. Never mid-tween on a visible ASCII frame.
        if (t.render === 'ascii' && state.render === 'particles' && rng() < 0.5) {
            t.glyphs = GLYPH_SETS[Math.floor(rng() * GLYPH_SETS.length)];
        }
        if (t.render === 'particles' && state.render === 'particles' && env.sinceCount >= COUNT_COOLDOWN && rng() < 0.4) {
            const cap = env.countCap;
            const c = Math.round(lerp(cap * 0.5, cap) / 10) * 10;
            t.count = clamp(c, 10, cap);
            if (t.count === state.count) t.count = null;
        }
        return t;
    }

    /**
     * Camera pose at time t (s) for a show with phase offsets from the seed. pan is in world units,
     * dolly multiplies the camera distance. Slow, smooth, and sweeping: not a plain spin.
     */
    function cameraPose(t, ph) {
        return {
            pan: [0.55 * Math.sin(0.11 * t + ph[0]) + 0.2 * Math.sin(0.27 * t + ph[1]),
                  0.35 * Math.sin(0.083 * t + ph[2])],
            dolly: 0.85 + 0.3 * Math.sin(0.047 * t + ph[3]), // 0.55 .. 1.15 of the starting distance
        };
    }

    /**
     * The show. config is app.js's config object (mutated), hooks:
     *   frame()      cheap: apply cell, contrast, size
     *   commit()     full: sync UI and apply everything (discrete changes)
     *   rebuildAtlas(), reload()  glyph atlas swap; count change (rebuilds buffers)
     */
    function create({ config, seed, hooks, env }) {
        const rng = mulberry32(seed);
        const phases = [0, 1, 2, 3].map(() => rng() * Math.PI * 2);
        let base = null, tweens = null, nextAt = 0, clock = 0, sinceCount = 1e9, weight = 0;

        function rebase() {
            base = { cell: config.cell, contrast: config.contrast, size: config.size, count: config.count, glyphs: config.glyphs };
            tweens = null; nextAt = clock + 4 + rng() * 4;
        }

        function retarget() {
            const t = pickTargets(rng, base, config, { particlesOK: env.particlesOK(), countCap: env.countCap(), sinceCount });
            const dur = 3 + rng() * 2;
            tweens = { from: { cell: config.cell, contrast: config.contrast, size: config.size }, to: t, t0: clock, dur };
            let discrete = false;
            if (t.motion !== config.motion) { config.motion = t.motion; discrete = true; }
            if (t.glyphs !== config.glyphs) { config.glyphs = t.glyphs; hooks.rebuildAtlas(); discrete = true; }
            if (t.render !== config.render) { config.render = t.render; discrete = true; }
            if (t.count !== null) { config.count = t.count; sinceCount = 0; hooks.reload(); }
            if (discrete) hooks.commit();
            // Next change only after this tween and any crossfade (render fades take ~1.5 s) settle.
            nextAt = clock + dur + 2 + rng() * 6;
        }

        /** Advance dt seconds while running. Returns the camera pose scaled by the ramp weight. */
        function update(dt) {
            clock += dt; sinceCount += dt;
            weight = Math.min(1, weight + dt / 3);
            if (!base) rebase();
            if (clock >= nextAt) retarget();
            if (tweens) {
                const k = smooth(clamp((clock - tweens.t0) / tweens.dur, 0, 1));
                for (const key of ['cell', 'contrast', 'size']) {
                    config[key] = tweens.from[key] + (tweens.to[key] - tweens.from[key]) * k;
                }
                config.cell = Math.round(config.cell * 10) / 10;
                config.contrast = Math.round(config.contrast);
                config.size = Math.round(config.size * 10) / 10;
                hooks.frame();
                if (k >= 1) tweens = null;
            }
            const p = cameraPose(clock, phases);
            return { pan: [p.pan[0] * weight, p.pan[1] * weight], dolly: 1 + (p.dolly - 1) * weight };
        }

        // Pause: the user's view is the truth now. Resume eases the camera back in.
        function pause() { weight = 0; tweens = null; }

        return { update, rebase, pause, get base() { return base; }, seed };
    }

    const api = { seedFrom, clampTarget, pickTargets, cameraPose, create, LIMITS };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else root.LiveShow = api;
})(this);
