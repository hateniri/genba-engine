import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createTinIndex, TIN_INDEX_SETTINGS } from '../../app/v2/tin-index.js';

const surface = (points, faces, hidden = []) => ({
    coordinates: Float64Array.from(points.flat()),
    triangles: Uint32Array.from(faces.flat()),
    hiddenTriangles: Uint32Array.from(hidden.flat()),
});

for (const [name, height] of [
    ['horizontal', () => 50],
    ['slope', (e, n) => 50 + 0.2 * e + 0.1 * n],
    ['fold', e => 50 + 0.2 * Math.abs(e - 6)],
]) {
    test(`TIN height on ${name}: vertices, shared edges and interiors`, () => {
        const points = [[0, 0], [6, 0], [12, 0], [0, 8], [6, 8], [12, 8]]
            .map(([e, n]) => [e, n, height(e, n)]);
        const index = createTinIndex(surface(points, [[0, 1, 4], [0, 4, 3], [1, 2, 5], [1, 5, 4]]));
        for (const [e, n] of [[0, 0], [12, 8], [6, 4], [3, 4], [1, 6], [10, 2]]) {
            const hit = index.heightAt(e, n);
            assert.equal(hit.status, 'ok');
            assert.ok(Math.abs(hit.z - height(e, n)) < 1e-12);
        }
        assert.equal(index.heightAt(6, 4).face, 0);
        assert.equal(index.heightAt(-1, 0).status, 'none');
        assert.equal(index.heightAt(-1e-10, 0).status, 'ok');
        assert.ok(index.candidateTests > 0);
    });
}

test('TIN distinguishes hidden, ambiguous, equivalent and degenerate faces', () => {
    const points = [[0, 0, 50], [2, 0, 50], [0, 2, 50],
        [0, 0, 51], [2, 0, 51], [0, 2, 51],
        [2, 2, 50], [2, 1e-10, 50],
        [0, 0, 50.0000005], [2, 0, 50.0000005], [0, 2, 50.0000005]];
    const base = [[0, 1, 2], [0, 1, 7]];
    const hidden = [[1, 6, 2]];
    const index = createTinIndex(surface(points, [...base, [3, 4, 5]], hidden));
    assert.equal(index.heightAt(0.5, 0.5).status, 'ambiguous');
    assert.equal(index.heightAt(1.5, 1.5).status, 'hidden');
    assert.equal(index.stats.degenerateFaces, 1);
    assert.equal(index.stats.validFaces, 2);
    assert.equal(index.stats.hiddenFaces, 1);
    const equivalent = createTinIndex(surface(points, [...base, [8, 9, 10]], hidden));
    assert.deepEqual(equivalent.heightAt(0.5, 0.5), { status: 'ok', z: 50, face: 0 });
    const coarser = createTinIndex(surface(points, [...base, [8, 9, 10]], hidden), { maxReferences: 3 });
    assert.equal(coarser.stats.references, 3);
    assert.ok(coarser.stats.cellSize > equivalent.stats.cellSize);
    assert.equal(coarser.stats.cellSize, Math.SQRT2 * 2);
    assert.ok(Object.isFrozen(TIN_INDEX_SETTINGS));
});

test('TIN excludes faces just below the horizontal double-area threshold', () => {
    const below = 1.999e-9, above = 2.001e-9;
    const index = createTinIndex(surface([
        [0, 0, 50], [1, 0, 50], [1, below, 50],
        [2, 0, 51], [3, 0, 51], [3, above, 51],
    ], [[0, 1, 2], [3, 4, 5]]));
    assert.equal(index.stats.degenerateFaces, 1);
    assert.equal(index.stats.validFaces, 1);
    assert.equal(index.heightAt(0.5, below / 4).status, 'none');
    assert.deepEqual(index.heightAt(2.5, above / 4), { status: 'ok', z: 51, face: 1 });
});
