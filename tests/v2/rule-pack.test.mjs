import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { BUILTIN_RULE_PACK, evaluateRulePack, validateRulePack } from '../../app/v2/rule-pack.js';

const pack = JSON.parse(await readFile(BUILTIN_RULE_PACK, 'utf8'));
const result = { version: 1, kind: 'design-difference', computedAt: '2026-11-23T00:00:00Z',
    inputs: { pointCloud: { datasetKey: 'dataset:fixture', revision: 'fixture-revision' } },
    parameters: { spec: { low: -.15, high: .15 } },
    result: { excluded: { noFace: 0, hiddenOnly: 0, ambiguous: 0, nonFinite: 0 }, outOfScope: 0, mean: -.05, min: -.15, max: .15, specRate: { rate: 1, belowLow: 0, aboveHigh: 0 },
        density: { evaluated: true, pointsPerM2: 1, emptyCells: 0, belowThresholdCells: 0 } }, scope: { lod: '全詳細', nodeKeys: ['a'] } };

test('the built-in pack validates, and malformed structure and limits are reported', () => {
    assert.deepEqual(validateRulePack(pack), []);
    assert.deepEqual(pack.rules.map(rule => rule.limitMm ?? rule.highMm), [50, 150, 70, 160, 70, 330]);
    const bad = structuredClone(pack);
    bad.version = .5;
    bad.formatVersion = 2;
    bad.appliesTo.resultKinds = ['volume'];
    bad.appliesTo.parameters.surfaceType.push('規則なし');
    bad.rules[0].operator = 'eval';
    bad.rules[1].basis = '文'.repeat(1001);
    bad.standard.page = 'x'.repeat(201);
    const reasons = validateRulePack(bad).join('\n');
    for (const word of ['version', 'formatVersion', 'resultKinds', '規則がありません', 'operator', '1000字', '200字']) assert.ok(reasons.includes(word), reasons);
    assert.match(validateRulePack({ ...pack, rules: Array(201).fill(pack.rules[0]) }).join(), /200件/);
    assert.match(validateRulePack({ ...pack, extra: '大'.repeat(100_000) }).join(), /256 KiB/);
});

test('rules evaluate stored statistics, explicit surfaces, spec rates and density without rewriting inputs', () => {
    const before = structuredClone(result);
    const record = evaluateRulePack(pack, result, { surfaceType: '平場', designSha256: 'a'.repeat(64) });
    assert.equal(record.kind, 'judgement');
    assert.equal(record.version, 1);
    assert.equal(record.summary.outcome, '適合');
    assert.deepEqual(record.summary.counts, { 適合: 2, 不適合: 0, 対象外: 4, 判定材料なし: 0, 判定材料不足: 0 });
    assert.deepEqual(record.rules[1].measured.specRate, result.result.specRate);
    assert.deepEqual(record.target, { kind: result.kind, computedAt: result.computedAt, designSha256: 'a'.repeat(64),
        datasetKey: 'dataset:fixture', pointCloudRevision: 'fixture-revision' });
    assert.equal(record.grounds.scope.nodeCount, 1);
    assert.deepEqual(result, before);

    const modified = structuredClone(result);
    modified.result.max = .34;
    modified.result.mean = null;
    modified.result.density = { evaluated: false, pointsPerM2: .4 };
    const regularSlope = evaluateRulePack(pack, modified, { surfaceType: '法面（小段含む）' });
    assert.equal(regularSlope.rules[3].ruleId, 'slope-individual');
    assert.equal(regularSlope.rules[3].measured.highMm, 160);
    assert.equal(regularSlope.rules[5].outcome, '対象外');
    const slope = evaluateRulePack(pack, modified, { surfaceType: '法面（軟岩Ⅰ）（小段含む）' });
    assert.equal(slope.rules[4].ruleId, 'slope-soft-rock-mean');
    assert.equal(slope.rules[5].ruleId, 'slope-soft-rock-individual');
    assert.equal(slope.rules[5].measured.highMm, 330);
    assert.match(slope.rules[5].basis, /軟岩Ⅰ/);
    assert.equal(slope.rules[3].outcome, '対象外');
    assert.equal(slope.summary.outcome, '不適合');
    assert.equal(slope.rules[4].outcome, '判定材料なし');
    assert.equal(slope.rules[5].measured.specRate, undefined);
    assert.match(slope.rules[5].note, /一致しない/);
    assert.equal(slope.warnings.length, 1);
    assert.throws(() => evaluateRulePack(pack, result, { surfaceType: '対象外の面' }), /宣言していない面種別/);
    assert.equal(evaluateRulePack(pack, { ...result, kind: 'volume' }, { surfaceType: '平場' }).summary.outcome, '対象外');
});

