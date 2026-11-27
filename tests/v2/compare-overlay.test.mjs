import assert from 'node:assert/strict';
import test from 'node:test';

import THREE from '../../app/vendor/three.min.js';
import { COMPARE_CELL } from '../../app/v2/compare-core.js';
import { COMPARE_SINGLE_COLORS, compareRenderData, createCompareOverlay } from '../../app/v2/compare-overlay.js';
import { diffColor } from '../../app/v2/design-difference.js';
import { createOverlayRegistry } from '../../app/v2/overlay-registry.js';

const { both, aOnly, bOnly, margin, none } = COMPARE_CELL;
const grid = { originE: 1_000_000.25, originN: -2_000_000.25, cellSize: .25, columns: 6, rows: 1 };
const cells = {
    state: Uint8Array.of(both, aOnly, bOnly, both, margin, none),
    countA: Uint32Array.of(1, 4, 0, 4, 0, 0), countB: Uint32Array.of(4, 0, 4, 4, 0, 0),
    meanZA: Float64Array.of(50, 49, NaN, 50, NaN, NaN),
    meanZB: Float64Array.of(50.25, NaN, 51, 49.75, NaN, NaN),
    deltaZ: Float64Array.of(.25, NaN, NaN, -.25, NaN, NaN),
};
const options = { range: .25, spec: { low: -.05, high: .05 }, judgementAvailable: true, densityThreshold: 32 };
const rgb = array => Array.from(array.slice(0, 3), value => Math.round(value * 255));

test('compare render data uses local coordinates, higher elevations and density-gated exceedance ordering', () => {
    const data = compareRenderData(cells, grid, options);
    assert.deepEqual(data.center, [1_000_001, -2_000_000.125, 50]);
    assert.deepEqual([...data.layers.both.positions.slice(0, 3)], [-.75, .25, .125]);
    assert.deepEqual([...data.layers.both.indices], [4, 5, 6, 4, 6, 7, 0, 1, 2, 0, 2, 3]);
    assert.equal(data.exceedanceCells, 1);
    assert.deepEqual(data.sampleNegative, { index: 3, deltaZ: -.25, z: 50, meanZA: 50, meanZB: 49.75, color: [200, 0, 160] });
    assert.deepEqual(data.samplePositive.color, [240, 120, 30]);
    assert.deepEqual(rgb(data.layers.aOnly.colors), COMPARE_SINGLE_COLORS.aOnly.fill);
    assert.deepEqual(rgb(data.layers.bOnly.colors), COMPARE_SINGLE_COLORS.bOnly.fill);
    assert.deepEqual(rgb(data.layers.outline.colors), COMPARE_SINGLE_COLORS.aOnly.line);
    assert.equal(data.outlineSegments, 8);
});

test('compare places each single-epoch fill and outline vertex at the available elevation', () => {
    const { center, layers } = compareRenderData(cells, grid, options);
    // Three.js stores original Z in the local Y component.
    const elevations = positions => [1, 4, 7, 10].map(index => center[2] + positions[index]);
    assert.deepEqual(elevations(layers.aOnly.positions), [49, 49, 49, 49]);
    assert.deepEqual(elevations(layers.bOnly.positions), [51, 51, 51, 51]);
    assert.deepEqual(elevations(layers.outline.positions.subarray(0, 12)), [49, 49, 49, 49]);
    assert.deepEqual(elevations(layers.outline.positions.subarray(12)), [51, 51, 51, 51]);
});

test('compare recolors without modifying coordinates or indices and disables all exceedance without judgement', () => {
    const data = compareRenderData(cells, grid, { ...options, judgementAvailable: false });
    const { positions, indices } = data.layers.both;
    assert.equal(data.exceedanceCells, 0);
    const oldPositions = positions.slice(), oldIndices = indices.slice();
    data.recolor(.3);
    assert.deepEqual(data.sampleNegative.color, diffColor(-.25, .3, null));
    assert.deepEqual(data.samplePositive.color, diffColor(.25, .3, null));
    assert.equal(positions, data.layers.both.positions);
    assert.equal(indices, data.layers.both.indices);
    assert.deepEqual(positions, oldPositions);
    assert.deepEqual(indices, oldIndices);
});

test('compare single-epoch colors have distinct fill and outline colors', () => {
    const palette = [[30, 80, 220], [240, 120, 30], [205, 205, 205], [200, 0, 160], [255, 0, 0]];
    for (const { fill, line } of Object.values(COMPARE_SINGLE_COLORS)) palette.push(fill, line);
    assert.equal(new Set(palette.map(color => color.join())).size, palette.length);
});

