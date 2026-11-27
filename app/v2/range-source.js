export class RangeNotSupportedError extends Error {
    name = 'RangeNotSupportedError';
}

function validateRange(begin, end, size) {
    if (!Number.isSafeInteger(begin) || !Number.isSafeInteger(end)
        || begin < 0 || end < begin || end > size) {
        throw new RangeError(`Invalid range [${begin}, ${end}) for size ${size}`);
    }
}

export async function createHttpRangeSource(url, fetchFn = globalThis.fetch) {
    const stats = { requests: 0, bytes: 0 };
    let size;

    async function read(begin, end, signal) {
        stats.requests++;
        const response = await fetchFn(url, {
            headers: { Range: `bytes=${begin}-${end - 1}` },
            signal,
        });
        if (!response.ok) {
            await response.body?.cancel().catch(() => {});
            throw new Error(`HTTP ${response.status} for ${url}`);
        }
        const contentRange = response.headers.get('Content-Range');
        if (response.status === 206 && contentRange === null) {
            await response.body?.cancel().catch(() => {});
            throw new Error(`Missing Content-Range for ${url}; check CORS Access-Control-Expose-Headers`);
        }
        const match = /^bytes (\d+)-(\d+)\/(\d+)$/i.exec(contentRange);
        const [first, last, total] = match?.slice(1).map(Number) ?? [];
        if (response.status !== 206 || first !== begin || last !== end - 1
            || !Number.isSafeInteger(total) || total < end
            || (size !== undefined && total !== size) || !response.body) {
            await response.body?.cancel().catch(() => {});
            throw new RangeNotSupportedError(`Invalid HTTP Range response for ${url}`);
        }

        const bytes = new Uint8Array(end - begin);
        const reader = response.body.getReader();
        let offset = 0;
        try {
            for (;;) {
                const { done, value } = await reader.read();
                if (done) break;
                stats.bytes += value.byteLength;
                if (value.byteLength > bytes.length - offset) {
                    await reader.cancel().catch(() => {});
                    throw new RangeNotSupportedError('HTTP Range body exceeds requested length');
                }
                bytes.set(value, offset);
                offset += value.byteLength;
            }
        } finally {
            reader.releaseLock();
        }
        if (offset !== bytes.length) {
            throw new RangeNotSupportedError('HTTP Range body is shorter than requested');
        }
        return { bytes, total, headers: response.headers };
    }

    const initial = await read(0, 1);
    size = initial.total;
    return {
        size,
        etag: initial.headers.get('ETag'),
        lastModified: initial.headers.get('Last-Modified'),
        descriptor: { type: 'http', url },
        stats,
        async getRange(begin, end, { signal } = {}) {
            validateRange(begin, end, size);
            signal?.throwIfAborted();
            if (begin === end) return new Uint8Array(0);
            return (await read(begin, end, signal)).bytes;
        },
    };
}

export function createFileRangeSource(blob, name = blob.name ?? 'Blob') {
    const size = blob.size;
    const stats = { requests: 0, bytes: 0 };
    return {
        size,
        descriptor: { type: 'file', file: blob },
        stats,
        async getRange(begin, end, { signal } = {}) {
            validateRange(begin, end, size);
            signal?.throwIfAborted();
            if (begin === end) return new Uint8Array(0);
            stats.requests++;
            const bytes = new Uint8Array(await blob.slice(begin, end).arrayBuffer());
            stats.bytes += bytes.byteLength;
            signal?.throwIfAborted();
            if (bytes.byteLength !== end - begin) {
                throw new RangeError(`Short read from ${name}`);
            }
            return bytes;
        },
    };
}

export async function sourceFromDescriptor(desc) {
    if (desc.type === 'http') return createHttpRangeSource(desc.url);
    if (desc.type === 'file') return createFileRangeSource(desc.file);
    throw new TypeError(`Unknown range source type: ${desc.type}`);
}
