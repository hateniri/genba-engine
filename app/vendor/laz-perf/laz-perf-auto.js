let gluePromise;

export async function createLazPerf(options = {}) {
    const inWorker = typeof WorkerGlobalScope !== 'undefined'
        && globalThis instanceof WorkerGlobalScope;
    gluePromise ??= inWorker
        ? import('./laz-perf-worker.js')
        : import('./laz-perf-web.js');
    const { default: factory } = await gluePromise;
    return factory({
        locateFile: (file) => new URL(file, import.meta.url).href,
        ...options,
    });
}

export default createLazPerf;
