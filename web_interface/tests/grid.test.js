// Contact sheet (?grid=1): the pure parts. The DOM drawing is checked in the browser (screenshots in the PR).
const test = require('node:test');
const assert = require('node:assert');
const Grid = require('../engine/grid.js');
const Gallery = require('../engine/gallery.js');

test('label: "Title — Artist" from the manifest, else the file name without its extension', () => {
    assert.strictEqual(Grid.label({ title: 'Blue Horse', artist: 'Uriel', name: 'x.jpg' }), 'Blue Horse — Uriel');
    assert.strictEqual(Grid.label({ title: 'Blue Horse', name: 'x.jpg' }), 'Blue Horse');
    assert.strictEqual(Grid.label({ name: 'Scanned_20261128-1836-20.jpg' }), 'Scanned 20261128-1836-20');
    assert.strictEqual(Grid.label({ name: '' }), 'Untitled');
    assert.strictEqual(Grid.label({}), 'Untitled');
});

test('showUrl opens the show on that picture and marks the way back to the sheet', () => {
    assert.strictEqual(Grid.showUrl({ src: 'gallery/1AbC-d_e.jpg' }), '?gallery=1&start=gallery%2F1AbC-d_e.jpg&back=grid');
});

test('the sheet reuses the show\'s parseManifest: same-origin gallery files only, no duplicates, titles kept', () => {
    const items = Gallery.parseManifest({
        items: [
            { id: 'a', name: 'a.jpg', src: 'gallery/a.jpg', title: '  Night   Market ', artist: 'Uriel' },
            { id: 'b', name: 'b.jpg', src: 'https://evil.example/b.jpg' },   // another site: dropped
            { id: 'c', name: 'c.jpg', src: '../secret.png' },                 // path escape: dropped
            { id: 'a2', name: 'a.jpg', src: 'gallery/a.jpg' },                // duplicate: dropped
            { id: 'd', name: 'd.jpg', src: 'gallery/d.webp' }
        ]
    });
    assert.deepStrictEqual(items.map((i) => i.src), ['gallery/a.jpg', 'gallery/d.webp']);
    assert.strictEqual(items[0].title, 'Night Market');
    assert.strictEqual(items[0].artist, 'Uriel');
    assert.strictEqual(Gallery.parseManifest({}), null);
});
