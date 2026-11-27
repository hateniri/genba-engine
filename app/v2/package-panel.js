import { downloadResult } from './result-download.js';
import { resultFormats } from './result-export.js';
import { FORMAT_VERSION } from './package-source.js';
import { requestJson } from './share-link.js';

const labels = {
    judgement: '予備判定', section: '断面', volume: '土量', 'design-difference': '設計との差',
    'epoch-difference': '比較', 'epoch-difference-cells': '比較セル明細',
    'ground-extraction': '地表面抽出', 'classification-candidates': '分類候補',
};
const kindName = kind => labels[kind] ?? kind;
const describe = ({ kind, version, computedAt, execution, jobId }) => {
    const job = kind === 'design-difference' && (execution?.engine === 'server-job' || jobId);
    return `${kindName(kind)}${job ? '（全点走査）' : ''} ／ 版 ${version} ／ ${computedAt}`;
};

export function createPackagePanel({ $, getInputs, onShowResult }) {
    const opened = $('openedPackage');
    const form = $('packageCreateForm');
    const base = $('packageBase');
    const design = $('packageDesign');
    const results = $('packageCreateResults');
    const includeNotes = $('packageNotes');
    const message = $('packageCreateStatus');
    const submit = $('packageCreateSubmit');
    let environment, dataset, currentPackage, generation = 0;
    let available = [];
    let choices = [];
    let inputs;
    let pending = false;

    async function readResult(pkg, reference) {
        if (typeof reference?.fileName !== 'string' || !/^[^/\\]+\.json$/.test(reference.fileName)) {
            throw new Error('結果ファイル名が無効です。');
        }
        const bytes = await pkg.readEntry('results/' + reference.fileName);
        if (!bytes) throw new Error('結果が見つかりません。');
        const result = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
        if (result?.kind !== reference.kind || result?.version !== reference.version
                || result?.computedAt !== reference.computedAt) throw new Error('結果の種類・版・計算日時が一致しません。');
        return result;
    }

    async function comparisonJudgement(pkg, result) {
        if (!pkg || result.kind !== 'epoch-difference' || Object.hasOwn(result.result, 'spec')
                || !result.parameters?.spec) return null;
        const reference = pkg.manifest.results?.find(item => item?.kind === 'judgement'
            && item.computedAt === result.computedAt);
        if (!reference) return null;
        const judgement = await readResult(pkg, reference);
        const target = judgement.target;
        if (target?.kind !== result.kind || target.computedAt !== result.computedAt
                || !['pointCloudA', 'pointCloudB'].every(role =>
                    target[role]?.revision === result.inputs[role].revision
                    && target[role]?.datasetKey === result.inputs[role].datasetKey)) return null;
        return judgement.summary;
    }

    async function writeResult(pkg, result, format, judgement) {
        const spec = format === 'csv' && (judgement?.summary ?? await comparisonJudgement(pkg, result));
        if (format === 'csv' && result.kind === 'epoch-difference' && result.confirmation?.confirmedAt
                && !Object.hasOwn(result.result, 'spec') && result.parameters?.spec && !spec) {
            throw new Error('確認済みの比較に対応する予備判定 JSON が見つかりません。');
        }
        const output = spec ? { ...result, result: { ...result.result, spec } } : result;
        if (!pkg || currentPackage === pkg) return downloadResult(output, $('packageOpenStatus'), format);
    }

    function showResult(result, judgement, pkg) {
        const detail = $('packageResultDetail');
        detail.hidden = false;
        $('packageResultTitle').textContent = describe(result);
        const details = judgement ? { result: result.result, judgement }
            : result.kind === 'judgement' ? result : result.result ?? result.summary ?? result;
        $('packageResultJson').textContent = JSON.stringify(details, null, 2);
        const actions = $('packageResultFormats');
        actions.replaceChildren();
        for (const format of resultFormats(result)) {
            const button = document.createElement('button');
            button.type = 'button';
            if (format === 'csv') button.id = 'packageResultCsv';
            if (format === 'json') button.id = 'packageResultJsonDownload';
            button.textContent = `${format.toUpperCase()} を書き出す`;
            button.onclick = async () => {
                try {
                    await writeResult(pkg, result, format, judgement);
                } catch (error) {
                    $('packageOpenStatus').textContent = error.message;
                }
            };
            actions.append(button, ' ');
        }
        onShowResult?.(result);
    }

    async function setPackage(pkg) {
        currentPackage = pkg;
        $('packageResultDetail').hidden = true;
        opened.hidden = !pkg;
        if (!pkg) return;
        const { manifest } = pkg;
        const cloud = manifest.dataset;
        const provenance = manifest.provenance ?? {};
        $('packageSummary').textContent = [cloud.name ?? cloud.id, Number.isFinite(cloud.pointCount)
            ? `${cloud.pointCount.toLocaleString()} 点` : '', provenance.sourceFile, provenance.acquisition]
            .filter(Boolean).join(' ／ ');
        $('packageNotice').textContent = [
            manifest.formatVersion > FORMAT_VERSION && `このパッケージは新しい形式です（版 ${manifest.formatVersion}）。`,
            pkg.extraEntries.length > 0 && `保持した追加ファイル ${pkg.extraEntries.join('、')}`,
        ].filter(Boolean).join(' ');
        $('packageOpenStatus').textContent = '';
        const list = $('packageOpenResults');
        list.replaceChildren();
        for (const reference of Array.isArray(manifest.results) ? manifest.results : []) {
            if (!reference || typeof reference.kind !== 'string') continue;
            const row = document.createElement('li');
            list.append(row);
            try {
                const path = 'results/' + reference.fileName;
                const deferred = pkg.deferredEntries.includes(path);
                const unsupported = pkg.unsupportedEntries.includes(path);
                if (unsupported) throw new Error('ZIP の圧縮方式に対応していません。');
                const result = deferred ? null : await readResult(pkg, reference);
                if (currentPackage !== pkg) return;
                const confirmation = reference.confirmation ?? result?.confirmation;
                row.textContent = `${describe(reference)} ／ ${confirmation?.confirmed || confirmation?.confirmedAt
                    ? '確認済み' : deferred && !confirmation ? '確認状態は読込時に取得' : '未確認'}`;
                const formats = resultFormats(result ?? reference);
                if (formats.length || (reference.kind === 'design-difference' && reference.version === 1)) {
                    const actions = [['内容を表示', item => showResult(item, undefined, pkg)], ...formats.map(format => [
                        `${format.toUpperCase()} を書き出す`, item => writeResult(pkg, item, format),
                    ])];
                    for (const [label, action] of actions) {
                        const button = document.createElement('button');
                        button.type = 'button';
                        button.textContent = label;
                        button.onclick = async () => {
                            try {
                                const item = result ?? await readResult(pkg, reference);
                                if (currentPackage === pkg) await action(item);
                            } catch (error) {
                                if (currentPackage === pkg) $('packageOpenStatus').textContent = error.message;
                            }
                        };
                        row.append(' ', button);
                    }
                } else {
                    row.append(' ／ この版では読めない結果');
                }
            } catch (error) {
                if (currentPackage !== pkg) return;
                row.textContent = `${describe(reference)} ／ この版では読めない結果（${error.message}）`;
            }
        }
    }

    async function showPackageReference(pkg, reference) {
        const match = pkg.manifest.results?.find(item => item?.kind === reference.kind && item.computedAt === reference.computedAt);
        if (!match) throw new Error('パッケージに指定された結果がありません。');
        const result = await readResult(pkg, match);
        if (currentPackage === pkg) showResult(result, undefined, pkg);
        return result;
    }

    function renderBase() {
        const previous = base.value;
        const options = [new Option('基を選択してください', '')];
        if (dataset) options.push(new Option(`データセット ${dataset}`, 'dataset:' + dataset));
        for (const pkg of available) options.push(new Option(`${pkg.dataset} ／ ${pkg.packageId}`, 'package:' + pkg.packageId));
        base.replaceChildren(...options);
        base.value = previous && options.some(option => option.value === previous) ? previous : dataset ? 'dataset:' + dataset : '';
    }

    async function refreshChoices() {
        const request = ++generation;
        const selection = base.value;
        const prefix = 'dataset:';
        const id = selection.startsWith(prefix) ? selection.slice(prefix.length) : null;
        const previous = new Set([...results.querySelectorAll('input:checked')].map(input => input.dataset.key));
        const previousDesign = design.value;
        inputs = getInputs();
        includeNotes.disabled = !inputs.annotations;
        if (!inputs.annotations) includeNotes.checked = false;
        submit.disabled = true;
        results.replaceChildren();
        design.replaceChildren(new Option(id ? '設計なし' : '元の設計を引き継ぐ', ''));
        choices = [];
        if (environment !== 'server' || !selection || pending) return;
        try {
            let listedResults = [], companions = [];
            if (id) {
                const [listed, stored, cached] = await Promise.all([
                    requestJson(`/api/datasets/${encodeURIComponent(id)}/results`),
                    requestJson('/api/datasets'), requestJson('/api/cache'),
                ]);
                listedResults = listed.results.filter(entry => entry.jobId || entry.source === 'package');
                companions = [...stored, ...cached].find(entry => (entry.id ?? entry.key) === id)?.design_files ?? [];
            }
            if (request !== generation) return;
            for (const name of companions) design.add(new Option(name, 'companion:' + name));
            if (inputs.design) design.add(new Option('セッションで読み込んだ設計', 'session'));
            if ([...design.options].some(option => option.value === previousDesign)) design.value = previousDesign;
            choices = [
                ...inputs.results.map(result => ({ key: 'session:' + result.kind, text: describe(result), source: 'session', result })),
                ...listedResults.map(result => ({
                    key: result.jobId ? 'job:' + result.jobId : 'package:' + result.fileName,
                    text: `${describe(result)} ／ ${result.confirmed ? '確認済み' : '未確認'}`,
                    spec: result.jobId ? { source: 'job', jobId: result.jobId } : { source: 'package', fileName: result.fileName },
                })),
            ];
            const retained = available.find(pkg => selection === 'package:' + pkg.packageId)?.results ?? [];
            for (const result of retained) {
                const row = document.createElement('div');
                row.textContent = `保持される結果 ／ ${describe(result)}`;
                results.append(row);
            }
            for (const [index, item] of choices.entries()) {
                const label = document.createElement('label');
                const input = document.createElement('input');
                input.type = 'checkbox';
                input.value = String(index);
                input.dataset.key = item.key;
                input.checked = previous.has(item.key);
                label.append(input, ' ' + item.text);
                results.append(label);
            }
            submit.disabled = false;
        } catch (error) {
            if (!pending && request === generation) message.textContent = error.message;
        }
    }

    async function refresh() {
        if (environment !== 'server') return;
        try {
            available = (await requestJson('/api/packages')).packages;
            renderBase();
            await refreshChoices();
        } catch (error) {
            if (!pending) message.textContent = error.message;
        }
    }

    base.addEventListener('change', refreshChoices);
    $('packageRefresh').addEventListener('click', refresh);
    form.addEventListener('submit', async event => {
        event.preventDefault();
        if (pending || submit.disabled || !base.value) return;
        const [kind, id] = base.value.split(':');
        const spec = { [kind]: id };
        const selected = [...results.querySelectorAll('input:checked')].map(input => choices[Number(input.value)]);
        if (selected.length || kind === 'dataset') {
            spec.results = selected.map(item => item.spec ?? { source: 'session', result: item.result });
        }
        if (includeNotes.checked && inputs.annotations) spec.annotations = { json: inputs.annotations };
        const designSelection = design.value;
        const originalDesign = inputs.design;
        pending = submit.disabled = true;
        message.textContent = 'パッケージを作成中です。';
        const link = $('packageDownload');
        link.hidden = true;
        try {
            if (designSelection === 'session') {
                const bytes = new Uint8Array(await originalDesign.arrayBuffer());
                let binary = '';
                for (let start = 0; start < bytes.length; start += 0x8000) {
                    binary += String.fromCharCode(...bytes.subarray(start, start + 0x8000));
                }
                spec.design = { base64: btoa(binary), fileName: originalDesign.name };
            } else if (designSelection.startsWith('companion:')) {
                spec.design = { companion: designSelection.slice('companion:'.length) };
            }
            const created = await requestJson('/api/packages', {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(spec, (_key, value) => ArrayBuffer.isView(value) ? Array.from(value) : value),
            });
            message.textContent = `${created.packageId} ／ ${created.bytes.toLocaleString()} B`;
            link.href = created.url;
            link.download = created.url.split('/').at(-1).replace(/\.zip$/i, '.gep');
            link.hidden = false;
        } catch (error) {
            message.textContent = error.message;
        } finally {
            pending = false;
            void refresh();
        }
    });

    return {
        setEnvironment(value) {
            environment = value;
            form.hidden = value !== 'server';
            $('packageCreateUnavailable').hidden = value === 'server';
        },
        setDataset(id) {
            dataset = id;
            renderBase();
            if (!$('deliverPanel').hidden) void refreshChoices();
        },
        refresh, setPackage, showResult, showPackageReference,
    };
}
