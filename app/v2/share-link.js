const cacheKey = /^[a-f0-9]{64}$/i;
const datasetName = /^[A-Za-z0-9_-]+$/;
const isoDateTime = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

export const isDatasetUrl = value => value.includes('/');

export function datasetLocation(value) {
    if (cacheKey.test(value)) {
        const id = value.toLowerCase();
        return { id, directory: `/cache/${id}/` };
    }
    if (datasetName.test(value)) return { id: value, directory: `/datasets/${value}/` };
    return null;
}

export function canonicalCopc(id, meta) {
    if (id === 'default' && meta?.copc_file === undefined) return 'sample.copc.laz';
    const file = meta?.copc_file;
    return typeof file === 'string' && file && !['.', '..'].includes(file) && !/[/\\\0]/.test(file) ? file : null;
}

export function datasetIdForUrl(value, meta, origin) {
    const url = new URL(value);
    if (url.origin !== origin) return null;
    if (url.pathname === '/data/sample.copc.laz') return 'default';
    const [, directory, name, encodedFile] = /^\/(cache|datasets)\/([^/]+)\/([^/]+)$/.exec(url.pathname) ?? [];
    const stored = name && datasetLocation(name);
    if (!stored?.directory.startsWith(`/${directory}/`)) return null;
    try {
        return decodeURIComponent(encodedFile) === canonicalCopc(stored.id, meta) ? stored.id : null;
    } catch {
        return null;
    }
}

function isComputedAt(value) {
    if (!isoDateTime.test(value) || !Number.isFinite(Date.parse(value))) return false;
    const date = value.slice(0, 10);
    return new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10) === date;
}

export function parseShareReference(params) {
    const errors = {};
    const reference = { errors };
    if (params.has('dataset')) {
        const value = params.get('dataset');
        if (datasetLocation(value) || isDatasetUrl(value)) reference.dataset = value;
        else errors.dataset = 'データセット識別または URL が無効です。';
    }
    if (params.has('design')) {
        const [, digits, name] = /^([0-9]+):([\s\S]+)$/.exec(params.get('design')) ?? [];
        const order = Number(digits);
        if (Number.isSafeInteger(order) && order > 0) reference.design = { order, name };
        else errors.design = '設計は「Surface の順序:名前」で指定してください。';
    }
    if (params.has('result')) {
        const [, kind, computedAt] = /^([A-Za-z0-9_-]+)@(.+)$/.exec(params.get('result')) ?? [];
        if (isComputedAt(computedAt)) {
            reference.result = { kind, computedAt };
        } else errors.result = '結果は「種類@ISO 形式の計算日時」で指定してください。';
    }
    if (params.has('token')) {
        const token = params.get('token');
        if (token === token.trim() && !/[\x00-\x1f\x7f-\x9f\u0100-\uffff]/.test(token)) {
            reference.token = token;
        } else {
            errors.token = 'トークンに前後の空白、制御文字、または Latin-1 の範囲外の文字が含まれています。';
        }
    }
    return reference;
}

export function buildShareQuery({ dataset, design, result, token }) {
    const params = new URLSearchParams();
    if (dataset != null) params.set('dataset', dataset);
    if (design) params.set('design', `${design.order}:${design.name}`);
    if (result) params.set('result', `${result.kind}@${result.computedAt}`);
    if (token != null) params.set('token', token);
    return params.toString();
}

let shareToken;
export function setShareToken(token) {
    shareToken = token;
}

export const hasShareToken = () => shareToken != null;
export const getShareToken = () => shareToken;

export function apiFetch(path, options) {
    if (!hasShareToken() || typeof path !== 'string' || !path.startsWith('/api/')) return fetch(path, options);
    const headers = new Headers(options?.headers);
    try {
        headers.set('X-Share-Token', shareToken);
    } catch {
        return fetch(path, options);
    }
    return fetch(path, { ...options, headers });
}

export async function requestJson(path, options) {
    const response = await apiFetch(path, options);
    const value = await response.json().catch(error => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        throw error;
    });
    if (!response.ok || value?.ok === false) throw new Error(value?.error || `HTTP ${response.status}`);
    return value;
}


export function packagedInputVersion(result, dataset) {
    const inputs = result.inputs ?? {};
    if (inputs.pointCloud && typeof inputs.pointCloud === 'object') return inputs.pointCloud.etag;
    const clouds = [inputs.pointCloudA, inputs.pointCloudB].filter(item => item && typeof item === 'object');
    const identifiers = [dataset.id].filter(value => typeof value === 'string' && value);
    const matches = clouds.filter(item => [item.dataset, item.datasetKey].some(value =>
        typeof value === 'string' && identifiers.includes(value.replace(/^dataset:/, ''))));
    const selected = matches.length || typeof dataset.name !== 'string' || !dataset.name
        ? matches : clouds.filter(item => item.name === dataset.name);
    return selected.length === 1 ? selected[0].etag : undefined;
}