test('partial scope never passes, preserves failures and records coverage reasons', () => {
    for (const [scope, data] of [
        [{ lod: '表示LOD' }, {}], [{ frustum: [] }, {}], [{}, { excluded: 2 }],
    ]) {
        const partial = { ...result, scope: { ...result.scope, ...scope }, result: { ...result.result, ...data } };
        const record = evaluateRulePack(pack, partial, { surfaceType: '平場' });
        assert.equal(record.summary.outcome, '判定材料不足');
        assert.equal(record.summary.counts.判定材料不足, 2);
        assert.equal(record.grounds.coverage.full, false);
        const [reason] = record.grounds.coverage.reasons;
        assert.equal(record.grounds.coverage.reasons.length, 1);
        assert.ok(record.warnings.includes(reason));
        assert.ok(record.rules[0].note.includes(reason));
        partial.result.max = .16;
        assert.equal(evaluateRulePack(pack, partial, { surfaceType: '平場' }).summary.outcome, '不適合');
        partial.result = { ...data };
        assert.equal(evaluateRulePack(pack, partial, { surfaceType: '平場' }).summary.outcome, '判定材料不足');
    }
});

test('undeclared mixed surfaces use every rule, while a single-surface declaration is recorded', () => {
    const mixed = { ...result, result: { ...result.result, max: .3 } };
    const record = evaluateRulePack(pack, mixed);
    assert.deepEqual(record.parameters, { surfaceType: null, declaration: '未宣言のため全区分で判定' });
    assert.equal(record.summary.outcome, '不適合');
    assert.equal(record.summary.counts.対象外, 0);
    const declared = evaluateRulePack(pack, mixed, { surfaceType: '法面（軟岩Ⅰ）（小段含む）' });
    assert.equal(declared.parameters.declaration, '宣言あり');
    assert.equal(declared.summary.outcome, '適合');
});

test('supported versions, epsilon boundaries and density diagnostics', () => {
    assert.throws(() => evaluateRulePack(pack, { ...result, version: 2 }), /未対応.*版/);
    assert.throws(() => evaluateRulePack({ ...pack, formatVersion: 2 }, result), /formatVersion/);
    const boundary = { ...result, parameters: { ...result.parameters, specEpsilon: 1e-9 },
        result: { ...result.result, mean: .05000000000001, min: -.15000000000001, max: .15000000000001,
            density: { evaluated: true, pointsPerM2: .5, emptyCells: 4, belowThresholdCells: 9 } } };
    const record = evaluateRulePack(pack, boundary, { surfaceType: '平場' });
    assert.equal(record.summary.outcome, '判定材料不足');
    assert.equal(record.summary.counts.不適合, 0);
    assert.equal(record.grounds.coverage.full, false);
    assert.equal(record.warnings.length, 3);
    assert.match(record.warnings.join(' '), /空セルが 4 件.*閾値未満のセルが 9 件/);
    boundary.result.density = null;
    assert.match(evaluateRulePack(pack, boundary).warnings[0], /評価されていない/);
    delete boundary.parameters.specEpsilon;
    assert.equal(evaluateRulePack(pack, boundary, { surfaceType: '平場' }).summary.outcome, '不適合');
});

test('outside points are documented without preventing conformity', () => {
    const excluded = { ...result.result.excluded, noFace: 2 };
    const density = { ...result.result.density, validCells: 5 };
    const extent = { min: [0, 0], max: [1, 1] };
    const record = evaluateRulePack(pack, { ...result, scope: { ...result.scope, extent },
        result: { ...result.result, totalPoints: 10, evaluated: 5, outOfScope: 3, excluded, density } });
    assert.equal(record.summary.outcome, '適合');
    assert.deepEqual(record.grounds.scan, { totalPoints: 10, evaluated: 5, extent, designRatio: 1,
        noFace: { count: 2, ratio: .2 }, outOfScope: { count: 3, ratio: .3 } });
    const sparse = evaluateRulePack(pack, { ...result, result: { ...result.result, outOfScope: 3, excluded,
        density: { ...density, emptyCells: 1 } } });
    assert.equal(sparse.summary.outcome, '判定材料不足');
});

test('each unresolved reason still prevents conformity', () => {
    for (const reason of ['hiddenOnly', 'ambiguous', 'nonFinite']) {
        const excluded = { ...result.result.excluded, noFace: 2, [reason]: 1 };
        const record = evaluateRulePack(pack, { ...result, result: { ...result.result, excluded } });
        assert.equal(record.summary.outcome, '判定材料不足');
        assert.deepEqual(record.grounds.coverage, { full: false, reasons: ['評価から除外した点が 1 件あります。'] });
    }
});

