import test from 'node:test';
import assert from 'node:assert/strict';
import { betweenOriginal, selectPickCandidate } from '../../app/v2/pick-core.js';

const point = (t, distance, spacing = 0.1) => ({ t, perpSq: distance ** 2, spacing });
const cone = 0.01;

test('chooses the smallest perpendicular distance within the front cluster, then the lowest t', () => {
    const nearest = point(10.1, 0.02);
    assert.equal(selectPickCandidate([point(10, 0.05), point(10.15, 0.02), nearest], cone), nearest);
});

test('a front point occludes a distant point on the ray', () => {
    const front = point(10, 0.05);
    assert.equal(selectPickCandidate([point(20, 0), front], cone), front);
});

test('a rear point wins if the front point is outside the cone', () => {
    const rear = point(20, 0);
    assert.equal(selectPickCandidate([point(10, 0.2, 100), rear], cone), rear);
});

test('a coarse point behind a wall does not change the foreground pick', () => {
    const front = point(50, 0.30, 0.05);
    const wall = point(53, 0.01, 0.05);
    assert.equal(selectPickCandidate([wall, front], cone), front);
    assert.equal(selectPickCandidate([wall, point(120, 0, 3.9), front], cone), front);
});

test('adjacent points on a slope keep an on-ray point in the front cluster', () => {
    const slope = Array.from({ length: 11 }, (_, i) => point(10 + 0.05 * i, 0.01 * Math.abs(i - 7), 0.05));
    assert.equal(selectPickCandidate([...slope].reverse(), cone), slope[7]);
});

test('no forward in-cone candidate returns null', () => {
    assert.equal(selectPickCandidate([], cone), null);
    assert.equal(selectPickCandidate([point(10, 0.2), point(0, 0), point(-10, 0)], cone), null);
});

test('original ENU differences preserve signed elevation and compute horizontal and 3D distances', () => {
    const a = [1000, 2000, 10], b = [1003, 2004, 22];
    assert.deepEqual(betweenOriginal(a, b),
        { dEast: 3, dNorth: 4, dUp: 12, horizontal: 5, distance3d: 13 });
    assert.equal(betweenOriginal(b, a).dUp, -12);
});
