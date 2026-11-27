import assert from 'node:assert/strict';
import test from 'node:test';
import { buildCompareCells, buildCompareResult, COMPARE_CELL, createCompareAccumulator, scanComparison } from '../../app/v2/compare-core.js';
import { scopeEstimateText } from '../../app/v2/scan-estimate.js';
import { buildVolumeGrid, VOLUME_SETTINGS } from '../../app/v2/volume-core.js';

const { grid } = buildVolumeGrid({ minE: 0, minN: 0, maxE: 12, maxN: 8 }, 1);
const options = { densityThreshold: 1, spec: { low: -.05, high: .05, source: '合成試験' } };
const close = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} vs ${expected}`);
const batch = (rows, classification) => ({
    origX: rows.map(p => p[0]), origY: rows.map(p => p[1]), origZ: rows.map(p => p[2]), classification,
});
const flat = () => 50;
const uniform = () => 50.25;
const all = () => true;
const block = (e, n) => !(e >= 4 && e < 6 && n >= 3 && n < 5);
const hole = (e, n) => !(e >= 8 && e < 10 && n >= 5 && n < 7);
function centers(height = flat, keep = all) {
    const points = [];
    for (let n = .5; n < 8; n++) {
        for (let e = .5; e < 12; e++) {
            if (keep(e, n)) points.push([e, n, height(e)]);
        }
    }
    return batch(points);
}

for (const [name, a, b, counts, volumes] of [
    ['uniform', centers(), centers(uniform), [96, 0, 0, 0], [24, 0, 24, 24]],
    ['both signs', centers(), centers(e => e < 6 ? 50.25 : 49.85), [96, 0, 0, 0], [12, 7.2, 19.2, 4.8]],
    ['removed', centers(), centers(uniform, block), [92, 4, 0, 0], [23, 0, 23, 23]],
    ['added', centers(flat, block), centers(), [92, 0, 4, 0], [0, 0, 0, 0]],
    ['missing', centers(flat, hole), centers(flat, hole), [92, 0, 0, 4], [0, 0, 0, 0]],
    ['unchanged', centers(), centers(), [96, 0, 0, 0], [0, 0, 0, 0]],
    ['horizontal shift', centers(e => 50 + .2 * e), centers(e => 50 + .2 * (e - .5)), [96, 0, 0, 0], [0, 9.6, 9.6, -9.6]],
]) {
    test(`compare: ${name}`, () => {
        const accumulator = createCompareAccumulator(grid);
        accumulator.add('a', a);
        accumulator.add('b', b);
        const snapshot = accumulator.cellSnapshot();
        const result = accumulator.finish(options);
        const { bothCells, aOnlyCells, bOnlyCells, noneCells, bothArea, aOnlyArea, bOnlyArea, noneArea } = result;
        assert.deepEqual([bothCells, aOnlyCells, bOnlyCells, noneCells], counts);
        assert.deepEqual([bothArea, aOnlyArea, bOnlyArea, noneArea], counts);
        assert.equal(result.targetCells, 96);
        close(result.missingPct, 100 * (96 - bothCells) / 96);
        [result.increase, result.decrease, result.total, result.net].forEach((v, i) => close(v, volumes[i]));
        const values = Array.from(snapshot.deltaZ).filter(Number.isFinite);
        const mean = values.reduce((sum, d) => sum + d, 0) / values.length;
        const std = Math.sqrt(values.reduce((sum, d) => sum + (d - mean) ** 2, 0) / values.length);
        assert.equal(result.delta.count, values.length);
        close(result.delta.mean, mean);
        close(result.delta.std, std);
        close(result.delta.min, Math.min(...values));
        close(result.delta.max, Math.max(...values));
        if (name === 'horizontal shift') values.forEach(d => close(d, -.1));
        if (name === 'uniform' || name === 'both signs') {
            const { belowCells, aboveCells, ratePct } = result.spec;
            assert.deepEqual([belowCells, aboveCells, ratePct], name === 'uniform' ? [0, 96, 0] : [48, 48, 0]);
        }
        if (name === 'both signs') {
            const wide = accumulator.finish({ ...options, spec: { ...options.spec, low: -.30, high: .30 } });
            assert.equal(wide.spec.ratePct, 100);
        }
        if (name === 'unchanged') assert.equal(result.spec.ratePct, 100);
        assert.deepEqual(accumulator.finish(options), result);
        assert.deepEqual(accumulator.cellSnapshot(), snapshot);
    });
}

test('compare: density gates the judgement and excludes only sparse both cells', () => {
    const accumulator = createCompareAccumulator(grid);
    const spec = options.spec;
    assert.deepEqual(accumulator.finish(options).delta, null);
    for (const key of ['increase', 'decrease', 'total', 'net']) assert.equal(accumulator.finish(options)[key], null);
    const noBoth = accumulator.finish(options);
    assert.equal(noBoth.bothCells, 0);
    assert.equal(noBoth.spec.available, false);
    assert.equal(noBoth.spec.reason, '両時期セルがありません。');
    assert.equal(noBoth.density.evaluated, true);
    assert.equal(noBoth.density.reason, noBoth.spec.reason);
    for (const [params, evaluated, reason] of [
        [{}, false, '密度閾値が未入力です。'],
        [{ densityThreshold: 1 }, true, '両時期セルがありません。'],
    ]) {
        const result = accumulator.finish(params);
        assert.equal(result.spec, null);
        assert.equal(result.density.evaluated, evaluated);
        assert.equal(result.density.reason, reason);
    }
    accumulator.add('a', batch([[.5, .5, 50], [.5, .5, 50], [1.5, .5, 50], [1.5, .5, 50]]));
    accumulator.add('b', batch([[.5, .5, 50.05 + 5e-10], [.5, .5, 50.05 + 5e-10], [1.5, .5, 51]]));
    const unset = accumulator.finish({ spec });
    const tooHigh = accumulator.finish({ spec, densityThreshold: 3 });
    for (const result of [unset, tooHigh]) {
        assert.equal(result.spec.available, false);
        assert.equal(result.spec.reason, result.density.reason);
        assert.equal(result.spec.ratePct, null);
        assert.equal(result.spec.denominatorCells, null);
        assert.equal(result.deltaOk, null);
    }
    assert.equal(unset.density.evaluated, false);
    assert.equal(unset.density.reason, '密度閾値が未入力です。');
    assert.equal(tooHigh.density.evaluated, true);
    assert.equal(tooHigh.density.reason, '密度十分セルがありません。');
    assert.equal(unset.density.densityOkCells, null);
    const result = accumulator.finish({ spec, densityThreshold: 2 });
    assert.deepEqual(result.density, {
        evaluated: true, reason: null, threshold: 2, meanDensityA: 2, meanDensityB: 1.5, belowDensityCellsA: 0,
        belowDensityCellsB: 1, densityOkCells: 1, judgementExcludedCells: 1,
    });
    assert.equal(result.spec.denominatorCells, 1);
    assert.equal(result.spec.ratePct, 100);
    assert.equal(result.deltaOk.count, 1);
    const coarse = createCompareAccumulator(buildVolumeGrid(grid.bounds, 2).grid);
    for (const epoch of ['a', 'b']) coarse.add(epoch, batch([[.5, .5, 50], [1.5, .5, 50]]));
    assert.equal(coarse.finish({ densityThreshold: 1 }).density.densityOkCells, 0);
    assert.equal(coarse.finish({ densityThreshold: .5 }).density.densityOkCells, 1);
});

test('compare: ordered exclusions and half-open bounds are tracked separately by epoch', () => {
    const { grid } = buildVolumeGrid({ minE: .7, minN: 0, maxE: 2, maxN: 1 }, 1);
    const accumulator = createCompareAccumulator(grid, 2);
    accumulator.add('a', batch([[2, 1, NaN], [2, .5, 50], [.8, .5, 50], [.8, .5, 50], [1.5, .5, 50]],
        [1, 1, 1, 2, 2]));
    accumulator.add('b', batch([[1.5, .5, 50], [1.5, 1, 50]]), 0, 1);
    assert.deepEqual(accumulator.scannedPoints, { a: 5, b: 1 });
    const result = accumulator.finish();
    assert.deepEqual(result.epochs, {
        a: { scannedPoints: 5, usedPoints: 1, excludedPoints: 4,
            exclusions: { nonFinite: 1, outsideBounds: 1, classification: 1, margin: 1 } },
        b: { scannedPoints: 1, usedPoints: 0, excludedPoints: 1,
            exclusions: { nonFinite: 0, outsideBounds: 0, classification: 1, margin: 0 } },
    });
    assert.deepEqual([...accumulator.cellSnapshot().state], [COMPARE_CELL.margin, COMPARE_CELL.aOnly]);
    const tiny = buildVolumeGrid({ minE: 0, minN: 0, maxE: .2, maxN: .2 }, 1).grid;
    assert.equal(createCompareAccumulator(tiny).finish().missingPct, null);
});

test('compare: result retains reproducibility metadata and cells are detached snapshots', () => {
    const accumulator = createCompareAccumulator(grid);
    accumulator.add('a', centers());
    accumulator.add('b', centers(uniform, block));
    const statistics = accumulator.finish(options);
    const pointCloudA = { name: 'https://example.invalid/epoch%20A.laz', etag: 'v1', datasetKey: 'A', lastModified: 0 };
    const pointCloudB = { name: 'B.laz' };
    const scopeA = { candidateNodes: 1, candidatePoints: 96, compressedBytes: 100 };
    const scopeB = { candidateNodes: 2, candidatePoints: 92, compressedBytes: 110 };
    const confirmation = { confirmedAt: '2026-11-20T00:00:00Z' };
    const checkSummary = { overlap: 1 };
    const result = buildCompareResult({ grid, pointCloudA, pointCloudB, scopeA, scopeB, statistics,
        ...options, filterClass: 2, confirmation, checkSummary, computedAt: confirmation.confirmedAt });
    const detail = buildCompareCells({ result, grid, accumulator });
    assert.deepEqual([result.version, result.kind, result.status], [1, 'epoch-difference', '予備確認（参考値）']);
    assert.deepEqual([detail.version, detail.kind, detail.status], [1, 'epoch-difference-cells', result.status]);
    assert.deepEqual(result.inputs.pointCloudA, { ...pointCloudA, name: 'epoch A.laz', revision: 'v1',
        lastModified: '1970-01-01T00:00:00.000Z' });
    assert.deepEqual(result.inputs.pointCloudB, { ...pointCloudB, revision: '版不明', datasetKey: null, lastModified: null });
    assert.deepEqual(result.scope, { lod: '全詳細', enumeration: '対象範囲と交差する全深さ', a: scopeA, b: scopeB });
    assert.equal(result.confirmation, confirmation);
    assert.deepEqual(result.parameters, {
        method: 'メッシュ法（点高法）・2時期比較', algorithmVersion: 1, direction: '鉛直', sign: '時期B−時期A',
        originE: 0, originN: 0, cellSize: 1, bounds: grid.bounds, aggregation: '算術平均',
        filterClass: 2, pointFilter: 'クラス 2', missingPolicy: '補間なし・片時期と両時期欠測は面積のみ',
        ...options, spec: { ...options.spec, unit: 'm' }, maxCells: 1_000_000, maxCandidatePoints: VOLUME_SETTINGS.maxCandidatePoints,
        maxCompressedBytes: VOLUME_SETTINGS.maxCompressedBytes,
    });
    assert.deepEqual(JSON.parse(JSON.stringify(result)), result);
    assert.deepEqual(detail.parent, { computedAt: result.computedAt,
        pointCloudA: { name: 'epoch A.laz', revision: 'v1', datasetKey: 'A' },
        pointCloudB: { name: 'B.laz', revision: '版不明', datasetKey: null } });
    assert.equal(detail.computedAt, result.computedAt);
    assert.deepEqual(detail.inputs, result.inputs);
    assert.deepEqual(detail.parameters, result.parameters);
    assert.deepEqual(detail.coordinates, { crsA: null, crsB: null, checkSummary });
    assert.deepEqual(detail.grid, { originE: 0, originN: 0, cellSize: 1, columns: 12, rows: 8, bounds: grid.bounds });
    assert.notEqual(detail.parameters.bounds, result.parameters.bounds);
    const { state, countA, countB, meanZA, meanZB, deltaZ } = detail.cells;
    for (const [array, Type] of [[state, Uint8Array], [countA, Uint32Array], [countB, Uint32Array],
        [meanZA, Float64Array], [meanZB, Float64Array], [deltaZ, Float64Array]]) {
        assert.ok(array instanceof Type);
        assert.equal(array.length, 96);
    }
    assert.equal(state[0], COMPARE_CELL.both);
    assert.equal(state[40], COMPARE_CELL.aOnly);
    assert.ok(Number.isNaN(meanZB[40]));
    assert.ok(Number.isNaN(deltaZ[40]));
    countA.fill(0);
    assert.equal(accumulator.cellSnapshot().countA[0], 1);
});

test('compare: both budgets are evaluated before either loader fetches points', async () => {
    const key = '0-0-0-0';
    const makeLoader = (pointCount, pointDataLength) => ({
        copc: { info: { cube: [0, 0, 0, 12, 12, 12] } },
        pages: {}, nodes: { [key]: { pointCount, pointDataLength } },
        fetchNodeData() { assert.fail('Unexpected point fetch'); },
    });
    const normal = makeLoader(1, 1);
    const tooMany = makeLoader(VOLUME_SETTINGS.maxCandidatePoints + 1, 1);
    const tooLarge = makeLoader(1, VOLUME_SETTINGS.maxCompressedBytes + 1);
    for (const [loaderA, loaderB, epoch] of [[tooMany, normal, 'a'], [normal, tooLarge, 'b'], [tooMany, tooLarge, 'both']]) {
        const result = await scanComparison({ loaderA, loaderB, grid });
        assert.equal(result.overBudgetEpoch, epoch);
        assert.equal(result.scopeA.candidateNodes, 1);
        assert.equal(result.scopeB.candidateNodes, 1);
        assert.equal(result.accumulator, undefined);
    }
});

test('compare: missing classifications exclude every point when a class is selected', () => {
    const accumulator = createCompareAccumulator(grid, 2);
    for (const epoch of ['a', 'b']) accumulator.add(epoch, centers());
    const result = accumulator.finish(options);
    assert.equal(result.bothCells, 0);
    for (const epoch of Object.values(result.epochs)) {
        assert.deepEqual(epoch, {
            scannedPoints: 96, usedPoints: 0, excludedPoints: 96,
            exclusions: { nonFinite: 0, outsideBounds: 0, classification: 96, margin: 0 },
        });
    }
});

test('compare: finish rejects invalid density and spec limits', () => {
    const accumulator = createCompareAccumulator(grid);
    for (const densityThreshold of [0, -1, NaN, Infinity, -Infinity, '1']) {
        assert.throws(() => accumulator.finish({ densityThreshold }), RangeError);
    }
    for (const [low, high] of [[NaN, 1], [0, NaN], [-Infinity, 1], [0, Infinity], [1, 0], ['0', 1]]) {
        assert.throws(() => accumulator.finish({ spec: { low, high } }), RangeError);
    }
    assert.doesNotThrow(() => accumulator.finish({ spec: { low: 0, high: 0 } }));
});

test('compare: notes disclose unknown revisions only when both are unknown', () => {
    const unknown = { name: 'unknown.laz' };
    const known = { name: 'known.laz', etag: 'v1' };
    const statistics = createCompareAccumulator(grid).finish();
    for (const [pointCloudA, pointCloudB] of [[unknown, unknown], [known, unknown], [unknown, known], [known, known]]) {
        const result = buildCompareResult({ grid, pointCloudA, pointCloudB, statistics });
        assert.deepEqual(result.notes, pointCloudA === unknown && pointCloudB === unknown
            ? ['両時期とも版が特定できないため、入力の取り違えは結果からは検出できません。'] : []);
    }
});

test('compare: cell details reject mismatched grid conditions and snapshot lengths', () => {
    const accumulator = createCompareAccumulator(grid);
    const result = buildCompareResult({ grid, pointCloudA: { name: 'a' }, pointCloudB: { name: 'b' },
        statistics: accumulator.finish() });
    for (const field of ['originE', 'originN', 'cellSize']) {
        assert.throws(() => buildCompareCells({ result, grid: { ...grid, [field]: grid[field] + 1 }, accumulator }),
            RangeError);
    }
    for (const field of ['minE', 'minN', 'maxE', 'maxN']) {
        const bounds = { ...grid.bounds, [field]: grid.bounds[field] + 1 };
        assert.throws(() => buildCompareCells({ result, grid: { ...grid, bounds }, accumulator }), RangeError);
    }
    for (const field of Object.keys(accumulator.cellSnapshot())) {
        const cells = accumulator.cellSnapshot();
        cells[field] = cells[field].subarray(1);
        assert.throws(() => buildCompareCells({ result, grid, accumulator: { cellSnapshot: () => cells } }), RangeError);
    }
});

function scanLoader(height, { onPage, onFetch } = {}) {
    const root = '0-0-0-0';
    return {
        copc: { info: { cube: [0, 0, 0, 12, 12, 12] } },
        pages: { [root]: { pageOffset: 100, pageLength: 32 } },
        nodes: {},
        async loadPage(key, { signal }) {
            assert.equal(key, root);
            delete this.pages[key];
            this.nodes[key] = { pointCount: 1, pointDataLength: 100 };
            onPage?.(signal);
        },
        async fetchNodeData(key, { signal }) {
            assert.equal(key, root);
            if (onFetch) return onFetch(signal);
            return { ...batch([[.5, .5, height]]), pointCount: 1 };
        },
    };
}

test('compare: scan reports both enumerations before scanning A and B and aggregating', async () => {
    const stages = [];
    const { scopeA, scopeB, accumulator } = await scanComparison({
        grid, loaderA: scanLoader(50), loaderB: scanLoader(50.25),
        report(stage, { epoch }) {
            const phase = epoch ? `${stage} ${epoch}` : stage;
            if (stages.at(-1) !== phase) stages.push(phase);
        },
    });
    assert.deepEqual(stages, ['enumerating a', 'enumerating b', 'scanning a', 'scanning b', 'aggregating']);
    assert.deepEqual(scopeA, { candidateNodes: 1, candidatePoints: 1, compressedBytes: 100 });
    assert.deepEqual(scopeB, scopeA);
    assert.equal(accumulator.finish().net, .25);
    const noDecode = () => assert.fail('estimate attempted to decode points');
    const estimate = await scanComparison({ grid, loaderA: scanLoader(50, { onFetch: noDecode }),
        loaderB: scanLoader(50.25, { onFetch: noDecode }), estimateOnly: true });
    assert.deepEqual(estimate, { scopeA, scopeB });
    assert.match(scopeEstimateText([{ label: '時期A ', scope: estimate.scopeA }, { label: '時期B ', scope: estimate.scopeB }]),
        /時期A 1 点・100 バイト ／ 時期B 1 点・100 バイト/);
});

for (const phase of ['enumerating A', 'scanning B']) {
    test(`compare: abort during ${phase} rejects the scan`, async () => {
        const controller = new AbortController();
        const abort = signal => {
            assert.equal(signal, controller.signal);
            controller.abort();
        };
        const loaderA = scanLoader(50, phase === 'enumerating A' ? { onPage: abort } : {});
        const loaderB = scanLoader(50, phase === 'scanning B' ? { onFetch: abort } : {});
        await assert.rejects(scanComparison({
            grid, loaderA, loaderB, signal: controller.signal,
            report(stage) { assert.notEqual(stage, 'aggregating'); },
        }), { name: 'AbortError' });
    });
}

test('compare: missing node data during the B scan rejects the scan', async () => {
    await assert.rejects(scanComparison({
        grid, loaderA: scanLoader(50), loaderB: scanLoader(50, { onFetch: () => null }),
        report(stage) { assert.notEqual(stage, 'aggregating'); },
    }), /時期Bのノード 0-0-0-0 の点を取得できませんでした。/);
});

test('compare: server scans both epochs when the compressed-byte budget is disabled', async () => {
    const loaderA = scanLoader(50);
    const loaderB = scanLoader(50.25, { onPage() {
        loaderB.nodes['0-0-0-0'].pointDataLength = VOLUME_SETTINGS.maxCompressedBytes + 1;
    } });
    const { scopeA, scopeB, accumulator, overBudgetEpoch } = await scanComparison({
        loaderA, loaderB, grid, enforceBudget: false,
    });
    assert.equal(overBudgetEpoch, undefined);
    for (const scope of [scopeA, scopeB]) {
        assert.equal(scope.candidatePoints, 1);
        assert.equal(scope.maxCandidatePoints, null);
        assert.equal(scope.maxCompressedBytes, null);
    }
    assert.equal(accumulator.finish().increase, .25);
});
