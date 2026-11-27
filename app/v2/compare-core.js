import { DIFF_SETTINGS, specSide } from './design-difference.js';
import { recordDatasetKey, recordPointCloud } from './point-cloud-info.js';
import { enumerateNodes } from './profile-extract.js';
import { cellCoordinate, insideVolumeBounds, VOLUME_SETTINGS } from './volume-core.js';

export const COMPARE_SETTINGS = Object.freeze({ algorithmVersion: 1 });
export const COMPARE_CELL = Object.freeze({ margin: 0, both: 1, aOnly: 2, bOnly: 3, none: 4 });
export const COMPARE_CELL_NAMES = Object.freeze(['margin', 'both', 'aOnly', 'bOnly', 'none']);

const { margin, both, aOnly, bOnly, none } = COMPARE_CELL;
const pause = () => new Promise(resolve => setTimeout(resolve, 0));

function createEpoch(cellCount) {
    return {
        sums: new Float64Array(cellCount), counts: new Uint32Array(cellCount),
        scannedPoints: 0, usedPoints: 0,
        exclusions: { nonFinite: 0, outsideBounds: 0, classification: 0, margin: 0 },
    };
}

function epochStatistics({ scannedPoints, usedPoints, exclusions }) {
    return { scannedPoints, usedPoints, excludedPoints: scannedPoints - usedPoints, exclusions: { ...exclusions } };
}

function deltaStatistics() {
    let count = 0, mean = 0, m2 = 0, min = Infinity, max = -Infinity;
    return {
        add(value) {
            const difference = value - mean;
            mean += difference / ++count;
            m2 += difference * (value - mean);
            min = Math.min(min, value);
            max = Math.max(max, value);
        },
        finish() {
            return count ? { count, mean, std: Math.sqrt(m2 / count), min, max } : null;
        },
    };
}