test('full-detail coverage requires evaluated density and zero empty and below-threshold cells', () => {
    for (const [density, reason] of [
        [{ ...result.result.density, emptyCells: 82, pointsPerM2: .08 }, /空セルが 82 件/],
        [{ evaluated: false }, /点密度が評価されていない/],
        [{ ...result.result.density, belowThresholdCells: 3 }, /閾値未満のセルが 3 件/],
        [{ evaluated: true }, /空セル数を確認できません/],
    ]) {
        const input = { ...result, result: { ...result.result, density } };
        const record = evaluateRulePack(pack, input, { surfaceType: '平場' });
        assert.equal(record.summary.outcome, '判定材料不足');
        assert.equal(record.grounds.coverage.full, false);
        assert.match(record.grounds.coverage.reasons.join(' '), reason);
        input.result.max = .151;
        assert.equal(evaluateRulePack(pack, input, { surfaceType: '平場' }).summary.outcome, '不適合');
    }
    const complete = evaluateRulePack(pack, result, { surfaceType: '平場' });
    assert.equal(complete.summary.outcome, '適合');
    assert.deepEqual(complete.grounds.coverage, { full: true, reasons: [] });
});

test('judgement target requires a dataset key and records the COPC hash only when available', () => {
    const input = { ...result, inputs: undefined };
    assert.throws(() => evaluateRulePack(pack, input), /datasetKey/);
    const target = evaluateRulePack(pack, input, { datasetKey: 'package:example', copcSha256: 'a'.repeat(64) }).target;
    assert.equal(target.datasetKey, 'package:example');
    assert.equal(target.copcSha256, 'a'.repeat(64));
    const withoutHash = evaluateRulePack(pack, input, { datasetKey: 'dataset:fixture' }).target;
    assert.equal(withoutHash.datasetKey, 'dataset:fixture');
    assert.equal(Object.hasOwn(withoutHash, 'copcSha256'), false);
});

test('missing, negative or malformed counts cannot establish complete coverage', () => {
    for (const excluded of [undefined, null, {}, { noFace: 0 }, { foo: 0 },
        { noFace: 0, hiddenOnly: 0, ambiguous: 0 }, { noFace: '5', hiddenOnly: 0, ambiguous: 0, nonFinite: 0 },
        { noFace: null, hiddenOnly: 0, ambiguous: 0, nonFinite: 0 }, -1, 0, 4, Infinity]) {
        const record = evaluateRulePack(pack, { ...result, result: { ...result.result, excluded } });
        assert.equal(record.summary.outcome, '判定材料不足');
        assert.match(record.grounds.coverage.reasons.join(' '), /除外した点数を確認できません/);
    }
    for (const outOfScope of [undefined, null, '0', -1, Infinity]) {
        const record = evaluateRulePack(pack, { ...result, result: { ...result.result, outOfScope } });
        assert.equal(record.summary.outcome, '判定材料不足');
        assert.match(record.grounds.coverage.reasons.join(' '), /評価範囲外の点数を確認できません/);
    }
});

test('judgement stores the result revision and normalizes an empty design digest', () => {
    const key = 'url:https://demo:secret@internal.example/cloud?sig=review-secret#private';
    const target = evaluateRulePack(pack, result, { datasetKey: key, designSha256: '' }).target;
    assert.match(target.datasetKey, /^url:sha256:[0-9a-f]{64}$/);
    assert.doesNotMatch(JSON.stringify(target), /secret|internal|private/);
    assert.equal(target.pointCloudRevision, 'fixture-revision');
    assert.equal(target.designSha256, null);
    const withDesign = { ...result, inputs: { ...result.inputs, design: { sha256: 'b'.repeat(64) } } };
    assert.equal(evaluateRulePack(pack, withDesign).target.designSha256, 'b'.repeat(64));
    const unknown = { ...result, inputs: { pointCloud: { datasetKey: 'dataset:fixture', revision: '版不明' } } };
    assert.equal(evaluateRulePack(pack, unknown).target.pointCloudRevision, '版不明');
    const missing = { ...result, inputs: { pointCloud: { datasetKey: 'dataset:fixture' }, design: { sha256: '' } } };
    const unavailable = evaluateRulePack(pack, missing);
    assert.equal(unavailable.target.pointCloudRevision, null);
    assert.equal(unavailable.target.designSha256, null);
    assert.match(unavailable.grounds.pointCloudRevisionReason, /点群の版/);
});
