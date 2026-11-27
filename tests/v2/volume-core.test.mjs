import assert from 'node:assert/strict';
import test from 'node:test';
import { DIFF_SETTINGS } from '../../app/v2/design-difference.js';
import { CopcRenderer } from '../../app/v2/renderer.js';
import { createTinIndex } from '../../app/v2/tin-index.js';
import { buildVolumeGrid, buildVolumeResult, createVolumeAccumulator, volumeDesignArea, volumeDesignRatioLine } from '../../app/v2/volume-core.js';
import { scanVolume } from '../../app/v2/volume-panel.js';

const rectangle = (minE, minN, maxE, maxN) => ({ minE, minN, maxE, maxN });
const bounds = rectangle(0, 0, 12, 8);
function surface(height, breaks = [0, 12]) {
    const coordinates = [], triangles = [];
    for (const e of breaks) coordinates.push(e, 0, height(e, 0), e, 8, height(e, 8));
    for (let i = 0; i + 2 < coordinates.length / 3; i += 2) {
        triangles.push(i, i + 2, i + 3, i, i + 3, i + 1);
    }
    return { coordinates, triangles };
}
function points(samples) {
    return {
        origX: samples.map(p => p[0]), origY: samples.map(p => p[1]), origZ: samples.map(p => p[2]),
        classification: samples.map(p => p[3]), pointCount: samples.length,
    };
}
function accumulator(grid, index, groundClass) {
    const acc = createVolumeAccumulator(grid, index, groundClass);
    for (let i = 0; i < grid.cellCount; i++) acc.classifyCell(i);
    return acc;
}
function close(actual, expected, tolerance = 1e-9) {
    assert.ok(Math.abs(actual - expected) <= tolerance, `${actual} vs ${expected}`);
}
function calculate(height, diff, breaks, missing = false) {
    const { grid } = buildVolumeGrid(bounds, 1);
    const acc = accumulator(grid, createTinIndex(surface(height, breaks)));
    const samples = [];
    for (let e = 0.5; e < 12; e++) {
        for (let n = 0.5; n < 8; n++) samples.push([e, n, height(e, n) + diff(e, n)]);
    }
    if (missing) samples.pop();
    acc.add(points(samples));
    return acc.finish();
}

test('volume grid floors negative origins, limits candidates and recommends the smallest quarter metre', () => {
    const { grid } = buildVolumeGrid(rectangle(-1.1, -0.1, 0.1, 0.9), 0.5);
    assert.deepEqual([grid.originE, grid.originN, grid.columns, grid.rows], [-1.5, -0.5, 4, 3]);
    assert.equal(buildVolumeGrid(rectangle(0, 0, 1000, 1000), 1).grid.cellCount, DIFF_SETTINGS.maxDensityCells);
    assert.equal(buildVolumeGrid(rectangle(0, 0, 1001, 1000), 1).recommendedCellSize, 1.25);
    assert.equal(buildVolumeGrid(rectangle(0, 0, 50000, 50000), 1).recommendedCellSize, null);
    assert.equal(buildVolumeGrid(rectangle(0, 0, 1101, 1100), 1.1).recommendedCellSize, 1.25);
    assert.throws(() => buildVolumeGrid(bounds, 20.25), RangeError);
});

test('volume grid origin brackets the minimum after floating-point rounding on both axes', () => {
    const minima = [-40000.2, -3.3, -0.9, -0.3, -Number.EPSILON, 0, 0.3, 0.9, 3.3, 25000.2];
    for (const g of [0.25, 0.3, 0.7, 1, 1.1, 20]) {
        for (const minE of minima) {
            for (const minN of minima) {
                const { grid } = buildVolumeGrid(rectangle(minE, minN, minE + 2 * g, minN + 2 * g), g);
                for (const [origin, min] of [[grid.originE, minE], [grid.originN, minN]]) {
                    assert.ok(origin <= min && min < origin + g, `origin=${origin}, min=${min}, g=${g}`);
                }
            }
        }
    }
});

