import { createSha256 } from './package-sha256.js';

export function recordDatasetKey(key) {
    if (typeof key !== 'string' || !key.startsWith('url:')) return key;
    const source = key.slice(4);
    if (/^sha256:[0-9a-f]{64}$/.test(source)) return key;
    try {
        const url = new URL(source);
        if (url.protocol !== 'http:' && url.protocol !== 'https:') return 'url:unknown';
        const hash = createSha256();
        hash.update(new TextEncoder().encode(url.origin + url.pathname));
        return 'url:sha256:' + hash.hex();
    } catch {
        return 'url:unknown';
    }
}

export function recordPointCloud(pointCloud) {
    const cloud = withPointCloudRevision(pointCloud);
    if (Object.hasOwn(cloud, 'datasetKey')) cloud.datasetKey = recordDatasetKey(cloud.datasetKey);
    return cloud;
}

export function withPointCloudRevision(pointCloud) {
    let { name, lastModified } = pointCloud;
    if (/^https?:\/\//i.test(name)) {
        const fileName = new URL(name).pathname.split('/').at(-1);
        try {
            name = decodeURIComponent(fileName);
        } catch {
            name = fileName;
        }
    }
    return {
        ...pointCloud,
        name,
        lastModified: typeof lastModified === 'number' ? new Date(lastModified).toISOString() : lastModified ?? null,
        revision: pointCloud.etag || '版不明',
    };
}
