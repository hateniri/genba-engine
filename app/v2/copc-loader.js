import { Copc } from '../vendor/copc/lib/index.js';
import { sourceFromDescriptor } from './range-source.js';
import { keyParse, keyToString, parentKey } from './rtc.js';

const DETAIL_PRIORITY = 1e9;

function withAbort(task, signal) {
    if (!signal) return task;
    signal.throwIfAborted();
    return new Promise((resolve, reject) => {
        const abort = () => reject(signal.reason);
        signal.addEventListener('abort', abort, { once: true });
        const finish = callback => value => {
            signal.removeEventListener('abort', abort);
            callback(value);
        };
        task.then(finish(resolve), finish(reject));
    });
}

export class CopcLoader {
    constructor({ source, workerUrls, onDecoded, onHierarchyChanged, onError, lazyWorkers = false, maxWorkers = 2 }) {
        Object.assign(this, { source, workerUrls, onDecoded, onHierarchyChanged, onError });
        this.lazyWorkers = lazyWorkers;
        this.maxWorkers = Number.isSafeInteger(maxWorkers) && maxWorkers > 0 ? maxWorkers : 2;
        this.generation = 0;
        this.workers = [];
        this.jobs = new Map();
        this.nextJobId = 0;
    }

    close() {
        this.generation++;
        this.controller?.abort();
        for (const job of this.jobs.values()) {
            job.controller?.abort();
            job.detail?.reject(this.controller.signal.reason);
        }
        for (const slot of this.workers) {
            slot.job?.controller?.abort();
        }
        this.terminateWorkers();
        this.jobs.clear();
        this.opened = false;
        this.workersStopped = false;
        this.stopWhenIdle = this.lazyWorkers;
    }

    keepWorkersUntilStopped() {
        this.stopWhenIdle = false;
    }

    stopWorkers() {
        this.stopWhenIdle = true;
        return this.stopIdleWorkers();
    }

    stopIdleWorkers() {
        if (this.workers.some(slot => slot.job)
            || [...this.jobs.values()].some(job => job.state === 'queued')) return false;
        this.terminateWorkers();
        this.workersStopped = true;
        this.stopWhenIdle = this.lazyWorkers;
        return true;
    }

    terminateWorkers() {
        for (const { worker } of this.workers) {
            worker.onmessage = worker.onerror = worker.onmessageerror = null;
            worker.terminate();
        }
        this.workers = [];
    }

    async open(source = this.source) {
        this.close();
        const generation = this.generation;
        const { signal } = this.controller = new AbortController();
        this.source = source;
        this.copc = null;
        this.nodes = {};
        this.pages = {};
        this.pageLoads = new Map();
        this.maxDepth = 0;
        this.decodedCount = this.decodeMs = 0;
        this.workerStats = { requests: 0, bytes: 0 };
        const rangeSource = source.getRange ? source : await sourceFromDescriptor(source);
        signal.throwIfAborted();
        this.source = rangeSource;
        const get = (b, e) => rangeSource.getRange(b, e, { signal });
        this.get = get;
        // The vendored parser optimistically prefetches 64 KiB, even for smaller files.
        const copc = await Copc.create((b, e) => get(b,
            b === 0 && e === 65536 ? Math.min(e, rangeSource.size) : e));
        const root = await Copc.loadHierarchyPage(get, copc.info.rootHierarchyPage);
        signal.throwIfAborted();
        this.copc = copc;
        this.mergePage(root);
        this.opened = true;
        const count = this.eagerWorkerCount = Math.max(1, Math.min(4, (navigator.hardwareConcurrency || 2) - 1));
        try {
            if (!this.lazyWorkers) {
                for (let i = 0; i < count; i++) this.startWorker(generation);
            }
        } catch (error) {
            this.close();
            throw error;
        }
        return copc;
    }

    mergePage({ nodes, pages }) {
        Object.assign(this.nodes, nodes);
        Object.assign(this.pages, pages);
        for (const key of [...Object.keys(nodes), ...Object.keys(pages)]) {
            this.maxDepth = Math.max(this.maxDepth, Number(key.split('-', 1)[0]));
        }
    }

    childrenState(key) {
        if (this.pages[key]) return 'page-pending';
        const [d, x, y, z] = key.split('-').map(Number);
        for (let i = 0; i < 8; i++) {
            const child = `${d + 1}-${2 * x + (i >> 2)}-${2 * y + ((i >> 1) & 1)}-${2 * z + (i & 1)}`;
            if (this.nodes[child] || this.pages[child]) return 'loaded';
        }
        return 'leaf';
    }

    ensurePage(key) {
        return this.loadPage(key).catch(() => {});
    }

