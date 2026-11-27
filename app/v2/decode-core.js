import { PointData } from '../vendor/copc/lib/las/point-data.js';
import { View } from '../vendor/copc/lib/las/view.js';

const dimensions = ['X', 'Y', 'Z', 'Red', 'Green', 'Blue', 'Intensity', 'Classification'];

export function createDecoder({ lazPerf }) {
    return {
        async decode(compressed, header, eb, node) {
            const { pointCount } = node;
            const start = performance.now();
            const buffer = await PointData.decompressChunk(compressed, {
                pointCount,
                pointDataRecordFormat: header.pointDataRecordFormat,
                pointDataRecordLength: header.pointDataRecordLength,
            }, lazPerf);
            const extractStart = performance.now();
            // View intersects the include list with the available extractors.
            const view = View.create(buffer, header, eb, dimensions);
            const getX = view.getter('X');
            const getY = view.getter('Y');
            const getZ = view.getter('Z');
            const origX = new Float64Array(pointCount);
            const origY = new Float64Array(pointCount);
            const origZ = new Float64Array(pointCount);
            for (let i = 0; i < pointCount; i++) {
                origX[i] = getX(i);
                origY[i] = getY(i);
                origZ[i] = getZ(i);
            }

            let rgb = null;
            if (['Red', 'Green', 'Blue'].every(name => Object.hasOwn(view.dimensions, name))) {
                const red = view.getter('Red');
                const green = view.getter('Green');
                const blue = view.getter('Blue');
                rgb = new Uint16Array(3 * pointCount);
                for (let i = 0; i < pointCount; i++) {
                    rgb[3 * i] = red(i);
                    rgb[3 * i + 1] = green(i);
                    rgb[3 * i + 2] = blue(i);
                }
            }
            function extractOptional(name, ArrayType) {
                if (!Object.hasOwn(view.dimensions, name)) return null;
                const getter = view.getter(name);
                const values = new ArrayType(pointCount);
                for (let i = 0; i < pointCount; i++) values[i] = getter(i);
                return values;
            }
            const intensity = extractOptional('Intensity', Uint16Array);
            const classification = extractOptional('Classification', Uint8Array);

            return {
                pointCount, origX, origY, origZ, rgb, intensity, classification,
                decompressMs: extractStart - start,
                extractMs: performance.now() - extractStart,
            };
        },
    };
}