export function createCompareAccumulator(grid, filterClass = null) {
    const { bounds, cellCount, columns, rows, originE, originN, cellSize: g } = grid;
    const target = new Uint8Array(cellCount);
    const epochs = { a: createEpoch(cellCount), b: createEpoch(cellCount) };
    const { a, b } = epochs;
    for (let i = 0; i < cellCount; i++) {
        target[i] = insideVolumeBounds(bounds, originE + (i % columns + 0.5) * g,
            originN + (Math.floor(i / columns) + 0.5) * g);
    }

    function add(epoch, { origX, origY, origZ, classification }, start = 0, end = origX.length) {
        const current = epochs[epoch];
        const { sums, counts, exclusions } = current;
        current.scannedPoints += end - start;
        for (let j = start; j < end; j++) {
            const e = origX[j], n = origY[j], z = origZ[j];
            if (!Number.isFinite(e) || !Number.isFinite(n) || !Number.isFinite(z)) {
                exclusions.nonFinite++;
                continue;
            }
            if (!insideVolumeBounds(bounds, e, n)) {
                exclusions.outsideBounds++;
                continue;
            }
            if (filterClass !== null && classification?.[j] !== filterClass) {
                exclusions.classification++;
                continue;
            }
            const column = cellCoordinate(e, originE, g);
            const row = cellCoordinate(n, originN, g);
            const i = row * columns + column;
            if (column < 0 || column >= columns || row < 0 || row >= rows || !target[i]) {
                exclusions.margin++;
                continue;
            }
            sums[i] += z;
            counts[i]++;
            current.usedPoints++;
        }
    }

    function cellState(i) {
        if (!target[i]) return margin;
        if (a.counts[i]) return b.counts[i] ? both : aOnly;
        return b.counts[i] ? bOnly : none;
    }

    function finish({ densityThreshold = null, spec = null } = {}) {
        if (densityThreshold !== null && (!Number.isFinite(densityThreshold) || densityThreshold <= 0)) {
            throw new RangeError('密度閾値は有限の正数を入力してください。');
        }
        if (spec !== null && (!Number.isFinite(spec.low) || !Number.isFinite(spec.high) || spec.low > spec.high)) {
            throw new RangeError('規格の下限と上限は有限で、下限は上限以下にしてください。');
        }
        const area = g ** 2;
        const states = [0, 0, 0, 0, 0];
        const delta = deltaStatistics(), deltaOk = deltaStatistics();
        let increase = 0, decrease = 0, pointsA = 0, pointsB = 0;
        let belowDensityCellsA = 0, belowDensityCellsB = 0, densityOkCells = 0;
        let belowCells = 0, aboveCells = 0;
        for (let i = 0; i < cellCount; i++) {
            const state = cellState(i);
            states[state]++;
            if (state !== both) continue;
            const countA = a.counts[i], countB = b.counts[i];
            // ΔZ is mean height at epoch B minus mean height at epoch A.
            const d = b.sums[i] / countB - a.sums[i] / countA;
            delta.add(d);
            increase += Math.max(d, 0);
            decrease += Math.max(-d, 0);
            pointsA += countA;
            pointsB += countB;
            if (densityThreshold === null) continue;
            const lowA = countA / area < densityThreshold;
            const lowB = countB / area < densityThreshold;
            belowDensityCellsA += Number(lowA);
            belowDensityCellsB += Number(lowB);
            if (lowA || lowB) continue;
            densityOkCells++;
            deltaOk.add(d);
            if (spec) {
                const side = specSide(d, spec);
                belowCells += Number(side === -1);
                aboveCells += Number(side === 1);
            }
        }
        increase *= area;
        decrease *= area;
        const [marginCells, bothCells, aOnlyCells, bOnlyCells, noneCells] = states;
        const targetCells = cellCount - marginCells;
        const targetArea = targetCells * area;
        const missingArea = (aOnlyCells + bOnlyCells + noneCells) * area;
        const evaluated = densityThreshold !== null;
        let reason = null;
        if (!evaluated) reason = '密度閾値が未入力です。';
        else if (bothCells === 0) reason = '両時期セルがありません。';
        else if (densityOkCells === 0) reason = '密度十分セルがありません。';
        const density = {
            evaluated, reason,
            threshold: densityThreshold,
            meanDensityA: bothCells ? pointsA / (bothCells * area) : null,
            meanDensityB: bothCells ? pointsB / (bothCells * area) : null,
            belowDensityCellsA: evaluated ? belowDensityCellsA : null,
            belowDensityCellsB: evaluated ? belowDensityCellsB : null,
            densityOkCells: evaluated ? densityOkCells : null,
            judgementExcludedCells: evaluated ? bothCells - densityOkCells : null,
        };
        let judgement = null;
        if (spec) {
            const { low, high, source } = spec;
            const available = density.evaluated && density.densityOkCells > 0;
            judgement = {
                low, high, source, available,
                reason: density.reason,
                denominatorCells: available ? densityOkCells : null,
                belowCells: available ? belowCells : null,
                aboveCells: available ? aboveCells : null,
                ratePct: available ? 100 * (densityOkCells - belowCells - aboveCells) / densityOkCells : null,
            };
        }
        return {
            epochs: { a: epochStatistics(a), b: epochStatistics(b) },
            targetCells, bothCells, aOnlyCells, bOnlyCells, noneCells, marginCells, cellCount,
            targetArea, bothArea: bothCells * area, aOnlyArea: aOnlyCells * area,
            bOnlyArea: bOnlyCells * area, noneArea: noneCells * area, marginArea: marginCells * area,
            missingArea, missingPct: targetCells ? 100 * missingArea / targetArea : null,
            delta: delta.finish(),
            increase: bothCells ? increase : null, decrease: bothCells ? decrease : null,
            total: bothCells ? increase + decrease : null, net: bothCells ? increase - decrease : null,
            density,
            deltaOk: deltaOk.finish(), spec: judgement,
        };
    }

    function cellSnapshot() {
        const state = new Uint8Array(cellCount);
        const meanZA = new Float64Array(cellCount), meanZB = new Float64Array(cellCount);
        const deltaZ = new Float64Array(cellCount);
        for (let i = 0; i < cellCount; i++) {
            state[i] = cellState(i);
            meanZA[i] = a.counts[i] ? a.sums[i] / a.counts[i] : NaN;
            meanZB[i] = b.counts[i] ? b.sums[i] / b.counts[i] : NaN;
            deltaZ[i] = state[i] === both ? meanZB[i] - meanZA[i] : NaN;
        }
        return { state, countA: a.counts.slice(), countB: b.counts.slice(), meanZA, meanZB, deltaZ };
    }

    return {
        add, finish, cellSnapshot,
        get scannedPoints() { return { a: a.scannedPoints, b: b.scannedPoints }; },
        get epochs() { return { a: epochStatistics(a), b: epochStatistics(b) }; },
    };
}

