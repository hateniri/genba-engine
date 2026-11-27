import { previewHierarchy } from './scan-estimate.js';
import { insideVolumeBounds } from './volume-core.js';
import { createRulePackPanel } from './rule-pack-panel.js';
import { enumerateNodes } from './profile-extract.js';
import { recordPointCloud } from './point-cloud-info.js';
import { createTinIndex, TIN_INDEX_SETTINGS } from './tin-index.js';

export const DIFF_SETTINGS = Object.freeze({ maxDensityCells: 1_000_000, sampleMax: 4096, specEpsilon: 1e-9 });

const noValidCells = '有効セル（中心が有効面上の 1 m 格子）がありません。';

export function specSide(d, spec) {
    const eps = DIFF_SETTINGS.specEpsilon;
    return d < spec.low - eps ? -1 : d > spec.high + eps ? 1 : 0;
}

export function diffColorInto(out, offset, d, range, spec) {
    const side = spec ? specSide(d, spec) : 0;
    if (side !== 0) {
        out[offset] = side < 0 ? 200 : 255;
        out[offset + 1] = 0;
        out[offset + 2] = side < 0 ? 160 : 0;
        return;
    }
    const amount = Math.min(1, Math.abs(d / range));
    out[offset] = Math.round(205 + (d < 0 ? -175 : 35) * amount);
    out[offset + 1] = Math.round(205 + (d < 0 ? -125 : -85) * amount);
    out[offset + 2] = Math.round(205 + (d < 0 ? 15 : -175) * amount);
}

export function diffColor(d, range, spec) {
    const rgb = new Array(3);
    diffColorInto(rgb, 0, d, range, spec);
    return rgb;
}

function createDiffAccumulator(index) {
    const excluded = { noFace: 0, hiddenOnly: 0, ambiguous: 0, nonFinite: 0 };
    const initialTests = index.candidateTests;
    let evaluated = 0, outOfScope = 0, totalPoints = 0;
    let mean = 0, m2 = 0, min = Infinity, max = -Infinity;

    function add({ origX, origY, origZ, include }, start, end, onEvaluated, bounds) {
        totalPoints += end - start;
        for (let i = start; i < end; i++) {
            if (include && include[i] === 0) {
                outOfScope++;
                continue;
            }
            const e = origX[i], n = origY[i], u = origZ[i];
            if (!Number.isFinite(e) || !Number.isFinite(n) || !Number.isFinite(u)) {
                excluded.nonFinite++;
                continue;
            }
            if (bounds && !insideVolumeBounds(bounds, e, n)) {
                outOfScope++;
                continue;
            }
            const hit = index.heightAt(e, n);
            if (hit.status !== 'ok') {
                const reason = hit.status === 'none' ? 'noFace' : hit.status === 'hidden' ? 'hiddenOnly' : 'ambiguous';
                excluded[reason]++;
                continue;
            }
            const d = u - hit.z;
            const stored = Math.fround(d);
            if (!Number.isFinite(d) || !Number.isFinite(stored)) {
                excluded.nonFinite++;
                continue;
            }
            onEvaluated(d, i, stored);
            const delta = d - mean;
            mean += delta / ++evaluated;
            m2 += delta * (d - mean);
            min = Math.min(min, d);
            max = Math.max(max, d);
        }
    }

    function finish() {
        return { evaluated, excluded, outOfScope, totalPoints, candidateTests: index.candidateTests - initialTests,
            mean: evaluated ? mean : null, std: evaluated ? Math.sqrt(m2 / evaluated) : null,
            min: evaluated ? min : null, max: evaluated ? max : null };
    }

    return { add, finish, get totalPoints() { return totalPoints; } };
}

export async function evaluateDiff(index, nodes, { signal, onProgress, yieldControl, onEvaluated } = {}) {
    const values = new Map();
    const totalPoints = nodes.reduce((sum, node) => sum + node.origX.length, 0);
    const absDoubles = new Float64Array(totalPoints);
    const acc = createDiffAccumulator(index);
    let evaluated = 0;
    signal?.throwIfAborted();
    const ordered = [...nodes].sort((a, b) => a.key < b.key ? -1 : Number(a.key > b.key));
    for (const node of ordered) {
        const differences = new Float32Array(node.origX.length).fill(NaN);
        values.set(node.key, differences);
        acc.add(node, 0, node.origX.length, (d, i, stored) => {
            differences[i] = stored;
            onEvaluated?.(d, node.key, i, stored);
            absDoubles[evaluated++] = Math.abs(d);
        });
        onProgress?.(acc.totalPoints, totalPoints);
        await yieldControl?.();
        signal?.throwIfAborted();
    }
    return { ...acc.finish(), values, absDoubles: absDoubles.subarray(0, evaluated) };
}

