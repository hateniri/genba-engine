import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createTinIndex } from '../../app/v2/tin-index.js';
import { autoColorRange, buildDiffResult, computeDensity, DIFF_SETTINGS, diffColor, evaluateDiff, scanDesignDifference, specSide }
    from '../../app/v2/design-difference.js';

test('difference evaluation uses deterministic node order and double precision statistics', async () => {
    const statuses = ['ok', 'ok', 'ok', 'none', 'hidden', 'ambiguous'];
    const index = {
        candidateTests: 12,
        heightAt(e) {
            this.candidateTests++;
            return { status: statuses[e], z: 50 };
        },
    };
    const heights = [49.95, 50, 50.08];
    const nodes = [
        { key: 'b', origX: [3, 4, 5, NaN, NaN], origY: [0, 0, 0, 0, 0], origZ: [50, 50, 50, 50, 50],
            include: Uint8Array.of(1, 1, 1, 1, 0) },
        { key: 'a', origX: [0, 1, 2], origY: [0, 0, 0], origZ: heights, include: null },
    ];
    const progress = [];
    let yields = 0;
    const result = await evaluateDiff(index, nodes, {
        onProgress: (...args) => progress.push(args), yieldControl: async () => { yields++; },
    });
    assert.deepEqual([...result.values.keys()], ['a', 'b']);
    assert.deepEqual(result.excluded, { noFace: 1, hiddenOnly: 1, ambiguous: 1, nonFinite: 1 });
    assert.equal(result.evaluated, 3);
    assert.equal(result.outOfScope, 1);
    assert.equal(result.totalPoints, 8);
    assert.equal(result.candidateTests, 6);
    assert.deepEqual(progress, [[3, 8], [8, 8]]);
    assert.equal(yields, 2);
    const values = heights.map(z => z - 50);
    const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
    const std = Math.sqrt(values.reduce((sum, value) => sum + (value - mean) ** 2, 0) / values.length);
    for (const [key, expected] of Object.entries({ mean, std, min: Math.min(...values), max: Math.max(...values) })) {
        assert.ok(Math.abs(result[key] - expected) < 1e-12, key);
    }
    assert.deepEqual(result.absDoubles, Float64Array.from(values, Math.abs));
    assert.deepEqual(result.values.get('a'), Float32Array.from(values));
    assert.ok(result.values.get('b').every(Number.isNaN));
    const controller = new AbortController();
    await assert.rejects(evaluateDiff(index, nodes, {
        signal: controller.signal, yieldControl: () => controller.abort(),
    }), { name: 'AbortError' });
});

test('density counts only finite differences and separates empty from sparse cells', async () => {
    const index = createTinIndex({
        coordinates: Float64Array.of(0, 0, 50, 2, 0, 50, 2, 2, 50, 0, 2, 50),
        triangles: Uint32Array.of(0, 1, 2, 0, 2, 3), hiddenTriangles: new Uint32Array(),
    });
    const nodes = [{ key: 'a', origX: [0.5, 1.5, 1.8, 0.5, 2], origY: [0.5, 0.5, 0.6, 1.5, 1.5] }];
    const values = new Map([['a', Float32Array.of(0, 0, 0, NaN, 0)]]);
    assert.deepEqual(await computeDensity(index, nodes, values, { threshold: 2 }), {
        evaluated: true, pointsPerM2: 0.75, outsideValidCells: 1, validCells: 4, emptyCells: 2, belowThresholdCells: 1, threshold: 2,
    });
    assert.match((await computeDensity(index, nodes, values, { maxCells: 3 })).reason, /有効セル数/);
    assert.match((await computeDensity(index, nodes, values, { maxCells: 2 })).reason, /候補セル数/);
});

