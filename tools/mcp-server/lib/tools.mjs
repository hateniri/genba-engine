// MCP ツールの実装。いずれも読み取りと計算のみで、利用者のデータは変更しない。
// 計算は画面と同じ app/v2 コアモジュールを使い、出力は結果オブジェクト（版1）を正とする。
import { computeComparison } from './comparison.mjs';
import { open } from 'node:fs/promises';
import { Las } from 'copc';
import { submitJob, getJobStatus, getJobResult, confirmJob } from './jobs.mjs';
import { openCloud, fileInfo, pointCloudInput, loadAllPages } from './cloud.mjs';
import {
    loadDesign, selectSurface, confirmationFrom, requireCalculation, designInfo, crsFields,
} from './design.mjs';
import { extractProfile, buildSectionResult } from '../../../app/v2/profile-extract.js';
import { buildVolumeGrid, buildVolumeResult, volumeBoundsIntersection, volumeTinBounds } from '../../../app/v2/volume-core.js';
import { scanVolume } from '../../../app/v2/volume-panel.js';
import { createTinIndex } from '../../../app/v2/tin-index.js';
import {
    evaluateDiff, computeDensity, buildDiffResult, specSide,
} from '../../../app/v2/design-difference.js';
import { nodeBounds } from '../../../app/v2/rtc.js';
import { exportResult, ExportSizeError } from '../../../app/v2/result-export.js';

const text = (value, isError = false) => ({
    content: [{ type: 'text', text: value }],
    ...(isError && { isError: true }),
});
const json = value => text(JSON.stringify(value));

// 応答サイズの予算。MCP の stdio クライアントは受信バッファに上限を持つ
// （SDK の既定は 10 MiB）ため、それを超える応答は接続ごと切れてしまう。
// 段階1の走査予算と同じ考え方で、上限を超える場合は計算結果の規模を示し、
// 範囲や抽出幅を狭めて再実行するよう案内する。
const RESPONSE_BUDGET_BYTES = 8 * 1024 * 1024;

function guardResponseSize(bytes, result) {
    if (bytes <= RESPONSE_BUDGET_BYTES) return;
    const error = new Error(`結果が応答サイズの上限（${RESPONSE_BUDGET_BYTES} バイト）を超えました（約 ${bytes} バイト）。範囲や抽出幅を狭めて再実行してください。`);
    error.details = {
        estimatedBytes: bytes, budgetBytes: RESPONSE_BUDGET_BYTES, kind: result.kind,
        ...(result.kind === 'section' && {
            extractedCount: result.extractedCount, exportedCount: result.exportedCount,
        }),
    };
    throw error;
}

function errorResult(error) {
    const details = error?.details ? `\n${JSON.stringify(error.details, null, 2)}` : '';
    return text(`${error?.message ?? String(error)}${details}`, true);
}

function wrap(handler) {
    return async args => {
        try {
            return await handler(args ?? {});
        } catch (error) {
            return errorResult(error);
        }
    };
}

async function resultResponse(result, format) {
    // 設計差の JSON テキストは既存の MCP 応答。設計差のファイル出力は対象外。
    if (format === 'json' && result.kind === 'design-difference') {
        const serialized = JSON.stringify(result);
        guardResponseSize(Buffer.byteLength(serialized), result);
        return { ...text(serialized), _meta: { fileName: null, mediaType: 'application/json' } };
    }
    let output;
    try {
        output = await exportResult(result, format);
    } catch (error) {
        if (error instanceof ExportSizeError) guardResponseSize(error.bytes, result);
        throw error;
    }
    const { fileName, mediaType, parts, blob, rowCount } = output;
    const type = mediaType.split(';', 1)[0].trim().toLowerCase();
    if (!type.startsWith('text/') && type !== 'application/json' && !type.endsWith('+json')
            && type !== 'application/xml' && !type.endsWith('+xml')) {
        throw new Error(`MCP ではテキスト形式のみ出力できます（${mediaType}）。`);
    }
    const size = blob?.size ?? parts.reduce((sum, part) => sum + part.byteLength, 0);
    guardResponseSize(size, result);
    const bytes = blob ? Buffer.from(await blob.arrayBuffer()) : Buffer.concat(parts);
    const serialized = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    const _meta = { fileName, mediaType };
    if (format !== 'csv') return { ...text(serialized), _meta };
    return { _meta, content: [
        { type: 'text', text: JSON.stringify({
            fileName, mediaType, rowCount, kind: result.kind, status: result.status,
            computedAt: result.computedAt, inputs: result.inputs,
        }) },
        { type: 'text', text: serialized },
    ] };
}

