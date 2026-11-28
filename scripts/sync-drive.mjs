#!/usr/bin/env node
// Mirrors the newest images of a PUBLIC ("anyone with the link") Google Drive folder into
// web_interface/gallery/. No API key: the folder is listed from Drive's embedded folder view,
// each file's modified time comes from a 1-byte Range request, and the image is downloaded
// server side. Every image is auto-rotated (EXIF), shrunk to 1600 px or less, and written as
// same-origin gallery/<id>.jpg, because a cross-origin Drive image would taint the canvas.
//
// Usage: node scripts/sync-drive.mjs [siteDir=web_interface]
// Env:   DRIVE_FOLDER_ID (default: the "AsciiGen show" folder)   GALLERY_COUNT (default 10)
// Needs `sharp` (CI: npm install --no-save --no-package-lock sharp).
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const DEFAULT_FOLDER = '1sFr5VzOF4SOX_0U3WSNCfmF6wdNyXz-D';
const IMAGE_EXT = /\.(jpe?g|png|webp)$/i;
const MAX_SIDE = 1600;
const MAX_CANDIDATES = 60; // probe at most this many files for their modified time
const UA = 'Mozilla/5.0 (compatible; asciigen-sync)';

const decode = (s) => s
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(+n))
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&quot;/g, '"').replace(/&apos;|&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

/** Parses Drive's embeddedfolderview HTML into [{id, name}] in list order, images only. */
export function parseFolderListing(html) {
    const out = [];
    const seen = new Set();
    const parts = String(html).split('<div class="flip-entry"').slice(1);
    for (const part of parts) {
        const id = /id="entry-([\w-]+)"/.exec(part)?.[1];
        const rawName = /class="flip-entry-title">([^<]*)</.exec(part)?.[1];
        if (!id || rawName === undefined || seen.has(id)) continue;
        const name = decode(rawName).trim();
        if (!IMAGE_EXT.test(name)) continue; // folders, docs, HEIC, video: skipped
        seen.add(id);
        out.push({ id, name });
    }
    return out;
}

const SCANNER = /^(scanned|scan|img|pxl|dsc[nf]?|dcim|mvimg|photo|image|screenshot|whatsapp image|vid|cam|capture|snapshot)([\s_\-.]|\d|$)/i;
const SEPARATORS = [/\s+[\u2014\u2013]\s+/, /\s+-\s+/, /_by_/i]; // " — ", " – ", " - ", "_by_"
const tidy = (s) => String(s).replace(/_/g, ' ').replace(/\s+/g, ' ').trim();

/**
 * Title and artist from a Drive file name: "Blue Horse — Uriel.jpg", "Blue Horse - Uriel.jpg", "Blue_Horse_by_Uriel.jpg".
 * A name without a separator is a title only. Camera and scanner names (Scanned_..., IMG_..., PXL_...) mean "no title" (null).
 */
export function parseTitle(fileName) {
    const base = tidy(String(fileName || '').replace(/\.(jpe?g|png|webp)$/i, ''));
    const raw = String(fileName || '').replace(/\.(jpe?g|png|webp)$/i, '').trim();
    if (!base || SCANNER.test(raw) || /^[\d\s_\-.]+$/.test(raw)) return null;
    for (const sep of SEPARATORS) {
        const m = sep.exec(raw);
        if (m) {
            const title = tidy(raw.slice(0, m.index)), artist = tidy(raw.slice(m.index + m[0].length));
            if (title && artist) return { title, artist };
        }
    }
    if (/^[a-z0-9]+([-_][a-z0-9]+)+$/.test(raw)) return null; // a slug such as event-artwork is a file name, not a title
    return { title: base };
}

const clip = (v, n = 120) => String(v).replace(/\s+/g, ' ').trim().slice(0, n);

/** Title/artist/year/medium for one file: the titles.json sidecar (by Drive id) wins over the file name. */
export function metaFor(file, sidecar = {}) {
    const out = {};
    const side = sidecar && typeof sidecar[file.id] === 'object' && sidecar[file.id] ? sidecar[file.id] : null;
    const fromName = parseTitle(file.name);
    for (const k of ['title', 'artist', 'year', 'medium']) {
        const v = side && side[k] != null && side[k] !== '' ? side[k] : (fromName && !(side && side.title) ? fromName[k] : undefined);
        if (v !== undefined && v !== null && String(v).trim() !== '') out[k] = clip(v);
    }
    return out.title ? out : {};
}

/** The gallery.json the site reads. */
export function buildManifest(items, now = new Date()) {
    return { updated: now.toISOString(), items: items.map(({ id, name, src, title, artist, year, medium }) => ({ id, name, src: src || `gallery/${id}.jpg`, ...(title ? { title } : {}), ...(artist ? { artist } : {}), ...(year ? { year } : {}), ...(medium ? { medium } : {}) })) };
}

/** Newest first by modified time (ms); files without a time keep list order, after the dated ones. */
export function pickNewest(files, count) {
    return files
        .map((f, i) => ({ ...f, i }))
        .sort((a, b) => (b.modified ?? -1) - (a.modified ?? -1) || a.i - b.i)
        .slice(0, count)
        .map(({ i, ...f }) => f);
}

async function get(url, init = {}, fetchFn = fetch, tries = 3) {
    let last;
    for (let n = 0; n < tries; n++) {
        try {
            const res = await fetchFn(url, { ...init, headers: { 'user-agent': UA, ...(init.headers || {}) }, redirect: 'follow' });
            if (res.ok) return res;
            last = new Error(`HTTP ${res.status} for ${url}`);
        } catch (e) { last = e; }
        await new Promise((r) => setTimeout(r, 500 * (n + 1)));
    }
    throw last;
}

const dlUrl = (id) => `https://drive.usercontent.google.com/download?id=${encodeURIComponent(id)}&export=download`;

export async function listFolder(folder, fetchFn = fetch) {
    const res = await get(`https://drive.google.com/embeddedfolderview?id=${encodeURIComponent(folder)}`, { headers: { 'accept-language': 'en' } }, fetchFn);
    return parseFolderListing(await res.text());
}

async function modifiedMs(id, fetchFn) {
    try {
        const res = await get(dlUrl(id), { headers: { range: 'bytes=0-0' } }, fetchFn, 2);
        await res.arrayBuffer();
        const t = Date.parse(res.headers.get('last-modified') || '');
        return Number.isFinite(t) ? t : null;
    } catch { return null; }
}

async function defaultResize(buf) {
    const { default: sharp } = await import('sharp');
    return sharp(buf).rotate() // applies the EXIF orientation, then drops the tag
        .resize({ width: MAX_SIDE, height: MAX_SIDE, fit: 'inside', withoutEnlargement: true })
        .flatten({ background: '#0a0b0c' }) // transparent PNGs sit on the site's background colour
        .jpeg({ quality: 82, mozjpeg: true }).toBuffer();
}

export async function sync({ folder = DEFAULT_FOLDER, siteDir = 'web_interface', count = 10, fetchFn = fetch, resize = defaultResize, log = console.log, titlesFile = path.join(siteDir, 'titles.json') } = {}) {
    let sidecar = {};
    try { sidecar = JSON.parse(fs.readFileSync(titlesFile, 'utf8')); } catch { /* no sidecar */ }
    const listed = await listFolder(folder, fetchFn);
    if (!listed.length) { log('Drive: no jpg/png/webp images listed; leaving the gallery unchanged.'); return null; }
    const candidates = listed.slice(0, MAX_CANDIDATES);
    for (let i = 0; i < candidates.length; i += 8) {
        await Promise.all(candidates.slice(i, i + 8).map(async (f) => { f.modified = await modifiedMs(f.id, fetchFn); }));
    }
    const newest = pickNewest(candidates, count);
    log(`Drive: ${listed.length} image(s) listed, keeping the ${newest.length} newest.`);

    const dir = path.join(siteDir, 'gallery');
    fs.mkdirSync(dir, { recursive: true });
    const manifestPath = path.join(dir, 'gallery.json');
    let prev = {};
    try { for (const it of JSON.parse(fs.readFileSync(manifestPath, 'utf8')).items) prev[it.id] = it; } catch { /* first run */ }

    const items = [];
    for (const f of newest) {
        const file = `${f.id}.jpg`;
        try {
            // Unchanged (same id, same modified time) and already on disk: no re-download.
            if (!(prev[f.id] && prev[f.id].modified === f.modified && fs.existsSync(path.join(dir, file)))) {
                const raw = Buffer.from(await (await get(dlUrl(f.id), {}, fetchFn)).arrayBuffer());
                fs.writeFileSync(path.join(dir, file), await resize(raw));
                log(`Drive: fetched ${f.name} (${f.id}) -> gallery/${file}`);
            }
            items.push({ id: f.id, name: f.name, src: `gallery/${file}`, modified: f.modified, ...metaFor(f, sidecar) });
        } catch (e) { log(`Drive: skip ${f.name}: ${e.message}`); }
    }
    if (!items.length) throw new Error('no image could be processed; gallery left unchanged');

    // Remove files that left the folder (or fell out of the newest N).
    const keep = new Set(items.map((i) => `${i.id}.jpg`));
    for (const f of fs.readdirSync(dir)) if (f.endsWith('.jpg') && !keep.has(f)) { fs.unlinkSync(path.join(dir, f)); log(`Drive: removed ${f}`); }

    // Only rewrite gallery.json when the list changed, so an idle run makes no commit.
    const sig = (arr) => JSON.stringify(arr.map((i) => [i.id, i.modified, i.name, i.title, i.artist, i.year, i.medium]));
    let before = '[]';
    try { before = sig(JSON.parse(fs.readFileSync(manifestPath, 'utf8')).items); } catch { /* none */ }
    if (before !== sig(items)) {
        const m = buildManifest(items);
        m.items = m.items.map((it, i) => ({ ...it, modified: items[i].modified })); // modified lets the next run skip unchanged downloads
        fs.writeFileSync(manifestPath, JSON.stringify(m, null, 2) + '\n');
        log(`Drive: wrote gallery.json with ${items.length} item(s).`);
    } else log(`Drive: ${items.length} item(s), no change.`);
    return items;
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
    const siteDir = process.argv[2] || path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'web_interface');
    sync({ folder: process.env.DRIVE_FOLDER_ID || DEFAULT_FOLDER, siteDir, count: Number(process.env.GALLERY_COUNT) || 10 })
        .catch((e) => { console.error(`Drive sync failed: ${e.message}`); process.exit(1); });
}
