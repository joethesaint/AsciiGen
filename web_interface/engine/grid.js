/**
 * Contact sheet (?grid=1): every picture in gallery/gallery.json as a grid of thumbnails.
 * Tap one to open the show on it (?gallery=1&start=gallery/<id>.jpg&back=grid); the show then
 * shows a "← Grid" button. Grid mode never loads the 3D engine: index.html writes only this file
 * and engine/gallery.js (for parseManifest, the same clean list the show uses) in that mode.
 */
(function (root) {
    /** Caption for a picture: "Title — Artist" from the manifest, else the file name without its extension. */
    function label(item) {
        const title = item && item.title ? String(item.title) : '';
        if (title) return item.artist ? `${title} — ${item.artist}` : title;
        const name = String((item && item.name) || '').replace(/\.(jpe?g|png|webp)$/i, '').replace(/_/g, ' ').replace(/\s+/g, ' ').trim();
        return name || 'Untitled';
    }

    /** The show, opened on this picture, with the way back to the sheet. */
    function showUrl(item) {
        return `?gallery=1&start=${encodeURIComponent(item.src)}&back=grid`;
    }

    const api = { label, showUrl };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else root.Grid = api;

    // Browser only: draw the sheet. Thumbnails are the same-origin gallery files, loaded as the page scrolls.
    if (typeof document !== 'undefined' && !(typeof module !== 'undefined' && module.exports)) {
        const doc = document;
        const status = doc.getElementById('grid-status');
        const list = doc.getElementById('grid-list');
        (async function boot() {
            let items = null;
            try {
                const res = await fetch(`${root.Gallery.MANIFEST}?t=${Date.now()}`, { cache: 'no-store' });
                if (res.ok) items = root.Gallery.parseManifest(await res.json());
            } catch (_) { /* offline or not published yet */ }
            if (!items || !items.length) { status.textContent = 'No pictures yet.'; return; }
            status.textContent = `${items.length} picture${items.length === 1 ? '' : 's'}. Tap one to open it in the show.`;
            for (const item of items) {
                const li = doc.createElement('li');
                const a = doc.createElement('a');
                a.className = 'grid-tile';
                a.href = showUrl(item);
                a.setAttribute('aria-label', label(item));
                const img = doc.createElement('img');
                img.src = item.src;
                img.alt = '';
                img.loading = 'lazy';
                img.decoding = 'async';
                const cap = doc.createElement('span');
                cap.className = 'grid-cap';
                cap.textContent = label(item);
                a.append(img, cap);
                li.append(a);
                list.append(li);
            }
        })();
    }
})(this);