test('volume point and cell boundaries are half-open and accepted cells contribute their entire area', () => {
    const { grid } = buildVolumeGrid(rectangle(0, 0.25, 2.6, 1), 1);
    const acc = accumulator(grid, createTinIndex(surface(() => 0)));
    acc.add(points([[0, 0.25, 2], [1, 0.5, -4], [2.6, 0.5, 90], [1, 1, 90]]));
    const result = acc.finish();
    assert.deepEqual([result.below, result.above, result.targetArea, result.exclusions.outsideBounds], [4, 2, 3, 2]);
    assert.equal(result.missingArea, 1);
    const edges = [];
    acc.forEachBoundary((...edge) => edges.push(edge));
    assert.equal(edges.length, 8);
    const clippedGrid = buildVolumeGrid(rectangle(0, 0, 2.4, 1), 1).grid;
    const clipped = accumulator(clippedGrid, createTinIndex(surface(() => 0)));
    clipped.add(points([[2.2, 0.5, 3]]));
    const { targetCells, outsideCells, ambiguousCells, marginCells, outsideArea, marginArea } = clipped.finish();
    assert.deepEqual([outsideCells, marginCells, outsideArea, marginArea], [0, 1, 0, 1]);
    assert.equal(targetCells + outsideCells + ambiguousCells + marginCells, clippedGrid.cellCount);
    assert.equal(clipped.finish().exclusions.outsideCell, 1);
    const edge = accumulator(grid, createTinIndex(surface(() => 0)));
    edge.add(points([[0.5, 0.5, 1], [1.5, 0.5, 1], [2.5, 0.5, 1]]));
    assert.equal(edge.finish().above, 3);
});

test('volume matches the center rule for a sloped plane over an unaligned rectangle', () => {
    const { grid } = buildVolumeGrid(rectangle(0.3, 0.3, 2.6, 1.4), 1);
    const height = e => 10 + e;
    const acc = accumulator(grid, createTinIndex(surface(height)));
    acc.add(points([0.5, 1.5, 2.5].map(e => [e, 0.5, 14])));
    // Integrate 14 - (10 + E) analytically across the actual rectangle.
    const primitive = e => 4 * e - e ** 2 / 2;
    const continuous = (primitive(2.6) - primitive(0.3)) * (1.4 - 0.3);
    // Three centers lie in the rectangle, each contributing a whole 1 m².
    const centerRule = 3.5 + 2.5 + 1.5;
    close(continuous, 6.4515);
    close(acc.finish().above, centerRule);
    close(acc.finish().above - continuous, 1.0485);
});

test('horizontal and sloped prisms, signed fold, valley, peak and a missing cell', () => {
    for (const height of [() => 50, (e, n) => 50 + 0.2 * e + 0.1 * n]) {
        const result = calculate(height, () => 0.25);
        close(result.above, 24);
        assert.equal(result.below, 0);
    }
    const fold = calculate(e => 50 + 0.2 * Math.abs(e - 6), e => 0.1 * (e - 6), [0, 6, 12]);
    close(fold.below, 14.4);
    close(fold.above, 14.4);
    close(fold.total, 28.8);
    for (const sign of [-1, 1]) {
        const aligned = calculate(e => 50 + sign * 0.2 * Math.abs(e - 6),
            e => sign * (e < 6 ? 0.2 * e : 1.2 - 0.1 * (e - 6)), [0, 6, 12]);
        // Left triangular prism: 6 × 1.2 / 2 × 8. Right trapezoid: 6 × (1.2 + 0.6) / 2 × 8.
        close(sign > 0 ? aligned.above : aligned.below, 28.8 + 43.2);
        assert.equal(sign > 0 ? aligned.below : aligned.above, 0);
    }
    const missing = calculate(() => 50, () => 0.25, undefined, true);
    assert.equal(missing.missingArea, 1);
    close(missing.missingPct, 100 / 96);
    close(missing.above, 23.75);
});

