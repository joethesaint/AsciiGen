const test = require('node:test');
const assert = require('node:assert');
const { pickNext } = require('../engine/remote.js');
const box = (el, l, t, w = 100, h = 50) => ({ el, left: l, right: l + w, top: t, bottom: t + h });

test('arrow focus goes to the nearest control in that direction', () => {
    const a = box('a', 0, 0), b = box('b', 200, 0), c = box('c', 0, 200), far = box('far', 600, 10);
    const all = [a, b, c, far];
    assert.strictEqual(pickNext(a, all, 1, 0), 'b');
    assert.strictEqual(pickNext(a, all, 0, 1), 'c');
    assert.strictEqual(pickNext(b, all, -1, 0), 'a');
    assert.strictEqual(pickNext(b, all, 1, 0), 'far');
});
test('no control in that direction gives null; sideways offset is penalised', () => {
    const a = box('a', 0, 0), b = box('b', 200, 0);
    assert.strictEqual(pickNext(a, [a, b], -1, 0), null);
    assert.strictEqual(pickNext(a, [a, b], 0, -1), null);
    const near = box('near', 150, 140), straight = box('straight', 0, 260);
    assert.strictEqual(pickNext(a, [a, near, straight], 0, 1), 'straight'); // straight down beats a closer but offset one
    const wide = box('wide', 400, 60), below = box('below', 0, 300);
    assert.strictEqual(pickNext(a, [a, wide, below], 0, 1), 'below'); // far sideways loses to straight down
});
