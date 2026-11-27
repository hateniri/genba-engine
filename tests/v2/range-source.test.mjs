import assert from 'node:assert/strict';
import { open, readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { once } from 'node:events';
import test from 'node:test';

import { Copc } from '../../tools/mcp-server/node_modules/copc/lib/index.js';
import {
    createFileRangeSource, createHttpRangeSource, RangeNotSupportedError,
} from '../../app/v2/range-source.js';

const filename = new URL('../../sdk/fixtures/projected.copc.laz', import.meta.url);

async function readRoot(source) {
    let bytes = 0;
    let requests = 0;
    const getter = async (begin, end) => {
        end = Math.min(end, source.size);
        const result = await source.getRange(begin, end);
        assert.equal(result.byteLength, end - begin);
        bytes += result.byteLength;
        requests++;
        return result;
    };
    const copc = await Copc.create(getter);
    const { nodes } = await Copc.loadHierarchyPage(getter, copc.info.rootHierarchyPage);
    assert.equal(copc.header.pointCount, 96);
    assert.equal(nodes['0-0-0-0'].pointCount, 96);
    return { requests, bytes };
}

async function serve(t, listener) {
    const server = createServer(listener);
    t.after(() => new Promise((resolve) => server.close(resolve)));
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    return `http://127.0.0.1:${server.address().port}/`;
}

test('FileRangeSource reads COPC header and root hierarchy', async () => {
    const blob = new Blob([await readFile(filename)]);
    const source = createFileRangeSource(blob);
    assert.equal(source.size, 1_505);
    assert.deepEqual(source.stats, { requests: 0, bytes: 0 });
    const reads = await readRoot(source);
    assert.deepEqual(source.stats, reads);
});

test('HttpRangeSource reads COPC header and root hierarchy without a full response', async (t) => {
    const file = await open(filename);
    t.after(() => file.close());
    const { size } = await file.stat();
    let fullResponses = 0;
    const sent = { requests: 0, bytes: 0 };
    const url = await serve(t, async (req, res) => {
        const range = /^bytes=(\d+)-(\d+)$/.exec(req.headers.range ?? '');
        if (!range) {
            fullResponses++;
            file.createReadStream({ autoClose: false, start: 0 }).pipe(res);
            return;
        }

        const start = Number(range[1]);
        const end = Number(range[2]);
        const data = Buffer.alloc(end - start + 1);
        try {
            const { bytesRead } = await file.read(data, 0, data.length, start);
            sent.requests++;
            sent.bytes += bytesRead;
            res.writeHead(206, {
                'Content-Range': `bytes ${start}-${end}/${size}`,
                'Content-Length': bytesRead,
            });
            res.end(data.subarray(0, bytesRead));
        } catch (error) {
            res.destroy(error);
        }
    });
    const source = await createHttpRangeSource(url);
    assert.equal(source.size, size);
    assert.deepEqual(source.stats, { requests: 1, bytes: 1 });
    const reads = await readRoot(source);
    assert.equal(fullResponses, 0);
    assert.ok(sent.bytes < 1_000_000);
    assert.deepEqual(sent, { requests: reads.requests + 1, bytes: reads.bytes + 1 });
    assert.deepEqual(source.stats, sent);
});

test('HttpRangeSource rejects a server that ignores Range', async (t) => {
    const url = await serve(t, (_req, res) => res.end('whole file'));
    await assert.rejects(createHttpRangeSource(url), RangeNotSupportedError);
});

test('HttpRangeSource validates range metadata and counts consumed body bytes', async () => {
    const replies = [
        new Response(Uint8Array.of(1), { status: 206, headers: { 'Content-Range': 'bytes 0-0/8' } }),
        new Response(Uint8Array.of(2, 3), { status: 206, headers: { 'Content-Range': 'bytes 2-3/8' } }),
        new Response(Uint8Array.of(4), { status: 206, headers: { 'Content-Range': 'bytes 4-5/8' } }),
        new Response(Uint8Array.of(5), { status: 206, headers: { 'Content-Range': 'bytes 6-6/9' } }),
    ];
    const requests = [];
    const fetchFn = async (_url, opts) => {
        requests.push(opts);
        return replies.shift();
    };
    const source = await createHttpRangeSource('https://example.test/cloud.copc.laz', fetchFn);
    const { signal } = new AbortController();
    assert.deepEqual(await source.getRange(2, 4, { signal }), Uint8Array.of(2, 3));
    assert.equal(requests[1].signal, signal);
    await assert.rejects(source.getRange(4, 6), RangeNotSupportedError);
    await assert.rejects(source.getRange(6, 7), RangeNotSupportedError);
    assert.deepEqual(requests.map(opts => opts.headers.Range),
        ['bytes=0-0', 'bytes=2-3', 'bytes=4-5', 'bytes=6-6']);
    assert.deepEqual(source.stats, { requests: 4, bytes: 4 });

    let cancelled = false;
    const fullBody = new ReadableStream({ cancel() { cancelled = true; } });
    await assert.rejects(createHttpRangeSource('https://example.test/ignored',
        async () => new Response(fullBody)), RangeNotSupportedError);
    assert.equal(cancelled, true);
});
