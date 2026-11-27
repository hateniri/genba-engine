import { volumeDesignRatioLine } from './volume-core.js';
import { createPackagePanel } from './package-panel.js';
import { apiFetch, buildShareQuery, getShareToken, hasShareToken, requestJson as request } from './share-link.js';

const base = '/api/processing-jobs';
const activeStates = new Set(['queued', 'running', 'verifying']);
const states = {
    queued: '待ち', running: '実行中', verifying: '検証中',
    done: '完了', failed: '失敗', cancelled: '中止',
};
const stages = {
    filtering: '地表面を抽出中', classifying: '分類候補を付与中', converting: '派生 COPC に変換中',
    opening: '入力を確認中', enumerating: 'ノードを列挙中', preparing: 'セル中心を判定中',
    scanning: '点群を走査中', aggregating: '集計中', running: '点群を走査中', exporting: '成果物を書き出し中', exported: '書き出し済み',
};
const kindLabels = { volume: '自動土量', 'design-difference': '設計との差（全点走査）', 'ground-extraction': '地表面抽出', 'classification-candidates': '分類候補', 'epoch-difference': '変化検出' };
const artifactLabels = { 'volume.csv': '土量 CSV', 'classified.las': '分類付き LAS',
    'epoch-difference.csv': '比較集計 CSV', 'judgement.json': '予備判定 JSON', 'epoch-difference-cells.json': 'セル明細 JSON',
    'epoch-difference-cells.csv': 'セル明細 CSV', 'ground.las': '地表面 LAS', 'result.json': '結果 JSON' };
const boundsKeys = ['minE', 'minN', 'maxE', 'maxN'];
const decimal = (value, places = 3) => value == null ? '—' : value.toFixed(places);

const checklistLabels = {
    singleEpochMissing: '片時期セルと欠測を確認した',
    noInterpolation: '欠測を補間していないことを確認した',
    specSource: '変化閾値と出典の入力状態を確認した',
    inputsIdentified: '両時期の入力識別を確認した',
    noAlignment: '位置合わせをしていないことを確認した',
    coordinateCheck: '座標条件の確認状態を確認した',
};

function epochSummary(r, confirmation, spec) {
    const delta = (title, stats) => `${title} 平均 ${decimal(stats?.mean)} ／ 標準偏差 ${decimal(stats?.std)} ／ 最小 ${decimal(stats?.min)} ／ 最大 ${decimal(stats?.max)} m`;
    const judgement = spec?.available
        ? confirmation?.confirmedAt ? `予備判定　閾値内率 ${decimal(spec.ratePct, 2)} %` : '予備判定　チェックリストの確認待ち'
        : `予備判定なし　${spec ? spec.reason : '変化閾値・出典が未入力です。'}`;
    return [
        `対象 ${r.targetCells} ／ 両時期 ${r.bothCells} ／ Aのみ ${r.aOnlyCells} ／ Bのみ ${r.bOnlyCells} ／ 両時期欠測 ${r.noneCells} ／ 余白 ${r.marginCells} セル`,
        `欠測率 ${decimal(r.missingPct, 2)} %`,
        delta('ΔZ', r.delta), delta('密度十分セルの ΔZ', r.deltaOk),
        `増加 ${decimal(r.increase)} m³ ／ 減少 ${decimal(r.decrease)} m³ ／ 合計 ${decimal(r.total)} m³ ／ 正味 ${decimal(r.net)} m³`,
        `平均密度　時期A ${decimal(r.density.meanDensityA, 2)} ／ 時期B ${decimal(r.density.meanDensityB, 2)} 点/m²`,
        r.density.evaluated
            ? `密度閾値 ${r.density.threshold} 点/m² ／ 密度十分 ${r.density.densityOkCells} セル ／ 閾値未満 A ${r.density.belowDensityCellsA}・B ${r.density.belowDensityCellsB} セル`
            : r.density.reason,
        judgement,
    ];
}

function jsonBody(value) {
    return { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(value) };
}

