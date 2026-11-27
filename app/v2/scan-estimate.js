import { Copc } from '../vendor/copc/lib/index.js';
import { VOLUME_SETTINGS } from './volume-core.js';

export function previewHierarchy(loader, signal) {
    // Keep speculative hierarchy reads, including their errors, out of the live loader.
    const { copc, source } = loader;
    const nodes = { ...loader.nodes };
    const pages = { ...loader.pages };
    return {
        copc, nodes, pages,
        async loadPage(id) {
            const page = await Copc.loadHierarchyPage((begin, end) => source.getRange(begin, end, { signal }), pages[id]);
            signal.throwIfAborted();
            delete pages[id];
            Object.assign(nodes, page.nodes);
            Object.assign(pages, page.pages);
        },
    };
}

export function scopeEstimateText(scopes) {
    const count = value => value.toLocaleString('ja-JP');
    const { maxCandidatePoints, maxCompressedBytes } = VOLUME_SETTINGS;
    const metrics = ({ candidatePoints, compressedBytes }) => `${count(candidatePoints)} 点・${count(compressedBytes)} バイト`;
    const estimates = scopes.map(({ label, scope }) => label + metrics(scope)).join(' ／ ');
    const over = scopes.some(({ scope }) => scope.candidatePoints > maxCandidatePoints || scope.compressedBytes > maxCompressedBytes);
    const limits = metrics({ candidatePoints: maxCandidatePoints, compressedBytes: maxCompressedBytes });
    return `走査前の見込み：${estimates}（${scopes.length > 1 ? '各時期の' : ''}上限 ${limits}）。`
        + (over ? '予算を超えています。範囲を縮小してください。' : '');
}

export function createScanEstimate(output, estimate) {
    let timer, controller;
    function cancel() {
        clearTimeout(timer);
        controller?.abort();
        controller = undefined;
    }
    function clear() {
        cancel();
        output.hidden = true;
        output.textContent = '';
    }
    return {
        cancel, clear,
        refresh() {
            clear();
            const request = controller = new AbortController();
            timer = setTimeout(async () => {
                try {
                    const scopes = await estimate(request.signal);
                    if (!request.signal.aborted && scopes) {
                        output.textContent = scopeEstimateText(scopes);
                        output.hidden = false;
                    }
                } catch {
                    // This preview is optional. Execution keeps its normal diagnostics.
                }
            }, 300);
        },
    };
}
