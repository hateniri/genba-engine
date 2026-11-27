import { recordPointCloud } from './point-cloud-info.js';
import { DIFF_SETTINGS } from './design-difference.js';
import { TIN_INDEX_SETTINGS } from './tin-index.js';

export const VOLUME_SETTINGS = Object.freeze({
    initialCellSize: 1, minCellSize: 0.25, maxCellSize: 20, cellSizeStep: 0.25,
    maxCandidatePoints: 10_000_000, maxCompressedBytes: 100 * 1024 ** 2,
});

const OUTSIDE = 0, TARGET = 1, AMBIGUOUS = 2;

export function insideVolumeBounds({ minE, minN, maxE, maxN }, e, n) {
    return minE <= e && e < maxE && minN <= n && n < maxN;
}

// Check the reconstructed boundary to keep points on the upper side of an
// exact grid line even when the division rounds to the preceding cell.
export function cellCoordinate(value, origin, size) {
    const index = Math.floor((value - origin) / size);
    if (value >= origin + (index + 1) * size) return index + 1;
    if (value < origin + index * size) return index - 1;
    return index;
}

export function volumeTinBounds(surface) {
    if (!surface?.triangles) return null;
    const { coordinates, triangles } = surface;
    const min = [Infinity, Infinity], max = [-Infinity, -Infinity];
    for (let i = 0; i < triangles.length; i += 3) {
        const a = triangles[i] * 3, b = triangles[i + 1] * 3, c = triangles[i + 2] * 3;
        const det = (coordinates[b] - coordinates[a]) * (coordinates[c + 1] - coordinates[a + 1])
            - (coordinates[c] - coordinates[a]) * (coordinates[b + 1] - coordinates[a + 1]);
        if (Math.abs(det) < TIN_INDEX_SETTINGS.degenerateDet) continue;
        min[0] = Math.min(min[0], coordinates[a], coordinates[b], coordinates[c]);
        min[1] = Math.min(min[1], coordinates[a + 1], coordinates[b + 1], coordinates[c + 1]);
        max[0] = Math.max(max[0], coordinates[a], coordinates[b], coordinates[c]);
        max[1] = Math.max(max[1], coordinates[a + 1], coordinates[b + 1], coordinates[c + 1]);
    }
    return Number.isFinite(min[0]) ? { min, max } : null;
}

export function volumeDesignArea({ coordinates, triangles }) {
    let area = 0;
    for (let i = 0; i < triangles.length; i += 3) {
        const a = triangles[i] * 3, b = triangles[i + 1] * 3, c = triangles[i + 2] * 3;
        area += Math.abs((coordinates[b] - coordinates[a]) * (coordinates[c + 1] - coordinates[a + 1])
            - (coordinates[b + 1] - coordinates[a + 1]) * (coordinates[c] - coordinates[a])) / 2;
    }
    return area;
}

export function volumeBoundsIntersection(cloud, surface) {
    if (!cloud || !surface) return null;
    const minE = Math.max(cloud.min[0], surface.min[0]);
    const minN = Math.max(cloud.min[1], surface.min[1]);
    const maxE = Math.min(cloud.max[0], surface.max[0]);
    const maxN = Math.min(cloud.max[1], surface.max[1]);
    return minE < maxE && minN < maxN ? { minE, minN, maxE, maxN } : null;
}

function gridDimensions(bounds, cellSize) {
    const { minE, minN, maxE, maxN } = bounds;
    const origin = min => {
        let value = Math.floor(min / cellSize) * cellSize;
        while (value > min) {
            const next = value - cellSize;
            if (next === value) throw new RangeError('座標の精度に対してセルサイズが小さすぎます。');
            value = next;
        }
        while (min >= value + cellSize) {
            const next = value + cellSize;
            if (next === value) throw new RangeError('座標の精度に対してセルサイズが小さすぎます。');
            value = next;
        }
        return value;
    };
    const originE = origin(minE);
    const originN = origin(minN);
    const count = (max, origin) => {
        const last = cellCoordinate(max, origin, cellSize);
        return max === origin + last * cellSize ? last : last + 1;
    };
    const columns = count(maxE, originE);
    const rows = count(maxN, originN);
    return { bounds: { ...bounds }, cellSize, originE, originN, columns, rows, cellCount: columns * rows };
}

