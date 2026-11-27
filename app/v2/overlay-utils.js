export function clearGroup(group) {
    for (const object of [...group.children]) {
        group.remove(object);
        object.geometry.dispose();
        object.material.dispose();
    }
}

export function addMarker(group, position, radius, color) {
    const marker = new THREE.Mesh(new THREE.SphereGeometry(radius, 16, 12),
        new THREE.MeshBasicMaterial({ color }));
    marker.position.fromArray(position);
    group.add(marker);
    return marker;
}

export function insideExpandedBounds(point, { min, max }, { axes = [0, 1, 2], minMargin = 0 } = {}) {
    return axes.every(axis => {
        const value = point[axis];
        const margin = Math.max((max[axis] - min[axis]) * 0.5, minMargin);
        return value >= min[axis] - margin && value <= max[axis] + margin;
    });
}

export function photoFrameGate(trajectory, meta) {
    const origin = trajectory?.geo_origin;
    if (origin === undefined) return { allowed: true };
    const matches = meta?.frame === 'local-enu' && ['lat', 'lon'].every(axis => {
        const trajectoryValue = origin?.[axis];
        const cloudValue = meta.geo_origin?.[axis];
        return Number.isFinite(trajectoryValue) && Number.isFinite(cloudValue)
            && Math.abs(trajectoryValue - cloudValue) <= 1e-7;
    });
    if (matches) return { allowed: true };
    return {
        allowed: false,
        reason: '写真の位置基準（緯度経度）が点群の座標系と一致するか確認できないため一覧のみ',
    };
}

export function validTriple(value) {
    return Array.isArray(value) && value.length === 3 && value.every(Number.isFinite);
}
