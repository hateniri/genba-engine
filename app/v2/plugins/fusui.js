import { PLUGIN_API_VERSION } from '../plugin-api.js';

export const manifest = {
    id: 'fusui', name: '風水（鬼門・裏鬼門、各±22.5°）', apiVersion: PLUGIN_API_VERSION, kind: 'overlay',
};

const halfAngle = 22.5;
const segmentCount = 16;

export function fusuiSectors(center, radius, northBearingDeg) {
    return [45, 225].map((offset, index) => {
        const point = step => {
            const angle = (northBearingDeg + offset - halfAngle + 2 * halfAngle * step / segmentCount) * Math.PI / 180;
            return [center[0] + radius * Math.sin(angle), center[1] + radius * Math.cos(angle), center[2]];
        };
        const vertices = [];
        for (let step = 0; step < segmentCount; step++) vertices.push([...center], point(step), point(step + 1));
        return { vertices, color: index ? 0xc58bff : 0x49e4c5 };
    });
}

export function setup(context) {
    const overlay = context.registerOverlay({ label: manifest.name });
    function render({ pointCloud, design }) {
        const north = pointCloud?.north;
        if (!north?.available && !north?.gridNorthAvailable) {
            overlay.update({ reason: north?.reason || '方位を表示するには点群を開いてください。' });
            return;
        }
        const { min, max } = design?.bounds ?? pointCloud.bounds;
        const center = min.map((value, axis) => value / 2 + max[axis] / 2);
        const radius = Math.max(max[0] - min[0], max[1] - min[1]) * 0.45;
        const basis = north.available ? '真北' : '座標北';
        if (!(radius > 0) || !Number.isFinite(radius) || !center.every(Number.isFinite)) {
            overlay.update({ basis, reason: '表示範囲を確認できないため、扇形を描けません。' });
            return;
        }
        overlay.update({ label: `${manifest.name} ／ ${basis}基準`, basis,
            triangles: fusuiSectors(center, radius, north.available ? north.trueNorthGridBearingDeg : 0) });
    }
    context.onDataChange(render);
    render(context.readMetadata());
}