test('volume classifications distinguish hidden/ambiguous centers, point tests, class and missing cells', () => {
    const { grid } = buildVolumeGrid(rectangle(0, 0, 5, 1), 1);
    const index = { heightAt(e) {
        if (e === 1.5) return { status: 'hidden' };
        if (e === 2.5) return { status: 'ambiguous' };
        if (e === 3.25) return { status: 'none' };
        return { status: 'ok', z: 50 };
    } };
    const acc = accumulator(grid, index, 2);
    acc.add(points([[0.5, 0.5, 50, 2], [0.5, 0.5, 51, 2], [0.5, 0.5, 99, 1], [1.5, 0.5, 50, 2],
        [2.5, 0.5, 50, 2], [3.25, 0.5, 50, 2], [NaN, 0.5, 50, 2]]));
    acc.add({ origX: [0.5], origY: [0.5], origZ: [100] });
    const result = acc.finish();
    assert.deepEqual(Object.values(result.exclusions), [1, 0, 2, 1, 1, 1, 0, 0]);
    assert.deepEqual([result.scannedPoints, result.usedPoints, result.excludedPoints], [8, 2, 6]);
    assert.deepEqual([result.targetArea, result.validArea, result.missingArea, result.outsideArea, result.ambiguousArea],
        [3, 1, 2, 1, 1]);
    assert.equal(result.above, 0.5);
    assert.equal(accumulator(grid, index, 2).finish().below, null);

    const computedAt = '2026-11-20T00:00:00.000Z';
    const check = { diagnosis: { acknowledgments: ['fixture warning'] }, warnings: true };
    const input = { grid, groundClass: 2, pointCloud: { name: 'test.copc.laz' },
        design: { name: 'test.landxml', surfaceName: 'Surface', surfaceIndex: 1 },
        crs: 'EPSG:6677', crsSource: '設計', checkSummary: '警告あり・了承済み', check, statistics: result, computedAt };
    const entry = buildVolumeResult(input);
    const { inputs: { pointCloud, design }, coordinates, parameters: p, result: r } = entry;
    assert.deepEqual([entry.version, entry.kind], [1, 'volume']);
    assert.equal(coordinates.crsSource, '設計');
    assert.deepEqual(coordinates.check, check);
    // Design §5 column order. Each row maps a CSV header to a scalar and its expected value.
    const columns = [
        ['status', entry.status, '予備確認（参考値）'],
        ['method', p.method, 'メッシュ法（点高法）'],
        ['algorithm_version', p.algorithmVersion, 1],
        ['point_cloud', pointCloud.name, 'test.copc.laz'],
        ['point_cloud_revision', pointCloud.revision, '版不明'],
        ['design_file', design.name, 'test.landxml'],
        ['design_sha256', design.sha256, null],
        ['surface_name', design.surfaceName, 'Surface'],
        ['surface_index', design.surfaceIndex, 1],
        ['crs', coordinates.crs, 'EPSG:6677'],
        ['axes', coordinates.axes, 'P は Northing Easting Elevation、内部は E/N/U'],
        ['coordinate_check', coordinates.checkSummary, '警告あり・了承済み'],
        ['origin_e_m', p.originE, 0],
        ['origin_n_m', p.originN, 0],
        ['cell_size_m', p.cellSize, 1],
        ['min_e_m', p.bounds.minE, 0],
        ['min_n_m', p.bounds.minN, 0],
        ['max_e_m', p.bounds.maxE, 5],
        ['max_n_m', p.bounds.maxN, 1],
        ['aggregation', p.aggregation, '算術平均'],
        ['point_filter', p.pointFilter, '地表クラス 2'],
        ['missing_policy', p.missingPolicy, '補間なし・除外'],
        ['scanned_points', r.scannedPoints, 8],
        ['used_points', r.usedPoints, 2],
        ['excluded_points', r.excludedPoints, 6],
        ['target_cells', r.targetCells, 3],
        ['valid_cells', r.validCells, 1],
        ['missing_cells', r.missingCells, 2],
        ['outside_cells', r.outsideCells, 1],
        ['ambiguous_cells', r.ambiguousCells, 1],
        ['target_area_m2', r.targetArea, 3],
        ['valid_area_m2', r.validArea, 1],
        ['missing_area_m2', r.missingArea, 2],
        ['outside_area_m2', r.outsideArea, 1],
        ['ambiguous_area_m2', r.ambiguousArea, 1],
        ['missing_pct', r.missingPct, 200 / 3],
        ['below_m3', r.below, 0],
        ['above_m3', r.above, 0.5],
        ['total_m3', r.total, 0.5],
        ['net_m3', r.net, 0.5],
        ['computed_at_utc', entry.computedAt, computedAt],
    ];
    assert.equal(columns.length, 41);
    for (const [column, value, expected] of columns) {
        assert.ok(value === null || typeof value === 'string' || Number.isFinite(value), column);
        assert.equal(value, expected, column);
    }

    for (const sha256 of ['', undefined, 'ab'.repeat(32)]) {
        const knownCloud = { ...input.pointCloud, etag: 'rev-1' };
        const { inputs } = buildVolumeResult({ ...input, design: { ...input.design, sha256 }, pointCloud: knownCloud });
        assert.equal(inputs.design.sha256, sha256 || null);
        assert.equal(inputs.pointCloud.revision, 'rev-1');
        if (sha256) assert.ok(!Object.hasOwn(inputs.design, 'revision'));
        else assert.equal(inputs.design.revision, '版不明');
    }
});

