import assert from 'node:assert/strict';
import test from 'node:test';
import { insideExpandedBounds, photoFrameGate } from '../../app/v2/overlay-utils.js';

const geoOrigin = { lat: 35, lon: 139 };
const trajectory = { geo_origin: geoOrigin };

test('photo frame gate allows trajectories without a geographic origin', () => {
    assert.equal(photoFrameGate({}, null).allowed, true);
});

test('photo frame gate allows local ENU origins within tolerance on both axes', () => {
    const meta = { frame: 'local-enu', geo_origin: { lat: 35 + 5e-8, lon: 139 - 5e-8 } };
    assert.equal(photoFrameGate(trajectory, meta).allowed, true);
});

test('photo frame gate requires explicit local ENU metadata and reports why', () => {
    for (const meta of [null, {}, { geo_origin: geoOrigin }, { frame: 'local-enu' }]) {
        assert.deepEqual(photoFrameGate(trajectory, meta), {
            allowed: false,
            reason: '写真の位置基準（緯度経度）が点群の座標系と一致するか確認できないため一覧のみ',
        });
    }
});

test('photo frame gate rejects a mismatch on either geographic axis', () => {
    for (const axis of ['lat', 'lon']) {
        const meta = { frame: 'local-enu', geo_origin: { ...geoOrigin, [axis]: geoOrigin[axis] + 2e-7 } };
        assert.equal(photoFrameGate(trajectory, meta).allowed, false);
    }
});

test('photo bounds use the larger horizontal margin and ignore elevation', () => {
    const bounds = { min: [0, 0, 0], max: [20, 400, 3] };
    const options = { axes: [0, 1], minMargin: 100 };
    assert.equal(insideExpandedBounds([-100, 600, 500], bounds, options), true);
    assert.equal(insideExpandedBounds([-101, 600, 500], bounds, options), false);
    assert.equal(insideExpandedBounds([-100, 601, 500], bounds, options), false);
    assert.equal(insideExpandedBounds([20, 400, 500], bounds), false);
    assert.equal(insideExpandedBounds([-11, 400, 3], bounds), false);
    assert.equal(insideExpandedBounds([-10, 600, 4.5], bounds), true);
});
