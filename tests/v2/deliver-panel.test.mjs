import assert from 'node:assert/strict';
import test from 'node:test';
import { createDeliverPanel } from '../../app/v2/deliver-panel.js';

class Element {
    children = [];
    dataset = {};
    hidden = true;
    textContent = '';
    listeners = {};
    addEventListener(type, handler) { this.listeners[type] = handler; }
    querySelectorAll() { return []; }
    querySelector() { return this.button ??= new Element(); }
    append(...children) { this.children.push(...children); }
    replaceChildren(...children) { this.children = children; }
    insertBefore(child) {
        this.children = [child, ...this.children.filter(item => item !== child)];
    }
    get firstChild() { return this.children[0]; }
}

const cases = [
    ['volume', { above: 1, scannedPoints: 4, usedPoints: 3, excludedPoints: 1 }, /走査 4 点/],
    ['ground-extraction', { totalPoints: 4, groundPoints: 2, groundRatio: .5,
        classificationBefore: { 1: 4 }, classificationAfter: { 1: 2, 2: 2 },
        derivedDataset: { id: 'ground' } }, /派生データセット　ground/],
    ['epoch-difference', { targetCells: 4, bothCells: 3, density: {} }, /対象 4 ／ 両時期 3/],
    ['classification-candidates', { totalPoints: 4, classificationBefore: { 1: 4 }, classificationAfter: {},
        ruleCounts: { R1: 0 }, outsideCoveragePoints: 3, outsideCoverageTargetPoints: 3,
        warnings: ['入力にスキャナーチャンネルが 0 以外の点があります。派生 COPC ではスキャナーチャンネルと走査方向が元の意味を保ちません。'],
        derivedDataset: { id: 'candidates' } }, /現在 未確認/],
];

for (const [kind, result, summary] of cases) {
    test(`deliver panel renders ${kind} and renders confirmation`, async t => {
        const nodes = new Map();
        const $ = id => {
            if (!nodes.has(id)) nodes.set(id, new Element());
            return nodes.get(id);
        };
        const form = $('deliverSubmit');
        form.elements = Object.fromEntries(['kind', 'filter', 'dataset', 'datasetB', 'design', 'datasetFile']
            .map(key => [key, new Element()]));
        $('deliverConfirm').elements = { person: {} };
        $('deliverFormTemplate').content = { cloneNode: () => new Element() };
        const job = { id: 'job', state: 'done', resultPath: '/result',
            artifacts: [], spec: { kind, inputs: { pointCloud: { dataset: 'cloud' } } } };
        const candidate = kind === 'classification-candidates';
        const groundSource = { kind: 'job', jobId: 'ground', confirmed: false };
        if (candidate) job.currentAdoption = { groundSource, classificationCandidates: false };
        const response = { artifacts: [], result: { kind, result, parameters: { rules: [] },
            inputs: { pointCloudA: { name: 'a' }, pointCloudB: { name: 'b' }, groundSource } } };
        const replaceGlobal = (key, value) => {
            const original = Object.getOwnPropertyDescriptor(globalThis, key);
            Object.defineProperty(globalThis, key, { configurable: true, writable: true, value });
            t.after(() => original ? Object.defineProperty(globalThis, key, original) : delete globalThis[key]);
        };
        replaceGlobal('document', { createElement: () => new Element() });
        replaceGlobal('Option', Element);
        t.mock.method(globalThis, 'setTimeout', () => undefined);
        const confirmation = { confirmed: true, person: '確認担当', confirmedAt: '2026-11-21T00:00:00Z' };
        const confirmed = { result: { ...response.result, confirmation }, confirmation };
        if (candidate) confirmed.currentAdoption = { groundSource, classificationCandidates: true };
        replaceGlobal('FormData', class {
            get() { return '確認担当'; }
            has() { return true; }
        });
        t.mock.method(globalThis, 'fetch', async (path, options) => {
            if (path === '/api/processing-jobs/job/confirm') {
                assert.equal(options.method, 'POST');
                assert.equal(JSON.parse(options.body).person, '確認担当');
            }
            return {
                ok: true,
                json: async () => ({
                    '/api/datasets': [], '/api/cache': [], '/api/processing-jobs': { jobs: [{ ...job }] },
                    '/result': response, '/api/processing-jobs/job/confirm': confirmed,
                })[path],
            };
        });
        const panel = createDeliverPanel({ $, onProgress() {} });
        panel.setEnvironment('server');
        await new Promise(setImmediate);
        $('deliverJobs').firstChild.firstChild.onclick();
        await new Promise(setImmediate);
        assert.equal($('deliverStatus').textContent, '');
        assert.equal($('deliverResult').hidden, false);
        assert.match($('deliverSummary').textContent, summary);
        if (kind === 'volume') assert.doesNotMatch($('deliverSummary').textContent, /計算対象の設計比/);

        if (candidate) {
            assert.match($('deliverSummary').textContent, /未分類点の過半数が地表面の被覆外/);
            assert.match($('deliverSummary').textContent, /条件に一致する分類候補はありません/);
            assert.match($('deliverSummary').textContent, /警告　入力にスキャナーチャンネル.*走査方向が元の意味を保ちません/);
            job.currentAdoption = { groundSource: { ...groundSource, confirmed: true }, classificationCandidates: true };
            panel.enter();
            await new Promise(setImmediate);
            assert.match($('deliverSummary').textContent, /地表面の採用　実行時点 未確認 ／ 現在 採用確認済み/);
            assert.match($('deliverSummary').textContent, /分類候補の採用　実行時点 未確認 ／ 現在 採用確認済み/);
        }
        const confirmForm = $('deliverConfirm');
        await confirmForm.listeners.submit({ currentTarget: confirmForm, preventDefault() {} });
        assert.equal($('deliverStatus').textContent, '');
        assert.equal($('deliverResult').hidden, false);
        assert.match($('deliverConfirmation').textContent, /済み ／ 確認者 確認担当/);
        if (candidate) {
            assert.match($('deliverSummary').textContent, /地表面の採用　実行時点 未確認 ／ 現在 未確認/);
            assert.match($('deliverSummary').textContent, /分類候補の採用　実行時点 未確認 ／ 現在 採用確認済み/);
        } else {
            assert.match($('deliverSummary').textContent, summary);
        if (kind === 'volume') assert.doesNotMatch($('deliverSummary').textContent, /計算対象の設計比/);
        }
    });
}
