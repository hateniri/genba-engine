import { clearGroup } from './overlay-utils.js';
import { toScene } from './rtc.js';

export function pluginOverlayView({ registry, controls, requestRender, getCenter }) {
    return (id, { label }) => {
        const group = new THREE.Group();
        group.name = id;
        group.visible = false;
        const row = document.createElement('div');
        const toggle = document.createElement('input');
        toggle.type = 'checkbox';
        toggle.checked = true;
        const title = document.createElement('span');
        const control = document.createElement('label');
        const note = document.createElement('span');
        note.setAttribute('role', 'status');
        control.append(toggle, ' ', title);
        row.append(control, ' ', note);
        let state = { label, basis: null, triangles: 0, reason: '' };
        const setVisible = visible => {
            toggle.checked = visible;
            group.visible = visible && state.triangles > 0;
        };
        const remove = registry.register(id, { label, group, setVisible, state: () => state,
            gate: () => ({ allowed: state.triangles > 0, reason: state.reason }) });
        controls.append(row);
        toggle.addEventListener('change', () => registry.setVisible(id, toggle.checked));

        function update({ triangles = [], label: nextLabel = label, basis = null, reason = '' } = {}) {
            clearGroup(group);
            const center = getCenter();
            if (center) {
                for (const { vertices, color } of triangles) {
                    if (vertices.length % 3 !== 0 || vertices.some(point =>
                        point.length !== 3 || !point.every(Number.isFinite))) {
                        throw new Error('重ね表示の三角形に有限の E/N/U 座標が必要です。');
                    }
                    const geometry = new THREE.BufferGeometry();
                    geometry.setAttribute('position', new THREE.Float32BufferAttribute(
                        vertices.flatMap(point => toScene(...point, center)), 3));
                    const material = new THREE.MeshBasicMaterial({
                        color, opacity: 0.55, transparent: true, side: THREE.DoubleSide, depthWrite: false,
                    });
                    group.add(new THREE.Mesh(geometry, material));
                }
            }
            state = { label: nextLabel, basis, reason,
                triangles: center ? triangles.reduce((count, layer) => count + layer.vertices.length / 3, 0) : 0 };
            title.textContent = nextLabel;
            note.textContent = reason;
            toggle.disabled = !state.triangles;
            registry.setVisible(id, toggle.checked);
            requestRender();
        }
        update();
        return {
            update,
            setVisible: visible => registry.setVisible(id, visible),
            dispose() { remove(); clearGroup(group); row.remove(); },
        };
    };
}
