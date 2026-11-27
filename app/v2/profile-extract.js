import { recordPointCloud } from './point-cloud-info.js';
import { BAND_EPS, createProfileSampler, rectSegmentDistance2D } from './profile-core.js';
import { childKey, keyToString, nodeBounds } from './rtc.js';

export async function enumerateNodes(loader, classify, { signal, onProgress, yieldIfNeeded } = {}) {
    const { cube } = loader.copc.info;
    const stack = [[0, 0, 0, 0]];
    const targets = [];
    let pages = 0, visited = 0;
    while (stack.length) {
        if (yieldIfNeeded && ++visited % 256 === 0) await yieldIfNeeded();
        signal?.throwIfAborted();
        const key = stack.pop();
        const id = keyToString(key);
        const { include, descend } = classify(nodeBounds(key, cube), key);
        if (!include && !descend) continue;
        while (loader.pages[id]) {
            await loader.loadPage(id, { signal });
            onProgress?.(++pages, targets.length);
        }
        signal?.throwIfAborted();
        // COPC stores distinct points at each depth, including the parents.
        if (include && loader.nodes[id]?.pointCount) {
            targets.push(id);
            onProgress?.(pages, targets.length);
        }
        if (!descend) continue;
        for (let i = 7; i >= 0; i--) {
            const child = childKey(key, i >> 2, (i >> 1) & 1, i & 1);
            const childId = keyToString(child);
            if (loader.nodes[childId] || loader.pages[childId]) stack.push(child);
        }
    }
    return targets;
}

export async function extractProfile({ view, loader, mode, line, stage, depth, halfWidth, signal, onProgress, partialOnAbort = false }) {
    const center = view.centerOffset;
    const [cE, cN] = center;
    const sampler = createProfileSampler(line, halfWidth, mode === 'custom');
    const fullDetail = stage === 3;
    let referencedCount = 0;
    let processedNodes = 0, totalNodes = null;
    const scan = ({ origX, origY, origZ, pointCount }) => {
        const positions = new Float64Array(3 * pointCount);
        for (let i = 0; i < pointCount; i++) {
            positions[3 * i] = origX[i] - cE;
            positions[3 * i + 1] = origZ[i];
            positions[3 * i + 2] = cN - origY[i];
        }
        sampler.add(positions, pointCount);
        referencedCount += pointCount;
    };
    try {
        if (stage === 1) {
            for (const data of view.getCachedData()) scan(data);
        } else {
            const keys = await enumerateNodes(loader, ([minE, minN, , maxE, maxN], key) => {
                const rect = { minX: minE - cE, maxX: maxE - cE, minZ: cN - maxN, maxZ: cN - minN };
                const include = line.some((b, i) => i > 0
                    && rectSegmentDistance2D(rect, line[i - 1], b) <= halfWidth + BAND_EPS);
                return { include, descend: include && (fullDetail || key[0] !== depth) };
            }, { signal });
            totalNodes = keys.length;
            onProgress(0, totalNodes);
            let nextYield = performance.now() + 16;
            for (const key of keys) {
                // Cached loader results can otherwise keep the browser in microtasks.
                if (fullDetail && performance.now() >= nextYield) {
                    await new Promise(resolve => setTimeout(resolve, 0));
                    nextYield = performance.now() + 16;
                }
                signal.throwIfAborted();
                const data = await loader.fetchNodeData(key, { signal });
                signal.throwIfAborted();
                if (data) scan(data);
                else if (fullDetail) throw new Error(`ノード ${key} の点を取得できませんでした。`);
                onProgress(++processedNodes, totalNodes);
            }
        }
        signal.throwIfAborted();
    } catch (error) {
        if (!(fullDetail && partialOnAbort && signal.aborted
            && (error === signal.reason || error.name === 'AbortError'))) throw error;
    }
    const result = { ...sampler.finish(), referencedCount };
    if (fullDetail) Object.assign(result, { complete: processedNodes === totalNodes, processedNodes, totalNodes });
    return result;
}

export function buildSectionResult({ pointCloud, mode, line, stage, depth, halfWidth, sampled,
    displayStats, computedAt = new Date().toISOString() }) {
    const { points, length, referencedCount, sampledCount, thinned, complete, processedNodes, totalNodes } = sampled;
    const cloud = recordPointCloud(pointCloud);
    return {
        version: 1, kind: 'section', status: '予備確認（参考値）',
        inputs: { pointCloud: cloud },
        sectionName: cloud.name + (stage === 3 && complete === false ? '（途中）' : ''),
        lineMode: mode === 'trajectory' ? '軌跡' : '任意ライン',
        ...(line && { line: { coordinateBasis: 'scene-relative', vertices: line.map(vertex => [...vertex]) } }),
        stage, depth: stage === 2 ? depth : null,
        halfWidthM: halfWidth, lineLengthM: length,
        referencedCount, extractedCount: sampledCount, exportedCount: points.length, thinned,
        complete: stage === 3 ? complete : null,
        processedNodes: stage === 3 ? processedNodes : null,
        totalNodes: stage === 3 ? totalNodes : null,
        pointBudget: stage === 1 ? displayStats?.budget ?? null : null,
        displayedNodes: stage === 1 ? displayStats?.displayedNodes ?? null : null,
        points: points.map(({ s, h }) => ({ s, h })),
        computedAt,
    };
}
