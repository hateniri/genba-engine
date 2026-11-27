import assert from 'node:assert/strict';
import { open, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import test from 'node:test';

import { Copc } from '../../tools/mcp-server/node_modules/copc/lib/index.js';
import { createDecoder } from '../../app/v2/decode-core.js';
import { childKey, keyToString, nodeCenter } from '../../app/v2/rtc.js';

const require = createRequire(import.meta.url);
const { createLazPerf } = require('../../tools/mcp-server/node_modules/laz-perf/lib/node/index.js');

test('decodes the COPC root and finds original LAS points on their hierarchy paths', async (t) => {
    const fixtures = JSON.parse(await readFile(new URL('./fixtures.json', import.meta.url), 'utf8'));
    const file = await open(new URL('../../sdk/fixtures/projected.copc.laz', import.meta.url));
    t.after(() => file.close());
    const { size } = await file.stat();
    async function getter(begin, end) {
        const data = new Uint8Array(Math.min(end, size) - begin);
        const { bytesRead } = await file.read(data, 0, data.length, begin);
        assert.equal(bytesRead, data.length);
        return data;
    }
    const copc = await Copc.create(getter);
    const { header, info: { cube, rootHierarchyPage }, eb } = copc;

    const nodes = {};
    const pendingPages = [rootHierarchyPage];
    while (pendingPages.length) {
        const { nodes: pageNodes, pages } = await Copc.loadHierarchyPage(getter, pendingPages.pop());
        Object.assign(nodes, pageNodes);
        pendingPages.push(...Object.values(pages));
    }

    const decoder = createDecoder({ lazPerf: await createLazPerf() });
    const decoded = new Map();
    async function decode(key) {
        if (!decoded.has(key) && nodes[key]) {
            const node = nodes[key];
            const compressed = await Copc.loadCompressedPointDataBuffer(getter, node);
            decoded.set(key, await decoder.decode(compressed, header, eb, node));
        }
        return decoded.get(key);
    }

    const root = [0, 0, 0, 0];
    const data = await decode(keyToString(root));
    assert.equal(data.pointCount, 96);
    for (const [axis, values] of [data.origX, data.origY, data.origZ].entries()) {
        assert.ok(values instanceof Float64Array);
        assert.equal(values.length, data.pointCount);
        assert.ok(values.every(v => v >= cube[axis] - 1e-9 && v <= cube[axis + 3] + 1e-9));
    }
    assert.equal(data.rgb, null);
    assert.ok(data.intensity instanceof Uint16Array);
    assert.ok(data.classification instanceof Uint8Array);
    assert.equal(data.intensity.length, data.pointCount);
    assert.equal(data.classification.length, data.pointCount);

    for (const [name, point] of Object.entries(fixtures)) {
        let key = root;
        const path = [key];
        while (key[0] < 6) {
            const center = nodeCenter(key, cube);
            const octant = point.map((value, axis) => Number(value >= center[axis]));
            key = childKey(key, ...octant);
            path.push(key);
        }
        const chunks = await Promise.all(path.map(key => decode(keyToString(key))));
        assert.ok(chunks.some(chunk => chunk?.origX.some((x, i) =>
            Math.abs(x - point[0]) < 1e-6
            && Math.abs(chunk.origY[i] - point[1]) < 1e-6
            && Math.abs(chunk.origZ[i] - point[2]) < 1e-6,
        )), `Missing fixture ${name} on path to ${keyToString(key)}`);
    }
});