export async function scanComparison({ loaderA, loaderB, grid, filterClass = null, enforceBudget = true, signal,
    report = () => {}, estimateOnly = false }) {
    const { minE, minN, maxE, maxN } = grid.bounds;
    const { maxCandidatePoints, maxCompressedBytes } = VOLUME_SETTINGS;
    let nextYield = performance.now() + 12;

    async function yieldIfNeeded() {
        if (performance.now() >= nextYield) {
            await pause();
            nextYield = performance.now() + 12;
        }
        signal?.throwIfAborted();
    }

    async function enumerate(epoch, loader) {
        signal?.throwIfAborted();
        report('enumerating', { epoch, pages: 0, nodes: 0 });
        await pause();
        let pages = 0, lastReport = performance.now();
        const keys = await enumerateNodes(loader, ([left, bottom, , right, top]) => {
            const include = right >= minE && left < maxE && top >= minN && bottom < maxN;
            return { include, descend: include };
        }, {
            signal, yieldIfNeeded,
            onProgress(pageCount, nodes) {
                pages = pageCount;
                const now = performance.now();
                if (now - lastReport >= 50) {
                    report('enumerating', { epoch, pages, nodes });
                    lastReport = now;
                }
            },
        });
        let candidatePoints = 0, compressedBytes = 0;
        for (const key of keys) {
            const { pointCount, pointDataLength } = loader.nodes[key];
            candidatePoints += pointCount;
            compressedBytes += pointDataLength;
        }
        report('enumerating', { epoch, pages, nodes: keys.length, candidatePoints });
        signal?.throwIfAborted();
        return { keys, scope: { candidateNodes: keys.length, candidatePoints, compressedBytes } };
    }

    const { keys: keysA, scope: scopeA } = await enumerate('a', loaderA);
    const { keys: keysB, scope: scopeB } = await enumerate('b', loaderB);
    if (estimateOnly) return { scopeA, scopeB };
    if (!enforceBudget) {
        for (const scope of [scopeA, scopeB]) Object.assign(scope, { maxCandidatePoints: null, maxCompressedBytes: null });
    }
    const overBudget = scope => enforceBudget
        && (scope.candidatePoints > maxCandidatePoints || scope.compressedBytes > maxCompressedBytes);
    const overA = overBudget(scopeA), overB = overBudget(scopeB);
    if (overA || overB) return { scopeA, scopeB, overBudgetEpoch: overA && overB ? 'both' : overA ? 'a' : 'b' };

    const accumulator = createCompareAccumulator(grid, filterClass);
    async function scan(epoch, loader, keys, candidatePoints) {
        let completedNodes = 0, scannedPoints = 0;
        const progress = () => report('scanning', { epoch, completedNodes, candidateNodes: keys.length, candidatePoints, scannedPoints });
        progress();
        for (const key of keys) {
            signal?.throwIfAborted();
            const data = await loader.fetchNodeData(key, { signal });
            signal?.throwIfAborted();
            if (!data || data.pointCount !== loader.nodes[key].pointCount) {
                throw new Error(`時期${epoch.toUpperCase()}のノード ${key} の点を取得できませんでした。`);
            }
            for (let start = 0; start < data.pointCount; start += 4096) {
                const end = Math.min(start + 4096, data.pointCount);
                accumulator.add(epoch, data, start, end);
                scannedPoints += end - start;
                if (performance.now() >= nextYield) progress();
                await yieldIfNeeded();
            }
            completedNodes++;
            progress();
        }
        signal?.throwIfAborted();
    }

    await scan('a', loaderA, keysA, scopeA.candidatePoints);
    await scan('b', loaderB, keysB, scopeB.candidatePoints);
    report('aggregating', {});
    signal?.throwIfAborted();
    return { scopeA, scopeB, accumulator };
}

