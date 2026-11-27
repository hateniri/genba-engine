import { PLUGIN_API_VERSION } from '../../../app/v2/plugin-api.js';

export const manifest = {
    id: 'triangle-example', name: '範囲を示す三角形の例', apiVersion: PLUGIN_API_VERSION, kind: 'overlay',
};

export function setup(context) {
    const overlay = context.registerOverlay({ label: manifest.name });
    function draw({ pointCloud }) {
        if (!pointCloud?.hasCrs) {
            overlay.update({ reason: '座標系が分かる点群を開いてください。' });
            return;
        }
        const { min, max } = pointCloud.bounds;
        const [e, n, u] = min;
        overlay.update({ triangles: [{ vertices: [[e, n, u], [max[0], n, u], [e, max[1], u]], color: 0x75bfff }] });
    }
    context.onDataChange(draw);
    draw(context.readMetadata());
}
