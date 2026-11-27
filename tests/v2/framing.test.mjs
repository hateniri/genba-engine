import assert from 'node:assert/strict';
import test from 'node:test';
import { fitDistance } from '../../app/v2/framing.js';

const fill = 0.82;
const fovYDeg = 55;
const elevation = 35 * Math.PI / 180;
const h = Math.cos(elevation) / Math.SQRT2;
const direction = [h, Math.sin(elevation), h];
const aspect = 16 / 9;

function box(width, height, depth) {
    return [-width / 2, width / 2].flatMap(x =>
        [-height / 2, height / 2].flatMap(y => [-depth / 2, depth / 2].map(z => [x, y, z])));
}

function assertFits(corners, distance, ratio) {
    const tangent = Math.tan(fovYDeg * Math.PI / 360);
    let largest = 0;
    for (const [x, y, z] of corners) {
        const depth = distance - (h * (x + z) + Math.sin(elevation) * y);
        assert.ok(depth > 0);
        const screenX = (x - z) / Math.SQRT2 / (depth * tangent * ratio);
        const screenY = (Math.cos(elevation) * y - Math.sin(elevation) * (x + z) / Math.SQRT2) / (depth * tangent);
        largest = Math.max(largest, Math.abs(screenX), Math.abs(screenY));
    }
    assert.ok(Math.abs(largest - fill) < 1e-10, `projected maximum: ${largest}`);
}

const distanceFor = (corners, ratio = aspect) => fitDistance({ corners, direction, fovYDeg, aspect: ratio, fill });

test('framing fits a unit cube tightly inside the requested fill', () => {
    const corners = box(1, 1, 1);
    assertFits(corners, distanceFor(corners), aspect);
    const translated = corners.map(([x, y, z]) => [x + 100, y - 20, z + 30]);
    assert.equal(distanceFor(translated), distanceFor(corners));
});

test('framing a shallow box is closer than 2.8 times its sphere radius', () => {
    const dimensions = [214, 29, 157];
    const corners = box(...dimensions);
    const distance = distanceFor(corners);
    assert.ok(distance < 2.8 * Math.hypot(...dimensions) / 2);
    assertFits(corners, distance, aspect);
});

test('framing fits a tall narrow box without clipping top or bottom', () => {
    const corners = box(2, 60, 3);
    assertFits(corners, distanceFor(corners), aspect);
});

test('a wider viewport can frame a horizontal box at a shorter distance', () => {
    const corners = box(150, 2, 6);
    const narrow = distanceFor(corners, 1);
    const wide = distanceFor(corners, 2);
    assert.ok(wide < narrow);
    assertFits(corners, narrow, 1);
    assertFits(corners, wide, 2);
});
