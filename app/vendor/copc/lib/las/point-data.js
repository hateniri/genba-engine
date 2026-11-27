import { createLazPerf } from '../../../laz-perf/laz-perf-auto.js';
import { Header } from './header.js';
export const PointData = { createLazPerf, decompressChunk, decompressFile };
let ourLazPerfPromise = undefined;
async function getLazPerf(suppliedLazPerf) {
    if (suppliedLazPerf)
        return suppliedLazPerf;
    if (!ourLazPerfPromise)
        ourLazPerfPromise = createLazPerf();
    return ourLazPerfPromise;
}
export async function decompressChunk(compressed, { pointCount, pointDataRecordFormat, pointDataRecordLength }, suppliedLazPerf) {
    const LazPerf = await getLazPerf(suppliedLazPerf);
    const outBuffer = new Uint8Array(pointCount * pointDataRecordLength);
    let blobPointer = 0;
    let dataPointer = 0;
    let decoder;
    try {
        blobPointer = LazPerf._malloc(compressed.byteLength);
        dataPointer = LazPerf._malloc(pointDataRecordLength);
        decoder = new LazPerf.ChunkDecoder();
        LazPerf.HEAPU8.set(new Uint8Array(compressed.buffer, compressed.byteOffset, compressed.byteLength), blobPointer);
        decoder.open(pointDataRecordFormat, pointDataRecordLength, blobPointer);
        for (let i = 0; i < pointCount; ++i) {
            decoder.getPoint(dataPointer);
            outBuffer.set(new Uint8Array(LazPerf.HEAPU8.buffer, dataPointer, pointDataRecordLength), i * pointDataRecordLength);
        }
    }
    finally {
        LazPerf._free(blobPointer);
        LazPerf._free(dataPointer);
        decoder?.delete();
    }
    return outBuffer;
}
export async function decompressFile(file, suppliedLazPerf) {
    const LazPerf = await getLazPerf(suppliedLazPerf);
    const header = Header.parse(file);
    const { pointCount, pointDataRecordLength } = header;
    const outBuffer = new Uint8Array(pointCount * pointDataRecordLength);
    let blobPointer = 0;
    let dataPointer = 0;
    let reader;
    try {
        blobPointer = LazPerf._malloc(file.byteLength);
        dataPointer = LazPerf._malloc(pointDataRecordLength);
        reader = new LazPerf.LASZip();
        LazPerf.HEAPU8.set(new Uint8Array(file.buffer, file.byteOffset, file.byteLength), blobPointer);
        reader.open(blobPointer, file.byteLength);
        for (let i = 0; i < pointCount; ++i) {
            reader.getPoint(dataPointer);
            outBuffer.set(new Uint8Array(LazPerf.HEAPU8.buffer, dataPointer, pointDataRecordLength), i * pointDataRecordLength);
        }
    }
    finally {
        LazPerf._free(blobPointer);
        LazPerf._free(dataPointer);
        reader?.delete();
    }
    return outBuffer;
}
