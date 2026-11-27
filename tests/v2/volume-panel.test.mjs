import assert from 'node:assert/strict';
import test from 'node:test';
import { createVolumePanel, scanVolume } from '../../app/v2/volume-panel.js';
import { scopeEstimateText } from '../../app/v2/scan-estimate.js';
import { VOLUME_SETTINGS } from '../../app/v2/volume-core.js';

class Element {
    value = '';
    validity = { badInput: false };
    textContent = '';
    hidden = false;
    disabled = false;
    listeners = new Map();

    get valueAsNumber() {
        return this.value === '' ? NaN : Number(this.value);
    }

    addEventListener(type, listener) {
        if (!this.listeners.has(type)) this.listeners.set(type, []);
        this.listeners.get(type).push(listener);
    }

    dispatch(type) {
        for (const listener of this.listeners.get(type) ?? []) listener();
    }

    replaceChildren() {}
}

const surface = (min, max) => ({
    coordinates: new Float64Array([min, min, 0, max, min, 0, min, max, 0]),
    triangles: new Uint32Array([0, 1, 2]),
});
const boundsA = [0, 2, 12, 14];
const boundsB = [5, 6, 18, 19];
const editedBounds = [2, 3, 8, 9];

test('volume preview uses the execution budget scope without decoding', async () => {
    const loader = { copc: { info: { cube: [0, 0, 0, 12, 12, 12] } }, pages: {},
        nodes: { '0-0-0-0': { pointCount: VOLUME_SETTINGS.maxCandidatePoints + 15, pointDataLength: 1234 } },
        fetchNodeData() { assert.fail('the preview or rejected scan decoded points'); } };
    const grid = { bounds: { minE: 0, minN: 0, maxE: 8, maxN: 8 } };
    const signal = new AbortController().signal;
    const preview = await scanVolume({ loader, grid, signal, estimateOnly: true });
    const actual = await scanVolume({ loader, grid, signal });
    assert.deepEqual(preview, actual);
    assert.match(scopeEstimateText([{ label: '', scope: preview.scope }]), /10,000,015 点・1,234 バイト.*範囲を縮小/);
});

function setup(t) {
    const elements = new Map();
    const $ = id => {
        if (!elements.has(id)) elements.set(id, new Element());
        return elements.get(id);
    };
    const fields = ['volumeMinE', 'volumeMinN', 'volumeMaxE', 'volumeMaxN'].map($);
    const designPanel = { state: {}, surface: surface(0, 20) };
    const three = Object.getOwnPropertyDescriptor(globalThis, 'THREE');
    t.after(() => {
        if (three) Object.defineProperty(globalThis, 'THREE', three);
        else delete globalThis.THREE;
    });
    globalThis.THREE = { Group: class { children = []; } };
    const panel = createVolumePanel({
        $, designPanel, scene: { add() {} }, getView: () => ({}), requestRender() {},
    });
    const setDiagnosis = ([minE, minN, maxE, maxN]) => {
        designPanel.state = { diagnosis: { cloudBounds: { min: [minE, minN, 0], max: [maxE, maxN, 1] } } };
    };
    const diagnose = bounds => {
        setDiagnosis(bounds);
        panel.tick();
    };
    const editField = (index, value) => {
        const field = fields[index];
        field.value = String(value);
        field.dispatch('input');
    };
    const edit = values => values.forEach((value, index) => editField(index, value));
    const read = () => fields.map(field => String(field.value));
    diagnose([-2, 2, 12, 14]);
    return { $, panel, designPanel, setDiagnosis, diagnose, editField, edit, read };
}

test('Volume bounds follow diagnosis updates before user edits', t => {
    const { diagnose, read } = setup(t);
    assert.deepEqual(read(), boundsA.map(String));
    diagnose(boundsB);
    assert.deepEqual(read(), boundsB.map(String));
});

test('Edited volume bounds survive repeated and changed diagnoses on the same surface', t => {
    const { $, diagnose, edit, read, panel } = setup(t);
    edit(editedBounds);
    diagnose([-2, 2, 12, 14]);
    assert.deepEqual(read(), editedBounds.map(String));
    diagnose(boundsB);
    assert.deepEqual(read(), editedBounds.map(String));

    $('volumeRun').dispatch('click');
    assert.match($('volumeStatus').textContent, /点群と設計が重なる初期範囲内/);
    diagnose([...boundsB]);
    assert.equal(panel.hook.state().phase, 'error');
});

test('Changing the design surface restores automatic volume bounds', t => {
    const { panel, designPanel, diagnose, edit, read } = setup(t);
    edit(editedBounds);
    diagnose(boundsB);
    designPanel.surface = surface(7, 17);
    panel.tick();
    assert.deepEqual(read(), ['7', '7', '17', '17']);
    diagnose([8, 9, 14, 15]);
    assert.deepEqual(read(), ['8', '9', '14', '15']);
});

test('Beginning a dataset clears edited volume bounds and restores automatic updates', t => {
    const { panel, diagnose, edit, read } = setup(t);
    edit(editedBounds);
    panel.beginDataset();
    assert.deepEqual(read(), ['', '', '', '']);
    diagnose(boundsA);
    assert.deepEqual(read(), boundsA.map(String));
    diagnose(boundsB);
    assert.deepEqual(read(), boundsB.map(String));
});

test('Volume bounds edited before a surface change is detected belong to the new surface', t => {
    const { panel, designPanel, setDiagnosis, edit, read } = setup(t);
    designPanel.surface = surface(1, 15);
    setDiagnosis([1, 2, 10, 12]);
    edit(editedBounds);
    panel.tick();
    assert.deepEqual(read(), editedBounds.map(String));
});

test('Volume bounds edited before the first tick after beginning a dataset are preserved', t => {
    const { panel, edit, read } = setup(t);
    panel.beginDataset();
    edit(editedBounds);
    panel.tick();
    assert.deepEqual(read(), editedBounds.map(String));
});

test('A diagnosis fills only blank volume bounds after a partial edit', t => {
    const { panel, diagnose, editField, read } = setup(t);
    panel.beginDataset();
    editField(0, 7);
    diagnose(boundsB);
    assert.deepEqual(read(), ['7', '6', '18', '19']);
});

test('Clearing all volume bounds immediately restores automatic updates', t => {
    const { diagnose, edit, read } = setup(t);
    edit(editedBounds);
    edit(['', '', '', '']);
    assert.deepEqual(read(), boundsA.map(String));
    diagnose(boundsB);
    assert.deepEqual(read(), boundsB.map(String));
});

test('A diagnosis leaves a volume bound with unfinished numeric input untouched', t => {
    const { $, panel, diagnose, read } = setup(t);
    panel.beginDataset();
    const minE = $('volumeMinE');
    minE.value = '';
    minE.validity.badInput = true;
    minE.dispatch('input');

    diagnose(boundsB);
    assert.deepEqual(read(), ['', '6', '18', '19']);
});

test('Unfinished numeric input prevents restoring automatic volume bounds', t => {
    const { $, diagnose, edit, editField, read } = setup(t);
    edit(editedBounds);
    for (const index of [1, 2, 3]) editField(index, '');
    const minE = $('volumeMinE');
    minE.value = '';
    minE.validity.badInput = true;
    minE.dispatch('input');
    assert.deepEqual(read(), ['', '', '', '']);

    minE.validity.badInput = false;
    editField(0, 7);
    diagnose(boundsB);
    assert.deepEqual(read(), ['7', '6', '18', '19']);
});
