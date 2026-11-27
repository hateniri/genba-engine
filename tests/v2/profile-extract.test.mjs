import assert from 'node:assert/strict';
import test from 'node:test';
import { extractProfile } from '../../app/v2/profile-extract.js';

function setup() {
    const root = '0-0-0-0', child = '1-0-0-0', leaf = '2-0-0-0';
    const fetched = [];
    const loader = {
        copc: { info: { cube: [0, 0, 0, 8, 8, 8] } },
        nodes: { [root]: { pointCount: 2 }, [child]: { pointCount: 1 } },
        pages: { [leaf]: true },
        async loadPage(key) {
            delete this.pages[key];
            this.nodes[key] = { pointCount: 1 };
        },
        async fetchNodeData(key) {
            fetched.push(key);
            const coordinates = {
                [root]: [[0.123456789, 0.5, 2.123456789], [1, 4, 2]],
                [child]: [[0.5, 0.5, 3]],
                [leaf]: [[1, 0.5, 4]],
            }[key];
            const [origX, origY, origZ] = [0, 1, 2].map(i => coordinates.map(point => point[i]));
            return { origX, origY, origZ, pointCount: coordinates.length };
        },
    };
    const controller = new AbortController();
    return {
        fetched, controller, keys: [root, child, leaf],
        options: {
            loader, view: { centerOffset: [0, 0, 0], getCachedData: assert.fail },
            mode: 'custom', line: [[0, 0, -0.5], [2, 0, -0.5]],
            halfWidth: 1, depth: 0, stage: 3, signal: controller.signal,
            onProgress() {},
        },
    };
}

test('stage 3 ignores depth and scans parent and paged child points once at original precision', async () => {
    const { options, keys, fetched } = setup();
    const progress = [];
    const result = await extractProfile({ ...options, onProgress: (...step) => progress.push(step) });
    assert.deepEqual(fetched, keys);
    assert.deepEqual(progress, [[0, 3], [1, 3], [2, 3], [3, 3]]);
    assert.equal(result.complete, true);
    assert.equal(result.processedNodes, 3);
    assert.equal(result.totalNodes, 3);
    assert.equal(result.referencedCount, 4);
    assert.deepEqual(result.points.map(({ s, h }) => [s, h]), [
        [0.123456789, 2.123456789], [0.5, 3], [1, 4],
    ]);
});

test('opt-in stage 3 cancellation returns only the scanned nodes', async () => {
    const { options, controller, keys, fetched } = setup();
    const result = await extractProfile({ ...options, partialOnAbort: true, onProgress(done) {
        if (done === 1) controller.abort();
    } });
    assert.deepEqual(fetched, keys.slice(0, 1));
    assert.equal(result.complete, false);
    assert.equal(result.processedNodes, 1);
    assert.equal(result.totalNodes, 3);
    assert.equal(result.referencedCount, 2);
    assert.equal(result.sampledCount, 1);
});

test('stage 2 cancellation still rejects when partial results are requested', async () => {
    const { options, controller } = setup();
    await assert.rejects(extractProfile({ ...options, stage: 2, partialOnAbort: true, onProgress() {
        controller.abort();
    } }), { name: 'AbortError' });
});

test('cancelling while a hierarchy page is loading leaves the stage 3 total unknown', async () => {
    const { options, controller, keys, fetched } = setup();
    options.loader.loadPage = async (key, { signal }) => {
        assert.equal(key, keys[2]);
        assert.equal(signal, controller.signal);
        controller.abort();
        signal.throwIfAborted();
    };
    const result = await extractProfile({ ...options, partialOnAbort: true, onProgress: assert.fail });
    assert.deepEqual(fetched, []);
    assert.equal(result.complete, false);
    assert.equal(result.processedNodes, 0);
    assert.equal(result.totalNodes, null);
    assert.equal(result.referencedCount, 0);
    assert.equal(result.sampledCount, 0);
});

test('stage 3 reports the missing node when fetching its points returns null', async () => {
    const { options, keys, fetched } = setup();
    const fetch = options.loader.fetchNodeData.bind(options.loader);
    options.loader.fetchNodeData = async key => {
        if (key !== keys[1]) return fetch(key);
        fetched.push(key);
        return null;
    };
    const progress = [];
    await assert.rejects(extractProfile({
        ...options, partialOnAbort: true, onProgress: (...step) => progress.push(step),
    }), { message: `ノード ${keys[1]} の点を取得できませんでした。` });
    assert.deepEqual(fetched, keys.slice(0, 2));
    assert.deepEqual(progress, [[0, 3], [1, 3]]);
});
