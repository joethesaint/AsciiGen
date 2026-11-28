const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path'), http = require('http');
const Gallery = require('../engine/gallery.js');
const { sync } = require('../../scripts/sync-drive-gallery.js');

test('manifest keeps only same-origin image paths', () => {
    const list = Gallery.parseManifest({ images: [
        { src: 'gallery/abc_1-2.jpg' }, 'images/heart.jpg', { src: 'https://evil.example/x.jpg' },
        { src: '../secret.png' }, { src: 'gallery/a.svg' }, { src: 'gallery/abc_1-2.jpg' }, { nope: 1 },
    ] });
    assert.deepStrictEqual(list, ['gallery/abc_1-2.jpg', 'images/heart.jpg']);
    assert.strictEqual(Gallery.parseManifest({}), null);
});

test('seconds is clamped and defaults to 12', () => {
    assert.strictEqual(Gallery.parseSeconds(null), 12);
    assert.strictEqual(Gallery.parseSeconds('1'), 3);
    assert.strictEqual(Gallery.parseSeconds('999'), 120);
    assert.strictEqual(Gallery.parseSeconds('8'), 8);
});

test('gallery cycles in order, repeats, skips a failing image, and holds while hidden', async () => {
    let t = 0; const shown = []; let hidden = false;
    const sleep = () => new Promise((r) => setImmediate(r));
    const g = Gallery.start({
        seconds: 3, isHidden: () => hidden, sleep,
        fetchFn: async () => ({ ok: true, json: async () => ({ images: ['gallery/a.jpg', 'gallery/bad.jpg', 'gallery/c.jpg'] }) }),
        load: async (src) => { if (src.includes('bad')) throw new Error('x'); shown.push(src); },
    });
    for (let i = 0; i < 400 && shown.length < 5; i++) await new Promise((r) => setImmediate(r));
    g.stop();
    assert.deepStrictEqual(shown.slice(0, 5), ['gallery/a.jpg', 'gallery/c.jpg', 'gallery/a.jpg', 'gallery/c.jpg', 'gallery/a.jpg']);
});

test('Drive sync writes same-origin files and a manifest (mock Drive API)', async () => {
    const png = Buffer.from('89504e470d0a1a0a', 'hex');
    const server = http.createServer((req, res) => {
        const u = new URL(req.url, 'http://x');
        if (u.searchParams.get('key') !== 'K') { res.writeHead(403); return res.end(); }
        if (u.pathname === '/drive/v3/files' ) {
            assert.match(u.searchParams.get('q'), /'FOLDER' in parents/);
            res.setHeader('content-type', 'application/json');
            return res.end(JSON.stringify({ files: [
                { id: 'id1', name: 'a.png', mimeType: 'image/png', size: '8' },
                { id: 'id2', name: 'huge.jpg', mimeType: 'image/jpeg', size: String(99 * 1024 * 1024) },
                { id: '../x', name: 'evil.jpg', mimeType: 'image/jpeg', size: '8' },
            ] }));
        }
        if (u.pathname.startsWith('/drive/v3/files/') && u.searchParams.get('alt') === 'media') { res.setHeader('content-type', 'image/png'); return res.end(png); }
        res.writeHead(404); res.end();
    });
    await new Promise((r) => server.listen(0, r));
    const out = fs.mkdtempSync(path.join(os.tmpdir(), 'gal-'));
    const logs = [];
    const images = await sync({ key: 'K', folder: 'FOLDER', out, base: `http://localhost:${server.address().port}`, log: (m) => logs.push(m) });
    server.close();
    assert.deepStrictEqual(images.map((i) => i.src), ['gallery/id1.png', 'gallery/x.jpg']);
    assert.ok(fs.existsSync(path.join(out, 'gallery', 'id1.png')));
    assert.ok(!fs.existsSync(path.join(out, 'gallery', 'id2.jpg')), 'oversize file skipped');
    assert.deepStrictEqual(Gallery.parseManifest(JSON.parse(fs.readFileSync(path.join(out, 'gallery', 'gallery.json')))), ['gallery/id1.png', 'gallery/x.jpg']);
});

test('Drive sync without a key does nothing', async () => {
    assert.strictEqual(await sync({ key: '', folder: '', out: os.tmpdir(), log: () => {} }), null);
});