function requirePath(value, name = 'path') {
    if (typeof value !== 'string' || !value) throw new Error(`${name} が必要です。`);
    return value;
}

async function openDesignAndCloud(args) {
    const info = await fileInfo(requirePath(args.path));
    const design = await loadDesign(requirePath(args.landxml, '設計 LandXML'));
    const surface = selectSurface(design, args.surface ?? null);
    const opened = await openCloud(args.path);
    const cloud = {
        wkt: opened.copc.wkt ?? null,
        bounds: { min: opened.copc.header.min, max: opened.copc.header.max },
    };
    return { info, design, surface, cloud, ...opened };
}

// 点群の情報。判定ではないため結果オブジェクトではなく、版情報を含むメタデータを返す。
export const pointcloudInfo = wrap(async args => {
    const path = requirePath(args.path);
    const info = await fileInfo(path);
    const file = {
        name: info.name, sizeBytes: info.size, etag: info.etag,
        lastModified: new Date(info.lastModified).toISOString(),
    };
    try {
        const { copc, close } = await openCloud(path);
        try {
            const { header, info: copcInfo } = copc;
            return json({
                kind: 'pointcloud-info', version: 1, file,
                format: 'COPC（LAS 1.4）',
                pointCount: header.pointCount,
                bounds: { min: header.min, max: header.max },
                scale: header.scale, offset: header.offset,
                pointDataRecordFormat: header.pointDataRecordFormat,
                pointDataRecordLength: header.pointDataRecordLength,
                generatingSoftware: header.generatingSoftware,
                systemIdentifier: header.systemIdentifier,
                wkt: copc.wkt ?? null,
                gpsTimeRange: copcInfo.gpsTimeRange ?? null,
                copc: { cube: copcInfo.cube, spacing: copcInfo.spacing },
            });
        } finally {
            await close();
        }
    } catch {
        // COPC として開けない場合は LAS ヘッダーだけを読む（点は読み込まない）。
    }
    const handle = await open(path, 'r');
    try {
        const bytes = new Uint8Array(Math.min(info.size, 4096));
        const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
        const header = Las.Header.parse(bytes.subarray(0, bytesRead));
        return json({
            kind: 'pointcloud-info', version: 1, file,
            format: `LAS ${header.majorVersion}.${header.minorVersion}`,
            pointCount: header.pointCount,
            bounds: { min: header.min, max: header.max },
            scale: header.scale, offset: header.offset,
            pointDataRecordFormat: header.pointDataRecordFormat,
            pointDataRecordLength: header.pointDataRecordLength,
            generatingSoftware: header.generatingSoftware,
            systemIdentifier: header.systemIdentifier,
            wkt: null,
            note: 'LAS はヘッダー情報のみ。断面・土量・設計差の計算には COPC が必要です。',
        });
    } catch {
        throw new Error('COPC としても LAS としても読み込めませんでした。');
    } finally {
        await handle.close();
    }
});

// 断面。画面の段階3（全詳細）と同じ抽出を、指定ラインに対して実行する。
export const createSectionExtract = (openPointCloud = openCloud) => wrap(async args => {
    const path = requirePath(args.path);
    const { points, halfWidthM = 1, format = 'json' } = args;
    if (!Array.isArray(points) || points.length < 2
        || points.some(point => !Array.isArray(point) || point.length !== 2 || !point.every(Number.isFinite))) {
        throw new Error('points は [E, N] の配列で2点以上を指定してください。');
    }
    if (!Number.isFinite(halfWidthM) || halfWidthM <= 0) {
        throw new Error('halfWidthM は正の数を指定してください。');
    }
    const info = await fileInfo(path);
    const { loader, copc, close } = await openPointCloud(path);
    try {
        const cube = copc.info.cube;
        const centerOffset = [(cube[0] + cube[3]) / 2, (cube[1] + cube[4]) / 2, (cube[2] + cube[5]) / 2];
        const [cE, cN] = centerOffset;
        // 画面と同じシーン相対座標（X = E − E0、Z = N0 − N）へ変換する。
        const line = points.map(([e, n]) => [e - cE, 0, cN - n]);
        const view = {
            centerOffset,
            getCachedData() { throw new Error('段階3の抽出では表示キャッシュを使いません。'); },
        };
        const sampled = await extractProfile({
            view, loader, mode: 'custom', line, stage: 3, depth: null, halfWidth: halfWidthM,
            signal: new AbortController().signal, onProgress: () => {},
        });
        const result = buildSectionResult({
            pointCloud: pointCloudInput(info), mode: 'custom', line, stage: 3, depth: null,
            halfWidth: halfWidthM, sampled,
        });
        return await resultResponse(result, format);
    } finally {
        await close();
    }
});