test('fixed-rank sampling, colors and version 1 result', () => {
    const values = Float64Array.from({ length: 8192 }, (_, i) => i % 2 ? 1000 : i / 100);
    assert.equal(autoColorRange(values), 77.82);
    assert.equal(autoColorRange([]), 0.01);
    assert.ok(Object.isFrozen(DIFF_SETTINGS));
    assert.deepEqual(diffColor(0, 1), [205, 205, 205]);
    assert.deepEqual(diffColor(-1, 1), [30, 80, 220]);
    assert.deepEqual(diffColor(10, 1), [240, 120, 30]);
    const spec = { low: -1, high: 1, source: '試験' };
    assert.deepEqual(diffColor(-1, 1, spec), [30, 80, 220]);
    assert.deepEqual(diffColor(1, 1, spec), [240, 120, 30]);
    assert.deepEqual(diffColor(-2, 1, spec), [200, 0, 160]);
    assert.deepEqual(diffColor(2, 1, spec), [255, 0, 0]);
    const statistics = { evaluated: 1, excluded: {}, outOfScope: 0, mean: 0, std: 0, min: 0, max: 0, candidateTests: 1 };
    const result = buildDiffResult({
        pointCloud: { name: 'cloud', size: 100 }, design: { name: 'design', sha256: 'hash', surfaceName: 'TIN', surfaceIndex: 1 },
        check: { coordinates: true }, spec, densityThreshold: 1, pointBudget: 1000, nodeKeys: ['root'],
        frustum: { planes: [] }, extent: null, statistics, computedAt: '2026-01-01T00:00:00.000Z',
    });
    assert.deepEqual(result, {
        version: 1, kind: 'design-difference', status: '予備確認（参考値）',
        inputs: { pointCloud: { name: 'cloud', size: 100, lastModified: null, revision: '版不明' },
            design: { name: 'design', sha256: 'hash', surfaceName: 'TIN', surfaceIndex: 1 } },
        coordinates: { axes: 'P は Northing Easting Elevation、内部は E/N/U', unit: 'm', check: { coordinates: true } },
        parameters: { algorithmVersion: 1, direction: '鉛直差', spec, specEpsilon: 1e-9, densityThreshold: 1, missingPolicy: '補間なし',
            density: { cellSize: 1, origin: [0, 0], rule: 'セル中心が有効面上', maxCells: 1e6, candidateLimit: 4e6 },
            tin: { barycentricEps: 1e-9, heightTolerance: 1e-6, degenerateDet: 2e-9 } },
        scope: { lod: '表示LOD', pointBudget: 1000, nodeKeys: ['root'], frustum: { planes: [] }, extent: null },
        result: { ...statistics, specRate: null, density: null, tinIndex: null }, computedAt: '2026-01-01T00:00:00.000Z',
    });
});

test('a strip with no grid centers cannot be evaluated for density', async () => {
    const index = createTinIndex({
        coordinates: Float64Array.of(0, 0.1, 50, 11, 0.1, 50, 11, 0.45, 50, 0, 0.45, 50),
        triangles: Uint32Array.of(0, 1, 2, 0, 2, 3), hiddenTriangles: new Uint32Array(),
    });
    const nodes = [{ key: 'a', origX: [2], origY: [0.3], origZ: [50.02] }];
    const { values, evaluated } = await evaluateDiff(index, nodes);
    assert.equal(evaluated, 1);
    assert.deepEqual(await computeDensity(index, nodes, values), {
        evaluated: false, reason: '有効セル（中心が有効面上の 1 m 格子）がありません。',
    });
    const controller = new AbortController();
    await assert.rejects(computeDensity(index, nodes, values, {
        signal: controller.signal, yieldControl: () => controller.abort(),
    }), { name: 'AbortError' });
});

test('spec limits include both ends and absorb only the configured tolerance', () => {
    const spec = { low: -0.08, high: 0.1 };
    for (const d of [spec.low, spec.high, spec.low - 1e-9, spec.high + 1e-9]) {
        assert.equal(specSide(d, spec), 0);
    }
    assert.equal(specSide(Math.fround(spec.high), spec), 1);
    assert.equal(specSide(spec.low - 2e-9, spec), -1);
    assert.equal(specSide(0.0799999999999983, { low: 0.08, high: 0.1 }), 0);
    assert.equal(specSide(Math.fround(0.0799999999999983), { low: 0.08, high: 0.1 }), -1);
});