// Insert a closed interval into a row of sorted, disjoint intervals.
function mergeDensityInterval(row, left, right) {
    let start = 0;
    while (start < row.length && row[start][1] < left - 1) start++;
    let end = start;
    let covered = 0;
    while (end < row.length && row[end][0] <= right + 1) {
        const [first, last] = row[end++];
        left = Math.min(left, first);
        right = Math.max(right, last);
        covered += last - first + 1;
    }
    row.splice(start, end - start, [left, right]);
    return right - left + 1 - covered;
}

async function prepareDensity(index, {
    threshold = 1, maxCells = DIFF_SETTINGS.maxDensityCells, signal, yieldControl, bounds,
} = {}) {
    const candidateLimit = 4 * maxCells;
    const limits = `候補セル上限 ${candidateLimit} ／ 有効セル上限 ${maxCells}`;
    const candidateOverflow = { evaluated: false, reason: `候補セル数が上限（${limits}）を超えました。` };
    const candidates = new Map();
    let candidateCount = 0;
    signal?.throwIfAborted();
    for (const face of index.validBounds) {
        const clipped = bounds ? [Math.max(face[0], bounds.minE), Math.max(face[1], bounds.minN),
            Math.min(face[2], bounds.maxE), Math.min(face[3], bounds.maxN)] : face;
        if (clipped[0] > clipped[2] || clipped[1] > clipped[3]) continue;
        const [left, bottom, right, top] = clipped.map(Math.floor);
        if (![left, bottom, right, top].every(Number.isSafeInteger)
            || (right - left + 1) * (top - bottom + 1) > candidateLimit) return candidateOverflow;
        for (let j = bottom; j <= top; j++) {
            let row = candidates.get(j);
            if (!row) candidates.set(j, row = []);
            candidateCount += mergeDensityInterval(row, left, right);
            if (candidateCount > candidateLimit) return candidateOverflow;
            await yieldControl?.();
            signal?.throwIfAborted();
        }
    }
    const valid = new Map();
    let validCells = 0;
    let scanned = 0;
    for (const [j, row] of candidates) {
        const counts = new Map();
        for (const [left, right] of row) {
            for (let i = left; i <= right; i++) {
                if (++scanned % 4096 === 0) {
                    await yieldControl?.();
                    signal?.throwIfAborted();
                }
                if (bounds && !insideVolumeBounds(bounds, i + 0.5, j + 0.5)) continue;
                if (index.heightAt(i + 0.5, j + 0.5).status !== 'ok') continue;
                if (++validCells > maxCells) {
                    return { evaluated: false, reason: `有効セル数が上限（${limits}）を超えました。` };
                }
                counts.set(i, 0);
            }
        }
        if (counts.size) valid.set(j, counts);
        await yieldControl?.();
        signal?.throwIfAborted();
    }
    if (!validCells) return { evaluated: false, reason: noValidCells };

    let evaluated = 0, insideValidCells = 0, occupiedCells = 0, belowThresholdCells = 0;
    return {
        add(e, n) {
            evaluated++;
            const row = valid.get(Math.floor(n));
            const i = Math.floor(e);
            const count = row?.get(i);
            if (count === undefined) return;
            insideValidCells++;
            if (count === 0) {
                occupiedCells++;
                if (1 < threshold) belowThresholdCells++;
            } else if (count < threshold && count + 1 >= threshold) {
                belowThresholdCells--;
            }
            row.set(i, count + 1);
        },
        finish() {
            return { evaluated: true, pointsPerM2: insideValidCells / validCells,
                outsideValidCells: evaluated - insideValidCells, validCells,
                emptyCells: validCells - occupiedCells, belowThresholdCells, threshold };
        },
    };
}

export async function computeDensity(index, nodes, values, options = {}) {
    const density = await prepareDensity(index, options);
    if (!density.add) return density;
    for (const { key, origX, origY } of nodes) {
        const differences = values.get(key);
        if (!differences) continue;
        for (let k = 0; k < differences.length; k++) {
            if (Number.isFinite(differences[k])) density.add(origX[k], origY[k]);
        }
        await options.yieldControl?.();
        options.signal?.throwIfAborted();
    }
    return density.finish();
}

