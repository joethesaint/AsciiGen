/**
 * TV-remote / keyboard exploring. TV browsers send either a pointer (LG Magic Remote) or arrow keys + Enter (OK).
 *   - A control is focused (Tab, a click, or the remote): arrows jump focus to the nearest control in that direction,
 *     Enter/OK presses it, Escape drops focus (back to exploring).
 *   - Nothing focused: arrows orbit the camera, Shift+arrows pan it, + / - / PageUp / PageDown zoom,
 *     Enter/OK toggles the show.
 *   - A pointer drags to orbit and the wheel zooms, made gentler so a jittery remote cursor stays calm.
 * Any of this counts as interaction: it dispatches 'start'/'end' on the controls (the tour hands the camera over on those).
 */
(function (root) {
    const FOCUSABLE = 'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), label[tabindex], [role="menuitem"][tabindex], [tabindex]:not([tabindex="-1"])';
    const ARROWS = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };

    /** Next element in direction (dx, dy) from `from`, by geometry; null if none. rects: [{el, left, right, top, bottom}] */
    function pickNext(from, rects, dx, dy) {
        const cx = (from.left + from.right) / 2, cy = (from.top + from.bottom) / 2;
        let best = null, bestScore = Infinity;
        for (const r of rects) {
            if (r.el === from.el) continue;
            const rx = (r.left + r.right) / 2 - cx, ry = (r.top + r.bottom) / 2 - cy;
            const along = rx * dx + ry * dy;           // distance in the wanted direction
            if (along <= 1) continue;                  // behind or level: not a candidate
            const across = Math.abs(dx ? ry : rx);     // sideways offset penalised double
            const score = along + across * 2;
            if (score < bestScore) { best = r; bestScore = score; }
        }
        return best && best.el;
    }

    function init({ controls, camera, canvas, show = () => root.Show, doc = document, step = 0.12, zoomStep = 1.15 }) {
        controls.rotateSpeed = 0.6; controls.zoomSpeed = 0.6; controls.panSpeed = 0.6; controls.dampingFactor = 0.08; // gentle for a remote
        const interact = (fn) => { controls.dispatchEvent({ type: 'start' }); fn(); controls.update(); controls.dispatchEvent({ type: 'end' }); };
        const THREE_ = root.THREE;
        function orbit(dtheta, dphi) {
            const off = camera.position.clone().sub(controls.target);
            const sph = new THREE_.Spherical().setFromVector3(off);
            sph.theta += dtheta; sph.phi = Math.min(Math.max(sph.phi + dphi, 0.1), Math.PI - 0.1);
            camera.position.copy(controls.target).add(new THREE_.Vector3().setFromSpherical(sph));
        }
        function pan(dx, dy) {
            const d = camera.position.distanceTo(controls.target) * 0.15;
            const right = new THREE_.Vector3().setFromMatrixColumn(camera.matrix, 0), up = new THREE_.Vector3().setFromMatrixColumn(camera.matrix, 1);
            const v = right.multiplyScalar(dx * d).add(up.multiplyScalar(-dy * d));
            camera.position.add(v); controls.target.add(v);
        }
        function zoom(f) {
            const off = camera.position.clone().sub(controls.target);
            const len = Math.min(controls.maxDistance, Math.max(controls.minDistance, off.length() * f));
            camera.position.copy(controls.target).add(off.setLength(len));
        }
        const focusables = () => Array.from(doc.querySelectorAll(FOCUSABLE)).filter((el) => {
            const r = el.getBoundingClientRect(); const cs = getComputedStyle(el);
            return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && !el.closest('[hidden]') && el.tabIndex >= 0;
        });
        const isControl = (el) => el && el !== doc.body && el !== canvas && el !== doc.documentElement;
        const isField = (el) => el && /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) && el.type !== 'button' && el.type !== 'checkbox'; // sliders etc keep their own arrows

        const win = doc.defaultView, ping = () => win.dispatchEvent(new Event('remote-interact'));
        doc.addEventListener('keydown', (e) => {
            if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
            if (ARROWS[e.key] || e.key === 'Enter' || e.key === 'Escape' || /^(\+|=|-|_|PageUp|PageDown)$/.test(e.key)) ping(); // any remote/arrow/OK input
            const a = doc.activeElement;
            if (isField(a)) { if (e.key === 'Escape') a.blur(); return; }
            const arrow = ARROWS[e.key];
            if (arrow) doc.body.classList.add('tv'); // a key-driven user: show the big controls
            if (isControl(a)) {
                if (e.key === 'Escape') { a.blur(); e.preventDefault(); return; }
                if (!arrow) return;
                const from = a.getBoundingClientRect();
                const rects = focusables().map((el) => { const r = el.getBoundingClientRect(); return { el, left: r.left, right: r.right, top: r.top, bottom: r.bottom }; });
                const next = pickNext({ el: a, left: from.left, right: from.right, top: from.top, bottom: from.bottom }, rects, arrow[0], arrow[1]);
                if (next) { next.focus(); e.preventDefault(); }
                return;
            }
            // Nothing focused: explore.
            if (arrow) { e.preventDefault(); interact(() => (e.shiftKey ? pan(arrow[0], arrow[1]) : orbit(-arrow[0] * step, -arrow[1] * step))); return; }
            if (e.key === '+' || e.key === '=' || e.key === 'PageUp') { e.preventDefault(); interact(() => zoom(1 / zoomStep)); return; }
            if (e.key === '-' || e.key === '_' || e.key === 'PageDown') { e.preventDefault(); interact(() => zoom(zoomStep)); return; }
            if (e.key === 'Enter') { const s = show(); if (s) { e.preventDefault(); s.active ? s.stop() : s.start(); } }
        });
        if (new URLSearchParams(doc.defaultView.location.search).get('tv') === '1') doc.body.classList.add('tv');
        return { orbit, pan, zoom };
    }

    const api = { init, pickNext };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else root.Remote = api;
})(this);
