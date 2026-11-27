import { clearGroup } from './overlay-utils.js';
import { toScene } from './rtc.js';

export function tinRenderCoordinates(surface, centerOffset) {
    const { min, max } = surface.bounds;
    const center = min.map((value, axis) => value / 2 + max[axis] / 2);
    const positions = new Float32Array(surface.coordinates.length);
    // Only active faces contribute to the GPU geometry and its culling bounds.
    const projected = new Uint8Array(positions.length / 3);
    for (const index of surface.triangles) {
        if (projected[index]) continue;
        projected[index] = 1;
        const offset = index * 3;
        const { coordinates } = surface;
        positions.set(toScene(coordinates[offset], coordinates[offset + 1], coordinates[offset + 2], center), offset);
    }
    return { positions, origin: toScene(...center, centerOffset) };
}

export function createTinOverlay({ registry, requestRender }) {
    const group = new THREE.Group();
    group.visible = false;
    let gate = { allowed: false, reason: '' };
    let surface, centerOffset, mode, geometryData;
    const overlay = {
        update,
        setVisible(visible) {
            group.visible = visible && gate.allowed;
            requestRender();
        },
        setGate(next) { gate = next; },
        state,
    };
    registry.register('design-surface', { label: '設計面', group, setVisible: overlay.setVisible,
        gate: () => gate, state });
    function update(nextSurface, nextCenter, nextMode, visible) {
        if (surface !== nextSurface || centerOffset !== nextCenter) {
            clearGroup(group);
            surface = nextSurface;
            centerOffset = nextCenter;
            geometryData = surface && centerOffset ? tinRenderCoordinates(surface, centerOffset) : null;
            mode = null;
        }
        if (geometryData && mode !== nextMode) {
            clearGroup(group);
            const geometry = new THREE.BufferGeometry();
            geometry.setAttribute('position', new THREE.BufferAttribute(geometryData.positions, 3));
            const material = { color: 0xffb047, transparent: true, depthTest: true, depthWrite: false };
            let object;
            if (nextMode === 'face') {
                geometry.setIndex(new THREE.BufferAttribute(surface.triangles, 1));
                object = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({
                    ...material, opacity: 0.4, side: THREE.DoubleSide,
                    polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1,
                }));
            } else {
                geometry.setIndex(new THREE.BufferAttribute(surface[nextMode], 1));
                object = new THREE.LineSegments(geometry, new THREE.LineBasicMaterial(material));
            }
            object.position.fromArray(geometryData.origin);
            object.renderOrder = 10;
            group.add(object);
            mode = nextMode;
        }
        registry.setVisible('design-surface', visible);
    }

    function state() {
        const object = group.children[0];
        if (!object) return null;
        const { geometry, material } = object;
        const index = geometry.index.getX(0);
        const firstPoint = geometry.index.count
            ? new THREE.Vector3().fromBufferAttribute(geometry.attributes.position, index).add(object.position).toArray()
            : null;
        return { mode, visible: group.visible, firstPoint,
            indices: geometry.index.count, depthTest: material.depthTest, depthWrite: material.depthWrite,
            renderOrder: object.renderOrder, transparent: material.transparent };
    }
    return overlay;
}
