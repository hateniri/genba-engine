import assert from 'node:assert/strict';
import test from 'node:test';
import { setup } from './plugin.mjs';

test('座標系が分かる点群の範囲を描く', () => {
    let changed, draw;
    setup({
        readMetadata: () => ({ pointCloud: null }),
        onDataChange: update => { changed = update; },
        registerOverlay: () => ({ update: state => { draw = state; } }),
    });
    assert.match(draw.reason, /座標系/);
    changed({ pointCloud: { hasCrs: true, bounds: { min: [0, 0, 0], max: [10, 10, 1] } } });
    assert.equal(draw.triangles[0].vertices.length, 3);
});
