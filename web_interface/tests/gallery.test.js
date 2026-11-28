const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const { pathToFileURL } = require('url');
const Gallery = require('../engine/gallery.js');
const loadSync = () => import(pathToFileURL(path.join(__dirname, '../../scripts/sync-drive.mjs')).href);

test('folder listing fixture (real embeddedfolderview) parses to id + name', async () => {
    const { parseFolderListing } = await loadSync();
    const html = fs.readFileSync(path.join(__dirname, 'fixtures/drive-folder.html'), 'utf8');
    assert.deepStrictEqual(parseFolderListing(html), [{ id: '1y39iuFhFwdoPTKIIaybgi2L33hckE_zm', name: 'event-artwork.jpg' }]);
});

test('listing parser: several entries, entities, non-images and duplicates', async () => {
    const { parseFolderListing } = await loadSync();
    const e = (id, name) => `<div class="flip-entry" id="entry-${id}" tabindex="0"><div class="flip-entry-title">${name}</div></div>`;
    const html = '<div class="flip-entries">' + e('a-1', 'one.JPG') + e('b_2', 'Tom &amp; Jerry.png') + e('c3', 'notes.pdf') + e('d4', 'phone.heic') + e('a-1', 'one.JPG') + e('e5', 'w.webp') + '</div>';
    assert.deepStrictEqual(parseFolderListing(html), [{ id: 'a-1', name: 'one.JPG' }, { id: 'b_2', name: 'Tom & Jerry.png' }, { id: 'e5', name: 'w.webp' }]);
    assert.deepStrictEqual(parseFolderListing('<html>nothing</html>'), []);
});

test('newest N by modified time; undated files keep list order after dated ones', async () => {
    const { pickNewest } = await loadSync();
    const f = [{ id: 'a', modified: 100 }, { id: 'b', modified: 300 }, { id: 'c', modified: null }, { id: 'd', modified: 200 }, { id: 'e', modified: null }];
    assert.deepStrictEqual(pickNewest(f, 3).map((x) => x.id), ['b', 'd', 'a']);
    assert.deepStrictEqual(pickNewest(f, 10).map((x) => x.id), ['b', 'd', 'a', 'c', 'e']);
});

test('sync with a mock Drive: writes <id>.jpg + gallery.json, removes files that left, idle run changes nothing', async () => {
    const { sync } = await loadSync();
    const html = fs.readFileSync(path.join(__dirname, 'fixtures/drive-folder.html'), 'utf8')
        .replace('</div></div></div></body>', '</div></div><div class="flip-entry" id="entry-OLD1"><div class="flip-entry-title">old.png</div></div></div></body>');
    let downloads = 0;
    const fetchFn = async (url, init = {}) => {
        const ok = (body, headers = {}) => ({ ok: true, status: 200, headers: { get: (k) => headers[k.toLowerCase()] ?? null }, text: async () => body, arrayBuffer: async () => Buffer.from(body) });
        if (String(url).includes('embeddedfolderview')) return ok(html);
        const id = new URL(url).searchParams.get('id');
        if (init.headers && init.headers.range) return ok('x', { 'last-modified': id === 'OLD1' ? 'Fri, 27 Nov 2026 10:00:00 GMT' : 'Sat, 28 Nov 2026 17:21:35 GMT' });
        downloads++; return ok('RAW');
    };
    const site = fs.mkdtempSync(path.join(os.tmpdir(), 'gal-'));
    fs.mkdirSync(path.join(site, 'gallery'));
    fs.writeFileSync(path.join(site, 'gallery', 'GONE.jpg'), 'x');
    const opts = { folder: 'F', siteDir: site, count: 10, fetchFn, resize: async (b) => Buffer.concat([Buffer.from('R:'), b]), log: () => {} };
    const items = await sync(opts);
    assert.deepStrictEqual(items.map((i) => i.id), ['1y39iuFhFwdoPTKIIaybgi2L33hckE_zm', 'OLD1']); // newest first
    assert.strictEqual(fs.readFileSync(path.join(site, 'gallery', 'OLD1.jpg'), 'utf8'), 'R:RAW');
    assert.ok(!fs.existsSync(path.join(site, 'gallery', 'GONE.jpg')));
    const m = JSON.parse(fs.readFileSync(path.join(site, 'gallery', 'gallery.json'), 'utf8'));
    assert.ok(m.updated && m.items[0].src === 'gallery/1y39iuFhFwdoPTKIIaybgi2L33hckE_zm.jpg' && m.items[0].name === 'event-artwork.jpg');
    assert.strictEqual(Gallery.parseManifest(m).length, 2);
    const before = fs.readFileSync(path.join(site, 'gallery', 'gallery.json'), 'utf8');
    downloads = 0;
    await sync(opts);
    assert.strictEqual(downloads, 0, 'unchanged files are not downloaded again');
    assert.strictEqual(fs.readFileSync(path.join(site, 'gallery', 'gallery.json'), 'utf8'), before, 'manifest untouched, so no commit');
});

