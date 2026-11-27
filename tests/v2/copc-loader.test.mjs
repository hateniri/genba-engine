import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate } from 'node:timers/promises';
import { CopcLoader } from '../../app/v2/copc-loader.js';

const key = '0-0-0-0';

class TestWorker {
    postMessage(message) {
        if (message.type === 'decode') this.jobId = message.jobId;
    }

    reply(data) {
        this.onmessage({ data });
    }

    terminate() {
        this.terminated = true;
    }
}

function setup(t, { lazyWorkers = true, getRange = async () => new Uint8Array(1) } = {}) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, 'Worker');
    Object.defineProperty(globalThis, 'Worker', { configurable: true, value: TestWorker });
    t.after(() => {
        if (previous) Object.defineProperty(globalThis, 'Worker', previous);
        else delete globalThis.Worker;
    });
    const loader = new CopcLoader({ source: { getRange }, workerUrls: {}, lazyWorkers });
    Object.assign(loader, {
        opened: true,
        stopWhenIdle: lazyWorkers,
        eagerWorkerCount: 1,
        controller: new AbortController(),
        copc: {},
        nodes: { [key]: { pointCount: 1, pointDataOffset: 0, pointDataLength: 1 } },
        workerStats: { requests: 0, bytes: 0 },
        decodedCount: 0,
        decodeMs: 0,
    });
    if (!lazyWorkers) loader.startWorker(loader.generation);
    t.after(() => loader.close());
    return loader;
}

async function startDecode(loader) {
    await setImmediate();
    const { worker } = loader.workers[0];
    worker.reply({ type: 'ready' });
    await Promise.resolve();
    assert.ok(worker.jobId);
    return worker;
}

const result = { pointCount: 1, decompressMs: 0, extractMs: 0 };

test('Lazy workers stop after a cancelled decode finally replies and restart for the next request', async t => {
    const loader = setup(t);
    const controller = new AbortController();
    const cancelled = loader.fetchNodeData(key, { signal: controller.signal });
    const first = await startDecode(loader);
    loader.requestNode(key, Infinity);
    controller.abort();
    await assert.rejects(cancelled, { name: 'AbortError' });
    assert.equal(loader.workers.length, 1);
    first.reply({ type: 'decoded', jobId: first.jobId, result });
    assert.equal(first.terminated, true);
    assert.equal(loader.workers.length, 0);

    const pending = loader.fetchNodeData(key);
    const second = await startDecode(loader);
    second.reply({ type: 'decoded', jobId: second.jobId, result });
    assert.equal(await pending, result);
    assert.equal(loader.workers.length, 0);
});

test('Lazy workers stop after a node range fails', async t => {
    const loader = setup(t, { getRange: async () => { throw new Error('range failed'); } });
    const pending = loader.fetchNodeData(key);
    await Promise.resolve();
    const { worker } = loader.workers[0];
    worker.reply({ type: 'ready' });
    await assert.rejects(pending, /range failed/);
    assert.equal(worker.terminated, true);
    assert.equal(loader.workers.length, 0);
});

test('Eager workers stay active until an explicit stop, which waits for outstanding work', async t => {
    const loader = setup(t, { lazyWorkers: false });
    let pending = loader.fetchNodeData(key);
    const worker = await startDecode(loader);
    worker.reply({ type: 'decoded', jobId: worker.jobId, result });
    await pending;
    assert.equal(loader.workers.length, 1);

    pending = loader.fetchNodeData(key);
    await Promise.resolve();
    assert.equal(loader.stopWorkers(), false);
    await Promise.resolve();
    worker.reply({ type: 'decoded', jobId: worker.jobId, result });
    await pending;
    assert.equal(worker.terminated, true);
    assert.equal(loader.workers.length, 0);
});

test('A comparison can keep lazy workers across nodes and restore automatic shutdown', async t => {
    const loader = setup(t);
    loader.keepWorkersUntilStopped();
    assert.equal(loader.workers.length, 0);
    const first = loader.fetchNodeData(key);
    const worker = await startDecode(loader);
    worker.reply({ type: 'decoded', jobId: worker.jobId, result });
    assert.equal(await first, result);
    assert.equal(loader.workers[0].worker, worker);

    const second = loader.fetchNodeData(key);
    await setImmediate();
    assert.equal(loader.workers[0].worker, worker);
    worker.reply({ type: 'decoded', jobId: worker.jobId, result });
    assert.equal(await second, result);
    assert.equal(loader.stopWorkers(), true);
    assert.equal(loader.workers.length, 0);
    assert.equal(loader.stopWhenIdle, true);
});
