import assert from 'node:assert/strict';
import test from 'node:test';
import { createPluginHost, startPlugins, PLUGIN_API_VERSION } from '../../app/v2/plugin-api.js';
import { exportResult, supportsResult } from '../../app/v2/result-export.js';
import { fusuiSectors, setup } from '../../app/v2/plugins/fusui.js';

const manifest = (id, kind = 'overlay') => ({ id, name: id, apiVersion: PLUGIN_API_VERSION, kind });
const nextTurn = () => new Promise(resolve => setImmediate(resolve));

test('plugin setup rejects unknown versions and isolates asynchronous failures', async () => {
    const errors = [];
    const host = createPluginHost({ reportError: error => errors.push(error) });
    const unsupported = await host.registerPlugin({ ...manifest('next'), apiVersion: 2 }, () => assert.fail());
    assert.match(unsupported.reason, /API 版/);
    const result = { kind: 'volume', version: 1 };
    const writer = { format: 'plugin-test', version: 1, label: 'Test', extension: 'txt', mediaType: 'text/plain',
        fileBase: () => 'test', write: () => ['test'] };
    const failed = await host.registerPlugin(manifest('writer-failed', 'writer'), async context => {
        context.registerWriter('volume', writer);
        await Promise.resolve();
        throw new Error('async setup failed');
    });
    assert.match(failed.reason, /async setup failed/);
    assert.equal(supportsResult(result, writer.format), false);
    const success = await host.registerPlugin(manifest('writer-ok', 'writer'), context => {
        context.registerWriter('volume', writer);
    });
    assert.deepEqual(success, { ok: true });
    assert.equal(supportsResult(result, writer.format), true);
    assert.equal(errors.length, 2);
});

test('metadata is a snapshot and a failed overlay listener is disposed without stopping another plugin', async () => {
    const metadata = { pointCloud: { id: 'test' }, design: null };
    const errors = [], disposed = [];
    const host = createPluginHost({ getMetadata: () => metadata, reportError: reason => errors.push(reason),
        registerOverlay: id => ({ update() {}, setVisible() {}, dispose: () => disposed.push(id) }) });
    await host.registerPlugin(manifest('bad'), context => {
        context.readMetadata().pointCloud.id = 'changed';
        context.registerOverlay({ label: 'test' });
        context.onDataChange(async () => { throw new Error('notification failed'); });
    });
    const seen = [];
    await host.registerPlugin(manifest('good'), context => context.onDataChange(state => seen.push(state.pointCloud.id)));
    host.notifyDataChange();
    await nextTurn();
    host.notifyDataChange();
    assert.deepEqual(seen, ['test', 'test']);
    assert.deepEqual(disposed, ['bad']);
    assert.match(errors[0], /notification failed/);
});

test('fusui sectors use the chosen north, preserve elevation and cover opposite 45° land areas', () => {
    const center = [100, 200, 10];
    const sectors = fusuiSectors(center, 20, -10);
    const angle = ([e, n]) => Math.atan2(e - center[0], n - center[1]) * 180 / Math.PI;
    const a = sectors[0].vertices, b = sectors[1].vertices;
    assert.equal(a.length + b.length, 96);
    assert.ok(Math.abs(angle(a[1]) - 12.5) < 1e-10);
    assert.ok(Math.abs(angle(a.at(-1)) - 57.5) < 1e-10);
    for (let i = 0; i < a.length; i++) {
        assert.ok(Math.abs(a[i][0] + b[i][0] - 2 * center[0]) < 1e-10);
        assert.ok(Math.abs(a[i][1] + b[i][1] - 2 * center[1]) < 1e-10);
        assert.equal(a[i][2], center[2]);
    }
});

test('fusui redraws on dataset or design changes and reports which north it uses', () => {
    let redraw, state;
    setup({ registerOverlay: () => ({ update: draw => { state = draw; } }),
        onDataChange: listener => { redraw = listener; }, readMetadata: () => ({}) });
    assert.match(state.reason, /点群/);
    const pointCloud = { bounds: { min: [0, 0, 0], max: [2, 2, 2] },
        north: { available: false, gridNorthAvailable: true } };
    const design = { bounds: { min: [4, 4, 4], max: [6, 6, 6] } };
    redraw({ pointCloud, design });
    assert.equal(state.basis, '座標北');
    assert.deepEqual(state.triangles[0].vertices[0], [5, 5, 5]);
    redraw({ pointCloud: { ...pointCloud, north: { available: true, trueNorthGridBearingDeg: -0.2 } } });
    assert.equal(state.basis, '真北');
    assert.deepEqual(state.triangles[0].vertices[0], [1, 1, 1]);
    redraw({ pointCloud: { ...pointCloud, north: { available: false, reason: '座標系が不明' } } });
    assert.equal(state.reason, '座標系が不明');
    assert.equal(state.triangles, undefined);
});

test('a mutating plugin writer cannot change the saved result or subsequent output', async () => {
    const host = createPluginHost();
    const result = { kind: 'volume', version: 1, computedAt: '2026-11-24T00:00:00Z',
        inputs: { pointCloud: { name: 'test.copc.laz' } }, result: { total: 800 } };
    const before = Buffer.concat(exportResult(result, 'json').parts);
    const registered = await host.registerPlugin(manifest('mutating-writer', 'writer'), context => {
        context.registerWriter('volume', {
            format: 'mutating-writer', version: 1, label: 'Test', extension: 'txt', mediaType: 'text/plain',
            fileBase(entry) { entry.result.total = 2; return 'test'; },
            *write(entry) { entry.result.total = 1; yield String(entry.result.total); },
        });
    });
    assert.equal(registered.ok, true);
    assert.equal(Buffer.concat(exportResult(result, 'mutating-writer').parts).toString(), '1');
    assert.equal(result.result.total, 800);
    assert.deepEqual(Buffer.concat(exportResult(result, 'json').parts), before);
    assert.throws(() => exportResult({ ...result, uncloneable() {} }, 'mutating-writer'), /結果を複製できない/);
});

test('startup and other plugins continue while a pending setup reaches its ten-second limit', async t => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const events = [];
    const host = createPluginHost({ reportError: reason => events.push(reason) });
    const { registrations, initialDataset } = startPlugins(host, [
        { manifest: manifest('pending'), setup: () => new Promise(() => {}) },
        { manifest: manifest('next'), setup: () => { events.push('next plugin'); } },
    ], async () => { events.push('initial dataset'); });
    await initialDataset;
    assert.deepEqual(await registrations[1], { ok: true });
    assert.deepEqual(events, ['initial dataset', 'next plugin']);
    t.mock.timers.tick(10_000);
    assert.match((await registrations[0]).reason, /10秒/);
});
