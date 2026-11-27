import { downloadResult } from './result-download.js';
import { BUILTIN_RULE_PACK, evaluateRulePack, loadRulePackFile, parseRulePackBytes } from './rule-pack.js';

const number = new Intl.NumberFormat('ja-JP', { maximumFractionDigits: 1 });
const measurementLabels = { meanMm: '平均値', limitMm: '許容値（絶対値）',
    minMm: '最小値', maxMm: '最大値', lowMm: '下限', highMm: '上限' };

function formatReadings(measured) {
    if (!measured) return '';
    const text = Object.entries(measurementLabels).filter(([key]) => Number.isFinite(measured[key]))
        .map(([key, label]) => `${label} ${number.format(measured[key])} mm`);
    if (measured.specRate) {
        const { rate, belowLow, aboveHigh } = measured.specRate;
        if (Number.isFinite(rate)) text.push(`規格内率 ${number.format(rate * 100)}%`);
        if (Number.isFinite(belowLow)) text.push(`下限未満 ${number.format(belowLow)}件`);
        if (Number.isFinite(aboveHigh)) text.push(`上限超過 ${number.format(aboveHigh)}件`);
    }
    return text.join(' ／ ');
}

export function createRulePackPanel($, getDatasetInfo) {
    const file = $('rulePackFile'), surface = $('rulePackSurface');
    const run = $('rulePackRun'), save = $('rulePackSave');
    const status = $('rulePackStatus'), output = $('rulePackResult');
    let pack = null, result = null, judgement = null, generation = 0;

    function clearJudgement() {
        judgement = null;
        output.replaceChildren();
        save.disabled = true;
    }
    function updateRun() {
        run.disabled = !pack || !result;
    }
    function setResult(next) {
        result = next;
        clearJudgement();
        updateRun();
    }
    async function load(read) {
        const request = ++generation;
        pack = null;
        surface.replaceChildren();
        clearJudgement();
        updateRun();
        status.textContent = 'ルールパックを読み込んでいます。';
        try {
            const next = await read();
            if (generation !== request) return;
            pack = next;
            surface.append(new Option('宣言しない（最も厳しい値で判定）', ''));
            for (const type of pack.appliesTo.parameters.surfaceType) surface.append(new Option(type, type));
            const { issuer, name, edition, clause } = pack.standard;
            status.textContent = `${issuer}「${name}」（${edition}）／ ${clause} ／ パック版 ${pack.version}`;
            updateRun();
        } catch (error) {
            if (generation === request) status.textContent = `ルールパックを読み込めませんでした。 ${error.message}`;
        }
    }
    $('rulePackBuiltin').addEventListener('click', () => load(async () => {
        const response = await fetch(BUILTIN_RULE_PACK);
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        return parseRulePackBytes(await response.arrayBuffer());
    }));
    file.addEventListener('change', () => {
        const selected = file.files[0];
        if (!selected) return;
        file.value = '';
        void load(() => loadRulePackFile(selected));
    });
    surface.addEventListener('change', () => {
        clearJudgement();
        updateRun();
    });
    run.addEventListener('click', () => {
        if (!pack || !result) return;
        try {
            const { datasetKey, copcSha256 } = getDatasetInfo();
            judgement = evaluateRulePack(pack, result, {
                surfaceType: surface.value || null, datasetKey, copcSha256,
            });
        } catch (error) {
            clearJudgement();
            output.textContent = error.message;
            return;
        }
        const summary = document.createElement('p');
        summary.textContent = `${judgement.status}：${judgement.summary.outcome}`;
        const guide = document.createElement('p');
        guide.textContent = pack.judgement;
        const details = document.createElement('ul');
        for (const rule of judgement.rules.filter(entry => entry.outcome !== '対象外')) {
            const row = document.createElement('li');
            const readings = formatReadings(rule.measured);
            row.textContent = [`${rule.item}：${rule.outcome}`, rule.basis, readings, rule.note].filter(Boolean).join(' ／ ');
            details.append(row);
        }
        if (judgement.summary.counts.対象外) {
            const row = document.createElement('li');
            row.textContent = `対象外の規則 ${judgement.summary.counts.対象外}件`;
            details.append(row);
        }
        const warnings = document.createElement('ul');
        for (const warning of judgement.warnings) {
            const row = document.createElement('li');
            row.textContent = warning;
            warnings.append(row);
        }
        const grounds = document.createElement('p');
        const { scan } = judgement.grounds;
        const count = value => value == null ? '未確認' : `${number.format(value)} 点`;
        const ratio = value => value == null ? '未算出' : `${number.format(value * 100)}%`;
        const outside = value => `${count(value.count)}（${ratio(value.ratio)}）`;
        const extent = scan.extent && [scan.extent.min, scan.extent.max]
            .map(corner => corner.slice(0, 2).map(value => number.format(value)).join(', ')).join(' ～ ');
        grounds.textContent = `評価方法 ${judgement.grounds.scope.lod ?? '未確認'} ／ 走査点数 ${count(scan.totalPoints)} ／ 評価点数 ${count(scan.evaluated)} ／ 設計比 ${ratio(scan.designRatio)}`
            + ` ／ 対象範囲（E, N） ${extent ?? '未確認'} ／ 面なし ${outside(scan.noFace)} ／ 範囲外 ${outside(scan.outOfScope)}`;
        output.replaceChildren(summary, grounds, guide, details, warnings);
        save.disabled = false;
    });
    save.addEventListener('click', () => {
        if (judgement) void downloadResult(judgement, $('rulePackExportStatus'), 'json');
    });
    return { setResult, get judgement() { return judgement; } };
}
