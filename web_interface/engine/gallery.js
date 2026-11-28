/**
 * Gallery mode (?gallery=1): shows the images listed in gallery/gallery.json one after
 * another, N seconds each, forever. The manifest is written by scripts/sync-drive-gallery.js
 * (from a Google Drive folder) at deploy time, so every image is a same-origin file the
 * pixel sampler can read. Without a manifest it cycles a few built-in site images.
 */
(function (root) {
    const MANIFEST = 'gallery/gallery.json';
    const FALLBACK = ['images/roman_bust.png', 'images/heart.jpg'];
    // Same-origin image paths only, so a manifest can't point the page at another site.
    const SAFE = /^(gallery|images)\/[\w.\-]+\.(png|jpe?g|webp)$/i;

    /** Returns a clean list of image paths from a manifest object (or null if unusable). */
    function parseManifest(json) {
        const list = json && Array.isArray(json.images) ? json.images : null;
        if (!list) return null;
        const out = [];
        for (const item of list) {
            const src = typeof item === 'string' ? item : item && item.src;
            if (typeof src === 'string' && SAFE.test(src) && !out.includes(src)) out.push(src);
        }
        return out;
    }

    function parseSeconds(value) {
        const n = value === null || value === '' || value === undefined ? NaN : Number(value);
        return Number.isFinite(n) ? Math.min(120, Math.max(3, n)) : 12;
    }

    async function fetchList(fetchFn) {
        try {
            const res = await fetchFn(`${MANIFEST}?t=${Date.now()}`, { cache: 'no-store' });
            if (res.ok) {
                const list = parseManifest(await res.json());
                if (list && list.length) return list.slice(0, 10); // the sync keeps the newest 10; cap anyway
            }
        } catch (_) { /* no manifest yet: use the built-in list */ }
        return FALLBACK;
    }

    /**
     * Runs until stop() is called.
     *   load(src)     -> Promise; resolves when the image is on screen (never needs to reject)
     *   isHidden()    -> true while the tab is hidden: the timer holds so nothing advances unseen
     */
    function start({ load, seconds = 12, isHidden = () => false, fetchFn = (...a) => fetch(...a), sleep = (ms) => new Promise((r) => setTimeout(r, ms)), onShow = () => {} }) {
        let running = true;
        (async () => {
            let list = await fetchList(fetchFn);
            let i = 0;
            let failures = 0;
            while (running) {
                if (i >= list.length) { list = await fetchList(fetchFn); i = 0; } // pick up new images each lap
                const src = list[i++];
                let ok = true;
                try { await load(src); onShow(src); } catch (e) { ok = false; }
                failures = ok ? 0 : failures + 1;
                if (failures >= list.length + 1) await sleep(30000); // everything failing: back off, don't spin
                let waited = 0;
                const total = ok ? seconds * 1000 : 500;
                while (running && waited < total) {
                    await sleep(250);
                    if (!isHidden()) waited += 250;
                }
            }
        })();
        return { stop() { running = false; } };
    }

    const api = { parseManifest, parseSeconds, start, MANIFEST, FALLBACK };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else root.Gallery = api;
})(this);