function comparePointCloud(pointCloud) {
    return recordPointCloud({ ...pointCloud, datasetKey: pointCloud.datasetKey ?? null });
}

export const COMPARE_CONFIRMATION_KEYS = Object.freeze([
    'singleEpochMissing', 'noInterpolation', 'specSource', 'inputsIdentified', 'noAlignment', 'coordinateCheck',
]);

export function buildCompareResult({ pointCloudA, pointCloudB, crsA = null, crsB = null, checkSummary = null,
    check = null, grid, filterClass = null, densityThreshold = null, spec = null, scopeA, scopeB,
    statistics, enforceBudget = true, confirmation = {
        items: Object.fromEntries(COMPARE_CONFIRMATION_KEYS.map(key => [key, false])),
        confirmedAt: null,
    }, computedAt = new Date().toISOString() }) {
    const { bounds, originE, originN, cellSize } = grid;
    const { maxCandidatePoints, maxCompressedBytes } = VOLUME_SETTINGS;
    const inputs = { pointCloudA: comparePointCloud(pointCloudA), pointCloudB: comparePointCloud(pointCloudB) };
    const notes = [];
    if (inputs.pointCloudA.revision === '版不明' && inputs.pointCloudB.revision === '版不明') {
        notes.push('両時期とも版が特定できないため、入力の取り違えは結果からは検出できません。');
    }
    return {
        version: 1, kind: 'epoch-difference', status: '予備確認（参考値）',
        inputs,
        coordinates: { crsA, crsB, axes: '内部は E/N/U', unit: 'm', checkSummary, check },
        parameters: {
            method: 'メッシュ法（点高法）・2時期比較', algorithmVersion: COMPARE_SETTINGS.algorithmVersion,
            direction: '鉛直', sign: '時期B−時期A', originE, originN, cellSize, bounds: { ...bounds },
            aggregation: '算術平均', filterClass, pointFilter: filterClass === null ? '全点' : `クラス ${filterClass}`,
            missingPolicy: '補間なし・片時期と両時期欠測は面積のみ', densityThreshold,
            spec: spec === null ? null : { ...spec, unit: 'm' },
            maxCells: DIFF_SETTINGS.maxDensityCells,
            maxCandidatePoints: enforceBudget ? maxCandidatePoints : null,
            maxCompressedBytes: enforceBudget ? maxCompressedBytes : null,
        },
        scope: { lod: '全詳細', enumeration: '対象範囲と交差する全深さ', a: scopeA, b: scopeB },
        result: statistics, confirmation, notes, computedAt,
    };
}

export function buildCompareCells({ result, grid, accumulator }) {
    const { computedAt, inputs, coordinates: { crsA, crsB, checkSummary }, parameters, status } = result;
    const { originE, originN, cellSize, columns, rows, bounds } = grid;
    if (originE !== parameters.originE || originN !== parameters.originN || cellSize !== parameters.cellSize
        || ['minE', 'minN', 'maxE', 'maxN'].some(key => bounds[key] !== parameters.bounds[key])) {
        throw new RangeError('セル明細の格子が比較結果の計算条件と一致しません。');
    }
    const cells = accumulator.cellSnapshot();
    if (Object.values(cells).some(array => array.length !== grid.cellCount)) {
        throw new RangeError('セル明細の配列長が格子のセル数と一致しません。');
    }
    const recordedInputs = structuredClone(inputs);
    for (const cloud of Object.values(recordedInputs)) cloud.datasetKey = recordDatasetKey(cloud.datasetKey);
    const reference = ({ name, revision, datasetKey }) => ({ name, revision, datasetKey });
    return {
        version: 1, kind: 'epoch-difference-cells', status,
        parent: { computedAt, pointCloudA: reference(recordedInputs.pointCloudA), pointCloudB: reference(recordedInputs.pointCloudB) },
        inputs: recordedInputs,
        coordinates: structuredClone({ crsA, crsB, checkSummary }),
        parameters: structuredClone(parameters),
        grid: { originE, originN, cellSize, columns, rows, bounds: { ...bounds } },
        cells,
        computedAt,
    };
}
