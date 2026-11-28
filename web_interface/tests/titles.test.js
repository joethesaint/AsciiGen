const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const { pathToFileURL } = require('url');
const Gallery = require('../engine/gallery.js');
const Caption = require('../engine/caption.js');
const loadSync = () => import(pathToFileURL(path.join(__dirname, '../../scripts/sync-drive.mjs')).href);

test('file name parser: every separator, title only, scanner names give none', async () => {
    const { parseTitle } = await loadSync();
    assert.deepStrictEqual(parseTitle('Blue Horse — Uriel Smith.jpg'), { title: 'Blue Horse', artist: 'Uriel Smith' });  // em dash
    assert.deepStrictEqual(parseTitle('Blue Horse – Uriel.png'), { title: 'Blue Horse', artist: 'Uriel' });              // en dash
    assert.deepStrictEqual(parseTitle('Blue Horse - Uriel.jpeg'), { title: 'Blue Horse', artist: 'Uriel' });                  // spaced hyphen
    assert.deepStrictEqual(parseTitle('Blue_Horse_by_Uriel_Smith.jpg'), { title: 'Blue Horse', artist: 'Uriel Smith' });      // _by_
    assert.deepStrictEqual(parseTitle('Blue_Horse_BY_Uriel.webp'), { title: 'Blue Horse', artist: 'Uriel' });
    assert.deepStrictEqual(parseTitle('Self-portrait.jpg'), { title: 'Self-portrait' });  // a hyphen inside a word is not a separator
    assert.deepStrictEqual(parseTitle('Girl by the Sea.jpg'), { title: 'Girl by the Sea' });
    for (const n of ['Scanned_20261128-1836-20.jpg', 'IMG_4021.JPG', 'PXL_20261128_181500.jpg', 'DSC01234.jpg', '20261128_181500.jpg', 'Screenshot 2026-11-28.png', '', 'event-artwork.jpg']) {
        assert.strictEqual(parseTitle(n), null, n);
    }
});

test('metaFor: sidecar by Drive id wins over the file name; nothing for scanner names', async () => {
    const { metaFor } = await loadSync();
    const side = { abc: { title: 'Night Market', artist: 'Uriel', year: 2026, medium: 'Oil on canvas' } };
    assert.deepStrictEqual(metaFor({ id: 'abc', name: 'Scanned_1.jpg' }, side), { title: 'Night Market', artist: 'Uriel', year: '2026', medium: 'Oil on canvas' });
    assert.deepStrictEqual(metaFor({ id: 'abc', name: 'Other - Someone.jpg' }, side), { title: 'Night Market', artist: 'Uriel', year: '2026', medium: 'Oil on canvas' });
    assert.deepStrictEqual(metaFor({ id: 'x', name: 'Blue Horse - Uriel.jpg' }, side), { title: 'Blue Horse', artist: 'Uriel' });
    assert.deepStrictEqual(metaFor({ id: 'x', name: 'Scanned_1.jpg' }, side), {});
    assert.deepStrictEqual(metaFor({ id: 'x', name: 'IMG_1.jpg' }, null), {});
});

test('sync writes title/artist into gallery.json, reads titles.json, and a rename updates the manifest without re-downloading', async () => {
    const { sync } = await loadSync();
    const entry = (id, name) => `<div class="flip-entry" id="entry-${id}"><div class="flip-entry-title">${name}</div></div>`;
    let html = '<div class="flip-entries">' + entry('A1', 'Scanned_20261128-1836-20.jpg') + entry('B2', 'Blue Horse &#8212; Uriel.jpg') + entry('C3', 'Scanned_2.jpg') + '</div>';
    let downloads = 0;
    const fetchFn = async (url, init = {}) => {
        const ok = (body, h = {}) => ({ ok: true, status: 200, headers: { get: (k) => h[k.toLowerCase()] ?? null }, text: async () => body, arrayBuffer: async () => Buffer.from(body) });
        if (String(url).includes('embeddedfolderview')) return ok(html);
        if (init.headers && init.headers.range) return ok('x', { 'last-modified': 'Sat, 28 Nov 2026 17:21:35 GMT' });
        downloads++; return ok('RAW');
    };
    const site = fs.mkdtempSync(path.join(os.tmpdir(), 'tit-'));
    fs.writeFileSync(path.join(site, 'titles.json'), JSON.stringify({ C3: { title: 'Night Market', artist: 'Uriel', year: 2026, medium: 'Oil' } }));
    const opts = { folder: 'F', siteDir: site, fetchFn, resize: async (b) => b, log: () => {} };
    await sync(opts);
    let m = JSON.parse(fs.readFileSync(path.join(site, 'gallery', 'gallery.json'), 'utf8'));
    const byId = Object.fromEntries(m.items.map((i) => [i.id, i]));
    assert.strictEqual(byId.A1.title, undefined);
    assert.deepStrictEqual([byId.B2.title, byId.B2.artist], ['Blue Horse', 'Uriel']);
    assert.deepStrictEqual([byId.C3.title, byId.C3.artist, byId.C3.year, byId.C3.medium], ['Night Market', 'Uriel', '2026', 'Oil']);
    // J03 renames A1 in Drive
    html = html.replace('Scanned_20261128-1836-20.jpg', 'Harbour at Dusk - Uriel.jpg');
    downloads = 0;
    await sync(opts);
    m = JSON.parse(fs.readFileSync(path.join(site, 'gallery', 'gallery.json'), 'utf8'));
    assert.deepStrictEqual([m.items.find((i) => i.id === 'A1').title, m.items.find((i) => i.id === 'A1').artist], ['Harbour at Dusk', 'Uriel']);
    assert.strictEqual(downloads, 0, 'a rename must not re-download the picture');
});

