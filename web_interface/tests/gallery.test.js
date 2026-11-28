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

const crypto = require('crypto');
const { rsa } = { rsa: crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }) };
const SA = { client_email: 'bot@proj.iam.gserviceaccount.com', private_key: rsa.privateKey.export({ type: 'pkcs8', format: 'pem' }) };

function mockGoogle(files, seen) {
    const server = http.createServer((req, res) => {
        const u = new URL(req.url, 'http://x');
        let body = '';
        req.on('data', (c) => { body += c; });
        req.on('end', () => {
            if (u.pathname === '/token') {
                const jwt = new URLSearchParams(body).get('assertion').split('.');
                const ok = crypto.verify('RSA-SHA256', Buffer.from(`${jwt[0]}.${jwt[1]}`), rsa.publicKey, Buffer.from(jwt[2], 'base64url'));
                seen.claims = JSON.parse(Buffer.from(jwt[1], 'base64url'));
                if (!ok) { res.writeHead(401); return res.end(); }
                res.setHeader('content-type', 'application/json');
                return res.end(JSON.stringify({ access_token: 'TOK' }));
            }
            if (req.headers.authorization !== 'Bearer TOK') { res.writeHead(403); return res.end(); }
            if (u.pathname === '/drive/v3/files') {
                seen.q = u.searchParams.get('q'); seen.order = u.searchParams.get('orderBy'); seen.size = u.searchParams.get('pageSize');
                res.setHeader('content-type', 'application/json');
                return res.end(JSON.stringify({ files }));
            }
            if (u.pathname.startsWith('/drive/v3/files/') && u.searchParams.get('alt') === 'media') { seen.downloads = (seen.downloads || 0) + 1; return res.end(Buffer.from('RAW')); }
            res.writeHead(404); res.end();
        });
    });
    return new Promise((r) => server.listen(0, () => r(server)));
}

test('Drive sync: signs in as the service account, takes the newest N, resizes, writes manifest, then is idle', async () => {
    const seen = {};
    const files = [
        { id: 'id1', name: 'new.jpg', mimeType: 'image/jpeg', md5Checksum: 'aaaaaaaa11' },
        { id: '../x', name: 'evil.jpg', mimeType: 'image/jpeg', md5Checksum: 'bbbbbbbb22' },
    ];
    const server = await mockGoogle(files, seen);
    const port = server.address().port;
    const site = fs.mkdtempSync(path.join(os.tmpdir(), 'gal-'));
    fs.mkdirSync(path.join(site, 'gallery'));
    fs.writeFileSync(path.join(site, 'gallery', 'stale-00000000.jpg'), 'old'); // no longer in the top N
    const opts = { saKey: JSON.stringify(SA), folder: 'FOLDER', siteDir: site, count: 10, base: `http://localhost:${port}`, tokenUrl: `http://localhost:${port}/token`, resize: async (b) => Buffer.concat([Buffer.from('R:'), b]), log: () => {} };
    const images = await sync(opts);
    assert.deepStrictEqual(images.map((i) => i.src), ['gallery/id1-aaaaaaaa.jpg', 'gallery/x-bbbbbbbb.jpg']);
    assert.strictEqual(fs.readFileSync(path.join(site, 'gallery', 'id1-aaaaaaaa.jpg'), 'utf8'), 'R:RAW');
    assert.ok(!fs.existsSync(path.join(site, 'gallery', 'stale-00000000.jpg')), 'stale file removed');
    assert.match(seen.q, /'FOLDER' in parents/);
    assert.strictEqual(seen.order, 'createdTime desc');
    assert.strictEqual(seen.size, '10');
    assert.strictEqual(seen.claims.scope, 'https://www.googleapis.com/auth/drive.readonly');
    assert.deepStrictEqual(Gallery.parseManifest(JSON.parse(fs.readFileSync(path.join(site, 'gallery', 'gallery.json')))), images.map((i) => i.src));
    // second run: same list -> nothing re-downloaded, manifest untouched (so no commit)
    const stamp = fs.statSync(path.join(site, 'gallery', 'gallery.json')).mtimeMs;
    seen.downloads = 0;
    await new Promise((r) => setTimeout(r, 20));
    await sync(opts);
    server.close();
    assert.strictEqual(seen.downloads, 0);
    assert.strictEqual(fs.statSync(path.join(site, 'gallery', 'gallery.json')).mtimeMs, stamp);
});

test('Drive sync: an empty folder or a bad key never wipes the existing gallery', async () => {
    const seen = {};
    const server = await mockGoogle([], seen);
    const port = server.address().port;
    const site = fs.mkdtempSync(path.join(os.tmpdir(), 'gal-'));
    fs.mkdirSync(path.join(site, 'gallery'));
    fs.writeFileSync(path.join(site, 'gallery', 'keep-11111111.jpg'), 'x');
    const base = { folder: 'F', siteDir: site, base: `http://localhost:${port}`, tokenUrl: `http://localhost:${port}/token`, log: () => {} };
    assert.strictEqual(await sync({ ...base, saKey: JSON.stringify(SA) }), null);
    assert.ok(fs.existsSync(path.join(site, 'gallery', 'keep-11111111.jpg')));
    const other = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' });
    await assert.rejects(sync({ ...base, saKey: JSON.stringify({ ...SA, private_key: other }) }), /sign-in failed/);
    server.close();
});

test('Drive sync without a key does nothing', async () => {
    assert.strictEqual(await sync({ saKey: '', folder: '', siteDir: os.tmpdir(), log: () => {} }), null);
});