test('an empty listing never wipes the existing gallery', async () => {
    const { sync } = await loadSync();
    const site = fs.mkdtempSync(path.join(os.tmpdir(), 'gal-'));
    fs.mkdirSync(path.join(site, 'gallery'));
    fs.writeFileSync(path.join(site, 'gallery', 'keep.jpg'), 'x');
    const fetchFn = async () => ({ ok: true, status: 200, headers: { get: () => null }, text: async () => '<html></html>' });
    assert.strictEqual(await sync({ folder: 'F', siteDir: site, fetchFn, log: () => {} }), null);
    assert.ok(fs.existsSync(path.join(site, 'gallery', 'keep.jpg')));
});

test('gallery.json handling: keeps same-origin images only, ignores junk', () => {
    const list = Gallery.parseManifest({ updated: 'x', items: [
        { id: 'a', name: 'A', src: 'gallery/a.jpg' }, { id: 'b', src: 'https://evil.example/x.jpg' }, { id: 'c', src: '../x.jpg' },
        { id: 'd', src: 'gallery/d.svg' }, { id: 'a', src: 'gallery/a.jpg' }, { id: 'e' }, null,
    ] });
    assert.deepStrictEqual(list, [{ id: 'a', name: 'A', src: 'gallery/a.jpg' }]);
    assert.strictEqual(Gallery.parseManifest({}), null);
    assert.deepStrictEqual(Gallery.parseManifest({ items: [] }), []);
    assert.strictEqual(Gallery.parseEvery(null), 35);
    assert.strictEqual(Gallery.parseEvery('1'), 5);
    assert.strictEqual(Gallery.parseEvery('40'), 40);
    assert.strictEqual(Gallery.parseEvery('abc'), 35);
    assert.strictEqual(Gallery.nextIndex([{ src: 'a' }, { src: 'b' }], 'a'), 1);
    assert.strictEqual(Gallery.nextIndex([{ src: 'a' }, { src: 'b' }], 'gone'), 0);
});

const tick = () => new Promise((r) => setImmediate(r));
const manifest = (...ids) => ({ ok: true, json: async () => ({ items: ids.map((i) => ({ id: i, src: `gallery/${i}.jpg` })) }) });

test('cycles in order and loops, skips a failing image, picks up new uploads on refresh', async () => {
    const shown = []; let current = manifest('a', 'bad', 'c');
    const g = Gallery.start({ every: 1, sleep: tick, refreshMs: 1, fetchFn: async () => current,
        load: async (src) => { if (src.includes('bad')) throw new Error('x'); shown.push(src); } });
    for (let i = 0; i < 2000 && shown.length < 4; i++) await tick();
    current = manifest('a', 'new');
    for (let i = 0; i < 4000 && !shown.includes('gallery/new.jpg'); i++) await tick();
    g.stop();
    assert.deepStrictEqual(shown.slice(0, 4), ['gallery/a.jpg', 'gallery/c.jpg', 'gallery/a.jpg', 'gallery/c.jpg']);
    assert.ok(shown.includes('gallery/new.jpg'), 'new upload appears without a reload');
});

test('empty or unreachable list: nothing is loaded, the current image stays', async () => {
    let loads = 0;
    const g = Gallery.start({ every: 1, sleep: tick, refreshMs: 1, fetchFn: async () => manifest(), load: async () => { loads++; } });
    for (let i = 0; i < 300; i++) await tick();
    g.stop();
    assert.strictEqual(loads, 0);
    const g2 = Gallery.start({ every: 1, sleep: tick, refreshMs: 1, fetchFn: async () => { throw new Error('offline'); }, load: async () => { loads++; } });
    for (let i = 0; i < 300; i++) await tick();
    g2.stop();
    assert.strictEqual(loads, 0);
});

test('one image is shown once, not reloaded every lap; fades the holder only when dip() says so', async () => {
    let loads = 0; const holder = { style: {} }; const seenOpacity = [];
    const g = Gallery.start({ every: 1, sleep: tick, refreshMs: 1e9, fetchFn: async () => manifest('solo'), holder, dip: () => true,
        load: async () => { loads++; seenOpacity.push(holder.style.opacity); } });
    for (let i = 0; i < 300; i++) await tick();
    g.stop();
    assert.strictEqual(loads, 1);
    assert.deepStrictEqual(seenOpacity, ['0']);
    assert.strictEqual(holder.style.opacity, '1');
});
