import assert from 'node:assert/strict';
import test from 'node:test';

import {
    childKey, keyParse, keyToString, nodeBounds, nodeCenter, nodeSpacing, parentKey,
    sceneNodeOrigin, toLocal, toOriginal, toScene,
} from '../../app/v2/rtc.js';

const cube = [-252.24, -173.16, -13.07, 167.93, 247.01, 407.10];
const root = [0, 0, 0, 0];
const leaf = [6, 13, 42, 7];

function assertNear(actual, expected, tolerance = 1e-9) {
    assert.equal(actual.length, expected.length);
    actual.forEach((value, i) => {
        assert.ok(Math.abs(value - expected[i]) < tolerance, `${value} vs ${expected[i]}`);
    });
}

test('hierarchy keys, bounds, centers and spacing', () => {
    assert.deepEqual(keyParse(keyToString(leaf)), leaf);
    assert.deepEqual(parentKey(leaf), [5, 6, 21, 3]);
    assert.deepEqual(childKey(parentKey(leaf), 1, 0, 1), leaf);
    assert.equal(parentKey(root), null);
    assertNear(nodeBounds(root, cube), cube);
    assertNear(nodeCenter(root, cube), [-42.155, 36.925, 197.015]);
    assertNear(nodeBounds(leaf, cube), [
        -166.89296875, 102.5765625, 32.88609375,
        -160.3278125, 109.14171875, 39.45125,
    ]);
    assertNear(nodeCenter(leaf, cube), [-163.610390625, 105.859140625, 36.168671875]);
    assert.equal(nodeSpacing(2.858, 0), 2.858);
    assert.equal(nodeSpacing(2.858, 6), 0.04465625);
});

test('RTC round trip and fixed scene origin', () => {
    const original = [-164.23, 107.52, 35.83];
    const center = [-59.54, 22.11, 16.85];
    const local = toLocal(...original, nodeCenter(leaf, cube));
    assertNear(toOriginal(...local, nodeCenter(leaf, cube)), original, 1e-3);

    const scene = toScene(...original, center);
    assertNear(scene, [-104.69, 18.98, -85.41]);
    const origin = sceneNodeOrigin(leaf, cube, center);
    assertNear(origin.map((v, i) => v + local[i]), scene);
});
