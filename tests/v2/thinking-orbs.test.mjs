import assert from 'node:assert/strict';
import test from 'node:test';
import { frameGlobe } from '../../app/v2/vendor/thinking-orbs/engine/lattice.js';
import { resolvePreset } from '../../app/v2/vendor/thinking-orbs/index.js';

test('searching globe matches the upstream 0.3.1 golden frame', () => {
    const { mode, opts } = resolvePreset('searching', 20);
    assert.equal(mode, 'globe');
    const { dots } = frameGlobe(20, .6, opts);
    assert.equal(dots.length, 54);
    // Independently generated from the upstream TypeScript via tsc 5.9.3.
    const expected = [
        [11.574667970887308, 10.979949261723819, -.9740850908500591, .3, .6130029745295159],
        [7.90139034833715, 11.036232613113029, -.9584005015846262, .3, .608768135427849],
        [9.380666051662141, 6.721945840670544, -.9135016272109208, .3, .5966454393469486],
    ];
    for (const [index, values] of expected.entries()) {
        const { x, y, z, r, white } = dots[index];
        for (const [field, actual] of [x, y, z, r, white].entries()) {
            assert.ok(Math.abs(actual - values[field]) <= 1e-12, `dot ${index} field ${field}`);
        }
    }
});