export function buildVolumeGrid(bounds, cellSize) {
    const { minCellSize, maxCellSize, cellSizeStep } = VOLUME_SETTINGS;
    const { minE, minN, maxE, maxN } = bounds;
    if (![minE, minN, maxE, maxN].every(Number.isFinite) || minE >= maxE || minN >= maxN) {
        throw new RangeError('E/N の範囲は最小値より大きい最大値を入力してください。');
    }
    if (!Number.isFinite(cellSize) || cellSize < minCellSize || cellSize > maxCellSize) {
        throw new RangeError(`セルサイズは ${minCellSize}〜${maxCellSize} m で入力してください。`);
    }
    const grid = gridDimensions(bounds, cellSize);
    const fits = ({ columns, rows, cellCount }) => columns > 0 && rows > 0 && cellCount <= DIFF_SETTINGS.maxDensityCells;
    if (fits(grid)) return { grid };
    for (let step = Math.floor(cellSize / cellSizeStep) + 1; step <= maxCellSize / cellSizeStep; step++) {
        const candidate = step * cellSizeStep;
        if (fits(gridDimensions(bounds, candidate))) {
            return { grid: null, recommendedCellSize: candidate };
        }
    }
    return { grid: null, recommendedCellSize: null };
}

export function createVolumeAccumulator(grid, index, groundClass = null) {
    const { bounds, columns, rows, cellCount, originE, originN, cellSize: g } = grid;
    const state = new Uint8Array(cellCount);
    const design = new Float64Array(cellCount);
    const sums = new Float64Array(cellCount);
    const counts = new Uint32Array(cellCount);
    const exclusions = {
        nonFinite: 0, outsideBounds: 0, classification: 0, outsideCell: 0, ambiguousCell: 0,
        noFace: 0, hiddenOnly: 0, ambiguousPoint: 0,
    };
    let scannedPoints = 0, usedPoints = 0;
    let targetCells = 0, ambiguousCells = 0, marginCells = 0;

    function classifyCell(i) {
        const e = originE + (i % columns + 0.5) * g;
        const n = originN + (Math.floor(i / columns) + 0.5) * g;
        if (!insideVolumeBounds(bounds, e, n)) {
            marginCells++;
            return;
        }
        const hit = index.heightAt(e, n);
        if (hit.status === 'ok') {
            state[i] = TARGET;
            design[i] = hit.z;
            targetCells++;
        } else if (hit.status === 'ambiguous') {
            state[i] = AMBIGUOUS;
            ambiguousCells++;
        }
    }

    function add({ origX, origY, origZ, classification }, start = 0, end = origX.length) {
        scannedPoints += end - start;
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
            if (groundClass !== null && classification?.[j] !== groundClass) {
                exclusions.classification++;
                continue;
            }
            const column = cellCoordinate(e, originE, g);
            const row = cellCoordinate(n, originN, g);
            const i = row * columns + column;
            if (column < 0 || column >= columns || row < 0 || row >= rows || state[i] === OUTSIDE) {
                exclusions.outsideCell++;
                continue;
            }
            if (state[i] === AMBIGUOUS) {
                exclusions.ambiguousCell++;
                continue;
            }
            const hit = index.heightAt(e, n);
            if (hit.status !== 'ok') {
                const reason = hit.status === 'hidden' ? 'hiddenOnly'
                    : hit.status === 'ambiguous' ? 'ambiguousPoint' : 'noFace';
                exclusions[reason]++;
                continue;
            }
            sums[i] += z;
            counts[i]++;
            usedPoints++;
        }
    }

    function forEachValidCell(visit) {
        for (let i = 0; i < cellCount; i++) {
            if (counts[i] > 0) visit(i, sums[i] / counts[i] - design[i]);
        }
    }

    function finish() {
        let validCells = 0, below = 0, above = 0;
        forEachValidCell((i, difference) => {
            validCells++;
            below += Math.max(-difference, 0);
            above += Math.max(difference, 0);
        });
        const area = g ** 2;
        below *= area;
        above *= area;
        const missingCells = targetCells - validCells;
        const outsideCells = cellCount - targetCells - ambiguousCells - marginCells;
        return {
            scannedPoints, usedPoints, excludedPoints: scannedPoints - usedPoints, exclusions: { ...exclusions },
            targetCells, validCells, missingCells, outsideCells, ambiguousCells, marginCells,
            targetArea: targetCells * area, validArea: validCells * area, missingArea: missingCells * area,
            outsideArea: outsideCells * area, ambiguousArea: ambiguousCells * area, marginArea: marginCells * area,
            missingPct: targetCells ? 100 * missingCells / targetCells : null,
            below: validCells ? below : null, above: validCells ? above : null,
            total: validCells ? below + above : null, net: validCells ? above - below : null,
        };
    }

    function forEachBoundary(visit) {
        for (let i = 0; i < cellCount; i++) {
            if (state[i] !== TARGET) continue;
            const x = i % columns, y = Math.floor(i / columns);
            if (x === 0 || state[i - 1] !== TARGET) visit(x, y, x, y + 1, design[i]);
            if (x + 1 === columns || state[i + 1] !== TARGET) visit(x + 1, y, x + 1, y + 1, design[i]);
            if (y === 0 || state[i - columns] !== TARGET) visit(x, y, x + 1, y, design[i]);
            if (y + 1 === rows || state[i + columns] !== TARGET) visit(x, y + 1, x + 1, y + 1, design[i]);
        }
    }

    return { classifyCell, add, finish, forEachValidCell, forEachBoundary, get scannedPoints() { return scannedPoints; } };
}

