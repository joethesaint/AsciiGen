/**
 * Film tour: a slow, looping camera for gallery shows.
 *
 * For each picture it runs one eased loop of shots: wide establishing shot, slow push-in to a
 * bright high-contrast detail, a hold with a gentle drift, a pan to a second detail, then a slow
 * pull back out to wide, with a soft orbit throughout. Every move is eased (zero speed at the start
 * and end of each shot), so the camera never jerks. Pure maths: app.js applies the pose.
 *
 */
(function (root) {
    const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
    const lerp = (a, b, t) => a + (b - a) * t;
    const ease = (t) => { t = clamp(t, 0, 1); return t * t * t * (t * (t * 6 - 15) + 10); }; // smootherstep

    /**
     * Picks up to two bright, high-contrast regions of an image (RGBA, small copy ~96 px).
     * Returns [{u, v}] in 0..1 image coordinates (v downwards), best first, at least 0.3 apart.
     * Score = local luma spread x brightness; the outer 15% is skipped so the shot stays on the picture.
     */
    function pickDetails(rgba, width, height) {
        const gx = 8, gy = 8;
        const L = new Float32Array(width * height);
        for (let i = 0; i < L.length; i++) L[i] = (0.2126 * rgba[i * 4] + 0.7152 * rgba[i * 4 + 1] + 0.0722 * rgba[i * 4 + 2]) / 255 * (rgba[i * 4 + 3] / 255);
        const cells = [];
        for (let cy = 1; cy < gy - 1; cy++) {
            for (let cx = 1; cx < gx - 1; cx++) {
                const x0 = Math.floor((cx / gx) * width), x1 = Math.floor(((cx + 1) / gx) * width);
                const y0 = Math.floor((cy / gy) * height), y1 = Math.floor(((cy + 1) / gy) * height);
                let s = 0, s2 = 0, n = 0;
                for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { const l = L[y * width + x]; s += l; s2 += l * l; n++; }
                const mean = s / Math.max(1, n), sd = Math.sqrt(Math.max(0, s2 / Math.max(1, n) - mean * mean));
                // A slight pull toward the centre keeps details inside the frame.
                const centre = 1 - 0.5 * Math.hypot((cx + 0.5) / gx - 0.5, (cy + 0.5) / gy - 0.5);
                cells.push({ u: (cx + 0.5) / gx, v: (cy + 0.5) / gy, score: sd * (0.4 + mean) * centre });
            }
        }
        cells.sort((a, b) => b.score - a.score);
        const out = [cells[0]];
        const second = cells.find((c) => Math.hypot(c.u - cells[0].u, c.v - cells[0].v) >= 0.3);
        out.push(second || { u: 1 - cells[0].u, v: cells[0].v, score: 0 });
        return out.map(({ u, v }) => ({ u, v }));
    }

    // Shot timeline in seconds (one loop). Gentler (longer, shallower) when reduced motion is on.
    // loop = seconds for one full loop (default 40); the shots keep their proportions.
    function shots(reduced, loop = 40) {
        const k = (loop / 40) * (reduced ? 1.8 : 1);
        return { hold: 6 * k, push: 9 * k, stay: 9 * k, pan: 7 * k, pull: 9 * k, get total() { return this.hold + this.push + this.stay + this.pan + this.pull; } };
    }

    /**
     * Camera pose at time t within the loop.
     * details: [{x, y}] world-space detail points (image plane units). Returns
     *   { pan: [x, y], dolly (x start distance), azimuth (rad), elevation (rad) }.
     */
    function poseAt(t, details, reduced, loop) {
        const S = shots(reduced, loop);
        const depth = reduced ? 0.72 : 0.45;           // how far the push-in goes
        const A = details[0], B = details[1] || details[0];
        const reach = reduced ? 0.5 : 1;                // pan amount
        let pan, dolly;
        const at = ((t % S.total) + S.total) % S.total;
        let c = at;
        if (c < S.hold) { pan = [0, 0]; dolly = 1; }
        else if ((c -= S.hold) < S.push) {
            const k = ease(c / S.push); dolly = lerp(1, depth, k); pan = [A.x * reach * k, A.y * reach * k];
        } else if ((c -= S.push) < S.stay) {
            // Hold on the detail with a slow drift; the sine starts and ends at zero.
            const d = Math.sin((c / S.stay) * Math.PI);
            dolly = depth + 0.03 * d; pan = [A.x * reach + 0.04 * d, A.y * reach + 0.03 * d];
        } else if ((c -= S.stay) < S.pan) {
            const k = ease(c / S.pan); dolly = lerp(depth, depth * 1.1, k);
            pan = [lerp(A.x, B.x, k) * reach, lerp(A.y, B.y, k) * reach];
        } else {
            c -= S.pan; const k = ease(c / S.pull); dolly = lerp(depth * 1.1, 1, k);
            pan = [B.x * reach * (1 - k), B.y * reach * (1 - k)];
        }
        const w = (2 * Math.PI * at) / S.total; // periodic, so the orbit never jumps at the loop point
        const orbit = reduced ? 0.3 : 1;
        return { pan, dolly, azimuth: 0.3 * orbit * Math.sin(w), elevation: 0.07 * orbit * Math.sin(2 * w + 1) };
    }

    /**
     * The tour (loop = seconds per picture; gallery passes its interval minus the morph time). Call setImage() on each load, returnToWide() just before the next morph burst, and
     * update(dt) every frame; update returns the pose, blended so it never jumps.
     */
    function create({ reduced = false, loop = 40 } = {}) {
        let details = [{ x: 0, y: 0 }, { x: 0, y: 0 }];
        let t = 0, last = { pan: [0, 0], dolly: 1, azimuth: 0, elevation: 0 };
        let wideFrom = null, wideT = 0, wideDur = 1.2;   // easing back to the wide shot
        let intro = 1;                                   // ramps 0 -> 1 after a (re)start or a pause
        let introFrom = null;
        return {
            setImage(d) {
                if (d && d.length) details = d;
                t = 0; wideFrom = null;
                // The new image forms wide, so the loop starts on the wide shot: fade in from where we are.
                introFrom = last; intro = 0;
            },
            returnToWide(seconds = 1.2) { wideFrom = last; wideT = 0; wideDur = seconds; },
            update(dt) {
                let target;
                if (wideFrom) {
                    wideT += dt;
                    const k = ease(wideT / wideDur);
                    target = { pan: [wideFrom.pan[0] * (1 - k), wideFrom.pan[1] * (1 - k)], dolly: lerp(wideFrom.dolly, 1, k),
                        azimuth: wideFrom.azimuth * (1 - k), elevation: wideFrom.elevation * (1 - k) };
                } else {
                    t += dt;
                    target = poseAt(t, details, reduced, loop);
                }
                if (intro < 1 && introFrom) {
                    intro = Math.min(1, intro + dt / 2.5);
                    const k = ease(intro);
                    target = { pan: [lerp(introFrom.pan[0], target.pan[0], k), lerp(introFrom.pan[1], target.pan[1], k)],
                        dolly: lerp(introFrom.dolly, target.dolly, k), azimuth: lerp(introFrom.azimuth, target.azimuth, k),
                        elevation: lerp(introFrom.elevation, target.elevation, k) };
                }
                last = target;
                return target;
            },
            get time() { return t; },
        };
    }

    /**
     * The user's orbit on top of the film. The film keeps its own motion; what the user does with the
     * mouse, touch, wheel or remote is kept as an offset from the film's pose:
     *   theta / phi  radians added to the film's angles around its target
     *   radius       multiplier on the film's distance
     *   target       shift of the look-at point (a pan)
     */
    function newOffset() { return { theta: 0, phi: 0, radius: 1, target: [0, 0, 0] }; }

    /**
     * Adds what the user changed this frame. `wrote` is the spherical pose the film wrote last frame
     * (angles and radius about its target, plus the target); `now` is what OrbitControls left after the
     * user moved it. Only the difference is added, so the film's own motion never leaks into the offset.
     */
    function captureUser(off, wrote, now) {
        const dTheta = Math.atan2(Math.sin(now.theta - wrote.theta), Math.cos(now.theta - wrote.theta));
        off.theta += dTheta;
        off.phi += now.phi - wrote.phi;
        if (wrote.radius > 0) off.radius *= now.radius / wrote.radius;
        for (let i = 0; i < 3; i++) off.target[i] += now.target[i] - wrote.target[i];
        return off;
    }

    /**
     * Eases the user's offset back to the film, so the film takes the camera again without a snap.
     * Waits holdMs after the last input (the user keeps their view while they are looking at it), then
     * decays exponentially with time constant tauS seconds: continuous, so it never jumps.
     */
    function reclaim(off, dt, idleMs, holdMs = 6000, tauS = 1.5) {
        if (idleMs <= holdMs) return off;
        const f = Math.exp(-dt / tauS);
        off.theta *= f; off.phi *= f; off.radius = 1 + (off.radius - 1) * f;
        for (let i = 0; i < 3; i++) off.target[i] *= f;
        return off;
    }

    const api = { pickDetails, poseAt, shots, create, ease, newOffset, captureUser, reclaim };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else root.Tour = api;
})(this);
