import { createSha256 } from './package-sha256.js';

export const FORMAT_TOKEN = 'genba-package';
const ACCEPTED_FORMATS = new Set([FORMAT_TOKEN, 'lrtk-package']);
export const FORMAT_VERSION = 1;
const manifestPath = 'manifest.json';
const digestPath = 'manifest.sha256';
const cloudPath = 'data/pointcloud.copc.laz';
const endSignature = 0x06054b50;
const entrySignature = 0x02014b50;
const localSignature = 0x04034b50;
const chunkSize = 16 * 1024 * 1024;
const maxEntryBuffer = 64 * 1024 * 1024;
const maxResultBuffer = 128 * 1024 * 1024;
const decoder = new TextDecoder('utf-8', { fatal: true });
const hexDigest = /^[0-9a-f]{64}$/i;

function require(condition, message) {
    if (!condition) throw new Error(message);
}

function view(bytes) {
    return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

function safeNumber(value) {
    require(value <= BigInt(Number.MAX_SAFE_INTEGER), 'ZIP64 のサイズまたは位置が安全整数の上限を超えています。');
    return Number(value);
}

function safeName(name) {
    require(typeof name === 'string' && !/[\\:\x00-\x1f\x7f]/.test(name)
        && name.split('/').every(part => part && !/[ .]$/.test(part)), 'ZIP のファイル名が無効です。');
    return name;
}

function readZip64Extra(extra, size, compressedSize, localOffset) {
    const needs = [size === 0xffffffff, compressedSize === 0xffffffff, localOffset === 0xffffffff];
    if (!needs.some(Boolean)) return [size, compressedSize, localOffset];
    const data = view(extra);
    for (let i = 0; i + 4 <= extra.length;) {
        const id = data.getUint16(i, true);
        const length = data.getUint16(i + 2, true);
        const begin = i + 4;
        require(begin + length <= extra.length, 'ZIP の拡張フィールドが壊れています。');
        if (id === 1) {
            let cursor = begin;
            return [size, compressedSize, localOffset].map((value, index) => {
                if (!needs[index]) return value;
                require(cursor + 8 <= begin + length, 'ZIP64 の拡張フィールドが不足しています。');
                const parsed = safeNumber(data.getBigUint64(cursor, true));
                cursor += 8;
                return parsed;
            });
        }
        i = begin + length;
    }
    throw new Error('ZIP64 の拡張フィールドがありません。');
}

async function centralDirectory(source) {
    const { size } = source;
    require(Number.isSafeInteger(size) && size >= 22, 'ZIP の終了レコードがありません。');
    const tailStart = Math.max(0, size - 65557);
    const tail = view(await source.getRange(tailStart, size));
    let end = tail.byteLength - 22;
    while (end >= 0 && (tail.getUint32(end, true) !== endSignature
        || end + 22 + tail.getUint16(end + 20, true) !== tail.byteLength)) end--;
    require(end >= 0, 'ZIP の終了レコードがありません。');
    require(tail.getUint16(end + 4, true) === 0 && tail.getUint16(end + 6, true) === 0,
        '分割 ZIP には対応していません。');
    let count = tail.getUint16(end + 10, true);
    let length = tail.getUint32(end + 12, true);
    let offset = tail.getUint32(end + 16, true);
    require(tail.getUint16(end + 8, true) === count, '分割 ZIP には対応していません。');
    let limit = tailStart + end;
    if (limit >= 20) {
        const locator = view(await source.getRange(limit - 20, limit));
        if (locator.getUint32(0, true) === 0x07064b50) {
            require(locator.getUint32(4, true) === 0 && locator.getUint32(16, true) === 1, '分割 ZIP には対応していません。');
            const position = safeNumber(locator.getBigUint64(8, true));
            require(position + 56 <= limit - 20, 'ZIP64 の終了位置が無効です。');
            const zip64 = view(await source.getRange(position, position + 56));
            require(zip64.getUint32(0, true) === 0x06064b50 && zip64.getBigUint64(4, true) >= 44n
                && BigInt(position + 12) + zip64.getBigUint64(4, true) === BigInt(limit - 20)
                && zip64.getUint32(16, true) === 0 && zip64.getUint32(20, true) === 0
                && zip64.getBigUint64(24, true) === zip64.getBigUint64(32, true), 'ZIP64 の終了レコードが無効です。');
            count = safeNumber(zip64.getBigUint64(32, true));
            length = safeNumber(zip64.getBigUint64(40, true));
            offset = safeNumber(zip64.getBigUint64(48, true));
            limit = position;
        } else {
            require(count !== 65535 && length !== 0xffffffff && offset !== 0xffffffff, 'ZIP64 ロケータがありません。');
        }
    }
    require(offset <= limit && length <= limit - offset && length <= maxEntryBuffer && count <= length / 46,
        'ZIP 中央目録の範囲が無効です。');
    return { count, offset, bytes: await source.getRange(offset, offset + length) };
}

async function hashChunks(chunks, useWorker) {
    if (!useWorker || typeof Worker === 'undefined') {
        const digest = createSha256();
        for await (const chunk of chunks) digest.update(chunk);
        return digest.hex();
    }
    const worker = new Worker(new URL('./package-hash-worker.js', import.meta.url), { type: 'module' });
    function send(chunk) {
        return new Promise((resolve, reject) => {
            worker.onmessage = event => resolve(event.data);
            worker.onerror = event => reject(new Error(event.message || 'SHA-256 の計算に失敗しました。'));
            worker.postMessage(chunk, chunk ? [chunk.buffer] : []);
        });
    }
    try {
        for await (const chunk of chunks) await send(chunk);
        return await send(null);
    } finally {
        worker.terminate();
    }
}

export async function readZip(source) {
    const directory = await centralDirectory(source);
    const { bytes } = directory;
    const central = view(bytes);
    let cursor = 0;
    const entries = new Map();
    const names = new Set();
    for (let i = 0; i < directory.count; i++) {
        require(cursor + 46 <= bytes.length && central.getUint32(cursor, true) === entrySignature,
            'ZIP 中央目録のエントリが壊れています。');
        const flags = central.getUint16(cursor + 8, true);
        const method = central.getUint16(cursor + 10, true);
        const nameLength = central.getUint16(cursor + 28, true);
        const extraLength = central.getUint16(cursor + 30, true);
        const nameStart = cursor + 46;
        const extraStart = nameStart + nameLength;
        const extraEnd = extraStart + extraLength;
        const next = extraEnd + central.getUint16(cursor + 32, true);
        require(next <= bytes.length && !(flags & 1) && central.getUint16(cursor + 34, true) === 0,
            '暗号化または分割された ZIP には対応していません。');
        const rawName = bytes.subarray(nameStart, extraStart);
        const label = decoder.decode(rawName);
        const isDirectory = label.endsWith('/');
        const name = safeName(isDirectory ? label.slice(0, -1) : label);
        const mode = central.getUint32(cursor + 38, true) >>> 16;
        require(!names.has(name) && (mode & 0xf000) !== 0xa000, `ZIP エントリが無効です（${name}）。`);
        names.add(name);
        const [size, compressedSize, localOffset] = readZip64Extra(bytes.subarray(extraStart, extraEnd),
            central.getUint32(cursor + 24, true), central.getUint32(cursor + 20, true), central.getUint32(cursor + 42, true));
        if (!isDirectory) entries.set(name, { name, size, compressedSize, localOffset, method, rawName });
        cursor = next;
    }
    require(cursor === bytes.length, 'ZIP 中央目録の長さが一致しません。');
    for (const name of names) {
        for (let end = name.indexOf('/'); end !== -1; end = name.indexOf('/', end + 1)) {
            require(!entries.has(name.slice(0, end)), `ZIP 内のファイルとディレクトリが衝突しています（${name}）。`);
        }
    }


    for (const entry of entries.values()) {
        const { localOffset, compressedSize, method, rawName, name } = entry;
        require(localOffset <= directory.offset - 30, `ZIP のローカルヘッダーが無効です（${name}）。`);
        const local = view(await source.getRange(localOffset, localOffset + 30));
        const nameLength = local.getUint16(26, true);
        const offset = localOffset + 30 + nameLength + local.getUint16(28, true);
        require(local.getUint32(0, true) === localSignature && !(local.getUint16(6, true) & 1)
            && local.getUint16(8, true) === method && nameLength === rawName.length
            && offset <= directory.offset && compressedSize <= directory.offset - offset,
        `ZIP エントリの位置が無効です（${name}）。`);
        const localName = await source.getRange(localOffset + 30, localOffset + 30 + nameLength);
        require(localName.every((byte, index) => byte === rawName[index]), 'ZIP のファイル名が一致しません。');
        entry.offset = offset;
    }
    const ordered = [...entries.values()].sort((a, b) => a.localOffset - b.localOffset);
    for (let i = 1; i < ordered.length; i++) {
        require(ordered[i - 1].offset + ordered[i - 1].compressedSize <= ordered[i].localOffset, 'ZIP エントリの範囲が重なっています。');
    }

    async function* readChunks(entry, signal) {
        if (entry.method === 0) {
            require(entry.size === entry.compressedSize, `無圧縮エントリのサイズが一致しません（${entry.name}）。`);
            for (let offset = 0; offset < entry.size; offset += chunkSize) {
                signal?.throwIfAborted();
                yield await source.getRange(entry.offset + offset, entry.offset + Math.min(offset + chunkSize, entry.size), { signal });
            }
            return;
        }
        require(entry.method === 8, `ZIP の圧縮方式に対応していません（${entry.name}）。`);
        let offset = 0;
        const input = new ReadableStream({
            async pull(controller) {
                if (offset === entry.compressedSize) return controller.close();
                signal?.throwIfAborted();
                const end = Math.min(offset + chunkSize, entry.compressedSize);
                controller.enqueue(await source.getRange(entry.offset + offset, entry.offset + end, { signal }));
                offset = end;
            },
        });
        const reader = input.pipeThrough(new DecompressionStream('deflate-raw')).getReader();
        let decoded = 0;
        try {
            for (;;) {
                signal?.throwIfAborted();
                const { done, value } = await reader.read();
                if (done) break;
                decoded += value.length;
                require(decoded <= entry.size, 'ZIP の展開サイズが宣言値を超えています。');
                yield value;
            }
            require(decoded === entry.size, 'ZIP の展開サイズが一致しません。');
        } finally {
            await reader.cancel().catch(() => {});
            reader.releaseLock();
        }
    }

    async function readEntry(name, limit = maxEntryBuffer) {
        const entry = entries.get(name);
        if (!entry) return null;
        require(entry.size <= limit, `ファイルが読み取り上限を超えています（${name}）。`);
        const buffer = new Uint8Array(entry.size);
        let offset = 0;
        for await (const chunk of readChunks(entry)) {
            buffer.set(chunk, offset);
            offset += chunk.length;
        }
        return buffer;
    }

    async function verifyEntry(name, expected, signal) {
        const entry = entries.get(name);
        require(entry, `パッケージにファイルがありません（${name}）。`);
        const digest = await hashChunks(readChunks(entry, signal), entry.size > maxEntryBuffer);
        require(digest === expected.toLowerCase(), `SHA-256 が一致しません（${name}）。`);
    }

    return { entries, readEntry, verifyEntry };
}

export async function isPackageSource(source) {
    if (source.size < 4) return false;
    const signature = view(await source.getRange(0, 4)).getUint32(0, true);
    if (signature !== localSignature && signature !== endSignature) return false;
    const zip = await readZip(source);
    return zip.entries.has(manifestPath);
}

export async function openPackage(source) {
    const zip = await readZip(source);
    const raw = await zip.readEntry(manifestPath);
    require(raw, 'manifest.json がありません。');
    const checksum = await zip.readEntry(digestPath, 128);
    if (checksum) {
        const expected = decoder.decode(checksum).trim();
        const digest = createSha256();
        digest.update(raw);
        require(hexDigest.test(expected) && digest.hex() === expected.toLowerCase(), 'manifest.json の SHA-256 が一致しません。');
    }
    const manifest = JSON.parse(decoder.decode(raw));
    require(ACCEPTED_FORMATS.has(manifest?.format) && Number.isSafeInteger(manifest.formatVersion) && manifest.formatVersion >= 1
        && typeof manifest.packageId === 'string' && manifest.packageId && Array.isArray(manifest.files)
        && manifest.dataset && typeof manifest.dataset === 'object', 'manifest.json の形式が無効です。');
    const files = new Map();
    for (const file of manifest.files) {
        const name = safeName(file?.path);
        require(name !== manifestPath && name !== digestPath && !files.has(name) && zip.entries.has(name)
            && zip.entries.get(name).size === file.size && typeof file.sha256 === 'string' && hexDigest.test(file.sha256),
        `manifest のファイル情報が無効です（${name}）。`);
        files.set(name, file);
    }
    const cloud = zip.entries.get(cloudPath);
    require(cloud && files.get(cloudPath)?.role === 'pointcloud', 'COPC エントリがありません。');
    require(cloud.method === 0 && cloud.size === cloud.compressedSize, '圧縮された COPC は範囲読みで開けません。');
    const deferredEntries = [];
    const unsupportedEntries = [];
    let checkedBytes = 0;
    for (const [name, file] of files) {
        if (name === cloudPath) continue;
        const entry = zip.entries.get(name);
        if (entry.method !== 0 && entry.method !== 8) {
            unsupportedEntries.push(name);
        } else if (file.role === 'source' || file.role === 'photo' || name.startsWith('data/source.') || name.startsWith('annotations/photos/')
                || name === 'design/design.xml' || name === 'annotations/annotations.json'
                || Math.max(entry.size, entry.compressedSize) > maxEntryBuffer - checkedBytes) {
            deferredEntries.push(name);
        } else {
            await zip.verifyEntry(name, file.sha256);
            checkedBytes += Math.max(entry.size, entry.compressedSize);
        }
    }
    const size = cloud.size;
    const stats = { requests: 0, bytes: 0 };
    const pointCloud = {
        size, copcSha256: files.get(cloudPath).sha256, etag: manifest.dataset.revision === '版不明' ? null : manifest.dataset.revision ?? null,
        lastModified: null, descriptor: { type: 'package', packageId: manifest.packageId }, stats,
        async getRange(begin, end, options) {
            require(Number.isSafeInteger(begin) && Number.isSafeInteger(end) && 0 <= begin && begin <= end && end <= size,
                'COPC の範囲が無効です。');
            const data = await source.getRange(cloud.offset + begin, cloud.offset + end, options);
            stats.requests++;
            stats.bytes += data.length;
            return data;
        },
    };
    const extras = [...zip.entries.keys()].filter(name => name !== manifestPath && name !== digestPath
        && !['pointcloud', 'source', 'design', 'annotations', 'photo', 'companion', 'result'].includes(files.get(name)?.role));
    return { manifest, manifestVerified: Boolean(checksum), pointCloud, extraEntries: extras,
        entries: zip.entries, deferredEntries, unsupportedEntries,
        readEntry: async name => {
            const file = files.get(name);
            if (!file) return null;
            const bytes = await zip.readEntry(name, file.role === 'result' ? maxResultBuffer : maxEntryBuffer);
            if (deferredEntries.includes(name)) {
                const digest = createSha256();
                digest.update(bytes);
                require(digest.hex() === file.sha256.toLowerCase(), `SHA-256 が一致しません（${name}）。`);
            }
            return bytes;
        },
        verifyCopc: signal => zip.verifyEntry(cloudPath, files.get(cloudPath).sha256, signal),
        async verifyDeferred(signal) {
            await zip.verifyEntry(cloudPath, files.get(cloudPath).sha256, signal);
            for (const name of deferredEntries) await zip.verifyEntry(name, files.get(name).sha256, signal);
        },
    };
}

export function packageCompanions(pkg) {
    const omitted = new Set(pkg.unsupportedEntries);
    const readCompanion = name => omitted.has(name) ? null : pkg.readEntry(name);
    const decodeJson = async name => {
        const bytes = await readCompanion(name);
        return bytes ? JSON.parse(decoder.decode(bytes)) : null;
    };
    const photos = new Map();
    const urls = new Set();
    let disposed = false;
    let design, annotations;
    return {
        getJson: name => decodeJson('companions/' + name),
        getBinary: async name => (await readCompanion('companions/' + name))?.buffer ?? null,
        getPhotoUrl: url => {
            if (disposed || typeof url !== 'string') return null;
            if (!photos.has(url)) {
                const pending = Promise.resolve(readCompanion('annotations/photos/' + url.split('/').at(-1)))
                    .then(bytes => {
                        if (!bytes || disposed) return null;
                        const objectUrl = URL.createObjectURL(new Blob([bytes]));
                        urls.add(objectUrl);
                        return objectUrl;
                    }).catch(error => {
                        photos.delete(url);
                        throw error;
                    });
                photos.set(url, pending);
            }
            return photos.get(url);
        },
        lazyPhotos: true,
        getLandXml: () => design ??= Promise.resolve(readCompanion('design/design.xml'))
            .then(bytes => bytes ? new File([bytes], 'design.xml') : null).catch(error => {
                design = undefined;
                throw error;
            }),
        getAnnotations: () => annotations ??= Promise.resolve(readCompanion('annotations/annotations.json'))
            .then(bytes => bytes ? decoder.decode(bytes) : null).catch(error => {
                annotations = undefined;
                throw error;
            }),
        dispose() {
            disposed = true;
            for (const url of urls) URL.revokeObjectURL(url);
            urls.clear();
            photos.clear();
        },
    };
}