    loadPage(key, { signal } = {}) {
        signal?.throwIfAborted();
        if (this.pageLoads.has(key)) return withAbort(this.pageLoads.get(key), signal);
        if (!this.pages[key] || !this.opened) return Promise.resolve();
        const generation = this.generation;
        const task = Copc.loadHierarchyPage(this.get, this.pages[key]).then(page => {
            if (generation !== this.generation) return;
            delete this.pages[key];
            this.mergePage(page);
            this.onHierarchyChanged?.();
        }).catch(error => {
            if (generation === this.generation) this.onError?.(`階層 ${key}: ${error.message}`);
            throw error;
        }).finally(() => {
            if (generation === this.generation) this.pageLoads.delete(key);
        });
        this.pageLoads.set(key, task);
        return withAbort(task, signal);
    }

    async ensureNode(key) {
        if (!this.opened) return null;
        if (Object.hasOwn(this.nodes, key)) return this.nodes[key];
        const { signal } = this.controller;
        const parsed = keyParse(key);
        const [depth] = parsed;
        if (parsed.length !== 4 || !parsed.every(Number.isSafeInteger) || depth < 0 || depth > 53
            || parsed.slice(1).some(index => index < 0 || index >= 2 ** depth)) return null;
        const ancestors = [];
        for (let ancestor = parsed; ancestor; ancestor = parentKey(ancestor)) {
            ancestors.push(keyToString(ancestor));
        }
        while (!this.nodes[key]) {
            const page = ancestors.find(id => this.pages[id]);
            if (!page) return null;
            await withAbort(this.loadPage(page), signal);
            signal.throwIfAborted();
        }
        return this.nodes[key];
    }

    async fetchNodeData(key, { signal } = {}) {
        if (!this.opened) return null;
        const datasetSignal = this.controller.signal;
        signal?.throwIfAborted();
        const node = await withAbort(this.ensureNode(key), signal);
        datasetSignal.throwIfAborted();
        signal?.throwIfAborted();
        if (!node?.pointCount) return null;
        let job = this.jobs.get(key);
        if (job?.state === 'ready') return job.result;
        if (!this.workers.length && (this.lazyWorkers || this.workersStopped)) {
            try {
                const count = this.lazyWorkers ? Math.min(2, this.maxWorkers, this.eagerWorkerCount) : this.eagerWorkerCount;
                for (let i = 0; i < count; i++) this.startWorker(this.generation);
            } catch (error) {
                this.terminateWorkers();
                throw error;
            }
        }
        if (!this.workers.length) throw new Error('デコードワーカーを利用できません');
        if (!job || job.state === 'error') {
            // A cancelled decode already posted to a worker can still serve this request.
            const running = this.runningDecode(key);
            job = running ?? {
                key, priority: 0, state: 'queued', id: ++this.nextJobId, retries: 0,
            };
            job.cancelled = false;
            this.jobs.set(key, job);
        }
        if (!job.detail) {
            const detail = { waiters: 0 };
            detail.promise = new Promise((resolve, reject) => Object.assign(detail, { resolve, reject }));
            job.detail = detail;
        }
        const detail = job.detail;
        detail.waiters++;
        const result = withAbort(detail.promise, signal);
        this.dispatch();
        try {
            const data = await result;
            datasetSignal.throwIfAborted();
            signal?.throwIfAborted();
            return data;
        } finally {
            if (--detail.waiters === 0 && job.detail === detail && (this.lazyWorkers || job.state !== 'decoding')
                && this.jobs.get(key) === job) {
                job.detail = null;
                detail.reject(signal?.reason ?? datasetSignal.reason);
                if (!job.display) this.cancelQueued(key);
            }
        }
    }

    runningDecode(key) {
        return this.workers.find(slot => slot.job?.key === key
            && slot.job.state === 'decoding')?.job;
    }

    startWorker(generation) {
        const worker = new Worker(this.workerUrls.worker, { type: 'module' });
        const slot = { worker, ready: false, job: null };
        this.workers.push(slot);
        const fail = message => {
            worker.terminate();
            this.workers = this.workers.filter(item => item !== slot);
            if (slot.job && !slot.job.cancelled) this.markError(slot.job, message);
            slot.job?.controller?.abort();
            if (!this.workers.length) {
                for (const job of this.jobs.values()) {
                    if (job.state === 'queued') this.markError(job, message);
                }
            }
            this.onError?.(message);
            this.dispatch();
        };
        worker.onerror = event => {
            if (generation === this.generation) fail(event.message || 'デコードワーカーの起動に失敗');
        };
        worker.onmessageerror = () => {
            if (generation === this.generation) fail('デコードワーカーの応答を受信できません');
        };
        worker.onmessage = ({ data }) => {
            if (generation !== this.generation) return;
            if (data.type === 'ready') {
                slot.ready = true;
                this.workerStats.requests += data.stats?.requests ?? 0;
                this.workerStats.bytes += data.stats?.bytes ?? 0;
            } else if (data.type === 'error' && data.jobId === undefined) {
                fail(data.message);
                return;
            } else {
                const job = slot.job;
                if (!job || job.id !== data.jobId) return;
                slot.job = null;
                if (data.type === 'decoded') {
                    this.decodedCount++;
                    this.decodeMs += data.result.decompressMs + data.result.extractMs;
                    if (!job.cancelled) {
                        job.detail?.resolve(data.result);
                        job.detail = null;
                        if (job.display) {
                            job.state = 'ready';
                            job.result = data.result;
                            this.onDecoded?.(job.key, data.result);
                        } else {
                            this.jobs.delete(job.key);
                        }
                    }
                } else if (!job.cancelled) {
                    this.markError(job, data.message);
                    this.onError?.(`ノード ${job.key}: ${data.message}`);
                }
            }
            this.dispatch();
        };
        worker.postMessage({
            type: 'init', header: this.copc.header, eb: this.copc.eb, wasmUrl: this.workerUrls.wasm,
        });
    }

