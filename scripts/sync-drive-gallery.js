#!/usr/bin/env node
/**
 * Copies the images of a public Google Drive folder into <out>/gallery/ and writes
 * <out>/gallery/gallery.json, so the site only ever reads same-origin files
 * (a Drive image can't be sampled pixel by pixel from another origin without CORS).
 *
 * Env:  DRIVE_API_KEY    read-only Google API key (Drive API enabled)
 *       DRIVE_FOLDER_ID  id of a folder shared as "Anyone with the link: Viewer"
 *       DRIVE_API_BASE   test hook, default https://www.googleapis.com
 * Usage: node scripts/sync-drive-gallery.js <out-dir>
 * With no key or folder it does nothing and exits 0, so the site still deploys.
 */
const fs = require('fs');
const path = require('path');

const TYPES = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
const MAX_BYTES = 15 * 1024 * 1024; // skip anything bigger: it would only be downscaled on the phone anyway
const MAX_FILES = 200;

async function sync({ key, folder, out, base = 'https://www.googleapis.com', fetchFn = fetch, log = console.log }) {
    if (!key || !folder) { log('Drive gallery: DRIVE_API_KEY or DRIVE_FOLDER_ID not set, skipping.'); return null; }
    const api = async (url) => {
        const res = await fetchFn(url);
        if (!res.ok) throw new Error(`Drive API ${res.status} for ${url.replace(key, '***')}`);
        return res;
    };
    const files = [];
    let pageToken = '';
    do {
        const q = `'${folder}' in parents and trashed=false and (${Object.keys(TYPES).map((t) => `mimeType='${t}'`).join(' or ')})`;
        const url = `${base}/drive/v3/files?q=${encodeURIComponent(q)}&fields=${encodeURIComponent('nextPageToken,files(id,name,mimeType,size,createdTime)')}&orderBy=createdTime&pageSize=100&key=${encodeURIComponent(key)}${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''}`;
        const page = await (await api(url)).json();
        files.push(...(page.files || []));
        pageToken = page.nextPageToken || '';
    } while (pageToken && files.length < MAX_FILES);

    const dir = path.join(out, 'gallery');
    fs.mkdirSync(dir, { recursive: true });
    const images = [];
    for (const f of files.slice(0, MAX_FILES)) {
        if (Number(f.size) > MAX_BYTES) { log(`skip ${f.name}: ${f.size} bytes is over the limit`); continue; }
        // The file name on disk is the Drive id (always [A-Za-z0-9_-]), never the user's file name.
        const id = String(f.id).replace(/[^\w-]/g, '');
        const name = `${id}.${TYPES[f.mimeType]}`;
        try {
            const res = await api(`${base}/drive/v3/files/${encodeURIComponent(f.id)}?alt=media&key=${encodeURIComponent(key)}`);
            fs.writeFileSync(path.join(dir, name), Buffer.from(await res.arrayBuffer()));
            images.push({ src: `gallery/${name}`, name: f.name });
        } catch (e) { log(`skip ${f.name}: ${e.message}`); }
    }
    fs.writeFileSync(path.join(dir, 'gallery.json'), JSON.stringify({ updated: new Date().toISOString(), images }, null, 2));
    log(`Drive gallery: ${images.length} image(s) written to ${dir}`);
    return images;
}

module.exports = { sync };

if (require.main === module) {
    const out = process.argv[2];
    if (!out) { console.error('usage: sync-drive-gallery.js <out-dir>'); process.exit(2); }
    sync({ key: process.env.DRIVE_API_KEY, folder: process.env.DRIVE_FOLDER_ID, out, base: process.env.DRIVE_API_BASE || undefined })
        // A Drive hiccup must never block a deploy: the site just keeps the built-in list.
        .catch((e) => { console.error(`Drive gallery sync failed: ${e.message}`); });
}
