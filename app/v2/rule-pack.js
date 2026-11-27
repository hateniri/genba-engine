import { recordDatasetKey } from './point-cloud-info.js';

export const RULE_PACK_LIMIT_BYTES = 256 * 1024;
export const BUILTIN_RULE_PACK = new URL('./rule-packs/mlit-dekigata-dokou-kussaku-menkanri.json', import.meta.url);

const RESULT_KIND = 'design-difference';
const FORMAT_VERSION = 1;
const fields = ['name', 'part', 'clause', 'edition', 'issuer', 'source', 'sourceUrl', 'page', 'transcribedAt'];
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const text = value => typeof value === 'string' && value.trim().length > 0;
const list = value => Array.isArray(value) && value.length > 0 && value.every(text)
    && new Set(value).size === value.length;

export function parseRulePackBytes(bytes) {
    if (bytes.byteLength > RULE_PACK_LIMIT_BYTES) throw new Error('パックは256 KiB以下にしてください。');
    const pack = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    const errors = validateRulePack(pack);
    if (errors.length) throw new Error(errors.join(' '));
    return pack;
}

export async function loadRulePackFile(file) {
    if (file.size > RULE_PACK_LIMIT_BYTES) throw new Error('パックは256 KiB以下にしてください。');
    return parseRulePackBytes(await file.arrayBuffer());
}

export function validateRulePack(pack) {
    const errors = [];
    if (!record(pack)) return ['パックは JSON オブジェクトで指定してください。'];
    try {
        if (new TextEncoder().encode(JSON.stringify(pack)).length > RULE_PACK_LIMIT_BYTES) {
            return ['パックは256 KiB以下にしてください。'];
        }
    } catch {
        return ['パックを JSON として読み取れません。'];
    }
    if (pack.formatVersion !== FORMAT_VERSION) errors.push('対応する formatVersion は1です。');
    if (!text(pack.packId)) errors.push('packId を指定してください。');
    if (!Number.isSafeInteger(pack.version) || pack.version < 1) errors.push('version は1以上の整数にしてください。');
    if (!record(pack.standard) || fields.some(key => !text(pack.standard[key]))) {
        errors.push(`standard の項目を指定してください（${fields.join('、')}）。`);
    }
    const surfaceTypes = pack.appliesTo?.parameters?.surfaceType;
    if (!list(pack.appliesTo?.resultKinds) || pack.appliesTo.resultKinds.some(kind => kind !== RESULT_KIND)) {
        errors.push('appliesTo.resultKinds に指定できる結果種類は design-difference のみです。');
    }
    if (!list(surfaceTypes)) errors.push('appliesTo.parameters.surfaceType に面種別の一覧を指定してください。');
    if (!text(pack.judgement)) errors.push('judgement に予備判定の説明を指定してください。');
    if (!Array.isArray(pack.rules) || pack.rules.length < 1 || pack.rules.length > 200) {
        errors.push('rules は1件以上200件以下にしてください。');
    } else {
        const ids = new Set();
        for (const [index, rule] of pack.rules.entries()) {
            const name = `rules[${index}]`;
            if (!record(rule) || !text(rule.id) || !text(rule.item) || !text(rule.basis)) {
                errors.push(`${name} に id、item、basis を指定してください。`);
                continue;
            }
            if (ids.has(rule.id)) errors.push(`${name} の id が重複しています。`);
            ids.add(rule.id);
            if (Object.hasOwn(rule, 'surfaceType') && (!list(surfaceTypes) || !surfaceTypes.includes(rule.surfaceType))) {
                errors.push(`${name} の surfaceType が宣言にありません。`);
            }
            if (Object.hasOwn(rule, 'note') && typeof rule.note !== 'string') errors.push(`${name} の note は文字列にしてください。`);
            const validMean = rule.metric === 'mean' && rule.operator === 'abs<='
                && Number.isFinite(rule.limitMm) && rule.limitMm >= 0;
            const validRange = rule.metric === 'individual' && rule.operator === 'range-all'
                && Number.isFinite(rule.lowMm) && Number.isFinite(rule.highMm) && rule.lowMm <= rule.highMm;
            if (!(validMean || validRange)) errors.push(`${name} の metric、operator、規格値の組み合わせが無効です。`);
        }
    }
    if (list(surfaceTypes) && Array.isArray(pack.rules) && pack.rules.length <= 200) {
        for (const surface of surfaceTypes) {
            if (!pack.rules.some(rule => record(rule) && (rule.surfaceType === undefined || rule.surfaceType === surface))) {
                errors.push(`面種別「${surface}」に適用できる規則がありません。`);
            }
        }
    }
    const pending = [[pack, 'パック', false]];
    const visited = new Set();
    while (pending.length) {
        const [value, path, basis] = pending.pop();
        if (typeof value === 'string' && [...value].length > (basis ? 1000 : 200)) {
            errors.push(`${path} は${basis ? 1000 : 200}字以下にしてください。`);
        } else if (value !== null && typeof value === 'object' && !visited.has(value)) {
            visited.add(value);
            for (const [key, child] of Object.entries(value)) {
                if ([...key].length > 200) errors.push(`${path} に200字を超える項目名があります。`);
                pending.push([child, `${path}.${key}`, key === 'basis' && /^パック\.rules\.\d+$/.test(path)]);
            }
        }
    }
    return errors;
}