export function buildVolumeResult({ pointCloud, design, crs, crsSource = null, checkSummary, check, grid, groundClass = null,
    scope, statistics, surface, computedAt = new Date().toISOString() }) {
    const { bounds, cellSize, originE, originN } = grid;
    const designArea = surface ? volumeDesignArea(surface) : null;
    return {
        version: 1, kind: 'volume', status: '予備確認（参考値）',
        inputs: {
            pointCloud: recordPointCloud(pointCloud),
            design: { ...design, sha256: design.sha256 || null, ...(!design.sha256 && { revision: '版不明' }) },
        },
        coordinates: { crs, crsSource, checkSummary, axes: 'P は Northing Easting Elevation、内部は E/N/U', unit: 'm', check },
        parameters: {
            method: 'メッシュ法（点高法）', algorithmVersion: 1, originE, originN, cellSize, bounds: { ...bounds },
            aggregation: '算術平均', groundClass, pointFilter: groundClass === null ? '全点' : `地表クラス ${groundClass}`,
            missingPolicy: '補間なし・除外', maxCells: DIFF_SETTINGS.maxDensityCells, tin: TIN_INDEX_SETTINGS,
        },
        scope: { maxCandidatePoints: VOLUME_SETTINGS.maxCandidatePoints,
            maxCompressedBytes: VOLUME_SETTINGS.maxCompressedBytes, ...scope, lod: '全詳細' },
        result: designArea === null ? statistics : {
            ...statistics, designArea, coveragePct: designArea === 0 ? null : 100 * statistics.targetArea / designArea,
        },
        computedAt,
    };
}

export function volumeDesignRatioLine({ designArea, coveragePct, targetArea }) {
    if (designArea == null) return null;
    const ratio = coveragePct == null ? '未算出' : coveragePct.toFixed(2) + '%';
    const caveat = coveragePct > 100 ? ' ／ 100%超（セルが粗いため参考値）' : '';
    return `計算対象の設計比 ${ratio}（対象 ${targetArea.toFixed(3)} m² ／ 設計 ${designArea.toFixed(3)} m²）${caveat}`;
}
