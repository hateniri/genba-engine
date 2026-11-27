import { createLazPerf } from '../vendor/laz-perf/laz-perf-worker.js';
import { createDecoder } from './decode-core.js';

let decoder, header, eb;
self.onmessage = async ({ data }) => {
    const { type, jobId, compressed, pointCount, wasmUrl } = data;
    try {
        if (type === 'init') {
            ({ header, eb } = data);
            decoder = createDecoder({ lazPerf: await createLazPerf({ locateFile: () => wasmUrl }) });
            self.postMessage({ type: 'ready', stats: { requests: 0, bytes: 0 } });
        } else if (type === 'decode') {
            const result = await decoder.decode(new Uint8Array(compressed), header, eb, { pointCount });
            const transfer = Object.values(result).filter(ArrayBuffer.isView).map(value => value.buffer);
            self.postMessage({ type: 'decoded', jobId, result }, transfer);
        }
    } catch (error) {
        self.postMessage({ type: 'error', jobId, message: error.message });
    }
};