test('volume preflight prevents decode and cancellation and fetch failure reject the scan', async () => {
    const controller = new AbortController();
    const { grid } = buildVolumeGrid(bounds, 1);
    let fetches = 0;
    const root = { pointCount: 10_000_001, pointDataLength: 1 };
    const loader = {
        copc: { info: { cube: [0, 0, 0, 16, 16, 16] } },
        nodes: { '0-0-0-0': root }, pages: {},
        async fetchNodeData() { fetches++; throw new Error('fixture failure'); },
    };
    const task = { loader, grid, surface: surface(() => 50), signal: controller.signal, report() {} };
    assert.equal((await scanVolume(task)).scope.candidatePoints, root.pointCount);
    root.pointCount = 1;
    root.pointDataLength = 100 * 1024 ** 2 + 1;
    assert.equal((await scanVolume(task)).scope.compressedBytes, root.pointDataLength);
    assert.equal(fetches, 0);
    root.pointDataLength = 1;
    await assert.rejects(scanVolume(task), /fixture failure/);
    await assert.rejects(scanVolume({ ...task, report(phase) {
        if (phase === 'running') controller.abort();
    } }), { name: 'AbortError' });
    assert.equal(fetches, 1);
});

test('renderer pin owners release independent overlapping sets', () => {
    const view = Object.assign(Object.create(CopcRenderer.prototype), { pinned: new Set(), pinOwners: new Map(), evict() {} });
    view.pinNodes('a', ['shared', 'a']);
    view.pinNodes('b', ['shared', 'b']);
    assert.deepEqual(view.pinned, new Set(['shared', 'a', 'b']));
    for (const owner of [undefined, null, '', 1]) assert.throws(() => view.unpinNodes(owner), TypeError);
    view.unpinNodes('a');
    assert.deepEqual(view.pinned, new Set(['shared', 'b']));
    view.unpinNodes('b');
    assert.equal(view.pinned.size, 0);
});

test('design coverage uses the projected TIN area, including both triangle windings', () => {
    const surface = {
        coordinates: new Float64Array([0, 0, 0, 2, 0, 3, 0, 2, 9, 2, 2, 5]),
        triangles: new Uint32Array([0, 1, 2, 1, 2, 3]),
    };
    const args = { pointCloud: {}, design: {}, grid: { bounds: {} }, statistics: { targetArea: 1 } };
    assert.equal(volumeDesignArea(surface), 4);
    assert.deepEqual(buildVolumeResult({ ...args, surface }).result,
        { targetArea: 1, designArea: 4, coveragePct: 25 });
    assert.deepEqual(buildVolumeResult({ ...args, surface: { ...surface, triangles: [] } }).result,
        { targetArea: 1, designArea: 0, coveragePct: null });
});

test('design ratio preserves coarse-cell excess and is independent of missingness', () => {
    const make = (coordinates, triangles, bounds, samples) => {
        const surface = { coordinates, triangles };
        const { grid } = buildVolumeGrid(bounds, 1);
        const acc = accumulator(grid, createTinIndex(surface));
        acc.add(points(samples));
        return buildVolumeResult({ surface, pointCloud: {}, design: {}, grid, statistics: acc.finish() }).result;
    };
    const thin = make([0, .4, 0, 10, .4, 0, 0, .6, 0, 10, .6, 0], [0, 1, 2, 1, 3, 2],
        rectangle(0, .4, 10, .6), [[.5, .5, 0]]);
    close(thin.coveragePct, 500);
    assert.equal(thin.targetArea, 10);
    assert.match(volumeDesignRatioLine(thin), /100%超（セルが粗いため参考値）/);
    const sparse = make([0, 0, 0, 10, 0, 0, 0, 10, 0, 10, 10, 0], [0, 1, 2, 1, 3, 2],
        rectangle(0, 0, 10, 10), [[.5, .5, 0], [9.5, 9.5, 0]]);
    assert.deepEqual([sparse.coveragePct, sparse.validArea, sparse.missingPct], [100, 2, 98]);
});