function describe(job) {
    if (['ground-extraction', 'classification-candidates'].includes(job.spec.kind)) {
        const { candidatePoints, groundPoints } = job.progress ?? {};
        const stage = stages[job.stage];
        return [states[job.state], stage, candidatePoints != null && `全点 ${candidatePoints.toLocaleString()} 点`,
            groundPoints != null && `地表面 ${groundPoints.toLocaleString()} 点`].filter(Boolean).join(' ／ ');
    }
    const { completedNodes, candidateNodes, scannedPoints, pages, nodes, epoch, candidatePoints } = job.progress ?? {};
    if (job.spec.kind === 'design-difference' && job.stage === 'preparing' && candidatePoints != null) {
        return `${states[job.state]} ／ ${stages.preparing} ／ 候補 ${candidatePoints.toLocaleString()} 点`;
    }
    if (job.spec.kind === 'design-difference' && scannedPoints != null && candidatePoints != null) {
        return `${states[job.state]} ／ ${stages[job.stage] ?? ''} ／ ${scannedPoints.toLocaleString()} / ${candidatePoints.toLocaleString()} 点`;
    }
    const progress = completedNodes == null
        ? (pages == null ? '' : `、${pages} ページ／${nodes} ノード`)
        : `、${completedNodes} / ${candidateNodes} ノード／${scannedPoints.toLocaleString()} 点`;
    const epochLabel = epoch ? `時期${epoch.toUpperCase()} ` : '';
    const candidates = epoch && candidatePoints != null ? ` ／ 候補 ${candidatePoints.toLocaleString()} 点` : '';
    return `${states[job.state]}${stages[job.stage] ? ` / ${epochLabel}${stages[job.stage]}` : ''}${progress}${candidates}`;
}

function describeDiagnostics(details) {
    if (!details) return '';
    const labels = {
        blockers: '計算を止めた理由', acknowledgments: '了承が必要な警告', warnings: '警告',
        uncertain: '扱いが不明な設計項目', missingConfirmations: '不足している確認',
    };
    return Object.entries(labels).flatMap(([key, label]) =>
        (details[key] ?? []).map(item => `${label}：${item}`)).join('\n');
}

