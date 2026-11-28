#!/usr/bin/env node
/**
 * Mirrors the newest images of a PRIVATE Google Drive folder into <site-dir>/gallery/.
 * Each image is auto-rotated (EXIF) and shrunk to 1600 px or less, then written next to
 * gallery.json, so the site only ever reads same-origin files (a cross-origin Drive image
 * would taint the canvas and the pixel sampler could not read it).
 *
 * Auth: a Google service account that has the folder shared with it (Viewer).
 * Env:  DRIVE_SA_KEY     the service account's JSON key (whole file contents)
 *       DRIVE_FOLDER_ID  id of the folder
 *       GALLERY_COUNT    how many newest images to keep (default 10)
 * Usage: node scripts/sync-drive-gallery.js <site-dir>      (needs `sharp`: npm i --no-save sharp)
 * Without the key or folder it does nothing and exits 0.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const TYPES = ['image/jpeg', 'image/png', 'image/webp'];
const MAX_SIDE = 1600;
const SCOPE = 'https://www.googleapis.com/auth/drive.readonly';

const b64url = (b) => Buffer.from(b).toString('base64url');

/** Exchanges a service-account key for a short-lived read-only access token. */
async function accessToken(sa, { tokenUrl = 'https://oauth2.googleapis.com/token', fetchFn = fetch, now = Date.now() } = {}) {
    const iat = Math.floor(now / 1000);
    const head = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
    const claims = b64url(JSON.stringify({ iss: sa.client_email, scope: SCOPE, aud: tokenUrl, iat, exp: iat + 3600 }));
    const sig = crypto.sign('RSA-SHA256', Buffer.from(`${head}.${claims}`), sa.private_key);
    const res = await fetchFn(tokenUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${head}.${claims}.${b64url(sig)}` }),
    });
    if (!res.ok) throw new Error(`Google sign-in failed (${res.status}): check DRIVE_SA_KEY`);
    return (await res.json()).access_token;
}

async function defaultResize(buf) {
    const sharp = require('sharp');
    return sharp(buf).rotate() // applies the EXIF orientation, then drops the tag
        .resize({ width: MAX_SIDE, height: MAX_SIDE, fit: 'inside', withoutEnlargement: true })
        .flatten({ background: '#0a0b0c' }) // transparent PNGs sit on the site's background colour
        .jpeg({ quality: 82, mozjpeg: true }).toBuffer();
}

async function sync({ saKey, folder, siteDir, count = 10, base = 'https://www.googleapis.com', tokenUrl, fetchFn = fetch, resize = defaultResize, log = console.log }) {
    if (!saKey || !folder) { log('Drive gallery: DRIVE_SA_KEY or DRIVE_FOLDER_ID not set, skipping.'); return null; }
    const token = await accessToken(typeof saKey === 'string' ? JSON.parse(saKey) : saKey, { tokenUrl, fetchFn });
    const api = async (url) => {
        const res = await fetchFn(url, { headers: { authorization: `Bearer ${token}` } });
        if (!res.ok) throw new Error(`Drive API ${res.status} (403/404: folder not shared with the service account, or wrong folder id)`);
        return res;
    };
    const q = `'${folder}' in parents and trashed=false and (${TYPES.map((t) => `mimeType='${t}'`).join(' or ')})`;
    const url = `${base}/drive/v3/files?q=${encodeURIComponent(q)}&orderBy=${encodeURIComponent('createdTime desc')}&pageSize=${count}&supportsAllDrives=true&includeItemsFromAllDrives=true&fields=${encodeURIComponent('files(id,name,mimeType,md5Checksum,createdTime)')}`;
    const files = ((await (await api(url)).json()).files || []).slice(0, count);
    if (!files.length) { log('Drive gallery: the folder has no jpg/png/webp images; leaving the gallery unchanged.'); return null; }

    const dir = path.join(siteDir, 'gallery');
    fs.mkdirSync(dir, { recursive: true });
    const images = [];
    for (const f of files) {
        // File name = Drive id + content hash: a replaced photo gets a new name, an unchanged one is not re-downloaded.
        const name = `${String(f.id).replace(/[^\w-]/g, '')}-${String(f.md5Checksum || f.createdTime || '').replace(/[^\w]/g, '').slice(0, 8)}.jpg`;
        try {
            if (!fs.existsSync(path.join(dir, name))) {
                const raw = Buffer.from(await (await api(`${base}/drive/v3/files/${encodeURIComponent(f.id)}?alt=media&supportsAllDrives=true`)).arrayBuffer());
                fs.writeFileSync(path.join(dir, name), await resize(raw));
            }
            images.push({ src: `gallery/${name}`, name: f.name });
        } catch (e) { log(`skip ${f.name}: ${e.message}`); }
    }
    if (!images.length) throw new Error('no image could be processed');

    // Only touch gallery.json when the list changed, so an idle run produces no commit.
    const manifestPath = path.join(dir, 'gallery.json');
    let before = [];
    try { before = JSON.parse(fs.readFileSync(manifestPath, 'utf8')).images.map((i) => i.src); } catch (_) { /* first run */ }
    const keep = new Set(images.map((i) => path.basename(i.src)));
    for (const f of fs.readdirSync(dir)) if (f.endsWith('.jpg') && !keep.has(f)) fs.unlinkSync(path.join(dir, f));
    if (JSON.stringify(before) !== JSON.stringify(images.map((i) => i.src))) {
        fs.writeFileSync(manifestPath, JSON.stringify({ updated: new Date().toISOString(), images }, null, 2) + '\n');
        log(`Drive gallery: ${images.length} image(s), list changed.`);
    } else log(`Drive gallery: ${images.length} image(s), no change.`);
    return images;
}

module.exports = { sync, accessToken };

if (require.main === module) {
    const siteDir = process.argv[2];
    if (!siteDir) { console.error('usage: sync-drive-gallery.js <site-dir>'); process.exit(2); }
    sync({ saKey: process.env.DRIVE_SA_KEY, folder: process.env.DRIVE_FOLDER_ID, siteDir, count: Number(process.env.GALLERY_COUNT) || 10 })
        .catch((e) => { console.error(`Drive gallery sync failed: ${e.message}`); process.exit(1); });
}
