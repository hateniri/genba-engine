import assert from 'node:assert/strict';
import test from 'node:test';
import { apiFetch, buildShareQuery, datasetIdForUrl, packagedInputVersion, parseShareReference, setShareToken } from '../../app/v2/share-link.js';

test('Share queries round trip surface names, ISO timestamps and opaque tokens', () => {
    const reference = {
        dataset: '/datasets/example/cloud.copc.laz',
        design: { order: 2, name: '計画: 東 + 西' },
        result: { kind: 'epoch-difference', computedAt: '2026-11-21T13:14:15.012345+00:00' },
        token: 'opaque +/%=  token',
    };
    assert.deepEqual(parseShareReference(new URLSearchParams(buildShareQuery(reference))), { ...reference, errors: {} });
    assert.deepEqual(parseShareReference(new URLSearchParams('copc=data/file.copc.laz')), { errors: {} });
});

test('Both epochs can recognize the same canonical dataset and reject alternate COPC URLs', () => {
    const origin = 'https://viewer.test';
    const meta = { copc_file: 'survey east.copc.laz' };
    const key = 'a'.repeat(64);
    const lookup = (path, metadata) => datasetIdForUrl(new URL(path, origin).href, metadata, origin);
    assert.equal(lookup('/data/sample.copc.laz', {}), 'default');
    assert.equal(lookup('/datasets/default/sample.copc.laz?view=b', {}), 'default');
    assert.equal(lookup('/datasets/epoch/survey%20east.copc.laz', meta), 'epoch');
    assert.equal(lookup(`/cache/${key}/survey%20east.copc.laz`, meta), key);
    assert.equal(lookup(`/cache/${key}/output.copc.laz`, meta), null);
    assert.equal(lookup('/datasets/epoch/survey%20east.copc.laz', null), null);
    assert.equal(lookup('/datasets/epoch/sub/survey%20east.copc.laz', meta), null);
    assert.equal(lookup('https://other.test/datasets/epoch/survey%20east.copc.laz', meta), null);
});

test('Invalid share references are reported independently', () => {
    const good = { order: 1, name: 'Surface' };
    for (const design of ['0:Surface', '1.5:Surface', '1:', 'Surface']) {
        const value = parseShareReference(new URLSearchParams({ dataset: 'default', design,
            result: 'volume@2026-11-21T00:00:00Z', token: 'opaque' }));
        assert.equal(value.design, undefined);
        assert.deepEqual(Object.keys(value.errors), ['design']);
        assert.equal(value.dataset, 'default');
        assert.equal(value.result.kind, 'volume');
        assert.equal(value.token, 'opaque');
    }
    for (const result of ['volume', 'volume@2026-11-21', 'volume@invalid',
        'volume@2026-02-30T00:00:00Z', '@2026-11-21T00:00:00Z']) {
        const value = parseShareReference(new URLSearchParams({ design: '1:Surface', result }));
        assert.deepEqual(value.design, good);
        assert.equal(value.result, undefined);
        assert.deepEqual(Object.keys(value.errors), ['result']);
    }
});

test('Share tokens round trip as Latin-1 header values and reject invalid boundaries independently', () => {
    for (const token of [' leading', 'trailing ', 'a\nb', 'a\rb', 'a\tb', 'a\x7fb', 'a\x85b', '東京', 'emoji🙂', '\u00a0x']) {
        const parsed = parseShareReference(new URLSearchParams(buildShareQuery({ dataset: 'default', token })));
        assert.equal(parsed.dataset, 'default');
        assert.equal(parsed.token, undefined);
        assert.deepEqual(Object.keys(parsed.errors), ['token']);
    }
    const reference = { dataset: 'default', token: 'é +/%=  token' };
    assert.deepEqual(parseShareReference(new URLSearchParams(buildShareQuery(reference))), { ...reference, errors: {} });
});

test('API fetch forwards the opaque token only to API paths and preserves options', t => {
    const send = t.mock.method(globalThis, 'fetch', () => Promise.resolve());
    const options = { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' };
    const token = 'a+b /=%  opaque';
    setShareToken(token);
    t.after(() => setShareToken(undefined));
    apiFetch('/api/example', options);
    apiFetch('/datasets/example/meta.json', options);
    apiFetch('https://external.test/api/example', options);
    const [[path, forwarded], [, dataOptions], [, externalOptions]] = send.mock.calls.map(call => call.arguments);
    assert.equal(path, '/api/example');
    assert.equal(forwarded.headers.get('X-Share-Token'), token);
    assert.equal(forwarded.headers.get('Content-Type'), 'application/json');
    assert.equal(forwarded.body, options.body);
    assert.equal(forwarded.method, options.method);
    assert.equal(dataOptions, options);
    assert.equal(externalOptions, options);
});

test('An unrepresentable token does not prevent an API request', t => {
    const send = t.mock.method(globalThis, 'fetch', () => Promise.resolve());
    setShareToken('invalid\nheader');
    t.after(() => setShareToken(undefined));
    const options = { headers: { Accept: 'application/json' } };
    apiFetch('/api/example', options);
    assert.deepEqual(send.mock.calls[0].arguments, ['/api/example', options]);
});

test('packaged comparison uses dataset identity before file names and rejects ambiguous names', () => {
    const pointCloudA = { name: 'scan.las', dataset: 'other', etag: 'A' };
    const pointCloudB = { name: 'scan.las', datasetKey: 'dataset:target', etag: 'B' };
    const result = { inputs: { pointCloudA, pointCloudB } };
    assert.equal(packagedInputVersion(result, { id: 'target', name: 'scan.las' }), 'B');
    assert.equal(packagedInputVersion(result, { id: 'unknown', name: 'scan.las' }), undefined);
});
