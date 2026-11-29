// Static guard for the phone drawer layout (style.css, "Phones: drawer open"). It cannot see
// pixels; the before/after screenshots in the PR are the proof. This keeps the rules from
// being deleted or reordered out of the phone block by accident.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), path = require('path');

const css = fs.readFileSync(path.join(__dirname, '..', 'style.css'), 'utf8');
const start = css.indexOf('/* ---------- Phones: drawer open');
const block = start === -1 ? '' : css.slice(start);

test('phone drawer block exists and is limited to phone widths', () => {
    assert.ok(start !== -1, 'the "Phones: drawer open" section is in style.css');
    assert.match(block, /@media \(max-width: 600px\) \{/);
});

test('drawer open on phones hides the floating dock so it cannot sit on the drawer controls', () => {
    assert.match(block, /body:not\(\.sidebar-collapsed\) #fab-dock \{ visibility: hidden; pointer-events: none; \}/);
});

test('drawer open on phones turns Close into a tab on the sheet edge (not over the picture)', () => {
    assert.match(block, /body:not\(\.sidebar-collapsed\) #sidebar-toggle \{[^}]*bottom: var\(--sheet-h\)/);
    assert.match(block, /right: max\(16px, env\(safe-area-inset-right, 0px\)\)/);
});

test('stats line on phones does not use the dark detail token', () => {
    assert.match(block, /\.stat-row \{ color: rgba\(230, 230, 220, 0\.85\);/);
    assert.doesNotMatch(block, /\.stat-row \{ color: var\(--weight-secondary\)/);
});

test('reduced motion removes the drawer, Close and dock transitions', () => {
    assert.match(block, /@media \(prefers-reduced-motion: reduce\) \{\s*\.sidebar, #sidebar-toggle, #fab-dock \{ transition: none !important; \}/);
});