export const sectionExtract = createSectionExtract();

// 土量。画面の土量パネルと同じ走査（scanVolume）と結果の組み立て（buildVolumeResult）。
export const volumeCompute = wrap(async args => {
    const { cellSize = 1, groundClass = null, format = 'json' } = args;
    const { info, design, surface, cloud, loader, close } = await openDesignAndCloud(args);
    try {
        const confirmation = confirmationFrom(args);
        const diagnosis = requireCalculation(design, surface, cloud, confirmation);
        const tinBounds = volumeTinBounds(surface);
        if (!tinBounds) throw new Error('設計面の範囲を取得できません。');
        const bounds = args.bounds ?? volumeBoundsIntersection(cloud.bounds, tinBounds);
        if (!bounds) throw new Error('点群と設計の水平範囲に重なりがありません。');
        const { grid, recommendedCellSize } = buildVolumeGrid(bounds, cellSize);
        if (!grid) {
            throw new Error(`範囲に対してセル数が上限を超えます。${recommendedCellSize
                ? `推奨セルサイズは ${recommendedCellSize} m です。` : '範囲を縮小してください。'}`);
        }
        const { scope, accumulator } = await scanVolume({
            loader, grid, surface, groundClass,
            signal: new AbortController().signal, report: () => {},
        });
        if (!accumulator) {
            const error = new Error(`候補点・圧縮バイト数が走査予算を超えました（${scope.candidatePoints} 点 ／ ${scope.compressedBytes} バイト）。範囲を縮小してください。`);
            error.details = { scope };
            throw error;
        }
        const result = buildVolumeResult({
            surface,
            pointCloud: pointCloudInput(info),
            design: designInfo(design, surface),
            ...crsFields(diagnosis, cloud.wkt),
            checkSummary: diagnosis.acknowledgments.length ? '警告あり・了承済み' : '一致',
            check: { diagnosis, ...confirmation },
            grid, groundClass, scope, statistics: accumulator.finish(),
        });
        return await resultResponse(result, format);
    } finally {
        await close();
    }
});

function specFromArgs(args) {
    const { specLowMm, specHighMm, specSource } = args;
    if (specLowMm == null && specHighMm == null && specSource == null) return null;
    if (!Number.isFinite(specLowMm) || !Number.isFinite(specHighMm) || specLowMm > specHighMm
        || typeof specSource !== 'string' || !specSource.trim()) {
        throw new Error('規格値は specLowMm・specHighMm（mm、下限≦上限）と specSource（出典）をそろえて指定してください。');
    }
    return { low: specLowMm / 1000, high: specHighMm / 1000, source: specSource.trim() };
}

export const epochDifference = wrap(async args => {
    const { result } = await computeComparison({
        ...args, spec: specFromArgs(args), enforceBudget: true,
        pathA: requirePath(args.pathA, 'pathA'), pathB: requirePath(args.pathB, 'pathB'),
        datasetA: undefined, datasetB: undefined, report: undefined,
    });
    return resultResponse(result, args.format ?? 'json');
});

