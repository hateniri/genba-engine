import { downloadResult } from './result-download.js';
import { DIFF_SETTINGS } from './design-difference.js';
import { clearGroup } from './overlay-utils.js';
import { enumerateNodes } from './profile-extract.js';
import { createTinIndex } from './tin-index.js';
import { createScanEstimate, previewHierarchy } from './scan-estimate.js';
import { buildVolumeGrid, buildVolumeResult, volumeDesignRatioLine, createVolumeAccumulator, VOLUME_SETTINGS, volumeBoundsIntersection, volumeTinBounds } from './volume-core.js';

const maxOutlineSegments = 262_144;
const lockMessage = '計算はロック中です。設計面の座標確認と了承を行ってください。';
const pause = () => new Promise(resolve => setTimeout(resolve, 0));
const boundKeys = ['minE', 'minN', 'maxE', 'maxN'];
const isBlank = field => field.value === '' && !field.validity.badInput;

function makeOutline(accumulator, { originE, originN, cellSize }, [centerE, centerN, centerU], segments) {
    const vertices = segments * 2;
    const positions = new Float32Array(vertices * 3);
    let offset = 0;
    accumulator.forEachBoundary((x1, y1, x2, y2, z) => {
        positions[offset++] = originE - centerE + x1 * cellSize;
        positions[offset++] = z - centerU;
        positions[offset++] = centerN - originN - y1 * cellSize;
        positions[offset++] = originE - centerE + x2 * cellSize;
        positions[offset++] = z - centerU;
        positions[offset++] = centerN - originN - y2 * cellSize;
    });
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    const outline = new THREE.LineSegments(geometry,
        new THREE.LineBasicMaterial({ color: 0x00e5d4, depthTest: false, depthWrite: false }));
    outline.renderOrder = 11;
    return outline;
}

export async function scanVolume({ loader, grid, surface, groundClass, signal, report = () => {}, enforceBudget = true, estimateOnly = false }) {
    const { minE, minN, maxE, maxN } = grid.bounds;
    report('enumerating', { pages: 0, nodes: 0 });
    await pause();
    let nextYield = performance.now() + 12;
    async function yieldIfNeeded() {
        if (performance.now() >= nextYield) {
            await pause();
            nextYield = performance.now() + 12;
        }
        signal.throwIfAborted();
    }
    let lastEnumerationReport = -Infinity;
    const keys = await enumerateNodes(loader, ([left, bottom, , right, top]) => {
        const include = right >= minE && left < maxE && top >= minN && bottom < maxN;
        return { include, descend: include };
    }, {
        signal, yieldIfNeeded,
        onProgress(pages, nodes) {
            const now = performance.now();
            if (now - lastEnumerationReport >= 50) {
                report('enumerating', { pages, nodes });
                lastEnumerationReport = now;
            }
        },
    });
    let candidatePoints = 0, compressedBytes = 0;
    for (const key of keys) {
        const { pointCount, pointDataLength } = loader.nodes[key];
        candidatePoints += pointCount;
        compressedBytes += pointDataLength;
    }
    const scope = { candidateNodes: keys.length, candidatePoints, compressedBytes };
    if (estimateOnly) return { scope };
    if (enforceBudget && (candidatePoints > VOLUME_SETTINGS.maxCandidatePoints || compressedBytes > VOLUME_SETTINGS.maxCompressedBytes)) {
        return { scope };
    }
    report('preparing', scope);
    await pause();
    signal.throwIfAborted();
    const accumulator = createVolumeAccumulator(grid, createTinIndex(surface), groundClass);
    for (let i = 0; i < grid.cellCount; i++) {
        if (i % 4096 === 0) await yieldIfNeeded();
        accumulator.classifyCell(i);
    }
    let completedNodes = 0;
    const reportScan = () => report('running', { ...scope, completedNodes, scannedPoints: accumulator.scannedPoints });
    reportScan();
    await pause();
    for (const key of keys) {
        signal.throwIfAborted();
        const data = await loader.fetchNodeData(key, { signal });
        signal.throwIfAborted();
        if (!data || data.pointCount !== loader.nodes[key].pointCount) {
            throw new Error(`ノード ${key} の点を取得できませんでした。`);
        }
        for (let start = 0; start < data.pointCount; start += 4096) {
            accumulator.add(data, start, Math.min(start + 4096, data.pointCount));
            if (performance.now() >= nextYield) reportScan();
            await yieldIfNeeded();
        }
        completedNodes++;
        reportScan();
    }
    signal.throwIfAborted();
    return { scope, accumulator };
}