test('compare single-epoch colors stay far from the scale colors (S22a P1)', () => {
    const distance = (a, b) => Math.hypot(...a.map((value, i) => value - b[i]));
    const scale = [[30, 80, 220], [240, 120, 30], [205, 205, 205], [200, 0, 160], [255, 0, 0]];
    const { aOnly, bOnly } = COMPARE_SINGLE_COLORS;
    for (const color of scale) {
        assert.ok(distance(aOnly.line, color) > 40, `aOnly line vs ${color}`);
        assert.ok(distance(aOnly.line, bOnly.line) > 40, 'aOnly line vs bOnly line');
        assert.ok(distance(aOnly.line, bOnly.fill) > 40, 'aOnly line vs bOnly fill');
    }
    const fillOnWhite = aOnly.fill.map(value => 0.72 * value + 0.28 * 255);
    assert.ok(distance(fillOnWhite, [205, 205, 205]) > 40, 'aOnly fill on white vs zero-diff gray');
    assert.ok(distance(aOnly.line, bOnly.lineOnWhite) > 40, 'yellow vs B line on white');
});

test('compare recolors only B outline for white and keeps the same geometry buffers', () => {
    const data = compareRenderData(cells, grid, options);
    const { positions, colors, indices } = data.layers.outline;
    assert.deepEqual(rgb(colors.slice(12)), COMPARE_SINGLE_COLORS.bOnly.line);
    assert.equal(data.setBackground('white'), true);
    assert.deepEqual(rgb(colors), COMPARE_SINGLE_COLORS.aOnly.line);
    assert.deepEqual(rgb(colors.slice(12)), COMPARE_SINGLE_COLORS.bOnly.lineOnWhite);
    assert.equal(data.layers.outline.positions, positions);
    assert.equal(data.layers.outline.indices, indices);
    assert.equal(data.setBackground('black'), true);
    assert.deepEqual(rgb(colors.slice(12)), COMPARE_SINGLE_COLORS.bOnly.line);
});

test('compare diagonals reach beyond the capped outlines across both epochs', () => {
    const length = 65_537;
    const state = new Uint8Array(length).fill(bOnly);
    state[0] = aOnly;
    state[length - 1] = aOnly;
    const means = new Float64Array(length).fill(50);
    const data = compareRenderData({ state, meanZA: means, meanZB: means },
        { ...grid, columns: length }, options);
    assert.equal(data.diagonalSegments, length);
    assert.equal(data.diagonalTruncated, false);
    assert.ok(data.outlineSegments / 4 < data.diagonalSegments);
    assert.ok(data.outlineSegments + data.diagonalSegments <= 262_144);
    assert.equal(data.outlineTruncated, true);
    assert.deepEqual(rgb(data.layers.outline.colors), COMPARE_SINGLE_COLORS.aOnly.line);
    assert.deepEqual(rgb(data.layers.outline.colors.slice(-3)), COMPARE_SINGLE_COLORS.aOnly.line);
    assert.deepEqual([...data.layers.outline.indices.slice(0, 4)], [0, 2, 5, 7]);
    assert.equal(data.layers.aOnly.count, 2);
});

test('compare scene switches reuse geometry and clearing disposes all render objects', t => {
    const previous = globalThis.THREE;
    globalThis.THREE = THREE;
    t.after(() => { globalThis.THREE = previous; });
    const scene = new THREE.Scene();
    const requestRender = () => {};
    const registry = createOverlayRegistry({ scene, requestRender });
    const overlay = createCompareOverlay({ registry, requestRender });
    overlay.update(cells, grid, options, [1_000_001, -2_000_000.125, 45]);
    const [group] = scene.children[0].children;
    const [bothMesh, singleA, singleB, outline] = group.children;
    const { geometry } = bothMesh;
    assert.deepEqual(bothMesh.position.toArray(), [0, 5, -0]);
    assert.equal(bothMesh.material.depthWrite, false);
    assert.equal(bothMesh.material.side, THREE.DoubleSide);
    assert.equal(bothMesh.material.opacity, .4);
    assert.equal(outline.isLineSegments, true);
    overlay.setDisplay({ exceedanceOnly: true, frontMost: true });
    assert.deepEqual(geometry.drawRange, { start: 0, count: 6 });
    assert.equal(overlay.state().drawnBoth, 1);
    assert.equal(singleA.visible || singleB.visible || outline.visible, false);
    assert.ok(group.children.every(object => object.material.depthTest === false && object.renderOrder === 10));
    overlay.setDisplay({ exceedanceOnly: false, showSingleEpoch: false });
    overlay.updateColors(.5);
    assert.equal(bothMesh.geometry, geometry);
    assert.equal(geometry.drawRange.count, 12);
    assert.equal(overlay.state().drawnSingleA, 0);
    assert.equal(overlay.state().totalBytes, 752);
    let disposed = 0;
    for (const object of group.children) {
        for (const resource of [object.geometry, object.material]) resource.addEventListener('dispose', () => disposed++);
    }
    overlay.update(null);
    assert.equal(disposed, 8);
    assert.equal(overlay.state().visible, false);
    assert.equal(overlay.state().totalBytes, 0);
});