test('gallery.json handling keeps title, artist, year, medium (trimmed, capped) and ignores non-strings', () => {
    const list = Gallery.parseManifest({ items: [
        { id: 'a', src: 'gallery/a.jpg', title: '  Blue   Horse ', artist: 'Uriel', year: 2026, medium: 'Oil', extra: 'x' },
        { id: 'b', src: 'gallery/b.jpg' },
        { id: 'c', src: 'gallery/c.jpg', title: 'T'.repeat(500) },
    ] });
    assert.deepStrictEqual(list[0], { id: 'a', name: '', src: 'gallery/a.jpg', title: 'Blue Horse', artist: 'Uriel', year: '2026', medium: 'Oil' });
    assert.deepStrictEqual(list[1], { id: 'b', name: '', src: 'gallery/b.jpg' });
    assert.strictEqual(list[2].title.length, 120);
});

test('gallery passes the item on to onShow after it is on screen', async () => {
    const seen = [];
    const g = Gallery.start({ every: 1, sleep: () => new Promise((r) => setImmediate(r)), refreshMs: 1e9,
        fetchFn: async () => ({ ok: true, json: async () => ({ items: [{ id: 'a', src: 'gallery/a.jpg', title: 'A', artist: 'X' }] }) }),
        load: async () => true, onShow: (it) => seen.push(it) });
    for (let i = 0; i < 200 && !seen.length; i++) await new Promise((r) => setImmediate(r));
    g.stop();
    assert.strictEqual(seen[0].title, 'A');
});

test('caption: fades in after 2 s, out after 8 s, skipped without a title, text set safely', () => {
    const timers = []; let now = 0;
    const classes = new Set(); const children = [];
    const mkdiv = () => ({ className: '', textContent: '' });
    const el = { classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c) }, ownerDocument: { createElement: mkdiv }, appendChild: (c) => children.push(c), get firstChild() { return children[0]; }, removeChild: () => children.shift() };
    const cap = Caption.create({ el, setTimer: (f, ms) => { const t = { f, at: now + ms }; timers.push(t); return t; }, clearTimer: (t) => { t.dead = true; } });
    const advance = (to) => { now = to; timers.filter((t) => !t.dead && t.at <= now).forEach((t) => { t.dead = true; t.f(); }); };
    assert.strictEqual(cap.show({ title: '' }), false);
    assert.strictEqual(cap.show({ artist: 'X' }), false);
    cap.show({ title: '<b>Blue Horse</b>', artist: 'Uriel', year: '2026', medium: 'Oil' });
    advance(1999); assert.ok(!classes.has('on'));
    advance(2000); assert.ok(classes.has('on'));
    assert.deepStrictEqual(children.map((c) => c.className), ['cap-title', 'cap-artist', 'cap-detail']);
    assert.strictEqual(children[0].textContent, '<b>Blue Horse</b>'); // textContent, never HTML
    assert.strictEqual(children[2].textContent, '2026 · Oil');
    advance(9999); assert.ok(classes.has('on'));
    advance(10000); assert.ok(!classes.has('on'));
    cap.show({ title: 'Two' }); advance(12000); assert.ok(classes.has('on'));
    cap.show({ title: 'No' , }); cap.show(null); advance(30000); assert.ok(!classes.has('on')); // a new painting without a title clears the old label
});
