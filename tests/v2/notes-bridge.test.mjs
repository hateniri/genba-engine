import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import { createNotes } from '../../app/v2/notes-bridge.js';

const notes = createRequire(import.meta.url)('../../app/notes.js');

test('v2 reuses the legacy annotation JSON round trip', () => {
    const annotations = [{
        id: 'test-1', name: '測点1', viewer: [2, 3, -4],
        original: { planeX: 204, planeY: 102, up: 53 },
        memo: '1行目\n2行目', created: '2026-11-18T00:00:00.000Z', updated: '2026-11-18T01:00:00.000Z',
    }];
    const dataset = { source_file: 'fixture.copc.laz', center_offset: [100, 200, 50] };
    const serialized = notes.serialize(annotations, dataset);
    assert.deepEqual(notes.parse(serialized), annotations);
    assert.deepEqual(JSON.parse(serialized).dataset, dataset);
});

test('v2 dataset keys use the Genba storage prefix', () => {
    for (const key of ['url:https://example.com/fixture.copc.laz', 'file:fixture.copc.laz:123', 'folder:fixture.copc.laz:123']) {
        assert.equal(notes.storageKey(key), `genba.annotations.${key}`);
    }
});

test('stored settings and annotations copy legacy values and prefer the new keys', () => {
    for (const suffix of ['viewBackground', 'annotations.file:fixture.copc.laz:123']) {
        const key = 'genba.' + suffix;
        const legacy = 'lrtk.' + suffix;
        const values = new Map([[legacy, 'old']]);
        const storage = { getItem: name => values.get(name) ?? null, setItem: (name, value) => values.set(name, value) };
        assert.equal(notes.readStorage(storage, key), 'old');
        assert.equal(values.get(key), 'old');
        values.set(key, 'new');
        assert.equal(notes.readStorage(storage, key), 'new');
        assert.equal(values.get(legacy), 'old');
    }
});

test('EDL migrates a stored disabled setting and prefers the current setting', () => {
    const current = 'genba.edl', legacy = 'lrtk.edl';
    const values = new Map([[legacy, 'false']]);
    const storage = { getItem: name => values.get(name) ?? null, setItem: (name, value) => values.set(name, value) };
    assert.equal(notes.readStorage(storage, current), 'false');
    assert.equal(values.get(current), 'false');
    storage.setItem(current, 'true');
    assert.equal(notes.readStorage(storage, current), 'true');
    assert.equal(values.get(legacy), 'false');
});

for (const oldPrefix of [false, true]) {
    test(`v2 backs up corrupt ${oldPrefix ? 'legacy' : 'current'} annotations once`, t => {
        const datasetKey = 'file:fixture.copc.laz:123';
        const key = notes.storageKey(datasetKey);
        const broken = '{invalid JSON';
        const initial = oldPrefix ? 'lrtk.' + key.slice('genba.'.length) : key;
        const storage = new Map([[initial, broken]]);
        const setItem = t.mock.fn((name, value) => storage.set(name, value));
        const globals = {
            window: { GenbaNotes: notes },
            THREE: { Group: class { children = []; } },
            localStorage: {
                getItem: name => storage.get(name) ?? null,
                setItem,
                removeItem: name => storage.delete(name),
            },
        };
        for (const [name, value] of Object.entries(globals)) {
            const descriptor = Object.getOwnPropertyDescriptor(globalThis, name);
            Object.defineProperty(globalThis, name, { configurable: true, value });
            t.after(() => {
                if (descriptor) Object.defineProperty(globalThis, name, descriptor);
                else delete globalThis[name];
            });
        }
        const elements = new Map();
        const bridge = createNotes({
            $(id) {
                if (!elements.has(id)) elements.set(id, { addEventListener() {}, replaceChildren() {} });
                return elements.get(id);
            },
            scene: { add() {} },
            requestRender() {},
        });
        const restore = () => bridge.restore(datasetKey, [0, 0, 0], { min: [0, 0, 0], max: [1, 1, 1] }, 1, 'fixture.copc.laz');

        restore();
        assert.equal(storage.has(key), false);
        assert.equal(storage.size, 1);
        const [[backupKey, value]] = storage;
        assert.equal(backupKey.startsWith(`${key}.broken-`), true);
        assert.equal(value, broken);

        restore();
        assert.equal(setItem.mock.callCount(), oldPrefix ? 2 : 1);
        assert.deepEqual([...storage], [[backupKey, broken]]);
    });
}
