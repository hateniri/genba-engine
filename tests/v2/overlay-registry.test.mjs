import assert from 'node:assert/strict';
import test from 'node:test';
import THREE from '../../app/vendor/three.min.js';
import { createOverlayRegistry } from '../../app/v2/overlay-registry.js';

function installThree(t) {
    const previous = globalThis.THREE;
    globalThis.THREE = THREE;
    t.after(() => {
        if (previous === undefined) delete globalThis.THREE;
        else globalThis.THREE = previous;
    });
}

test('overlay registry owns a single root and removes registrations without disposing them', t => {
    installThree(t);
    const scene = new THREE.Scene();
    const registry = createOverlayRegistry({ scene, requestRender() {} });
    const group = new THREE.Group();
    const release = registry.register('mesh', { label: 'メッシュ', group });
    assert.equal(scene.children.length, 1);
    assert.equal(scene.children[0].name, 'overlays');
    assert.equal(group.parent, scene.children[0]);
    assert.throws(() => registry.register('mesh', { label: '二重登録' }), /登録済み/);
    release();
    assert.equal(group.parent, null);
    registry.register('mesh', { label: '再登録', group });
    release();
    assert.equal(registry.list().length, 1);
    registry.unregister('mesh');
    assert.equal(registry.list().length, 0);
});

test('overlay registry manages group and DOM visibility and reads live gate state', t => {
    installThree(t);
    const scene = new THREE.Scene();
    const requestRender = t.mock.fn();
    const registry = createOverlayRegistry({ scene, requestRender });
    const group = new THREE.Group();
    const element = { hidden: true };
    const custom = t.mock.fn();
    let gate = { allowed: false, reason: '座標不明' };
    registry.register('group', { label: '設計面', group, gate: () => gate, state: () => ({ faces: 2 }) });
    registry.register('dom', { label: '方位', element });
    registry.register('custom', { label: 'カスタム', setVisible: custom });
    assert.equal(registry.isVisible('group'), true);
    assert.equal(registry.isVisible('dom'), false);
    assert.deepEqual(registry.list()[0], { id: 'group', label: '設計面', visible: true, gate, faces: 2 });
    registry.setVisible('group', false);
    registry.setVisible('dom', true);
    registry.setVisible('custom', true);
    assert.equal(group.visible, false);
    assert.equal(element.hidden, false);
    assert.equal(registry.isVisible('custom'), true);
    assert.equal(custom.mock.calls[0].arguments[0], true);
    assert.equal(requestRender.mock.callCount(), 3);
    group.visible = true;
    element.hidden = true;
    assert.equal(registry.state()[0].visible, true);
    assert.equal(registry.state()[1].visible, false);
    gate = { allowed: true, reason: '' };
    assert.deepEqual(registry.state()[0].gate, gate);
    assert.equal(registry.state()[1].gate, null);
});
