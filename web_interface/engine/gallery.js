/**
 * Gallery cycling (?gallery=1[&every=SECONDS]). Shows the images listed in gallery/gallery.json
 * one after another, forever. gallery.json is written by scripts/sync-drive.mjs (GitHub Action)
 * from a public Google Drive folder, so every image is a same-origin file the pixel sampler can read.
 * The list is re-fetched every 5 minutes, so new uploads appear without a reload. An empty or
 * missing list leaves whatever is on screen alone.
 */
(function (root) {
    const MANIFEST = 'gallery/gallery.json';
    const REFRESH_MS = 5 * 60 * 1000;
    const DEFAULT_EVERY = 35;
    // Same-origin gallery files only, so a bad manifest can't point the page at another site.
    const SAFE = /^gallery\/[\w-]+\.(jpe?g|png|webp)$/i;

    /** Clean [{id, name, src, title?, artist?, year?, medium?}] from a gallery.json object; null if it isn't one. */
    function parseManifest(json) {
        const list = json && Array.isArray(json.items) ? json.items : null;
        if (!list) return null;
        const out = [];
        for (const it of list) {
            const src = it && typeof it.src === 'string' ? it.src : '';
            if (!SAFE.test(src) || out.some((o) => o.src === src)) continue;
            const item = { id: String(it.id || src), name: typeof it.name === 'string' ? it.name : '', src };
            for (const k of ['title', 'artist', 'year', 'medium']) {
                const v = it[k] != null ? String(it[k]).replace(/\s+/g, ' ').trim().slice(0, 120) : '';
                if (v) item[k] = v;
            }
            out.push(item);
        }
        return out;
    }

    /** ?every= seconds per image: default 35, clamped to 5..600. */
    function parseEvery(value) {
        const n = value === null || value === undefined || value === '' ? NaN : Number(value);
        return Number.isFinite(n) ? Math.min(600, Math.max(5, n)) : DEFAULT_EVERY;
    }

    /** Index to show next after the list changed: the item after `currentSrc`, else the first. */
    function nextIndex(list, currentSrc) {
        const at = list.findIndex((x) => x.src === currentSrc);
        return at < 0 ? 0 : (at + 1) % list.length;
    }

    /**
     *   load(src)      -> Promise; resolves true/undefined when the image is on screen, false or throws on failure
     *   holder         -> element faded out and in around a load when dip() is true (the ASCII view can't morph)
     *   onShow(item)   -> called once the item is on screen (captions)
     *   isHidden()     -> true while the tab is hidden: the timer holds
     */
    function start({ load, every = DEFAULT_EVERY, holder = null, dip = () => false, isHidden = () => false, first = null,
        fetchFn = (...a) => fetch(...a), onShow = () => {}, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), refreshMs = REFRESH_MS, fadeMs = 500 }) {
        let running = true;
        let list = [];
        let shown = null;

        async function refresh() {
            try {
                const res = await fetchFn(`${MANIFEST}?t=${Date.now()}`, { cache: 'no-store' });
                if (!res.ok) return;
                const next = parseManifest(await res.json());
                if (next) list = next; // a bad or unreachable manifest keeps the last good list
            } catch (_) { /* offline or not published yet */ }
        }

        async function show(item) {
            const fade = holder && dip();
            if (fade) { holder.style.transition = `opacity ${fadeMs}ms ease`; holder.style.opacity = '0'; await sleep(fadeMs); }
            let ok = true;
            try { ok = (await load(item.src)) !== false; } catch (_) { ok = false; }
            if (fade) holder.style.opacity = '1';
            if (ok) { shown = item.src; try { onShow(item); } catch (_) { /* a caption must never stop the show */ } }
            return ok;
        }

        (async function refreshLoop() { while (running) { await sleep(refreshMs); if (running) await refresh(); } })();

        (async function cycle() {
            await refresh();
            // first: the picture to open on (?start=gallery/<id>.jpg from the contact sheet); unknown or absent -> the first.
            let at = list.length ? Math.max(0, list.findIndex((x) => x.src === first)) : -1;
            let failures = 0;
            while (running) {
                if (!list.length) { await sleep(2000); if (!list.length) await refresh(); at = 0; continue; } // empty: keep the current image
                if (at >= list.length) at = nextIndex(list, shown);
                const item = list[at];
                at = (at + 1) % list.length;
                let ok = true;
                if (item.src !== shown) ok = await show(item); // a one-image list is not reloaded
                failures = ok ? 0 : failures + 1;
                if (failures > list.length) { await sleep(30000); failures = 0; }
                let waited = 0;
                const total = ok ? every * 1000 : 500;
                while (running && waited < total) {
                    await sleep(Math.min(250, total));
                    if (!isHidden()) waited += 250;
                }
            }
        })();

        return { stop() { running = false; }, get list() { return list.slice(); } };
    }

    const api = { parseManifest, parseEvery, nextIndex, start, MANIFEST, REFRESH_MS, DEFAULT_EVERY };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else root.Gallery = api;
})(this);