export function createVolumePanel({ $, scene, designPanel, getView, loader, getDatasetInfo, requestRender }) {
    const group = new THREE.Group();
    scene.add(group);
    const fields = Object.fromEntries(boundKeys.map(key => [key, $(`volume${key[0].toUpperCase()}${key.slice(1)}`)]));
    const size = $('volumeCellSize'), ground = $('volumeGroundClass');
    const csv = $('volumeCsv'), exportStatus = $('volumeExportStatus');
    const status = $('volumeStatus'), output = $('volumeResult');
    const run = $('volumeRun'), cancel = $('volumeCancel'), suggest = $('volumeSuggestedSize');
    const { minCellSize, maxCellSize, cellSizeStep, initialCellSize } = VOLUME_SETTINGS;
    size.min = minCellSize;
    size.max = maxCellSize;
    size.step = cellSizeStep;
    size.value = initialCellSize;
    let phase = 'idle', progress = null, result = null, work = null, saved = null;
    let designVersion = 0;
    let surface, tinBounds, maximumBounds, designState, syncedSurface, recommendedSize;
    let boundsOwnerSurface = null;
    const readBounds = () => Object.fromEntries(boundKeys.map(key => [key, fields[key].valueAsNumber]));
    const insideInitialBounds = bounds => maximumBounds && bounds.minE >= maximumBounds.minE
        && bounds.minN >= maximumBounds.minN && bounds.maxE <= maximumBounds.maxE && bounds.maxN <= maximumBounds.maxN;
    const readGroundClass = () => ground.value === '' && !ground.validity.badInput ? null : ground.valueAsNumber;
    const validGroundClass = value => value === null || Number.isInteger(value) && value >= 0 && value <= 255;
    const estimate = createScanEstimate($('volumeEstimate'), async signal => {
        const bounds = readBounds();
        if (!getView() || !surface?.triangles || !insideInitialBounds(bounds) || !validGroundClass(readGroundClass())) return;
        const { grid } = buildVolumeGrid(bounds, size.valueAsNumber);
        if (!grid) return;
        const { scope } = await scanVolume({ loader: previewHierarchy(loader, signal), grid, signal, estimateOnly: true });
        return [{ label: '', scope }];
    });

    function setPhase(next, message = '') {
        phase = next;
        if (status.textContent !== message) status.textContent = message;
        run.disabled = Boolean(work);
        csv.disabled = !result;
        cancel.hidden = !work || work.controller.signal.aborted;
    }

    function hideSuggestion() {
        recommendedSize = null;
        suggest.hidden = true;
    }

    function invalidate(next = 'stale') {
        work?.controller.abort();
        work = saved = result = progress = null;
        exportStatus.textContent = '';
        hideSuggestion();
        output.replaceChildren();
        clearGroup(group);
        setPhase(next, next === 'stale' ? '再計算が必要' : '');
        requestRender();
    }

    function resetBounds(nextSurface, cloudBounds) {
        const surfaceChanged = surface !== nextSurface;
        if (surfaceChanged) tinBounds = volumeTinBounds(nextSurface);
        surface = nextSurface;
        maximumBounds = volumeBoundsIntersection(cloudBounds, tinBounds);
        if (boundsOwnerSurface !== null && boundsOwnerSurface === nextSurface) {
            if (!maximumBounds) return false;
            let boundsWritten = false;
            for (const key of boundKeys) {
                if (!isBlank(fields[key])) continue;
                fields[key].value = maximumBounds[key];
                boundsWritten = true;
            }
            return boundsWritten;
        }
        for (const key of boundKeys) fields[key].value = maximumBounds?.[key] ?? '';
        boundsOwnerSurface = null;
        return true;
    }

    function fingerprint() {
        const { sha256, fileName, surfaceName, surfaceOrder, calculationLocked, diagnosis, confirmation } = designPanel.state;
        return JSON.stringify([designVersion, fileName, surfaceName, sha256, surfaceOrder, calculationLocked, diagnosis, confirmation,
            ...boundKeys.map(key => fields[key].valueAsNumber), size.valueAsNumber, ground.value]);
    }

    function sync() {
        const next = designPanel.state;
        const surfaceChanged = syncedSurface !== designPanel.surface;
        if (surfaceChanged) {
            syncedSurface = designPanel.surface;
            designVersion++;
        }
        if (surfaceChanged || designState?.diagnosis?.cloudBounds !== next.diagnosis?.cloudBounds) {
            const boundsWritten = resetBounds(designPanel.surface, next.diagnosis?.cloudBounds);
            estimate.refresh();
            if ((boundsWritten || surfaceChanged) && !work && !saved && phase !== 'idle') invalidate('idle');
        }
        if (!surfaceChanged && next === designState) return;
        designState = next;
        if ((work && work.fingerprint !== fingerprint()) || (saved && saved.fingerprint !== fingerprint())) {
            invalidate();
        } else if (!next.calculationLocked && phase === 'error' && status.textContent === lockMessage) {
            setPhase('idle');
        }
    }

    function showResult(outlineOmitted) {
        const { status, inputs: { design }, coordinates, parameters: p, result: r, computedAt } = result;
        const metres = value => value.toFixed(3);
        const cubic = value => value === null ? '未算出' : `${metres(value)} m³`;
        const formatArea = (label, key) => `${label} ${metres(r[key + 'Area'])} m²（${r[key + 'Cells']} セル）`;
        const x = r.exclusions;
        const lines = [
            `${status} ／ ${p.method}`,
            `設計ファイル ${design.name} ／ Surface ${design.surfaceName} ／ CRS ${coordinates.crs}`,
            `原点 E ${metres(p.originE)} ／ N ${metres(p.originN)} m ／ セルサイズ ${metres(p.cellSize)} m`,
            `範囲 E ${metres(p.bounds.minE)}〜${metres(p.bounds.maxE)} ／ N ${metres(p.bounds.minN)}〜${metres(p.bounds.maxN)} m`,
            `代表高 ${p.aggregation} ／ 分類 ${p.pointFilter}`,
            `走査 ${r.scannedPoints} 点 ／ 使用 ${r.usedPoints} 点 ／ 除外 ${r.excludedPoints} 点`,
            `除外内訳　範囲外 ${x.outsideBounds} ／ 分類 ${x.classification} ／ 非有限値 ${x.nonFinite} ／ 対象外セル ${x.outsideCell} ／ 曖昧セル ${x.ambiguousCell} ／ TIN 外 ${x.noFace} ／ 非表示面のみ ${x.hiddenOnly} ／ 曖昧面 ${x.ambiguousPoint}`,
            [formatArea('対象', 'target'), formatArea('有効計算', 'valid'), formatArea('欠測', 'missing')].join(' ／ '),
            `${formatArea('対象外', 'outside')} ／ ${formatArea('曖昧', 'ambiguous')} ／ ${formatArea('余白', 'margin')}`,
            `欠測率 ${r.missingPct === null ? '未算出' : r.missingPct.toFixed(2) + '%'}（${p.missingPolicy}）`,
            volumeDesignRatioLine(r),
            `設計より下 ${cubic(r.below)} ／ 設計より上 ${cubic(r.above)}`,
            `合計 ${cubic(r.total)} ／ 正味 ${cubic(r.net)}`,
            `計算日時 ${computedAt}`,
        ];
        if (outlineOmitted) lines.push('採用セルの外形は上限を超えたため表示を省略しました。');
        output.replaceChildren(...lines.map(line => {
            const element = document.createElement('div');
            element.textContent = line;
            return element;
        }));
    }

    function previous() {
        return saved ? ' 直前の結果を表示中。' : '';
    }

    function report(next, detail) {
        progress = detail;
        if (next === 'enumerating') {
            setPhase(next, `列挙中（読込済み ${detail.pages} ページ ／ ${detail.nodes} ノード）${previous()}`);
        } else if (next === 'preparing') {
            setPhase(next, `セル中心を判定中（候補 ${detail.candidatePoints} 点）${previous()}`);
        } else {
            setPhase(next, `走査中（${detail.completedNodes} / ${detail.candidateNodes} ノード ／ 検査 ${detail.scannedPoints} 点）。点群表示の更新が遅れる場合があります。${previous()}`);
        }
    }

    async function calculate(task) {
        const { controller: { signal }, grid, groundClass, surface, view } = task;
        try {
            const { scope, accumulator } = await scanVolume({
                loader, grid, groundClass, surface, signal,
                report(next, detail) { if (work === task) report(next, detail); },
            });
            sync();
            if (work !== task) return;
            signal.throwIfAborted();
            if (task.surface !== designPanel.surface || task.fingerprint !== fingerprint()) return invalidate();
            if (!accumulator) {
                work = null;
                progress = scope;
                return setPhase('error', `候補点・圧縮バイト数が走査予算を超えました（${scope.candidatePoints} 点 ／ ${scope.compressedBytes} バイト）。範囲を縮小してください。${previous()}`);
            }
            const nextResult = buildVolumeResult({ ...task, scope, statistics: accumulator.finish() });
            let segments = 0;
            accumulator.forEachBoundary(() => { segments++; });
            const outlineOmitted = segments > maxOutlineSegments;
            clearGroup(group);
            if (segments && !outlineOmitted) group.add(makeOutline(accumulator, grid, view.centerOffset, segments));
            result = nextResult;
            exportStatus.textContent = '';
            saved = { fingerprint: task.fingerprint };
            showResult(outlineOmitted);
            work = null;
            setPhase('done', '計算完了。');
            requestRender();
        } catch (error) {
            if (work !== task) return;
            work = null;
            progress = null;
            setPhase(signal.aborted ? 'cancelled' : 'error',
                (signal.aborted ? '計算を中止しました（未完了）。' : `計算は未完了です（${error.message}）。`) + previous());
        }
    }

    function start() {
        sync();
        if (work) return;
        hideSuggestion();
        progress = null;
        const view = getView();
        if (!surface?.triangles) return setPhase('error', '設計 LandXML を読み込んでください。');
        if (!view) return setPhase('error', '点群を読み込んでください。');
        if (designState.calculationLocked) return setPhase('error', lockMessage);
        const bounds = readBounds();
        try {
            const { grid, recommendedCellSize } = buildVolumeGrid(bounds, size.valueAsNumber);
            if (!insideInitialBounds(bounds)) {
                throw new RangeError('点群と設計が重なる初期範囲内で指定してください。');
            }
            if (!grid) {
                recommendedSize = recommendedCellSize;
                suggest.hidden = recommendedSize === null;
                if (!suggest.hidden) suggest.textContent = `${recommendedSize} m を適用`;
                const guide = recommendedSize === null
                    ? `最大 ${maxCellSize} m でも収まりません。範囲を縮小してください。`
                    : `推奨セルサイズ ${recommendedSize} m を適用するか、範囲を縮小してください。`;
                return setPhase('error', `セル数が上限（${DIFF_SETTINGS.maxDensityCells}）を超えました。${guide}${previous()}`);
            }
            const groundClass = readGroundClass();
            if (!validGroundClass(groundClass)) {
                throw new RangeError('地表クラスは空欄または 0〜255 の整数を入力してください。');
            }
            const { diagnosis, confirmation, fileName, sha256, surfaceName, surfaceOrder } = designState;
            const { cloudCode, inputCode, cloudWkt, acknowledgments } = diagnosis;
            const code = cloudCode ?? inputCode;
            estimate.cancel();
            work = {
                view, surface, grid, groundClass, controller: new AbortController(), fingerprint: fingerprint(),
                pointCloud: getDatasetInfo(),
                design: { name: fileName, sha256, surfaceName, surfaceIndex: surfaceOrder },
                crs: code == null ? cloudWkt ?? '不明' : /^\d+$/.test(code) ? `EPSG:${code}` : String(code),
                crsSource: cloudCode != null ? '点群' : inputCode != null ? '設計' : cloudWkt != null ? '点群' : null,
                checkSummary: acknowledgments.length ? '警告あり・了承済み' : '一致',
                check: { diagnosis, ...confirmation },
            };
            void calculate(work);
        } catch (error) {
            setPhase('error', error.message + previous());
        }
    }

    run.addEventListener('click', start);
    csv.addEventListener('click', () => {
        if (result) downloadResult(result, exportStatus);
    });
    cancel.addEventListener('click', () => {
        if (!work) return;
        work.controller.abort();
        setPhase(phase, '中止処理中。' + previous());
    });
    const inputChanged = () => {
        estimate.refresh();
        const active = work ?? saved;
        if (!active || active.fingerprint !== fingerprint()) invalidate(active ? 'stale' : 'idle');
    };
    for (const field of Object.values(fields)) {
        field.addEventListener('input', () => {
            if (boundKeys.every(key => isBlank(fields[key]))) {
                boundsOwnerSurface = null;
                resetBounds(designPanel.surface, designPanel.state?.diagnosis?.cloudBounds);
            } else {
                boundsOwnerSurface = designPanel.surface ?? null;
            }
        });
    }
    for (const field of [...Object.values(fields), size, ground]) field.addEventListener('input', inputChanged);
    suggest.addEventListener('click', () => {
        if (recommendedSize === null) return;
        size.value = recommendedSize;
        inputChanged();
    });
    return {
        tick: sync,
        beginDataset() {
            estimate.clear();
            boundsOwnerSurface = null;
            resetBounds(undefined, null);
            designState = syncedSurface = undefined;
            invalidate('idle');
        },
        hook: { state: () => structuredClone({ phase, progress, result }) },
    };
}
