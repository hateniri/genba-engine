import assert from 'node:assert/strict';
import test from 'node:test';
import { createProfileSampler, profileBetween, rectSegmentDistance2D, sampleProfile } from '../../app/v2/profile-core.js';

const point = (x, z) => [x, 0, z];

test('straight section uses horizontal distance and original elevation', () => {
    const data = Array.from({ length: 11 }, (_, x) => [x, 0.1 * x, 0]);
    data.push([5, 0, 3], [12, 0, 0], [10.25, 0, 0]);
    const { points, length, sampledCount, thinned } =
        sampleProfile(Float32Array.from(data.flat()), data.length, [point(0, 0), point(10, 0)], 0.5);
    assert.equal(length, 10);
    assert.equal(sampledCount, 11);
    assert.equal(thinned, false);
    assert.equal(points.length, 11);
    points.forEach(({ s, h, index }, x) => {
        assert.equal(index, x);
        assert.ok(Math.abs(s - x) <= 1e-6);
        assert.ok(Math.abs(h - 0.1 * x) <= 1e-6);
    });
});

test('scene-coordinate rounding preserves points on the band boundary', () => {
    const centerNorth = 36.92500000000001;
    const lineZ = centerNorth - 1.69;
    const boundaryZ = centerNorth - 21.69;
    const positions = new Float64Array([2, 0, boundaryZ, 2, 0, centerNorth - 21.691]);
    const line = [point(0, lineZ), point(5, lineZ)];
    for (const strict of [true, false]) {
        const sampler = createProfileSampler(line, 20, strict);
        sampler.add(positions, 2);
        assert.deepEqual(sampler.finish().points, [{ s: 2, h: 0, index: 0 }]);
    }
});

test('strict sampling clamps projections within the endpoint tolerance', () => {
    const positions = new Float64Array([-5e-10, 0, 0, 5 + 5e-10, 0, 0, -2e-9, 0, 0, 5 + 2e-9, 0, 0]);
    const result = sampleProfile(positions, 4, [point(0, 0), point(5, 0)], 1);
    assert.deepEqual(result.points, [{ s: 0, h: 0, index: 0 }, { s: 5, h: 0, index: 1 }]);
});

test('profile sampling thins repeatedly while counting every extracted point', () => {
    const maxPoints = 2_000_000;
    const batch = 100_000;
    const positions = new Float64Array(batch * 3);
    const sampler = createProfileSampler([point(0, 0), point(10, 0)], 0.5);
    const total = 4_100_000;
    for (let i = 0; i < total; i += batch) sampler.add(positions, batch);
    const { points, sampledCount, thinned } = sampler.finish();
    assert.ok(points.length <= maxPoints);
    assert.equal(thinned, true);
    assert.equal(sampledCount, total);
    assert.equal(points[1].index, 4);
    assert.equal(points.at(-1).index, total - 4);
});

test('polyline clamps projection at an outside corner and picks the nearest segment', () => {
    const positions = new Float32Array([10.25, 4, -0.25, 9.875, 5, 0.25]);
    const result = sampleProfile(positions, 2, [point(0, 0), point(10, 0), point(10, 10)], 0.5);
    assert.equal(result.length, 20);
    assert.deepEqual(result.points, [{ s: 10, h: 4, index: 0 }, { s: 10.25, h: 5, index: 1 }]);
});

test('profile measurement reports signed height and absolute along-line distance', () => {
    const p = { s: 2, h: 3 }, q = { s: 5, h: 7 };
    assert.deepEqual(profileBetween(p, q), { dAlong: 3, dHeight: 4, slope: 5 });
    assert.deepEqual(profileBetween(q, p), { dAlong: 3, dHeight: -4, slope: 5 });
});

test('rectangle-to-segment distance handles intersections, parallel edges and endpoints', () => {
    const rect = { minX: 0, maxX: 2, minZ: 0, maxZ: 2 };
    assert.equal(rectSegmentDistance2D(rect, point(-1, 1), point(3, 1)), 0);
    assert.equal(rectSegmentDistance2D(rect, point(-1, 3), point(3, 3)), 1);
    assert.equal(rectSegmentDistance2D(rect, point(3, 3), point(4, 4)), Math.SQRT2);
    assert.equal(rectSegmentDistance2D(rect, point(3, 1), point(3, 1)), 1);
    assert.equal(rectSegmentDistance2D(rect, point(-2, 3), point(3, -2)), 0);
    assert.ok(Math.abs(rectSegmentDistance2D(rect, point(-1, 6), point(6, -1)) - Math.SQRT1_2) < 1e-10);
});