export function createDeliverPanel({ $, onProgress, getSharedSurface, getPackageInputs }) {
    const packages = getPackageInputs && createPackagePanel({ $, getInputs: getPackageInputs,
        onShowResult: ({ kind, computedAt }) => updateShareResolution({ kind, computedAt }) });
    let environment;
    let progressMessage = '';
    let selected;
    let pendingResult;
    let displayedDataset;
    let form;
    let polling = false;
    let pollTimer;
    let submission = false;
    let datasets = [];
    const resultPanel = $('deliverResult');
    const status = $('deliverStatus');
    const designChoice = $('shareDesign'), resultChoice = $('shareResult'), token = $('shareToken');
    const shareUrl = $('shareUrl'), shareCopy = $('shareCopy'), shareStatus = $('shareStatus');
    let shareDataset, shareResults = [], shareRequest = 0;
    let sharedResult;

    function renderShareResolution(lines) {
        const list = $('shareResolution');
        list.replaceChildren(...lines.map(text => {
            const row = document.createElement('li');
            row.textContent = text;
            return row;
        }));
        list.hidden = $('shareNotice').hidden = !lines.length;
        $('shareNoticeButton').textContent = lines.some(text => /できません|異なります/.test(text))
            ? '共有リンクの確認事項があります' : '共有の解決結果を見る';
    }

    function updateShareResolution({ jobId, kind, computedAt }) {
        if (!sharedResult) return;
        const { target, lines } = sharedResult;
        // Job and package results can remain visible at the same time.
        if (Boolean(target.jobId) !== Boolean(jobId)) return;
        const matches = jobId ? target.jobId === jobId
            : target.kind === kind && target.computedAt === computedAt;
        renderShareResolution(matches ? lines : []);
    }

    function updateShareUrl() {
        if (!shareDataset || environment !== 'server') {
            shareUrl.value = '';
            shareCopy.disabled = true;
            return;
        }
        const url = new URL(location.href);
        url.hash = '';
        url.search = buildShareQuery({
            dataset: shareDataset,
            design: designChoice.value ? getSharedSurface() : undefined,
            result: resultChoice.value ? shareResults[Number(resultChoice.value)] : undefined,
            token: token.value || undefined,
        });
        shareUrl.value = url.href;
        shareCopy.disabled = false;
    }

    function updateShareDesign() {
        const design = shareDataset && getSharedSurface();
        const label = design && `${design.order}: ${design.name}`;
        if ((designChoice.options[1]?.text ?? '') === (label || '')) return;
        const selected = designChoice.value;
        designChoice.replaceChildren(new Option('設計なし', ''));
        if (design) designChoice.add(new Option(label, 'design'));
        designChoice.value = design ? selected : '';
        updateShareUrl();
    }

    async function refreshShareResults() {
        const id = shareDataset;
        const requestId = ++shareRequest;
        const refreshButton = $('shareRefresh');
        refreshButton.disabled = !id || environment !== 'server';
        $('shareDataset').textContent = refreshButton.disabled ? 'サーバー保持のデータセットを開くとリンクを作成できます。' : id;
        if (refreshButton.disabled || $('deliverPanel').hidden) return;
        shareStatus.textContent = '';
        try {
            const { results } = await request(`/api/datasets/${encodeURIComponent(id)}/results`, { cache: 'no-store' });
            if (requestId !== shareRequest) return;
            const selection = resultChoice.value && shareResults[Number(resultChoice.value)];
            shareResults = results;
            resultChoice.replaceChildren(new Option('結果なし', ''), ...results.map((entry, index) =>
                new Option(`${kindLabels[entry.kind] ?? entry.kind} ／ ${entry.computedAt} ／ ${entry.confirmed ? '確認済み' : '未確認'}`, index)));
            const index = selection ? results.findIndex(entry => entry.resultPath === selection.resultPath && entry.role === selection.role) : -1;
            resultChoice.value = index < 0 ? '' : String(index);
            updateShareUrl();
        } catch (error) {
            if (requestId === shareRequest) shareStatus.textContent = `結果一覧を取得できません（${error.message}）`;
        }
    }

    for (const input of [designChoice, resultChoice, token]) input.addEventListener('input', updateShareUrl);
    $('shareRefresh').addEventListener('click', refreshShareResults);
    shareCopy.addEventListener('click', async () => {
        try {
            await navigator.clipboard.writeText(shareUrl.value);
            shareStatus.textContent = 'リンクをコピーしました。';
        } catch {
            shareUrl.select();
            shareStatus.textContent = '自動コピーできません。選択したリンクをコピーしてください。';
        }
    });

    function reportError(error) {
        status.textContent = error.message;
    }

    function artifactLink({ name, path, fileName }) {
        const label = artifactLabels[name] ?? name;
        if (!hasShareToken()) {
            const link = document.createElement('a');
            link.href = path;
            link.download = fileName;
            link.textContent = label;
            return link;
        }
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = label;
        button.onclick = async () => {
            button.disabled = true;
            try {
                const response = await apiFetch(path, { redirect: 'error' });
                if (!response.ok) throw new Error(`HTTP ${response.status}`);
                const url = URL.createObjectURL(await response.blob());
                const link = document.createElement('a');
                link.download = fileName;
                link.href = url;
                document.body.append(link);
                link.click();
                link.remove();
                setTimeout(() => URL.revokeObjectURL(url), 60_000);
            } catch (error) {
                reportError(error);
            } finally {
                button.disabled = false;
            }
        };
        return button;
    }

    function groundSourceText(source) {
        if (source.kind === 'preexisting') return '地表面の出所　入力に含まれる分類2';
        const params = Object.entries(source.params ?? {}).map(([key, value]) => `${key}=${value}`).join('、');
        const method = source.filter ? source.filter.toUpperCase() : '方式の記録なし';
        const defaults = { smooth: true, step: 0.65, threshold: 0.049, hdiff: 0.3, resolution: 1, rigidness: 3, iterations: 500 };
        const provisional = source.filter === 'csf' && Object.keys(source.params ?? {}).length === Object.keys(defaults).length
            && Object.entries(defaults).every(([key, value]) => source.params[key] === value) ? '（S13 暫定既定）' : '';
        return `地表面の出所　${source.jobId} ／ ${method}${provisional}${params ? ` ／ ${params}` : ''}`;
    }

    function renderResult(value, job) {
        updateShareResolution({ jobId: job.id });
        const { result, artifacts, confirmation: recordedReview } = value;
        const currentAdoption = value.currentAdoption ?? job.currentAdoption;
        const review = recordedReview ?? job.confirmation;
        const r = result.result;
        resultPanel.hidden = false;
        const candidate = result.kind === 'classification-candidates';
        const derived = candidate || result.kind === 'ground-extraction';
        const epoch = result.kind === 'epoch-difference';
        displayedDataset = derived ? r.derivedDataset.id : undefined;
        const confirmForm = $('deliverConfirm');
        confirmForm.hidden = (derived && job.derivedAvailable === false) || (epoch && Boolean(review?.confirmed));
        const checklist = $('deliverChecklist');
        checklist.replaceChildren();
        if (epoch && !confirmForm.hidden) {
            const { pointCloudA, pointCloudB } = result.inputs;
            if (pointCloudA.name === pointCloudB.name) {
                const warning = document.createElement('p');
                warning.textContent = '時期Aと時期Bのファイル名が同じです。入力の版とデータセットを確認してください。';
                checklist.append(warning);
            }
            const group = document.createElement('fieldset');
            const legend = document.createElement('legend');
            legend.textContent = '比較結果の確認チェックリスト';
            group.append(legend);
            for (const [key, title] of Object.entries(checklistLabels)) {
                const label = document.createElement('label');
                const box = document.createElement('input');
                box.type = 'checkbox';
                box.name = key;
                box.required = true;
                label.append(box, title);
                group.append(label);
            }
            checklist.append(group);
        }
        const classes = counts => Object.entries(counts).map(([key, n]) => `クラス ${key} ${n.toLocaleString()} 点`).join(' ／ ');
        const adoptionLabel = value => value == null ? '取得できません' : value ? '採用確認済み' : '未確認';
        const unclassified = candidate ? [0, 1].reduce((sum, code) => sum + (r.classificationBefore[code] ?? 0), 0) : 0;
        const ruleNames = { R1: '低点候補', R2: '低植生候補', R3: '中植生候補', R4: '高植生候補' };
        const ruleText = ({ id, classification, condition }) => {
            const { fromInclusive, below } = condition;
            const band = below == null ? `h ≥ ${fromInclusive}`
                : fromInclusive == null ? `h < ${below}` : `${fromInclusive} ≤ h < ${below}`;
            return `${id} ${ruleNames[id]}（分類${classification}、${band} m） ${r.ruleCounts[id].toLocaleString()} 点`;
        };
        $('deliverSummary').textContent = (result.kind === 'ground-extraction' ? [
            '地表面の判定は予備確認（参考値）です。地表面の確定は担当者の確認によって行われます。',
            `全点 ${r.totalPoints.toLocaleString()} 点 ／ 地表面 ${r.groundPoints.toLocaleString()} 点（${decimal(r.groundRatio * 100, 2)} %）`,
            `処理前　${classes(r.classificationBefore)}`,
            `処理後　${classes(r.classificationAfter)}`,
            `派生データセット　${r.derivedDataset.id}`,
        ] : candidate ? [
            '分類候補は予備確認（参考値）です。担当者が内容を確認してから採用します。',
            `全点 ${r.totalPoints.toLocaleString()} 点`,
            result.parameters.rules.map(ruleText).join(' ／ '),
            r.outsideCoveragePoints == null ? '' : `地表面の被覆外 ${r.outsideCoveragePoints.toLocaleString()} 点（うち未分類 ${r.outsideCoverageTargetPoints.toLocaleString()} 点）`,
            `処理前　${classes(r.classificationBefore)}`,
            `処理後　${classes(r.classificationAfter)}`,
            r.outsideCoverageTargetPoints > unclassified / 2 ? '警告　未分類点の過半数が地表面の被覆外です。' : '',
            ...(r.warnings ?? []).map(warning => `警告　${warning}`),
            unclassified === 0 ? '規則の対象となる未分類点がありません。'
                : Object.values(r.ruleCounts).every(count => count === 0) ? '条件に一致する分類候補はありません。' : '',
            groundSourceText(result.inputs.groundSource),
            result.inputs.groundSource.kind === 'job'
                ? `地表面の採用　実行時点 ${adoptionLabel(result.inputs.groundSource.confirmed)} ／ 現在 ${adoptionLabel(currentAdoption?.groundSource?.confirmed)}` : '',
            `分類候補の採用　実行時点 未確認 ／ 現在 ${adoptionLabel(currentAdoption?.classificationCandidates ?? review?.confirmed ?? false)}`,
            result.inputs.viaCandidates?.length ? `経由した分類候補　${result.inputs.viaCandidates.join(' → ')}` : '',
            `派生データセット　${r.derivedDataset.id}`,
        ] : epoch ? epochSummary(r, result.confirmation, value.judgement?.summary ?? r.spec)
            : result.kind === 'design-difference' ? [
                `走査 ${r.totalPoints.toLocaleString()} 点 ／ 評価 ${r.evaluated.toLocaleString()} 点 ／ 除外 ${Object.values(r.excluded).reduce((a, b) => a + b, 0).toLocaleString()} 点 ／ 範囲外 ${r.outOfScope.toLocaleString()} 点`,
                r.mean == null ? '差を算出できる点がありません。'
                    : `平均 ${decimal(r.mean)} m ／ 母標準偏差 ${decimal(r.std)} m ／ 最小 ${decimal(r.min)} m ／ 最大 ${decimal(r.max)} m`,
                value.judgement && `予備判定（参考値）　${value.judgement.summary.outcome}`,
                ...((value.judgement?.rules ?? []).filter(rule => rule.outcome !== '対象外')
                    .map(rule => `${rule.item}　${rule.outcome} ／ ${rule.basis}`)),
                value.judgement && `設計比 ${decimal(value.judgement.grounds.scan.designRatio == null
                    ? null : value.judgement.grounds.scan.designRatio * 100, 2)} %`,
                ...(value.judgement?.grounds.coverage.reasons ?? []),
            ] : [
            `上側 ${decimal(r.above)} m³ ／ 下側 ${decimal(r.below)} m³ ／ 合計 ${decimal(r.total)} m³ ／ 正味 ${decimal(r.net)} m³`,
            `対象 ${decimal(r.targetArea)} m² ／ 有効 ${decimal(r.validArea)} m² ／ 欠測 ${decimal(r.missingArea)} m² ／ 欠測率 ${decimal(r.missingPct, 2)} %`,
            ...(r.designArea == null ? [] : [volumeDesignRatioLine(r)]),
            `走査 ${r.scannedPoints.toLocaleString()} 点 ／ 使用 ${r.usedPoints.toLocaleString()} 点 ／ 除外 ${r.excludedPoints.toLocaleString()} 点`,
        ]).filter(Boolean).join('\n');
        $('deliverEvidence').textContent = JSON.stringify({
            入力の版: job.inputVersions, 入力: result.inputs, 計算条件: result.parameters, 座標の照合: result.coordinates,
        }, null, 2);
        $('deliverConfirm').querySelector('button').textContent = candidate
            ? '確認して分類候補を採用' : derived ? '確認して派生データセットを採用' : '結果を確認した';
        const confirmation = epoch ? review : result.confirmation;
        $('deliverConfirmation').textContent = confirmation?.confirmed
            ? `${derived ? '採用済み' : '確認済み'} ／ 確認者 ${confirmation.person || '—'} ／ ${new Date(confirmation.confirmedAt).toLocaleString()}`
            : '未確認';
        $('deliverArtifacts').replaceChildren(...artifacts.map(artifactLink));
        if (derived && job.derivedAvailable !== false) {
            const open = document.createElement('a');
            const key = encodeURIComponent(r.derivedDataset.id);
            const query = new URLSearchParams({ copc: `/cache/${key}/output.copc.laz` });
            if (hasShareToken()) query.set('token', getShareToken());
            open.href = `?${query}`;
            open.textContent = '派生点群を開く';
            $('deliverArtifacts').append(open);
        }
    }

    function renderSelected(job) {
        const previous = selected;
        selected = job;
        if (!job.resultPath) {
            pendingResult = undefined;
            resultPanel.hidden = true;
            return;
        }
        if (previous?.id === job.id && previous?.resultPath === job.resultPath
                && previous.confirmation?.confirmedAt === job.confirmation?.confirmedAt
                && previous.derivedAvailable === job.derivedAvailable
                && JSON.stringify(previous.currentAdoption) === JSON.stringify(job.currentAdoption)
                && (pendingResult || !resultPanel.hidden)) return pendingResult;
        resultPanel.hidden = true;
        const pending = pendingResult = request(job.resultPath).then(value => {
            if (pendingResult !== pending) return false;
            renderResult(value, selected);
            return true;
        });
        pending.catch(error => {
            if (pendingResult === pending) reportError(error);
        }).finally(() => {
            if (pendingResult === pending) pendingResult = undefined;
        });
        return pending;
    }

    function reportProgress(job) {
        const message = job ? `${kindLabels[job.spec.kind]} ${describe(job)}` : '';
        if (message === progressMessage) return;
        progressMessage = message;
        onProgress?.();
    }

    async function refresh() {
        if (environment !== 'server' || polling) return;
        clearTimeout(pollTimer);
        polling = true;
        try {
            const { jobs } = await request(base);
            const work = jobs.find(job => job.state === 'running' || job.state === 'verifying')
                ?? jobs.find(job => job.state === 'queued');
            reportProgress(work);
            const list = $('deliverJobs');
            // Keep keyboard focus while status updates.
            const rows = new Map(Array.from(list.children, row => [row.dataset.job, row]));
            let position = list.firstChild;
            for (const job of jobs) {
                let row = rows.get(job.id);
                if (!row) {
                    row = document.createElement('div');
                    row.dataset.job = job.id;
                    const open = document.createElement('button');
                    open.type = 'button';
                    open.onclick = () => {
                        resultPanel.hidden = true;
                        renderSelected(row.job);
                    };
                    const detail = document.createElement('p');
                    const cancel = document.createElement('button');
                    cancel.type = 'button';
                    cancel.textContent = '中止';
                    cancel.onclick = async () => {
                        cancel.disabled = true;
                        try {
                            await request(`${base}/${job.id}`, { method: 'DELETE' });
                            await refresh();
                        } catch (error) {
                            reportError(error);
                        } finally {
                            cancel.disabled = false;
                        }
                    };
                    row.append(open, detail, cancel);
                }
                row.job = job;
                const [open, detail, cancel] = row.children;
                const { pointCloud, pointCloudA, pointCloudB } = job.spec.inputs;
                const datasetLabel = (dataset, fallback) => datasets.find(entry => entry.id === dataset)?.label ?? fallback
                    ?? (/^[a-f0-9]{64}$/.test(dataset) ? '変換済み点群' : dataset);
                const name = pointCloud ? datasetLabel(pointCloud.dataset, job.datasetLabel)
                    : `時期A ${datasetLabel(pointCloudA.dataset, job.datasetLabel)} ／ 時期B ${datasetLabel(pointCloudB.dataset)}`;
                const label = `${kindLabels[job.spec.kind]} ／ ${name} ／ ${describe(job)}`;
                if (open.textContent !== label) open.textContent = label;
                const diagnostics = describeDiagnostics(job.errorDetails);
                detail.textContent = [job.error, diagnostics, job.outputsRemovedAt && '保持上限により成果物は削除されました。']
                    .filter(Boolean).join('\n');
                cancel.hidden = !activeStates.has(job.state);
                if (row !== position) list.insertBefore(row, position);
                position = row.nextSibling;
                rows.delete(job.id);
                if (selected?.id === job.id) renderSelected(job);
            }
            for (const row of rows.values()) row.remove();
        } catch (error) {
            reportError(error);
        } finally {
            polling = false;
            pollTimer = setTimeout(refresh, progressMessage || !$('deliverPanel').hidden ? 1000 : 5000);
        }
    }

    function setDesignOptions() {
        const current = form.elements.datasetFile.value;
        const dataset = datasets.find(entry => entry.id === form.elements.dataset.value);
        form.elements.datasetFile.replaceChildren(new Option('選択してください', ''), ...(dataset?.design_files ?? [])
            .map(name => new Option(name, name)));
        if (dataset?.design_files?.includes(current)) form.elements.datasetFile.value = current;
    }

    async function loadDatasets() {
        const [stored, cache] = await Promise.all([request('/api/datasets'), request('/api/cache')]);
        datasets = [...stored, ...cache.map(entry => ({ ...entry, id: entry.key, label: entry.source_file }))];
        const states = { confirmed: '採用確認済み', unconfirmed: '未確認' };
        for (const select of [form.elements.dataset, form.elements.datasetB]) {
            const current = select.value;
            select.replaceChildren(...datasets.map(entry => {
                const state = states[entry.confirmation];
                return new Option(state ? `${entry.label}（${state}）` : entry.label, entry.id);
            }));
            if (datasets.some(entry => entry.id === current)) select.value = current;
        }
        setDesignOptions();
    }

    async function submit(event) {
        event.preventDefault();
        if (submission) return;
        status.textContent = '';
        const fields = new FormData(form);
        const spec = { kind: fields.get('kind'), inputs: { pointCloud: { dataset: fields.get('dataset') } } };
        let options;
        if (spec.kind === 'ground-extraction') {
            const filter = fields.get('filter');
            const inputs = form.querySelector(`[data-filter="${filter}"]`).querySelectorAll('input');
            spec.parameters = {
                filter, groundOnly: fields.has('groundOnly'),
                params: Object.fromEntries([...inputs].filter(input => input.value !== '')
                    .map(input => [input.name, input.valueAsNumber])),
            };
            options = jsonBody(spec);
        } else if (spec.kind === 'classification-candidates') {
            const rules = ['lowPointBelow', 'lowVegFrom', 'lowVegBelow', 'midVegBelow']
                .filter(key => fields.get(key) !== '')
                .map(key => [key, form.elements[key].valueAsNumber]);
            spec.parameters = { hagMethod: fields.get('hagMethod'), rules: Object.fromEntries(rules) };
            options = jsonBody(spec);
        } else if (spec.kind === 'epoch-difference') {
            const optional = key => fields.get(key) === '' ? null : form.elements[key].valueAsNumber;
            const entries = boundsKeys.map(key => [key, optional('epoch' + key[0].toUpperCase() + key.slice(1))]);
            const bounds = entries.some(([, value]) => value !== null) ? Object.fromEntries(entries) : null;
            if (bounds && !Object.values(bounds).every(Number.isFinite)) {
                return reportError(new Error('範囲は 4 項目をそろえて入力してください。'));
            }
            const low = optional('specLowMm'), high = optional('specHighMm'), source = fields.get('specSource').trim();
            const hasSpec = low !== null || high !== null || source;
            if (hasSpec && (!Number.isFinite(low) || !Number.isFinite(high) || low > high || !source)) {
                return reportError(new Error('変化閾値の下限・上限と出典をそろえて入力してください。'));
            }
            spec.inputs = {
                pointCloudA: { dataset: fields.get('dataset') }, pointCloudB: { dataset: fields.get('datasetB') },
            };
            spec.parameters = {
                bounds, cellSize: optional('epochCellSize'), filterClass: optional('filterClass'),
                densityThreshold: optional('densityThreshold'), spec: hasSpec ? { low: low / 1000, high: high / 1000, source } : null,
                includeCellDetail: fields.has('includeCellDetail'),
                confirm: Object.fromEntries(['zone', 'height', 'unit', 'site', 'acknowledged'].map(key => [key, fields.has(key)])),
            };
            options = jsonBody(spec);
        } else {
            const bounds = boundsKeys.some(key => fields.get(key) !== '')
                ? Object.fromEntries(boundsKeys.map(key => [key, form.elements[key].valueAsNumber])) : null;
            if (bounds && !boundsKeys.every(key => Number.isFinite(bounds[key]))) {
                return reportError(new Error('範囲は 4 項目をそろえて入力してください。'));
            }
            const optional = key => fields.get(key) === '' ? null : form.elements[key].valueAsNumber;
            spec.parameters = {
                bounds, surface: optional('surface'),
                ...(spec.kind === 'volume'
                    ? { cellSize: form.elements.cellSize.valueAsNumber, groundClass: optional('groundClass') }
                    : { rulePack: fields.get('rulePack') || null }),
                confirm: Object.fromEntries(['coordinates', 'faces', 'warnings'].map(key => [key, fields.has(key)])),
            };
            const file = fields.get('design');
            if (file?.name) {
                const body = new FormData();
                body.append('spec', JSON.stringify(spec));
                body.append('design', file);
                options = { body };
            } else {
                const datasetFile = fields.get('datasetFile');
                if (!datasetFile) return reportError(new Error('設計 LandXML を選択または添付してください。'));
                spec.inputs.design = { datasetFile };
                options = jsonBody(spec);
            }
        }
        submission = true;
        const button = form.querySelector('button[type="submit"]');
        button.disabled = true;
        try {
            const job = await request(base, { method: 'POST', ...options });
            resultPanel.hidden = true;
            renderSelected(job);
            if (activeStates.has(job.state)) reportProgress(job);
            status.textContent = job.reused ? '同じ条件のジョブを表示しています。' : 'ジョブを投入しました。';
            await refresh();
        } catch (error) {
            reportError(error);
        } finally {
            submission = false;
            button.disabled = false;
        }
    }

    function showJobFields() {
        const { kind, filter } = form.elements;
        $('deliverDatasetLabel').textContent = kind.value === 'epoch-difference' ? '時期Aの点群' : '点群';
        for (const group of form.querySelectorAll('[data-job-kind], [data-filter]')) {
            group.hidden = group.dataset.jobKind ? !group.dataset.jobKind.split(' ').includes(kind.value)
                : kind.value !== 'ground-extraction' || group.dataset.filter !== filter.value;
            for (const field of group.querySelectorAll('input, select')) field.disabled = group.hidden;
        }
    }

    $('deliverConfirm').addEventListener('submit', async event => {
        event.preventDefault();
        const job = selected;
        const fields = new FormData(event.currentTarget);
        const person = fields.get('person').trim();
        if (!person) return reportError(new Error('確認者名を入力してください。'));
        const items = job.spec.kind === 'epoch-difference'
            ? Object.fromEntries(Object.keys(checklistLabels).map(key => [key, fields.has(key)])) : undefined;
        try {
            const value = await request(`${base}/${job.id}/confirm`, { method: 'POST', ...jsonBody({ person, dataset: displayedDataset, items }) });
            if (selected?.id === job.id) {
                pendingResult = undefined;
                renderResult({ ...value, artifacts: job.artifacts }, selected);
            }
            if (displayedDataset) await loadDatasets();
        } catch (error) {
            reportError(error);
        }
    });

    return {
        setEnvironment(value) {
            environment = value;
            packages?.setEnvironment(value);
            updateShareUrl();
            void refreshShareResults();
            if (value !== 'server') {
                $('deliverEnvironment').textContent = value === 'standalone'
                    ? '自動処理ジョブには完全版のサーバーが必要です。単体版では変換コマンドで作成した COPC を開き、画面で土量を計算できます。'
                    : '自動処理ジョブには完全版のサーバーが必要です。変換済み COPC を開き、画面で土量を計算できます。';
                return;
            }
            $('deliverEnvironment').hidden = true;
            $('deliverControls').append($('deliverFormTemplate').content.cloneNode(true));
            form = $('deliverSubmit');
            form.addEventListener('submit', submit);
            form.elements.kind.addEventListener('change', showJobFields);
            form.elements.filter.addEventListener('change', showJobFields);
            showJobFields();
            form.elements.dataset.addEventListener('change', setDesignOptions);
            form.elements.design.addEventListener('change', () => {
                if (form.elements.design.files.length) form.elements.datasetFile.value = '';
            });
            form.elements.datasetFile.addEventListener('change', () => {
                if (form.elements.datasetFile.value) form.elements.design.value = '';
            });
            loadDatasets().then(refresh).catch(reportError);
            refresh();

        },
        enter() {
            void packages?.refresh();
            if (form) loadDatasets().then(refresh).catch(reportError);
            refresh();
            void refreshShareResults();
        },
        setShareDataset(id) {
            shareDataset = id;
            packages?.setDataset(id);
            shareResults = [];
            resultChoice.replaceChildren(new Option('結果なし', ''));
            shareStatus.textContent = '';
            updateShareDesign();
            updateShareUrl();
            void refreshShareResults();
        },
        setPackage: pkg => packages?.setPackage(pkg),
        showPackageResult: (result, judgement) => packages?.showResult(result, judgement),
        showPackageReference: (pkg, reference) => packages?.showPackageReference(pkg, reference),
        updateShareDesign,
        showShareResolution(lines, target) {
            sharedResult = target ? { target, lines: [...lines] } : undefined;
            renderShareResolution(lines);
        },
        async showJob(id, isCurrent) {
            const job = await request(`${base}/${encodeURIComponent(id)}`);
            if (!isCurrent()) return;
            if (!job.resultPath) throw new Error('ジョブの結果を取得できません。');
            const displayed = renderSelected(job);
            if (displayed && !await displayed) throw new Error('別のジョブが選択されました。');
        },
        get progressMessage() { return progressMessage; },
    };
}