export async function estimateDesignDifferenceNodes(loader, extent, { signal, onEnumerated, yieldControl } = {}) {
    const { min: [minE, minN], max: [maxE, maxN] } = extent;
    const nodeKeys = await enumerateNodes(loader, ([left, bottom, , right, top]) => {
        const intersects = right >= minE && top >= minN && left <= maxE && bottom <= maxN;
        return { include: intersects, descend: intersects };
    }, { signal, onProgress: onEnumerated, yieldIfNeeded: yieldControl });
    return { nodeKeys, candidatePoints: nodeKeys.reduce((sum, key) => sum + loader.nodes[key].pointCount, 0) };
}

export async function scanDesignDifference({ loader, index, spec = null, densityThreshold = 1, signal,
    onProgress = () => {}, onPreparing, onEnumerated, yieldControl, bounds }) {
    if (!index.validExtent) throw new Error('設計に有効面がありません。');
    const extent = bounds ? { min: [bounds.minE, bounds.minN, index.validExtent.min[2]],
        max: [bounds.maxE, bounds.maxN, index.validExtent.max[2]] } : index.validExtent;
    const { nodeKeys, candidatePoints: total } = await estimateDesignDifferenceNodes(loader, extent,
        { signal, onEnumerated, yieldControl });
    if (!nodeKeys.length) throw new Error('設計の範囲に点群のノードがありません。');
    nodeKeys.sort();
    onPreparing?.(total);
    const prepared = await prepareDensity(index, { threshold: densityThreshold, signal, yieldControl, bounds });
    onProgress(0, total);
    const acc = createDiffAccumulator(index);
    let belowLow = 0, aboveHigh = 0;
    for (const key of nodeKeys) {
        signal?.throwIfAborted();
        const node = await loader.fetchNodeData(key, { signal });
        signal?.throwIfAborted();
        if (!node || node.origX.length !== loader.nodes[key].pointCount) {
            throw new Error(`ノード ${key} の点を取得できませんでした。`);
        }
        const accept = (d, i) => {
            prepared.add?.(node.origX[i], node.origY[i]);
            if (spec) {
                const side = specSide(d, spec);
                if (side < 0) belowLow++;
                if (side > 0) aboveHigh++;
            }
        };
        for (let start = 0; start < node.origX.length; start += 4096) {
            acc.add(node, start, Math.min(start + 4096, node.origX.length), accept, bounds);
            await yieldControl?.();
            signal?.throwIfAborted();
        }
        onProgress(acc.totalPoints, total);
    }
    signal?.throwIfAborted();
    const statistics = acc.finish();
    const density = prepared.finish?.() ?? prepared;
    const { evaluated } = statistics;
    const within = evaluated - belowLow - aboveHigh;
    const specRate = spec && density.evaluated ? { within, belowLow, aboveHigh,
        rate: evaluated ? within / evaluated : null } : null;
    return { nodeKeys, extent, statistics, density, specRate };
}

export function autoColorRange(absDoubles) {
    const count = absDoubles.length;
    if (!count) return 0.01;
    const size = Math.min(count, DIFF_SETTINGS.sampleMax);
    const sample = Array.from({ length: size }, (_, i) => absDoubles[Math.floor(i * count / size)]);
    sample.sort((a, b) => a - b);
    const p = sample[Math.ceil(0.95 * size) - 1];
    return Math.max(0.01, Math.ceil((p - 1e-9) * 100) / 100);
}