const outcomes = ['不適合', '判定材料不足', '判定材料なし', '適合', '対象外'];

function evaluateRule(rule, result, applies, epsilonMm) {
    const entry = { ruleId: rule.id, item: rule.item, outcome: '対象外', measured: null,
        basis: rule.basis, note: rule.note ?? '' };
    if (!applies) return entry;
    const { mean, min, max, specRate } = result.result ?? {};
    entry.outcome = '判定材料なし';
    if (rule.metric === 'mean' && Number.isFinite(mean)) {
        const meanMm = mean * 1000;
        entry.measured = { meanMm, limitMm: rule.limitMm };
        entry.outcome = Math.abs(meanMm) <= rule.limitMm + epsilonMm ? '適合' : '不適合';
    }
    if (rule.metric === 'individual' && Number.isFinite(min) && Number.isFinite(max)) {
        const { lowMm, highMm } = rule;
        const minMm = min * 1000, maxMm = max * 1000;
        entry.measured = { minMm, maxMm, lowMm, highMm };
        entry.outcome = minMm >= lowMm - epsilonMm && maxMm <= highMm + epsilonMm ? '適合' : '不適合';
        const spec = result.parameters?.spec;
        if (spec?.low === lowMm / 1000 && spec?.high === highMm / 1000) {
            if (specRate) {
                const { rate, belowLow, aboveHigh } = specRate;
                entry.measured.specRate = { rate, belowLow, aboveHigh };
            }
        } else {
            entry.note = [entry.note, '結果の規格値がこのルールと一致しないため、保存済みの規格内率は使用していません。']
                .filter(Boolean).join(' ');
        }
    }
    return entry;
}

const validCount = count => Number.isFinite(count) && count >= 0;

function excludedCount(excluded) {
    if (!record(excluded)) return null;
    const required = ['noFace', 'hiddenOnly', 'ambiguous', 'nonFinite'];
    if (!required.every(key => Object.hasOwn(excluded, key))) return null;
    const counts = Object.values(excluded);
    if (!counts.every(validCount)) return null;
    const total = excluded.hiddenOnly + excluded.ambiguous + excluded.nonFinite;
    return validCount(total) ? total : null;
}

function densityCoverageReasons(density) {
    if (density?.evaluated !== true) return ['点密度が評価されていないため、判定は参考値です'];
    const { emptyCells, belowThresholdCells } = density;
    return [
        emptyCells > 0 ? `空セルが ${emptyCells} 件あるため全面の評価ではありません。`
            : emptyCells !== 0 && '空セル数を確認できません。',
        belowThresholdCells > 0 ? `点密度が閾値未満のセルが ${belowThresholdCells} 件あります。`
            : belowThresholdCells !== 0 && '点密度が閾値未満のセル数を確認できません。',
    ].filter(Boolean);
}

