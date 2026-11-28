/**
 * Museum-label caption for the gallery show: title in italics, then artist, then year and medium.
 * Fades in 2 s after each new painting, fades out after 8 s, is skipped when there is no title.
 * Text goes in with textContent only (titles come from Drive file names, so they are untrusted).
 */
(function (root) {
    function create({ el, delayMs = 2000, showMs = 8000, setTimer = (f, ms) => setTimeout(f, ms), clearTimer = (t) => clearTimeout(t) }) {
        let t1 = null, t2 = null;
        const clear = () => { if (t1) clearTimer(t1); if (t2) clearTimer(t2); t1 = t2 = null; };
        function hide() { clear(); el.classList.remove('on'); }
        function fill(item) {
            while (el.firstChild) el.removeChild(el.firstChild);
            const doc = el.ownerDocument;
            const add = (cls, text) => { const d = doc.createElement('div'); d.className = cls; d.textContent = text; el.appendChild(d); };
            add('cap-title', item.title);
            if (item.artist) add('cap-artist', item.artist);
            const line = [item.year, item.medium].filter(Boolean).join(' · ');
            if (line) add('cap-detail', line);
        }
        return {
            show(item) {
                hide();
                if (!item || !item.title) return false;
                t1 = setTimer(() => { fill(item); el.classList.add('on'); t2 = setTimer(hide, showMs); }, delayMs);
                return true;
            },
            hide,
        };
    }
    const api = { create };
    if (typeof module !== 'undefined' && module.exports) module.exports = api;
    else root.Caption = api;
})(this);