export function buildDiffResult({ pointCloud, design, check, algorithmVersion = 1, spec = null,
    densityThreshold, pointBudget, nodeKeys, frustum, extent, statistics, specRate = null, density = null, tinIndex = null,
    lod = '表示LOD',
    computedAt = new Date().toISOString() }) {
    const { evaluated, excluded, outOfScope, totalPoints, mean, std, min, max, candidateTests } = statistics;
    const { barycentricEps, heightTolerance, degenerateDet } = TIN_INDEX_SETTINGS;
    const { maxDensityCells, specEpsilon } = DIFF_SETTINGS;
    return {
        version: 1, kind: 'design-difference', status: '予備確認（参考値）',
        inputs: {
            pointCloud: recordPointCloud(pointCloud),
            design: { ...design, ...(!design.sha256 && { revision: '版不明' }) },
        },
        coordinates: { axes: 'P は Northing Easting Elevation、内部は E/N/U', unit: 'm', check },
        parameters: { algorithmVersion, direction: '鉛直差', spec, specEpsilon, densityThreshold, missingPolicy: '補間なし',
            density: { cellSize: 1, origin: [0, 0], rule: 'セル中心が有効面上',
                maxCells: maxDensityCells, candidateLimit: 4 * maxDensityCells },
            tin: { barycentricEps, heightTolerance, degenerateDet } },
        scope: { lod, pointBudget, nodeKeys, frustum, extent },
        result: { evaluated, excluded, outOfScope, ...(totalPoints !== undefined && { totalPoints }), mean, std, min, max, specRate, density, tinIndex, candidateTests },
        computedAt,
    };
}

function cameraChanged(a, b) {
    const distance = Math.hypot(...a.position.map((value, i) => value - b.position[i]));
    const dot = a.quaternion.reduce((sum, value, i) => sum + value * b.quaternion[i], 0);
    return distance > 0.01 || Math.abs(dot) < Math.cos(0.1 * Math.PI / 360)
        || a.fov !== b.fov || a.aspect !== b.aspect || a.zoom !== b.zoom;
}

function snapshotNodes(view, ids, planes) {
    const [centerE, centerN, centerU] = view.centerOffset;
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    const nodes = ids.map(key => {
        const { origX, origY, origZ } = view.cache.get(key).data;
        const include = new Uint8Array(origX.length);
        for (let i = 0; i < include.length; i++) {
            const e = origX[i], n = origY[i], u = origZ[i];
            if (!Number.isFinite(e) || !Number.isFinite(n) || !Number.isFinite(u)) {
                include[i] = 1;
                continue;
            }
            // RTC scene axes are E, U, -N.
            const x = e - centerE, y = u - centerU, z = centerN - n;
            let inside = true;
            for (const { normal, constant } of planes) {
                if (normal[0] * x + normal[1] * y + normal[2] * z + constant < 0) {
                    inside = false;
                    break;
                }
            }
            if (!inside) continue;
            include[i] = 1;
            min[0] = Math.min(min[0], e);
            min[1] = Math.min(min[1], n);
            min[2] = Math.min(min[2], u);
            max[0] = Math.max(max[0], e);
            max[1] = Math.max(max[1], n);
            max[2] = Math.max(max[2], u);
        }
        return { key, origX, origY, origZ, include };
    });
    return { nodes, extent: Number.isFinite(min[0]) ? { min, max } : null };
}