export function evaluateRulePack(pack, result, {
    surfaceType = null, designSha256 = result?.inputs?.design?.sha256,
    datasetKey = result?.inputs?.pointCloud?.datasetKey,
    copcSha256 = result?.inputs?.pointCloud?.copcSha256,
} = {}) {
    if (pack.formatVersion !== FORMAT_VERSION) throw new Error('対応する formatVersion は1です。');
    if (result?.kind === RESULT_KIND && result.version !== 1) {
        throw new Error(`未対応の設計差の結果版です（${result.version}）。`);
    }
    if (surfaceType !== null && !pack.appliesTo.parameters.surfaceType.includes(surfaceType)) {
        throw new Error(`パックが宣言していない面種別です（${surfaceType}）。`);
    }
    if (!text(datasetKey)) throw new Error('判定対象の datasetKey がありません。');
    const applies = pack.appliesTo.resultKinds.includes(result?.kind);
    const { lod, pointBudget, nodeKeys, extent, frustum } = result?.scope ?? {};
    const { excluded, outOfScope, totalPoints, evaluated, density = null } = result?.result ?? {};
    const scanned = validCount(totalPoints) ? totalPoints : null;
    const countAndRatio = count => ({
        count: validCount(count) ? count : null,
        ratio: validCount(count) && scanned > 0 ? count / scanned : null,
    });
    const scan = { totalPoints: scanned, evaluated: validCount(evaluated) ? evaluated : null, extent: extent ?? null,
        designRatio: density?.evaluated === true && validCount(density.validCells) && density.validCells > 0 && validCount(density.emptyCells)
            && density.emptyCells <= density.validCells ? 1 - density.emptyCells / density.validCells : null,
        noFace: countAndRatio(excluded?.noFace), outOfScope: countAndRatio(outOfScope) };
    const excludedTotal = excludedCount(excluded);
    const reasons = [
        lod !== '全詳細' && '全詳細の点群を評価していません。',
        frustum != null && '評価は視錐台で絞られています。',
        !validCount(outOfScope) && '評価範囲外の点数を確認できません。',
        excludedTotal === null ? '評価から除外した点数を確認できません。'
            : excludedTotal > 0 && `評価から除外した点が ${excludedTotal} 件あります。`,
        ...densityCoverageReasons(density),
    ].filter(Boolean);
    const coverage = { full: reasons.length === 0, reasons };
    const epsilon = result?.parameters?.specEpsilon;
    const epsilonMm = Number.isFinite(epsilon) && epsilon >= 0 ? epsilon * 1000 : 0;
    const rules = pack.rules.map(rule => {
        const entry = evaluateRule(rule, result,
            applies && (surfaceType === null || rule.surfaceType === undefined || rule.surfaceType === surfaceType), epsilonMm);
        if (!coverage.full && entry.outcome === '適合') {
            entry.outcome = '判定材料不足';
            entry.note = [entry.note, ...reasons].filter(Boolean).join(' ');
        }
        return entry;
    });
    const counts = Object.fromEntries(outcomes.map(outcome => [outcome, 0]));
    for (const rule of rules) counts[rule.outcome]++;
    const outcome = outcomes.find(value => counts[value]
        || value === '判定材料不足' && applies && !coverage.full) ?? '対象外';
    const warnings = [...reasons];
    const pointCloudRevision = result?.inputs?.pointCloud?.revision ?? null;
    if (density?.evaluated === true && Number.isFinite(density.pointsPerM2) && density.pointsPerM2 < 1) {
        warnings.push('計測密度が基準の条件（1点/m2）未満です');
    }
    return {
        version: 1, kind: 'judgement', status: '予備判定（参考値）',
        target: { kind: result?.kind ?? null, computedAt: result?.computedAt ?? null, designSha256: designSha256 || null,
            datasetKey: recordDatasetKey(datasetKey), pointCloudRevision,
            ...(typeof copcSha256 === 'string' && /^[0-9a-f]{64}$/i.test(copcSha256) && { copcSha256 }) },
        pack: { packId: pack.packId, version: pack.version, standard: { ...pack.standard } },
        parameters: { surfaceType, declaration: surfaceType === null ? '未宣言のため全区分で判定' : '宣言あり' },
        rules, summary: { outcome, counts },
        grounds: { density: density && { ...density }, coverage, scan,
            ...(pointCloudRevision === null && { pointCloudRevisionReason: '点群の版を確認できません。' }),
            scope: { lod: lod ?? null, pointBudget: pointBudget ?? null, nodeCount: nodeKeys?.length ?? null, extent: extent ?? null } },
        warnings, computedAt: new Date().toISOString(),
    };
}
