import { LANDXML_SETTINGS } from './landxml.js';
import { buildCompareCells, buildCompareResult, COMPARE_CELL, scanComparison } from './compare-core.js';
import { createCompareOverlay } from './compare-overlay.js';
import { autoColorRange, diffColor } from './design-difference.js';
import { buildVolumeGrid, VOLUME_SETTINGS } from './volume-core.js';
import { downloadResult } from './result-download.js';
import { withPointCloudRevision } from './point-cloud-info.js';
import { createScanEstimate, previewHierarchy } from './scan-estimate.js';

import { checks, diagnoseComparison, comparisonLocked, comparisonCrs, comparisonCheck, comparisonBounds } from './compare-diagnosis.js';
export { diagnoseComparison, comparisonLocked } from './compare-diagnosis.js';

function identity({ datasetKey, size, lastModified, etag }) {
    return [datasetKey, size, lastModified ?? null, etag ?? null];
}

export function comparisonPair(a, b, generation) {
    const first = identity(a);
    const second = identity(b);
    return {
        pairKey: JSON.stringify([first, second, generation]),
        sameFile: JSON.stringify(first) === JSON.stringify(second),
    };
}

export function createComparePanel({ $, loader, getSource, readHeader, registry, loaderA, getView,
    requestRender, renderE57 = () => {}, onProgress = () => {} }) {
    let a, b, diagnostic, pair;
    let generation = 0;
    // 設計 §2 のとおり、確認と了承は時期 A・B の組の識別ごとに保持する。
    const confirmations = new Map();
    const confirmation = () => confirmations.get(pair?.pairKey);
    const inputs = checks.map(key => [key, $(`compareConfirm${key}`)]);
    inputs.push(['acknowledged', $('compareAcknowledge')]);
    const number = value => value.toLocaleString('ja-JP', { maximumFractionDigits: 9 });
    const interval = (min, max) => `${number(min)} ～ ${number(max)}`;
    const overlay = createCompareOverlay({ registry, requestRender });
    const field = name => $(`compare${name}`);
    const boundFields = { minE: field('MinE'), maxE: field('MaxE'), minN: field('MinN'), maxN: field('MaxN') };
    const size = field('CellSize'), suggestion = field('SuggestedSize'), range = field('Range');
    const conditionFields = [...Object.values(boundFields), size, ...['Class', 'DensityThreshold',
        'SpecLow', 'SpecHigh', 'SpecSource'].map(field)];
    const status = field('RunStatus'), output = field('Result'), legend = field('Legend'), checklist = field('Checks');
    const exportSummary = field('ExportSummary'), exportCells = field('ExportCells'), exportStatus = field('ExportStatus');
    let cellsResult = null, exporting = false;
    let phase = 'idle', progress = null, task = null, result = null, savedFingerprint = null;
    let automaticRange, rangeTimer;
    const readBounds = () => Object.fromEntries(Object.entries(boundFields).map(([key, input]) => [key, input.valueAsNumber]));
    const estimate = createScanEstimate(field('Estimate'), async signal => {
        if (!a || !b || !getView()) return;
        const { grid } = buildVolumeGrid(readBounds(), size.valueAsNumber);
        if (!grid) return;
        readComparisonOptions();
        const { scopeA, scopeB } = await scanComparison({ loaderA: previewHierarchy(loaderA, signal),
            loaderB: previewHierarchy(loader, signal), grid, signal, estimateOnly: true });
        return [{ label: '時期A ', scope: scopeA }, { label: '時期B ', scope: scopeB }];
    });

    const fingerprint = () => JSON.stringify([pair?.pairKey, confirmation(),
        ...conditionFields.map(input => [input.value, input.validity.badInput])]);
    const previous = () => result ? ' 直前の完了結果を表示しています。' : '';

    function updateExportButtons() {
        exportSummary.disabled = exporting || !result;
        exportCells.disabled = exporting || !cellsResult;
    }

    function setPhase(next, message = '', detail = null) {
        phase = next;
        progress = detail;
        if (status.textContent !== message) status.textContent = message;
        field('Run').disabled = Boolean(task);
        updateExportButtons();
        field('Cancel').hidden = $('cancelCompareGlobal').hidden = !task || task.controller.signal.aborted;
        onProgress();
    }

    function invalidate(next = 'stale') {
        if (task) {
            task.controller.abort();
            loader.stopWorkers();
        }
        task = result = cellsResult = savedFingerprint = null;
        exportStatus.textContent = '';
        clearTimeout(rangeTimer);
        range.value = '';
        suggestion.hidden = true;
        field('Display').disabled = true;
        for (const element of [output, legend, checklist]) element.replaceChildren();
        overlay.update(null);
        setPhase(next, next === 'stale' ? '再計算が必要です。' : '');
    }

    function invalidateChanged() {
        const current = fingerprint();
        if ((task && task.fingerprint !== current) || (result && savedFingerprint !== current)) invalidate();
    }

    function resetBounds() {
        const bounds = a?.bounds && b?.bounds ? comparisonBounds(a.bounds, b.bounds) : null;
        for (const [key, input] of Object.entries(boundFields)) input.value = bounds?.[key] ?? '';
        size.value = VOLUME_SETTINGS.initialCellSize;
    }

    function add(parent, value, tag = 'p') {
        const element = parent.ownerDocument.createElement(tag);
        element.textContent = value;
        parent.append(element);
        return element;
    }

    const decimal = (value, digits = 3) => value == null ? '未算出' : value.toFixed(digits);
    const signed = value => value > 0 ? `+${decimal(value)}` : decimal(value);
    const pct = value => value == null ? '未算出' : `${decimal(value, 2)}%`;
    const count = value => value == null ? '未算出' : number(value);
    const stats = values => values
        ? `${count(values.count)} 件 ／ 平均 ${signed(values.mean)} m ／ 母標準偏差 ${decimal(values.std)} m ／ 最小 ${signed(values.min)} m ／ 最大 ${signed(values.max)} m`
        : '未算出';
    const thresholds = spec => `下限 ${number(spec.low * 1000)} mm ／ 上限 ${number(spec.high * 1000)} mm ／ 出典 ${spec.source}`;

    function renderResult() {
        const { parameters: p, result: r, computedAt } = result;
        const row = value => add(output, value);
        output.replaceChildren();
        add(output, '変化の集計（予備確認（参考値））', 'h2');
        row('ΔZ = 時期B − 時期A');
        row(`対象矩形 E ${interval(p.bounds.minE, p.bounds.maxE)} ／ N ${interval(p.bounds.minN, p.bounds.maxN)} m`);
        row(`原点 E ${number(p.originE)} ／ N ${number(p.originN)} m ／ セルサイズ ${p.cellSize} m ／ 分類 ${p.pointFilter}`);
        for (const epoch of ['a', 'b']) {
            const { scannedPoints, usedPoints, excludedPoints, exclusions: e } = r.epochs[epoch];
            row(`時期${epoch.toUpperCase()}：走査 ${count(scannedPoints)} 点 ／ 使用 ${count(usedPoints)} 点 ／ 除外 ${count(excludedPoints)} 点`);
            row(`除外内訳：非有限 ${count(e.nonFinite)} ／ 対象矩形外 ${count(e.outsideBounds)} ／ 分類 ${count(e.classification)} ／ 余白セル ${count(e.margin)}`);
        }
        for (const [key, label] of [['both', '両時期'], ['aOnly', 'Aのみ'], ['bOnly', 'Bのみ'],
            ['none', '両時期欠測'], ['margin', '余白']]) {
            const cells = r[`${key}Cells`];
            const share = r.targetCells ? 100 * cells / r.targetCells : null;
            row(`${label}：${count(cells)} セル ／ ${decimal(r[`${key}Area`])} m²`
                + (key === 'margin' ? '' : ` ／ ${pct(share)}`));
        }
        row(`対象面積 ${decimal(r.targetArea)} m² ／ 有効計算面積 ${decimal(r.bothArea)} m² ／ 欠測率 ${pct(r.missingPct)}`);
        row(`ΔZ 全体：${stats(r.delta)}`);
        row(r.increase == null ? '体積変化：未算出'
            : `体積変化：増加側 ${decimal(r.increase)} m³ ／ 減少側 ${decimal(r.decrease)} m³ ／ 合計 ${decimal(r.total)} m³ ／ 正味 ${signed(r.net)} m³`);
        add(output, '密度と予備判定', 'h3');
        row('密度は標本（各時期の取得点）の密度であり、要領適合の判断には使いません。');
        const d = r.density;
        row(`密度閾値 ${d.threshold == null ? '未入力' : `${number(d.threshold)} 点/m²`}`);
        row(`平均密度（両時期セル）：時期A ${decimal(d.meanDensityA)} ／ 時期B ${decimal(d.meanDensityB)} 点/m²`);
        row(`密度閾値未満：時期A ${count(d.belowDensityCellsA)} 件 ／ 時期B ${count(d.belowDensityCellsB)} 件`);
        row(`密度十分 ${count(d.densityOkCells)} 件 ／ 判定対象外（密度不足） ${count(d.judgementExcludedCells)} 件`);
        row(`ΔZ 密度十分：${stats(r.deltaOk)}`);
        if (r.spec?.available) {
            row(thresholds(r.spec));
            row(`予備判定：閾値内率 ${pct(r.spec.ratePct)} ／ 下限超過 ${count(r.spec.belowCells)} 件 ／ 上限超過 ${count(r.spec.aboveCells)} 件`);
        } else {
            const reasons = [d.reason, !p.spec && '変化閾値と出典が揃っていません。'].filter(Boolean);
            row(`予備判定なし：${reasons.join(' ')}`);
        }
        for (const note of result.notes) row(note);
        row(`計算日時：${computedAt}`);
    }

    function renderLegend(value, manual = false) {
        legend.replaceChildren();
        add(legend, '予備確認（参考値）', 'h3');
        add(legend, 'ΔZ = 時期B − 時期A');
        const swatch = (label, color, extraClass = '') => {
            const row = add(legend, label);
            const sample = legend.ownerDocument.createElement('span');
            sample.classList.add('diff-swatch');
            if (extraClass) sample.classList.add(extraClass);
            if (color) sample.style.backgroundColor = `rgb(${color.join(',')})`;
            row.prepend(sample);
        };
        swatch(`−${value} m 時期Bが低い`, diffColor(-value, value, null));
        swatch('0 m', diffColor(0, value, null));
        swatch(`+${value} m 時期Bが高い`, diffColor(value, value, null));
        add(legend, `${manual ? '手入力' : '自動'}色幅 ${value} m。範囲外は端の色で飽和します。`);
        const { spec } = result.result;
        if (spec?.available) {
            swatch('予備判定：下限超過', diffColor(-Number.MAX_VALUE, value, spec));
            swatch('予備判定：上限超過', diffColor(Number.MAX_VALUE, value, spec));
            add(legend, '密度不足セルは段彩のみで、超過として強調しません。');
        }
        swatch('Aのみ（時期Aだけに点があるセル）', null, 'compare-a-only');
        swatch('Bのみ（時期Bだけに点があるセル）', null, 'compare-b-only');
        add(legend, '時期Aのみと時期Bのみは斜線の向きが互いに逆です。');
        const { outlineTruncated, outlineSegments, diagonalTruncated, diagonalSegments } = overlay.state();
        if (diagonalTruncated) add(legend, `斜線は先頭 ${count(diagonalSegments)} セルまで（セル番号順）に表示しています。`);
        if (outlineTruncated) {
            add(legend, outlineSegments ? `外枠線は先頭 ${count(outlineSegments / 4)} セルまで（セル番号順）に表示しています。`
                : '外枠線は表示していません。');
        }
        add(legend, '正味が正なら、全体として時期Bが高くなった側に寄っています。');
    }

    function renderChecks() {
        const { parameters, coordinates, inputs: { pointCloudA, pointCloudB }, result: r } = result;
        const items = [
            ['singleEpochMissing', `片時期セルと欠測を確認した（Aのみ ${count(r.aOnlyCells)}、Bのみ ${count(r.bOnlyCells)}、両時期欠測 ${count(r.noneCells)}、欠測率 ${pct(r.missingPct)}）`],
            ['noInterpolation', '欠測を補間していないことを確認した'],
            ['specSource', `変化閾値と出典を確認した（${parameters.spec ? thresholds(parameters.spec) : '未入力のため予備判定の表示なし'}）`],
            ['inputsIdentified', `両時期の入力識別を確認した（時期A ${pointCloudA.name}／${pointCloudA.revision}、時期B ${pointCloudB.name}／${pointCloudB.revision}）`],
            ['noAlignment', '位置合わせをしていないことを確認した'],
            ['coordinateCheck', `座標条件の確認状態を確認した（${coordinates.checkSummary}）`],
        ];
        checklist.replaceChildren();
        const fieldset = add(checklist, '', 'fieldset');
        add(fieldset, '確認チェックリスト', 'legend');
        const boxes = items.map(([key, label]) => {
            const row = add(fieldset, '', 'label');
            const input = add(row, '', 'input');
            input.type = 'checkbox';
            input.checked = result.confirmation.items[key];
            row.append(label);
            return [key, input];
        });
        fieldset.addEventListener('change', () => {
            const items = Object.fromEntries(boxes.map(([key, box]) => [key, box.checked]));
            result.confirmation = { items,
                confirmedAt: Object.values(items).every(Boolean) ? new Date().toISOString() : null };
        });
    }

    function display() {
        const available = Boolean(result?.result.spec?.available);
        const exceedOnly = field('ExceedOnly');
        exceedOnly.disabled = !available;
        if (!available) exceedOnly.checked = false;
        const showSingle = field('ShowSingle');
        showSingle.disabled = exceedOnly.checked;
        field('ExceedUnavailable').hidden = available;
        field('SingleHidden').hidden = !exceedOnly.checked;
        overlay.setDisplay({
            showSingleEpoch: showSingle.checked,
            exceedanceOnly: exceedOnly.checked, frontMost: field('FrontMost').checked,
        });
        registry.setVisible('compare-change', field('ShowMap').checked);
    }

    function optionalNumber(name) {
        const input = field(name);
        return input.value === '' && !input.validity.badInput ? null : input.valueAsNumber;
    }

    function readComparisonOptions() {
        const filterClass = optionalNumber('Class'), densityThreshold = optionalNumber('DensityThreshold');
        const low = optionalNumber('SpecLow'), high = optionalNumber('SpecHigh'), source = field('SpecSource').value.trim();
        if (filterClass != null && (!Number.isInteger(filterClass) || filterClass < 0 || filterClass > 255)) {
            throw new RangeError('分類番号は空欄または 0〜255 の整数を入力してください。');
        }
        if (densityThreshold != null && (!Number.isFinite(densityThreshold) || densityThreshold <= 0)) {
            throw new RangeError('密度閾値は有限の正数を入力してください。');
        }
        if ([low, high].some(value => value !== null && !Number.isFinite(value))
            || (low !== null && high !== null && low > high)) {
            throw new RangeError('変化閾値は有限の値を入力し、下限は上限以下にしてください。');
        }
        const spec = low !== null && high !== null && source ? { low: low / 1000, high: high / 1000, source } : null;
        return { filterClass, densityThreshold, spec };
    }

    async function run() {
        if (task) return;
        suggestion.hidden = true;
        if (comparisonLocked(diagnostic, confirmation())) {
            return setPhase('error', field('CalculationStatus').textContent + previous());
        }
        let current;
        try {
            const bounds = readBounds();
            const { grid, recommendedCellSize } = buildVolumeGrid(bounds, size.valueAsNumber);
            if (!grid) {
                suggestion.hidden = recommendedCellSize == null;
                if (!suggestion.hidden) {
                    suggestion.value = recommendedCellSize;
                    suggestion.textContent = `${recommendedCellSize} m を適用`;
                }
                throw new RangeError('セル数が上限を超えました。セルサイズを大きくするか、範囲を縮小してください。');
            }
            const { filterClass, densityThreshold, spec } = readComparisonOptions();
            estimate.cancel();
            const controller = new AbortController();
            const { signal } = controller;
            const centerOffset = getView().centerOffset;
            current = task = { controller, fingerprint: fingerprint() };
            const { scopeA, scopeB, overBudgetEpoch, accumulator } = await scanComparison({
                loaderA, loaderB: loader, grid, filterClass, signal,
                report(next, detail) {
                    if (task !== current || signal.aborted) return;
                    const { epoch, pages, nodes, completedNodes, candidateNodes, scannedPoints, candidatePoints } = detail;
                    if (next === 'scanning' && epoch === 'b' && completedNodes === 0 && scannedPoints === 0) {
                        loader.keepWorkersUntilStopped();
                    }
                    const epochLabel = epoch ? `時期${epoch.toUpperCase()} ` : '';
                    const candidates = candidatePoints == null ? '' : ` ／ 候補 ${count(candidatePoints)} 点`;
                    const message = next === 'enumerating' ? `${epochLabel}列挙中（${pages} ページ ／ ${nodes} ノード${candidates}）`
                        : next === 'scanning' ? `${epochLabel}走査中（${completedNodes} / ${candidateNodes} ノード ／ 走査 ${count(scannedPoints)} 点${candidates}）。`
                            + (epoch === 'a' ? '画面の表示更新が遅れる場合があります。' : '画面と通信が一時的に重くなる場合があります。')
                            : '集計中…';
                    setPhase(next, message + previous(), detail);
                },
            });
            if (accumulator) await new Promise(resolve => setTimeout(resolve, 0));
            if (task !== current) return;
            signal.throwIfAborted();
            if (current.fingerprint !== fingerprint()) return invalidate();
            if (overBudgetEpoch) {
                const { maxCandidatePoints, maxCompressedBytes } = VOLUME_SETTINGS;
                throw new RangeError(`走査予算を超えました（時期A ${count(scopeA.candidatePoints)} 点・${count(scopeA.compressedBytes)} バイト ／ 時期B ${count(scopeB.candidatePoints)} 点・${count(scopeB.compressedBytes)} バイト。各時期の上限 ${count(maxCandidatePoints)} 点・${count(maxCompressedBytes)} バイト）。範囲を縮小してください。`);
            }
            const statistics = accumulator.finish({ densityThreshold, spec });
            const pointCloud = cloud => ({ name: cloud.name, points: cloud.pointCount ?? cloud.points,
                datasetKey: cloud.datasetKey, etag: cloud.etag, revision: cloud.revision });
            const nextResult = buildCompareResult({
                pointCloudA: pointCloud(a), pointCloudB: pointCloud(b), crsA: comparisonCrs(a), crsB: comparisonCrs(b),
                ...comparisonCheck(diagnostic, confirmation()),
                grid, filterClass, densityThreshold, spec, scopeA, scopeB, statistics,
            });
            const nextCellsResult = buildCompareCells({ result: nextResult, grid, accumulator });
            const { cells } = nextCellsResult;
            const absolute = new Float64Array(statistics.bothCells);
            for (let i = 0, j = 0; i < cells.state.length; i++) {
                if (cells.state[i] === COMPARE_CELL.both) absolute[j++] = Math.abs(cells.deltaZ[i]);
            }
            automaticRange = autoColorRange(absolute);
            overlay.update(cells, grid, { range: automaticRange, spec, densityThreshold,
                judgementAvailable: statistics.spec?.available }, centerOffset);
            clearTimeout(rangeTimer);
            result = nextResult;
            cellsResult = nextCellsResult;
            if (!exporting) exportStatus.textContent = '';
            savedFingerprint = current.fingerprint;
            range.value = automaticRange;
            field('Display').disabled = false;
            display();
            renderResult();
            renderLegend(automaticRange);
            renderChecks();
            loader.stopWorkers();
            task = null;
            setPhase('done', '計算完了。');
        } catch (error) {
            if (current && task !== current) return;
            if (current) loader.stopWorkers();
            task = null;
            const cancelled = current?.controller.signal.aborted;
            setPhase(cancelled ? 'cancelled' : 'error', (cancelled
                ? '計算を中止しました（未完了）。' : `計算は未完了です（${error.message}）`) + previous());
        }
    }

    function cancel() {
        if (!task) return;
        task.controller.abort();
        setPhase(phase, '中止処理中。' + previous(), progress);
    }

    for (const input of conditionFields) {
        input.addEventListener('input', () => {
            suggestion.hidden = true;
            invalidateChanged();
            estimate.refresh();
        });
        input.addEventListener('change', invalidateChanged);
    }
    suggestion.addEventListener('click', () => {
        size.value = suggestion.value;
        suggestion.hidden = true;
        invalidateChanged();
        estimate.refresh();
    });
    field('Run').addEventListener('click', run);
    field('Cancel').addEventListener('click', cancel);
    $('cancelCompareGlobal').addEventListener('click', cancel);
    field('Display').addEventListener('change', display);
    range.addEventListener('input', () => {
        clearTimeout(rangeTimer);
        rangeTimer = setTimeout(() => {
            if (!result) return;
            const value = range.valueAsNumber;
            const manual = Number.isFinite(value) && value > 0;
            if (!manual) range.value = automaticRange;
            overlay.updateColors(manual ? value : automaticRange);
            renderLegend(manual ? value : automaticRange, manual);
        }, 300);
    });


    function render() {
        const blocker = diagnostic?.blockers[0];
        overlay.setGate({ allowed: !blocker, reason: blocker ?? '' });
        $('compareInputs').disabled = !a;
        $('compareInputHint').hidden = Boolean(a);
        $('compareFileInfo').hidden = !b;
        $('compareDiagnostics').hidden = !diagnostic;
        $('compareConfirmation').disabled = !diagnostic;
        $('compareAcknowledgement').hidden = !diagnostic?.acknowledgementRequired;
        for (const [key, input] of inputs) input.checked = confirmation()?.[key] ?? false;

        const details = $('compareDiagnostics');
        details.replaceChildren();
        const line = (content, tag = 'p') => {
            const element = details.ownerDocument.createElement(tag);
            element.textContent = content;
            details.append(element);
        };
        if (b) {
            const { min, max } = b.displayBounds;
            $('compareName').textContent = b.name;
            $('comparePoints').textContent = number(b.pointCount);
            $('compareBounds').textContent = `E ${interval(min[0], max[0])} ／ N ${interval(min[1], max[1])}`
                + (b.bounds ? '' : '（COPC cube による代替）');
            $('compareElevation').textContent = interval(min[2], max[2]);
            $('compareScale').textContent = b.scale.join(' / ');
            $('compareRevision').textContent = b.revision;
        }
        if (diagnostic) {
            for (const reason of diagnostic.blockers) line(reason);
            for (const warning of diagnostic.warnings) line(`警告：${warning}`);
            if (diagnostic.crsUnknown) line(`CRS不明（${diagnostic.missingWkt.join('・')}の WKT がありません）`);
            if (diagnostic.wktDifference) {
                line(`時期Aの WKT\n${a.wkt}`, 'pre');
                line(`時期Bの WKT\n${b.wkt}`, 'pre');
            }
            if (pair.sameFile) line('時期Aと時期Bに同一ファイルが選ばれています。');
            if (diagnostic.elevationRanges) {
                const percent = diagnostic.overlap === null ? '算出不可' : `${number(100 * diagnostic.overlap)}%`;
                line(`水平の重なり：${percent}。外接矩形は近似であり、重なっても座標基準の一致は保証されません。`);
                const [first, second] = diagnostic.elevationRanges;
                line(`標高区間：時期A ${interval(...first)} ／ 時期B ${interval(...second)}（空き ${number(diagnostic.elevationGap)} m）`);
                if (diagnostic.swappedOverlap >= LANDXML_SETTINGS.overlap && !diagnostic.axisSuspected) {
                    line('E/N を入れ替えても重なるため、既知点の東距・北距と変化のない場所の差で照合してください。');
                }
            }
        }
        const reason = diagnostic?.blockers[0] ?? (!a ? '先に時期Aの点群を開いてください'
            : !b ? '時期Bの点群を開いてください'
            : !checks.every(key => confirmation()?.[key]) ? '座標条件の確認が必要です'
            : '警告の了承が必要です');
        $('compareCalculationStatus').textContent = comparisonLocked(diagnostic, confirmation())
            ? `計算不可（${reason.replace(/。$/, '')}）` : '計算可（前提条件が揃いました）';
    }

    function clearB() {
        estimate.clear();
        renderE57(null);
        ++generation;
        invalidate('idle');
        loader.close();
        b = diagnostic = pair = null;
        confirmations.clear();
        resetBounds();
        for (const value of $('compareFileInfo').querySelectorAll('dd')) value.textContent = '';
    }

    function setLoadStatus(message) {
        $('compareLoadStatus').textContent = message;
    }

    function setA(cloud) {
        clearB();
        a = cloud && withPointCloudRevision(cloud);
        setLoadStatus(a ? '時期Bの点群を開いてください。' : '先に時期A（表示中の点群）を開いてください。');
        render();
    }

    async function openB(descriptor, label, datasetKey, companions) {
        try {
            if (!a) return;
            $('compareConversionNotice').textContent = '';
            clearB();
            const version = generation;
            $('compareLoadStatus').textContent = '時期Bを読み込み中…';
            render();
            try {
                const source = await getSource(descriptor);
                if (version !== generation) return;
                const { header, wkt, meta, bounds, displayBounds, frame, epsgCode, linearUnit,
                    datasetKey: resolvedKey } = await readHeader(loader, source, companions, datasetKey);
                if (version !== generation) return;
                b = withPointCloudRevision({
                    name: descriptor.url ?? label, datasetKey: resolvedKey, size: source.size, etag: source.etag ?? null,
                    lastModified: source.lastModified ?? descriptor.file?.lastModified,
                    pointCount: header.pointCount, scale: header.scale,
                    wkt, bounds, displayBounds, frame, epsgCode, linearUnit,
                });
                pair = comparisonPair(a, b, version);
                diagnostic = diagnoseComparison(a, b);
                resetBounds();
                estimate.refresh();
                renderE57(meta);
                $('compareLoadStatus').textContent = '';
            } catch (error) {
                if (version !== generation) return;
                clearB();
                $('compareLoadStatus').textContent = `時期Bの COPC を開けません（${error.message}）`;
            }
            render();
        } finally {
            companions.dispose();
        }
    }

    for (const [key, input] of inputs) {
        input.addEventListener('change', () => {
            if (!pair) return;
            confirmations.set(pair.pairKey, { ...confirmation(), [key]: input.checked });
            invalidateChanged();
            render();
        });
    }
    async function exportCsv(snapshot) {
        if (exporting || !snapshot) return;
        const exportFingerprint = savedFingerprint;
        exporting = true;
        updateExportButtons();
        exportStatus.textContent = 'CSV を出力しています…';
        try {
            // Let the browser paint the status before synchronous CSV generation.
            await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
            if (savedFingerprint === exportFingerprint) downloadResult(snapshot, exportStatus);
        } finally {
            exporting = false;
            updateExportButtons();
        }
    }

    exportSummary.addEventListener('click', () => exportCsv(result));
    exportCells.addEventListener('click', () => exportCsv(cellsResult));
    render();
    return {
        setA, openB, setLoadStatus, setBackground: overlay.setBackground,
        generation: () => generation,
        get progressMessage() { return task ? status.textContent : ''; },
        hook: {
            state: () => structuredClone({
                phase, progress, result, overlay: overlay.state(),
                cellsResult: cellsResult ? {
                    kind: cellsResult.kind, version: cellsResult.version, computedAt: cellsResult.computedAt,
                    columns: cellsResult.grid.columns, rows: cellsResult.grid.rows, targetCells: result.result.targetCells,
                } : null,
                hasB: Boolean(b), file: b ?? null, diagnostic: diagnostic ?? null,
                confirmation: Object.fromEntries(inputs.map(([key]) => [key, confirmation()?.[key] ?? false])),
                locked: comparisonLocked(diagnostic, confirmation()), pairKey: pair?.pairKey ?? null,
                sameFile: pair?.sameFile ?? false, workerCount: loader.workers.length,
            }),
            cellsResult: () => structuredClone(cellsResult),
            async fetchNodeData(key) {
                if (!b) return null;
                const nodeKey = key ?? Object.keys(loader.nodes).find(id => loader.nodes[id].pointCount);
                return nodeKey ? loader.fetchNodeData(nodeKey) : null;
            },
            stopWorkers: () => loader.stopWorkers(),
        },
    };
}