export function createDifferencePanel({ $, designPanel, getView, getCameraState, snapshotFrustum,
    getDatasetInfo, requestRender, loader, openJobs }) {
    const status = $('diffStatus'), cancel = $('diffCancel'), run = $('diffRun');
    const output = $('diffResult'), legend = $('diffLegend'), checks = $('diffChecks');
    const rangeInput = $('diffRange');
    const fullRun = $('diffFullRun'), fullCancel = $('diffFullCancel'), fullStatus = $('diffFullStatus');
    const rulePack = createRulePackPanel($, getDatasetInfo);
    const yieldControl = () => new Promise(resolve => setTimeout(resolve, 0));
    let phase = 'idle', progress = null, result = null, snapshot = null, work = null;
    let fullWork = null, fullResult = null, fullSnapshot = null, judgementSource = null;
    let colorView = null, manualRange = null, recolorFrame = null;
    let waitingSince = null, waitingTimer = null;

    const jobAdvice = $('diffJobAdvice');
    let environment, estimatedView, estimatedSurface, estimateController;
    $('diffOpenJobs').addEventListener('click', openJobs);

    function updateJobAdvice() {
        const view = getView(), surface = designPanel.surface;
        if (view === estimatedView && surface === estimatedSurface) return;
        estimatedView = view;
        estimatedSurface = surface;
        estimateController?.abort();
        jobAdvice.hidden = true;
        if (environment !== 'server' || !view || !loader.copc) return;
        const extent = surface?.triangles ? createTinIndex(surface).validExtent : null;
        if (!extent) return;
        const { signal } = estimateController = new AbortController();
        estimateDesignDifferenceNodes(previewHierarchy(loader, signal), extent, { signal }).then(({ candidatePoints }) => {
            if (!signal.aborted) jobAdvice.hidden = candidatePoints <= 10_000_000;
        }).catch(() => {
            // The estimate is advisory. The browser scan retains its normal error handling.
        });
    }

    function setPhase(next, message = '') {
        if (next === 'waiting' && phase !== 'waiting') {
            waitingSince = performance.now();
            waitingTimer = setTimeout(requestRender, 60_001);
        } else if (next !== 'waiting' && waitingTimer !== null) {
            clearTimeout(waitingTimer);
            waitingTimer = null;
        }
        phase = next;
        status.textContent = message;
        cancel.hidden = next !== 'waiting' && next !== 'running';
        run.disabled = !cancel.hidden || Boolean(fullWork);
        fullRun.disabled = !cancel.hidden || Boolean(fullWork);
    }

    function readParameters() {
        const low = $('diffSpecLow').valueAsNumber / 1000;
        const high = $('diffSpecHigh').valueAsNumber / 1000;
        const source = $('diffSpecSource').value.trim();
        const threshold = $('diffDensityThreshold').valueAsNumber;
        return {
            spec: Number.isFinite(low) && Number.isFinite(high) && low <= high && source ? { low, high, source } : null,
            densityThreshold: Number.isFinite(threshold) && threshold >= 0 ? threshold : 1,
        };
    }

    function clearColors() {
        if (colorView) getView()?.clearDiffView();
        colorView = null;
        legend.replaceChildren();
    }

    function stopWork() {
        if (!work) return;
        work.controller.abort();
        work.view.unpinNodes('design-difference');
        work = null;
    }

    function setJudgementResult(value) {
        judgementSource = value;
        rulePack.setResult(value);
    }

    function stale() {
        if (judgementSource === result) setJudgementResult(null);
        stopWork();
        clearColors();
        snapshot = null;
        progress = null;
        if (result && !output.querySelector('.diff-stale')) {
            const notice = document.createElement('div');
            notice.className = 'diff-stale';
            notice.textContent = 'この結果は再計算が必要です（参考表示）';
            output.prepend(notice);
            for (const box of checks.querySelectorAll('input[type="checkbox"]')) box.disabled = true;
        }
        if (phase !== 'error') setPhase('stale', '再計算が必要');
    }

    function cancelCalculation() {
        stopWork();
        progress = null;
        const next = snapshot ? 'done' : result ? 'stale' : 'idle';
        setPhase(next, next === 'stale' ? '再計算が必要' : '計算を中止しました。');
    }

    function fingerprint() {
        const { sha256, surfaceOrder, calculationLocked, diagnosis, confirmation } = designPanel.state;
        return [sha256, surfaceOrder, calculationLocked, designPanel.surface, JSON.stringify(diagnosis), JSON.stringify(confirmation)];
    }

    function invalid(saved) {
        const view = getView();
        return view !== saved.view || view.selectionVersion !== saved.selectionVersion
            || view.budget !== saved.pointBudget || cameraChanged(saved.camera, getCameraState())
            || fingerprint().some((value, i) => value !== saved.design[i])
            || saved.ids.some(id => !view.hasNodeData(id));
    }

    function renderLegend() {
        const { range, spec } = colorView;
        legend.textContent = `色幅 −${range} ～ +${range} m（範囲外は端の色で飽和）`;
        const items = [['設計より下', diffColor(-range, range)], ['差 0', diffColor(0, range)],
            ['設計より上', diffColor(range, range)]];
        if (spec) items.push(['下限超過', [200, 0, 160]], ['上限超過', [255, 0, 0]]);
        for (const [label, rgb] of items) {
            const item = document.createElement('span');
            const swatch = document.createElement('span');
            swatch.className = 'diff-swatch';
            swatch.style.backgroundColor = `rgb(${rgb.join(',')})`;
            item.append(swatch, label);
            legend.append(item);
        }
    }

    function renderResult(elapsed) {
        const { evaluated, excluded, outOfScope, mean, std, min, max, candidateTests, density, specRate, tinIndex } = result.result;
        const { pointCloud, design } = result.inputs;
        const { spec } = result.parameters;
        const lines = [
            `設計: ${design.name} #${design.surfaceIndex} ${design.surfaceName}`,
            spec ? `規格: ${spec.low} 〜 ${spec.high} m（出典: ${spec.source}）` : '規格: 未入力',
            '方向: 鉛直差 ／ 欠測の補間なし',
            `索引: 有効面 ${tinIndex.validFaces} ／ 非表示面 ${tinIndex.hiddenFaces} ／ 縮退除外 ${tinIndex.degenerateFaces}`,
        ];
        const format = value => value === null ? '未算出' : `${value.toFixed(3)} m`;
        const exclusions = `面なし ${excluded.noFace} ／ 非表示面のみ ${excluded.hiddenOnly} ／ 曖昧面 ${excluded.ambiguous} ／ 非有限値 ${excluded.nonFinite}`;
        const outside = density.outsideValidCells ?? (density.reason === noValidCells ? evaluated : '未算出');
        const densityText = (density.evaluated
            ? `点密度 ${density.pointsPerM2.toFixed(3)} 点/m² ／ 空セル数 ${density.emptyCells} ／ 閾値未満セル数 ${density.belowThresholdCells} ／ 密度閾値 ${density.threshold} 点/m²`
            : density.reason) + ` ／ 有効セル外の評価点 ${outside} 点`;
        lines.push(result.status, `評価点数 ${evaluated}`, exclusions, `視錐台外 ${outOfScope}`,
            `平均 ${format(mean)} ／ 最小 ${format(min)} ／ 最大 ${format(max)} ／ 母標準偏差 ${format(std)}`,
            `候補面の判定数 ${candidateTests} ／ 計算時間 ${elapsed.toFixed(1)} ms`);
        if (!result.parameters.spec) {
            lines.push('規格値が未入力のため、差と統計のみを表示します');
        } else if (!density.evaluated) {
            lines.push('点密度未評価のため予備判定を表示しない（差と統計のみ）');
        } else {
            const rate = specRate.rate === null ? '未算出' : `${(specRate.rate * 100).toFixed(1)}%`;
            lines.push(`規格内率 ${rate} ／ 下限超過 ${specRate.belowLow} ／ 上限超過 ${specRate.aboveHigh}`);
        }
        lines.push(densityText);
        output.replaceChildren(...lines.map(line => {
            const div = document.createElement('div');
            div.textContent = line;
            return div;
        }));
        const excludedCount = Object.values(excluded).reduce((sum, count) => sum + count, 0);
        const items = [
            `対象外点と理由別件数を確認した（${excludedCount} 点 ／ ${exclusions}）`,
            `非表示面の除外件数を確認した（${excluded.hiddenOnly} 点）`,
            `曖昧面の件数を確認した（${excluded.ambiguous} 点）`,
            `点密度と欠測（空セル数）を確認した（${densityText}）`,
            `欠測を補間していないことを確認した（${result.parameters.missingPolicy}）`,
            `規格の出典を確認した（${result.parameters.spec?.source ?? '未入力'}）`,
            `入力の版（点群・設計）を確認した（${pointCloud.name} ／ ${pointCloud.revision}、${design.name} ／ ${design.sha256 || '版不明'}）`,
        ];
        checks.replaceChildren(...items.map(text => {
            const label = document.createElement('label');
            const box = document.createElement('input');
            box.type = 'checkbox';
            label.append(box, text);
            return label;
        }));
    }

    async function calculate(task, parameters) {
        const { view, ids, frustum, controller: { signal } } = task;
        const { spec, densityThreshold } = parameters;
        const started = performance.now();
        try {
            await yieldControl();
            signal.throwIfAborted();
            const index = createTinIndex(task.design[3]);
            const { nodes, extent } = snapshotNodes(view, ids, frustum.planes);
            let belowLow = 0, aboveHigh = 0;
            const specCorrections = new Map();
            const statistics = await evaluateDiff(index, nodes, {
                signal, yieldControl,
                onProgress(processed, total) {
                    progress = { processed, total };
                    status.textContent = `計算中（${processed} / ${total} 点）`;
                },
                // Keep the inclusive limits exact even when the display attribute rounds to Float32.
                onEvaluated: spec ? (d, key, i, stored) => {
                    const side = specSide(d, spec);
                    if (side < 0) belowLow++;
                    if (side > 0) aboveHigh++;
                    if (side === specSide(stored, spec)) return;
                    if (!specCorrections.has(key)) specCorrections.set(key, new Map());
                    specCorrections.get(key).set(i, d);
                } : undefined,
            });
            if (invalid(task)) return stale();
            let lastYield = performance.now();
            const density = await computeDensity(index, nodes, statistics.values, {
                threshold: densityThreshold, signal,
                yieldControl() {
                    if (performance.now() - lastYield < 8) return;
                    return yieldControl().then(() => { lastYield = performance.now(); });
                },
            });
            if (invalid(task)) return stale();
            const emphasis = density.evaluated ? spec : null;
            const { evaluated } = statistics;
            const within = evaluated - belowLow - aboveHigh;
            const specRate = emphasis
                ? { within, belowLow, aboveHigh, rate: evaluated ? within / evaluated : null } : null;
            const range = manualRange ?? autoColorRange(statistics.absDoubles);
            const nextResult = buildDiffResult({
                ...parameters, pointCloud: task.pointCloud, design: task.designInfo, check: task.check,
                pointBudget: task.pointBudget, nodeKeys: ids, frustum, extent, statistics, specRate, density, tinIndex: index.stats,
            });
            const nextColors = { values: statistics.values, range, spec: emphasis,
                specCorrections: emphasis ? specCorrections : null };
            view.setDiffView(nextColors);
            colorView = nextColors;
            rangeInput.value = range;
            result = nextResult;
            if (!fullResult) setJudgementResult(result);
            snapshot = task;
            renderLegend();
            renderResult(performance.now() - started);
            setPhase('done', '計算完了');
        } catch (error) {
            if (work === task) setPhase('error', `計算できませんでした。 ${error.message}${result ? '（直前の結果を表示中）' : ''}`);
        } finally {
            if (work === task) {
                view.unpinNodes('design-difference');
                work = null;
            }
        }
    }

    function start() {
        if (fullWork) return;
        if (snapshot && invalid(snapshot)) stale();
        const view = getView();
        if (!designPanel.surface?.triangles || !view) return setPhase('error', '点群と設計面を読み込んでください。');
        const designState = designPanel.state;
        if (designState.calculationLocked) return setPhase('error', '計算はロック中です。設計面の座標確認と了承を行ってください。');
        const display = view.displaySnapshot();
        if (!display.ready) {
            setPhase('waiting', '読み込み待ち');
            requestRender();
            return;
        }
        const ids = display.ids.sort();
        view.pinNodes('design-difference', ids);
        if (display.bytes > view.maxBytes) {
            view.unpinNodes('design-difference');
            return setPhase('error', 'ピン留めの上限を超えました。点数予算を下げてください。');
        }
        const frustum = snapshotFrustum();
        work = {
            view, ids, frustum, camera: getCameraState(), controller: new AbortController(),
            selectionVersion: view.selectionVersion, pointBudget: view.budget, design: fingerprint(),
            pointCloud: getDatasetInfo(), check: { diagnosis: designState.diagnosis, ...designState.confirmation },
            designInfo: { name: designState.fileName, sha256: designState.sha256,
                surfaceName: designState.surfaceName, surfaceIndex: designState.surfaceOrder },
        };
        progress = { processed: 0, total: ids.reduce((sum, id) => sum + view.cache.get(id).data.origX.length, 0) };
        setPhase('running', `計算中（0 / ${progress.total} 点）`);
        void calculate(work, readParameters());
    }

    function fullInvalid(task) {
        return task.view !== getView() || fingerprint().some((value, i) => value !== task.design[i]);
    }

    function updateFullControls() {
        fullCancel.hidden = !fullWork;
        run.disabled = fullRun.disabled = Boolean(fullWork) || !cancel.hidden;
    }

    function invalidateFull(message = '全点走査は再計算が必要です。') {
        if (!fullWork && !fullResult) return;
        fullWork?.controller.abort();
        fullWork = null;
        if (judgementSource === fullResult) setJudgementResult(null);
        fullSnapshot = fullResult = null;
        fullStatus.textContent = message;
        updateFullControls();
    }

    async function startFull() {
        if (fullWork || !cancel.hidden) return;
        const view = getView();
        const designState = designPanel.state;
        if (!view || !designPanel.surface?.triangles || designState.calculationLocked) {
            fullStatus.textContent = '点群と設計面を読み込み、設計面の座標確認と了承を行ってください。';
            return;
        }
        const parameters = readParameters();
        const task = fullWork = { view, design: fingerprint(), controller: new AbortController() };
        const { signal } = task.controller;
        const { fileName, sha256, surfaceName, surfaceOrder, diagnosis, confirmation } = designState;
        const pointCloud = getDatasetInfo();
        const started = performance.now();
        let lastYield = started, lastReport = -Infinity;
        fullStatus.textContent = '全点走査の準備中（点群の階層と有効セルを確認）';
        updateFullControls();
        try {
            await yieldControl();
            signal.throwIfAborted();
            const index = createTinIndex(task.design[3]);
            const scan = await scanDesignDifference({
                loader, index, ...parameters, signal,
                async yieldControl() {
                    if (performance.now() - lastYield < 12) return;
                    await yieldControl();
                    lastYield = performance.now();
                },
                onEnumerated(pages, nodes) {
                    if (performance.now() - lastReport < 100) return;
                    lastReport = performance.now();
                    fullStatus.textContent = `全点走査の準備中（階層 ${pages.toLocaleString()} ページ ／ 候補 ${nodes.toLocaleString()} ノード）`;
                },
                onProgress(processed, total) {
                    if (processed && processed !== total && performance.now() - lastReport < 100) return;
                    lastReport = performance.now();
                    fullStatus.textContent = `全点走査中（${processed.toLocaleString()} / ${total.toLocaleString()} 点）`;
                },
            });
            if (fullWork !== task) return;
            if (fullInvalid(task)) return invalidateFull();
            fullResult = buildDiffResult({
                ...parameters, ...scan, pointCloud, check: { diagnosis, ...confirmation },
                design: { name: fileName, sha256, surfaceName, surfaceIndex: surfaceOrder },
                lod: '全詳細', pointBudget: null, frustum: null, tinIndex: index.stats,
            });
            fullSnapshot = task;
            setJudgementResult(fullResult);
            fullStatus.textContent = `全点走査完了（${scan.statistics.totalPoints.toLocaleString()} 点 ／ ${((performance.now() - started) / 1000).toFixed(2)} 秒）。ルールパックで予備判定できます。`;
        } catch (error) {
            if (fullWork === task) fullStatus.textContent = `全点走査を完了できませんでした。 ${error.message}`;
        } finally {
            if (fullWork === task) {
                fullWork = null;
                updateFullControls();
            }
        }
    }

    fullRun.addEventListener('click', startFull);
    fullCancel.addEventListener('click', () => invalidateFull('全点走査を中止しました。'));
    run.addEventListener('click', start);
    cancel.addEventListener('click', cancelCalculation);
    for (const id of ['diffSpecLow', 'diffSpecHigh', 'diffSpecSource', 'diffDensityThreshold']) {
        $(id).addEventListener('input', () => {
            invalidateFull();
            if (result) stale();
            else if (phase === 'running' || phase === 'waiting') cancelCalculation();
        });
    }
    rangeInput.addEventListener('input', () => {
        const range = rangeInput.valueAsNumber;
        manualRange = Number.isFinite(range) && range >= 0.01 ? range : null;
        if (!manualRange || !colorView || recolorFrame !== null) return;
        recolorFrame = requestAnimationFrame(() => {
            recolorFrame = null;
            if (!manualRange || !colorView || colorView.range === manualRange) return;
            colorView = { ...colorView, range: manualRange };
            getView()?.setDiffView(colorView);
            renderLegend();
        });
    });

    return {
        setEnvironment(value) {
            environment = value;
            estimatedView = undefined;
            updateJobAdvice();
        },
        tick() {
            updateJobAdvice();
            if ((fullWork && fullInvalid(fullWork)) || (fullSnapshot && fullInvalid(fullSnapshot))) invalidateFull();
            if ((work && invalid(work)) || (snapshot && invalid(snapshot))) stale();
            if (phase === 'waiting') {
                if (performance.now() - waitingSince > 60_000) {
                    setPhase('error', '読み込みが完了しません。通信状態を確認して再試行してください。');
                } else if (getView()?.displaySnapshot().ready) start();
            }
        },
        beginDataset() {
            stopWork();
            clearColors();
            invalidateFull('');
            fullStatus.textContent = '';
            snapshot = result = progress = null;
            setJudgementResult(null);
            output.replaceChildren();
            checks.replaceChildren();
            if (recolorFrame !== null) cancelAnimationFrame(recolorFrame);
            recolorFrame = manualRange = null;
            rangeInput.value = '';
            setPhase('idle');
        },
        hook: { state: () => structuredClone({ phase, progress, result, fullResult }),
            judgement: () => structuredClone(rulePack.judgement) },
    };
}
