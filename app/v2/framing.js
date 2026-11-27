const dot = (a, b) => a.reduce((sum, value, i) => sum + value * b[i], 0);
const cross = ([x, y, z], [a, b, c]) => [y * c - z * b, z * a - x * c, x * b - y * a];
const unit = v => {
    const length = Math.hypot(...v);
    return v.map(value => value / length);
};

// direction points from the box center toward the camera. Camera up is +Y.
export function fitDistance({ corners, direction, fovYDeg, aspect, fill }) {
    const center = [0, 1, 2].map(axis => {
        const values = corners.map(corner => corner[axis]);
        return (Math.min(...values) + Math.max(...values)) / 2;
    });
    const back = unit(direction);
    const right = unit(cross(Math.hypot(back[0], back[2]) > 0 ? [0, 1, 0] : [0, 0, 1], back));
    const up = cross(back, right);
    const tanY = Math.tan(fovYDeg * Math.PI / 360) * fill;
    const tanX = tanY * aspect;
    const offsets = corners.map(corner => corner.map((value, axis) => value - center[axis]));
    const radius = Math.max(...offsets.map(offset => Math.hypot(...offset)));
    const clearance = Math.max(radius * 1e-12, 0.05);
    const projected = offsets.map(offset => ({
        back: dot(offset, back),
        depth: Math.max(Math.abs(dot(offset, right)) / tanX, Math.abs(dot(offset, up)) / tanY, clearance),
    }));
    let distance = radius / Math.sin(Math.atan(Math.min(tanX, tanY))) + clearance;
    for (let i = 0; i < 3; i++) {
        // Projection divides by distance - back. Correct the worst corner's depth deficit.
        distance += Math.max(...projected.map(corner => corner.depth - (distance - corner.back)));
    }
    return distance;
}