    markError(job, message) {
        job.detail?.reject(new Error(message));
        job.detail = null;
        if (!job.display) {
            this.jobs.delete(job.key);
            return;
        }
        job.state = 'error';
        job.errorAt = Date.now();
    }

    hasPendingDisplay() {
        return this.pageLoads.size > 0 || [...this.jobs.values()].some(job =>
            job.display && ['queued', 'fetching', 'decoding'].includes(job.state));
    }

    requestNode(key, priority) {
        // B uses the lazy loader only for scans, never for display requests.
        if (this.lazyWorkers || !this.opened || !this.workers.length || !this.nodes[key]?.pointCount) return;
        const previous = this.jobs.get(key);
        if (previous) {
            previous.display = true;
            if (previous.state === 'queued') {
                previous.priority = priority;
                return;
            }
            if (previous.state !== 'error' || Date.now() - previous.errorAt < 5000
                || previous.retries >= 3) return;
            previous.retries++;
            previous.errorAt = null;
            previous.priority = priority;
            previous.state = 'queued';
        } else {
            const job = this.runningDecode(key) ?? {
                key, priority, state: 'queued', id: ++this.nextJobId, retries: 0, errorAt: null,
            };
            job.cancelled = false;
            job.display = true;
            this.jobs.set(key, job);
        }
        this.dispatch();
    }

    cancelQueued(key) {
        const job = this.jobs.get(key);
        if (!job || job.state === 'ready') return;
        job.display = false;
        if (job.detail) {
            job.priority = 0;
            return;
        }
        job.cancelled = true;
        job.controller?.abort();
        this.jobs.delete(key);
        if (this.stopWhenIdle) this.stopIdleWorkers();
    }

    releaseNode(key) {
        if (this.jobs.get(key)?.state === 'ready') this.jobs.delete(key);
    }

    dispatch() {
        const priority = job => {
            if (job.priority === Infinity) return Infinity;
            return job.detail ? DETAIL_PRIORITY : 0;
        };
        // A reselected key can be queued as its cancelled job finishes in another slot.
        const cancelling = new Set(this.workers.filter(slot => slot.job?.cancelled)
            .map(slot => slot.job.key));
        for (const slot of this.workers) {
            if (!slot.ready || slot.job) continue;
            let next;
            let nextPriority = -Infinity;
            for (const job of this.jobs.values()) {
                if (job.state !== 'queued' || cancelling.has(job.key)) continue;
                const rank = priority(job);
                if (rank > nextPriority || (rank === nextPriority && job.priority > next.priority)) {
                    next = job;
                    nextPriority = rank;
                }
            }
            if (!next) break;
            this.fetchNode(slot, next);
        }
        if (this.stopWhenIdle) this.stopIdleWorkers();
    }

    async fetchNode(slot, job) {
        const generation = this.generation;
        slot.job = job;
        job.state = 'fetching';
        const { signal } = job.controller = new AbortController();
        const { pointDataOffset: offset, pointDataLength, pointCount } = this.nodes[job.key];
        try {
            const bytes = await this.source.getRange(offset, offset + pointDataLength, {
                signal,
            });
            if (generation !== this.generation || signal.aborted) return;
            const compressed = bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
                ? bytes.buffer : bytes.slice().buffer;
            slot.worker.postMessage({ type: 'decode', jobId: job.id, compressed, pointCount }, [compressed]);
            job.state = 'decoding';
        } catch (error) {
            if (generation === this.generation && !signal.aborted) {
                this.markError(job, error.message);
                this.onError?.(`ノード ${job.key}: ${error.message}`);
            }
        } finally {
            if (generation === this.generation && job.state !== 'decoding') {
                slot.job = null;
                this.dispatch();
            }
        }
    }

    get stats() {
        return this.getStats();
    }

    getStats() {
        const { requests: mainRequests = 0, bytes: mainBytes = 0 } = this.source?.stats ?? {};
        const { requests: workerRequests = 0, bytes: workerBytes = 0 } = this.workerStats ?? {};
        return {
            mainRequests, mainBytes, workerRequests, workerBytes,
            requests: mainRequests + workerRequests,
            bytes: mainBytes + workerBytes,
            decodedCount: this.decodedCount ?? 0,
            averageDecodeMs: this.decodedCount ? this.decodeMs / this.decodedCount : 0,
        };
    }
}