test('automatic color range rounds double precision samples up to centimeters', () => {
    assert.equal(autoColorRange(Float64Array.of(0.05, 0.05)), 0.05);
    assert.equal(autoColorRange(Float64Array.of(0.07)), 0.07);
    assert.equal(autoColorRange(Float64Array.of(0.05, 0.0500001)), 0.06);
});

test('the streamed scan matches display statistics and density without retaining point differences', async () => {
    const surface = {
        coordinates: [0, 0, 50, 2, 0, 50, 0, 2, 50],
        triangles: [0, 1, 2],
    };
    const root = { key: '0-0-0-0', origX: [.5, 1.5, 1.75, 3, .5], origY: [.5, .5, 1.75, 2, .5],
        origZ: [49.95, 50.2, 50, 50, NaN] };
    const child = { key: '1-0-0-0', origX: [.5, .6], origY: [1.5, .6], origZ: [49.8, 50.02] };
    const nodes = [child, root];
    const spec = { low: -.1, high: .1 };
    const index = createTinIndex(surface);
    const values = [];
    const { values: diff, absDoubles, ...display } = await evaluateDiff(index, nodes, {
        onEvaluated(d) { values.push(d); },
    });
    const density = await computeDensity(index, nodes, diff, { threshold: 2 });
    const fetched = [];
    const loader = {
        copc: { info: { cube: [0, 0, 48, 6, 6, 54] } },
        nodes: { [root.key]: { pointCount: 5 }, '1-1-1-0': { pointCount: 8 } },
        pages: { [child.key]: {} },
        async loadPage(key) {
            delete this.pages[key];
            this.nodes[key] = { pointCount: 2 };
        },
        async fetchNodeData(key) {
            fetched.push(key);
            return nodes.find(node => node.key === key);
        },
    };
    const progress = [];
    const result = await scanDesignDifference({ loader, index: createTinIndex(surface), spec, densityThreshold: 2,
        onProgress: (...counts) => progress.push(counts) });
    assert.deepEqual(fetched, [root.key, child.key]);
    assert.deepEqual(progress, [[0, 7], [5, 7], [7, 7]]);
    assert.deepEqual(result.extent, { min: [0, 0, 50], max: [2, 2, 50] });
    for (const name of ['mean', 'std']) assert.ok(Math.abs(result.statistics[name] - display[name]) < 1e-12);
    for (const name of ['evaluated', 'excluded', 'outOfScope', 'totalPoints', 'min', 'max', 'candidateTests']) {
        assert.deepEqual(result.statistics[name], display[name]);
    }
    assert.equal('values' in result.statistics, false);
    assert.equal('absDoubles' in result.statistics, false);
    assert.deepEqual(result.density, density);
    const belowLow = values.filter(d => specSide(d, spec) < 0).length;
    const aboveHigh = values.filter(d => specSide(d, spec) > 0).length;
    const within = values.length - belowLow - aboveHigh;
    assert.deepEqual(result.specRate, { within, belowLow, aboveHigh, rate: within / values.length });
    assert.equal(result.statistics.excluded.noFace, 2);
    await assert.rejects(scanDesignDifference({ loader, index: createTinIndex({ ...surface, triangles: [] }) }), /有効面/);
    await assert.rejects(scanDesignDifference({ loader: { ...loader, fetchNodeData: async () => null },
        index: createTinIndex(surface) }), /点を取得できません/);


    const cancel = new AbortController();
    await assert.rejects(scanDesignDifference({ loader, index, signal: cancel.signal,
        onProgress(scanned) { if (scanned) cancel.abort(); },
    }), { name: 'AbortError' });
});