// 設計との差。画面は表示LODと全点走査を提供し、コマンド層では全詳細を対象とする（scope.lod で区別）。
// 点ごとの差は密度評価のために保持されるため、大規模な点群では bounds で範囲を絞れる。
export const designDifference = wrap(async args => {
    const { densityThreshold = 1, format = 'json' } = args;
    if (!Number.isFinite(densityThreshold) || densityThreshold < 0) {
        throw new Error('densityThreshold は0以上の数を指定してください。');
    }
    const spec = specFromArgs(args);
    const bounds = args.bounds ?? null;
    if (bounds && ![bounds.minE, bounds.minN, bounds.maxE, bounds.maxN].every(Number.isFinite)) {
        throw new Error('bounds は minE・minN・maxE・maxN をすべて指定してください。');
    }
    const { info, design, surface, cloud, loader, copc, close } = await openDesignAndCloud(args);
    try {
        const confirmation = confirmationFrom(args);
        const diagnosis = requireCalculation(design, surface, cloud, confirmation);
        const index = createTinIndex(surface);
        await loadAllPages(loader);
        const cube = copc.info.cube;
        const ids = [];
        const nodes = [];
        const min = [Infinity, Infinity, Infinity];
        const max = [-Infinity, -Infinity, -Infinity];
        for (const key of Object.keys(loader.nodes).sort()) {
            if (bounds) {
                const [e0, n0, , e1, n1] = nodeBounds(key.split('-').map(Number), cube);
                if (e1 < bounds.minE || e0 >= bounds.maxE || n1 < bounds.minN || n0 >= bounds.maxN) continue;
            }
            const data = await loader.fetchNodeData(key);
            if (!data) continue;
            let include;
            if (bounds) {
                include = new Uint8Array(data.pointCount);
                for (let i = 0; i < data.pointCount; i++) {
                    const e = data.origX[i], n = data.origY[i], u = data.origZ[i];
                    if (!(e >= bounds.minE && e < bounds.maxE && n >= bounds.minN && n < bounds.maxN)) continue;
                    include[i] = 1;
                    if (Number.isFinite(e) && Number.isFinite(n) && Number.isFinite(u)) {
                        min[0] = Math.min(min[0], e); min[1] = Math.min(min[1], n); min[2] = Math.min(min[2], u);
                        max[0] = Math.max(max[0], e); max[1] = Math.max(max[1], n); max[2] = Math.max(max[2], u);
                    }
                }
            } else {
                for (let i = 0; i < data.pointCount; i++) {
                    const e = data.origX[i], n = data.origY[i], u = data.origZ[i];
                    if (Number.isFinite(e) && Number.isFinite(n) && Number.isFinite(u)) {
                        min[0] = Math.min(min[0], e); min[1] = Math.min(min[1], n); min[2] = Math.min(min[2], u);
                        max[0] = Math.max(max[0], e); max[1] = Math.max(max[1], n); max[2] = Math.max(max[2], u);
                    }
                }
            }
            ids.push(key);
            nodes.push({
                key, origX: data.origX, origY: data.origY, origZ: data.origZ,
                ...(include && { include }),
            });
        }
        if (!nodes.length) throw new Error('対象範囲に点群のノードがありません。');
        const yieldControl = () => new Promise(resolve => setTimeout(resolve, 0));
        let belowLow = 0, aboveHigh = 0;
        const statistics = await evaluateDiff(index, nodes, {
            yieldControl,
            onEvaluated: spec ? d => {
                const side = specSide(d, spec);
                if (side < 0) belowLow++;
                if (side > 0) aboveHigh++;
            } : undefined,
        });
        const density = await computeDensity(index, nodes, statistics.values, {
            threshold: densityThreshold, yieldControl,
        });
        // 画面と同じ規則：密度が評価できた場合だけ規格判定（specRate）を出す。
        const emphasis = density.evaluated ? spec : null;
        const specRate = emphasis ? {
            within: statistics.evaluated - belowLow - aboveHigh, belowLow, aboveHigh,
            rate: statistics.evaluated
                ? (statistics.evaluated - belowLow - aboveHigh) / statistics.evaluated : null,
        } : null;
        const result = buildDiffResult({
            pointCloud: pointCloudInput(info),
            design: designInfo(design, surface),
            check: { diagnosis, ...confirmation },
            spec, densityThreshold,
            pointBudget: null, nodeKeys: ids, frustum: null,
            extent: Number.isFinite(min[0]) ? { min, max } : null,
            statistics, specRate, density, tinIndex: index.stats, lod: '全詳細',
        });
        return await resultResponse(result, format);
    } finally {
        await close();
    }
});

export const jobSubmit = wrap(async args => json(await submitJob(args)));
export const jobConfirm = wrap(async args => json(await confirmJob(args)));
export const jobStatus = wrap(async args => json(await getJobStatus(args)));
export const jobResult = wrap(async args => {
    const value = await getJobResult(args);
    const serialized = JSON.stringify(value);
    guardResponseSize(Buffer.byteLength(serialized), value.result);
    return text(serialized);
});
