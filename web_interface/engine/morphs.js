/**
 * Gallery morphs: drives the particle sim's uScatter / uStyle / uReturn while the show runs.
 *   - Breathe: every ~6 s a gentle partial scatter (0.3) so the cloud keeps re-forming mid-shot.
 *   - Transitions: each image change picks burst, swirl, wave (left to right) or implode-then-bloom.
 *     uScatter ramps 0 -> 1, holds until the new image is loaded (release), then ramps back to 0.
 *   - prefers-reduced-motion: no scatter at all, only a short opacity fade around the change.
 * The envelope maths is pure (see tests/morphs.test.js); the GLSL side lives in engine/particles.js.
 */
(function (root) {
    const STYLES = ['burst', 'swirl', 'wave', 'implode'];
    const RISE = 0.7, FALL = 0.8, MAX_HOLD = 3.0;   // seconds
    const BREATHE_EVERY = 6, BREATHE_LEN = 2.2, BREATHE_AMP = 0.3;
    const FADE = 0.45;

    const smooth = (x) => { x = Math.min(1, Math.max(0, x)); return x * x * (3 - 2 * x); };

    /** Scatter amount t seconds into a transition whose hold ended at `releasedAt` (null = still holding). */
    function transitionAt(t, releasedAt, from = 0) {
        if (t < 0) return from;
        const up = from + (1 - from) * smooth(t / RISE);
        const end = releasedAt === null ? Math.min(t, MAX_HOLD) : Math.max(RISE, Math.min(releasedAt, MAX_HOLD));
        if (t <= end) return up;
        return 1 - smooth((t - end) / FALL);
    }
    /** Total length of a transition released at `releasedAt`. */
    const transitionEnd = (releasedAt) => Math.max(RISE, Math.min(releasedAt, MAX_HOLD)) + FALL;

    /** Breathe pulse t seconds after it began: 0 -> amp -> 0, sine-shaped. */
    function breatheAt(t, amp = BREATHE_AMP) {
        if (t <= 0 || t >= BREATHE_LEN) return 0;
        return amp * Math.sin(Math.PI * t / BREATHE_LEN) ** 2;
    }

    /** Opacity multiplier for the reduced-motion fade: down while holding, back up after release. */
    function fadeAt(t, releasedAt) {
        if (t < 0) return 1;
        if (releasedAt === null || t <= releasedAt) return 1 - smooth(t / FADE);
        const low = 1 - smooth(releasedAt / FADE), k = smooth((t - releasedAt) / FADE);
        return low + (1 - low) * k;
    }

    const pickStyle = (rand = Math.random, prev = -1) => {
        let s = Math.floor(rand() * STYLES.length) % STYLES.length;
        if (s === prev) s = (s + 1) % STYLES.length; // never the same twice in a row
        return s;
    };

    function create({ sim, reducedMotion = () => false, isActive = () => true }) {
        let running = false;
        let tr = null;          // { start, released, from }
        let breathe = null;     // start time (s)
        let nextBreathe = 0;
        let style = 0, prevStyle = -1;
        let last = 0, opacity = 1;

        function now() { return performance.now() / 1000; }

        return {
            start() { running = true; nextBreathe = now() + BREATHE_EVERY; },
            stop() { running = false; tr = null; breathe = null; opacity = 1; sim.uStyle = 0; sim.uReturn = 0; },
            get running() { return running; },
            /** Call before the image changes; resolves when the cloud is scattered (or faded) enough to swap. */
            begin() {
                if (!running) return Promise.resolve();
                const t = now();
                const from = Math.max(0, last);
                if (from < 0.01) { style = pickStyle(Math.random, prevStyle); prevStyle = style; } // style only changes at rest
                tr = { start: t, released: null, from };
                breathe = null;
                return new Promise((r) => setTimeout(r, (reducedMotion() ? FADE : RISE * 0.9) * 1000));
            },
            /** Call once the new image is loaded: the cloud re-forms into it. */
            release() { if (tr && tr.released === null) tr.released = now() - tr.start; },
            /** Per frame: returns the scatter amount and sets the style uniforms. */
            update(nowMs) {
                const t = nowMs / 1000;
                opacity = 1;
                let s = 0;
                if (running && isActive()) {
                    if (tr) {
                        const k = t - tr.start;
                        if (reducedMotion()) {
                            opacity = fadeAt(k, tr.released);
                            if (tr.released !== null && k > tr.released + FADE) tr = null;
                        } else {
                            s = transitionAt(k, tr.released, tr.from);
                            sim.uReturn = (tr.released !== null && k > Math.max(RISE, tr.released)) ? 1 : 0;
                            if (k > MAX_HOLD + FALL + 1 || (tr.released !== null && k >= transitionEnd(tr.released))) { tr = null; s = 0; }
                        }
                        nextBreathe = t + BREATHE_EVERY;
                    } else if (!reducedMotion()) {
                        if (breathe === null && t >= nextBreathe) { breathe = t; style = 0; sim.uReturn = 0; }
                        if (breathe !== null) {
                            s = breatheAt(t - breathe);
                            if (t - breathe >= BREATHE_LEN) { breathe = null; nextBreathe = t + BREATHE_EVERY; s = 0; }
                        }
                    }
                } else { tr = null; breathe = null; }
                if (s < 0.001 && !tr) sim.uReturn = 0;
                sim.uStyle = style;
                last = s;
                return s;
            },
            get opacity() { return opacity; },
            get style() { return STYLES[style]; },
        };
    }

    const api = { STYLES, transitionAt, transitionEnd, breatheAt, fadeAt, pickStyle, create, RISE, FALL, MAX_HOLD, BREATHE_EVERY, BREATHE_LEN, BREATHE_AMP };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else root.Morphs = api;
})(this);
