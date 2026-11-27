import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileInfo, openCloud, pointCloudInput } from './cloud.mjs';
import { buildVolumeGrid, VOLUME_SETTINGS } from '../../../app/v2/volume-core.js';
import { buildCompareResult, scanComparison } from '../../../app/v2/compare-core.js';
import {
    checks, comparisonBounds, comparisonCheck, comparisonCrs, comparisonLocked, diagnoseComparison,
} from '../../../app/v2/compare-diagnosis.js';

const axes = ['minE', 'minN', 'maxE', 'maxN'];
const flags = [...checks, 'acknowledged'];

export function requireComparison(a, b, confirm = {}) {
    if (!confirm || typeof confirm !== 'object' || Array.isArray(confirm)
        || Object.entries(confirm).some(([key, value]) =>
            !flags.some(flag => flag.toLowerCase() === key) || typeof value !== 'boolean')) {
        throw new Error('確認項目には true または false を指定してください。');
    }
    const confirmation = Object.fromEntries(flags.map(key => [key, confirm[key.toLowerCase()] ?? false]));
    const diagnosis = diagnoseComparison(a, b);
    if (comparisonLocked(diagnosis, confirmation)) {
        const missingConfirmations = checks.filter(key => !confirmation[key]).map(key => key.toLowerCase());
        if (diagnosis.acknowledgementRequired && !confirmation.acknowledged) missingConfirmations.push('acknowledged');
        const { blockers, warnings } = diagnosis;
        const error = new Error(['座標照合の計算ロックがかかっています。', ...blockers].join(' '));
        error.details = { blockers, warnings, missingConfirmations,
            ...(blockers.length ? { note: 'blockers がある場合は、確認では解除できません（画面でも同じ）。' } : {}) };
        throw error;
    }
    return comparisonCheck(diagnosis, confirmation);
}

async function withCloud(path, datasetKey, name, run) {
    const info = await fileInfo(path);
    const adjacent = await readFile(join(dirname(path), 'meta.json'), 'utf8').then(JSON.parse, error => {
        if (error.code !== 'ENOENT') throw error;
        return null;
    });
    const referencedFile = adjacent?.copc_file ?? (datasetKey === 'default' ? 'sample.copc.laz' : undefined);
    const meta = referencedFile === info.name ? adjacent : null;
    const { loader, copc, close } = await openCloud(path);
    try {
        const { min, max, pointCount } = copc.header;
        const valid = [...min, ...max].every(Number.isFinite) && min.every((value, i) => value <= max[i]);
        const source = meta?.copc_file === info.name && typeof meta.source_file === 'string' && meta.source_file
            ? meta.source_file : info.name;
        return await run({
            loader, wkt: copc.wkt, bounds: valid ? { min, max } : null,
            frame: meta?.frame, epsgCode: meta?.epsg, linearUnit: meta?.linear_unit,
            input: { ...pointCloudInput(info), name: name ?? source, datasetKey, points: pointCount },
        });
    } finally {
        await close();
    }
}

export async function computeComparison({ pathA, pathB, datasetA, datasetB, bounds, cellSize = 1,
    filterClass = null, densityThreshold = null, spec = null, confirm, nameA, nameB, enforceBudget = true, report }) {
    if (bounds != null && (Object.keys(bounds).length !== axes.length || !axes.every(key => Number.isFinite(bounds[key]))
        || bounds.minE >= bounds.maxE || bounds.minN >= bounds.maxN)) {
        throw new Error('bounds は E/N の最小値と、それより大きい最大値を指定してください。');
    }
    if (!Number.isFinite(cellSize) || cellSize < 0.25 || cellSize > 20) throw new Error('cellSize は 0.25〜20 m です。');
    if (filterClass !== null && (!Number.isInteger(filterClass) || filterClass < 0 || filterClass > 255)) {
        throw new Error('filterClass は 0〜255 の整数です。');
    }
    if (densityThreshold !== null && (!Number.isFinite(densityThreshold) || densityThreshold <= 0)) {
        throw new Error('densityThreshold は有限の正数です。');
    }
    return withCloud(pathA, datasetA, nameA, a => withCloud(pathB, datasetB, nameB, async b => {
        const check = requireComparison(a, b, confirm);
        const { grid, recommendedCellSize } = buildVolumeGrid(bounds ?? comparisonBounds(a.bounds, b.bounds), cellSize);
        if (!grid) {
            throw new Error('範囲に対してセル数が上限を超えます。' + (recommendedCellSize
                ? `推奨セルサイズは ${recommendedCellSize} m です。` : '範囲を縮小してください。'));
        }
        const { scopeA, scopeB, accumulator, overBudgetEpoch } = await scanComparison({
            loaderA: a.loader, loaderB: b.loader, grid, filterClass, enforceBudget, report,
        });
        if (!accumulator) {
            const { maxCandidatePoints, maxCompressedBytes } = VOLUME_SETTINGS;
            const error = new Error('候補点・圧縮バイト数が走査予算を超えました。範囲を縮小するか job_submit を使ってください。');
            error.details = { overBudgetEpoch, scope: { a: scopeA, b: scopeB, maxCandidatePoints, maxCompressedBytes } };
            throw error;
        }
        const result = buildCompareResult({
            pointCloudA: a.input, pointCloudB: b.input, crsA: comparisonCrs(a), crsB: comparisonCrs(b),
            ...check, grid, filterClass, densityThreshold, spec, enforceBudget, scopeA, scopeB,
            statistics: accumulator.finish({ densityThreshold, spec }),
        });
        return { result, grid, accumulator };
    }));
}
