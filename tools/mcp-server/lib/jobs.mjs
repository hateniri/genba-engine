import { openAsBlob } from 'node:fs';
import { basename } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

export const genbaEnv = (name, env = process.env) => env[`GENBA_${name}`] || env[`LRTK_${name}`];
const server = () => (genbaEnv('SERVER_URL') || 'http://127.0.0.1:15290').replace(/\/+$/, '');
const base = '/api/processing-jobs';

async function request(path, options) {
    let response;
    try {
        response = await fetch(server() + path, options);
    } catch (error) {
        throw new Error(`サーバー（${server()}）に接続できません。互換ジョブサーバーを起動し、GENBA_SERVER_URL を確認してください。`, { cause: error });
    }
    const value = await response.json().catch(error => {
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        throw error;
    });
    if (!response.ok || value?.ok === false) throw Object.assign(new Error(value?.error || `HTTP ${response.status}`), { status: response.status });
    return value;
}

async function convertCloud(cloud) {
    const files = new FormData();
    files.append('files', await openAsBlob(cloud), basename(cloud));
    const conversion = await request('/api/convert', { method: 'POST', body: files });
    let state = conversion;
    const deadline = Date.now() + 3600_000;
    while (state.state === 'running' && Date.now() < deadline) {
        await delay(400);
        state = await request(`/api/jobs/${conversion.job}`);
    }
    if (state.state !== 'done') throw new Error(state.error || '点群の変換が完了しませんでした。');
    return { dataset: conversion.job };
}

export async function submitJob({ kind, inputs, parameters = {} }) {
    const roles = kind === 'epoch-difference' ? ['pointCloudA', 'pointCloudB'] : ['pointCloud'];
    if (kind === 'epoch-difference' && Object.keys(inputs ?? {}).some(key => !roles.includes(key))) {
        throw new Error('変化検出には時期Aと時期Bの点群のみを指定してください。');
    }
    const clouds = roles.map(role => inputs?.[role]);
    const design = inputs?.design?.path;
    if (!['volume', 'ground-extraction', 'classification-candidates', 'epoch-difference', 'design-difference'].includes(kind)
        || clouds.some(cloud => !cloud || Object.keys(cloud).length !== 1
            || ![cloud.path, cloud.dataset].some(value => typeof value === 'string' && value.trim()))) {
        throw new Error(`kind と ${roles.map(role => `inputs.${role} の path または dataset`).join('・')} を指定してください。`);
    }
    if (['volume', 'design-difference'].includes(kind) && (typeof design !== 'string' || !design)) {
        throw new Error('自動土量と設計との差には inputs.design.path を指定してください。');
    }
    if (kind === 'ground-extraction' && inputs.design !== undefined) {
        throw new Error('地表面抽出の入力には点群のみを指定してください。');
    }
    if (kind === 'classification-candidates' && Object.keys(inputs ?? {}).some(key => key !== 'pointCloud')) {
        throw new Error('分類候補の入力には点群のみを指定してください。');
    }
    if (kind === 'design-difference' && Object.keys(parameters).some(key =>
        !['bounds', 'surface', 'confirm', 'rulePack'].includes(key))) {
        throw new Error('設計との差の parameters に指定できるのは bounds、surface、confirm、rulePack です。');
    }
    const designFile = design ? await openAsBlob(design, { type: 'application/xml' }) : null;
    const spec = { kind, inputs: {}, parameters };
    const converted = new Map();
    for (const [index, role] of roles.entries()) {
        const { path, dataset } = clouds[index];
        if (dataset) {
            spec.inputs[role] = { dataset };
            continue;
        }
        if (!converted.has(path)) converted.set(path, await convertCloud(path));
        spec.inputs[role] = converted.get(path);
    }
    if (!designFile) {
        try {
            return await request(base, { method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(spec) });
        } catch (error) {
            if (kind !== 'epoch-difference' || error.status !== 404) throw error;
            throw new Error('変換済みの入力を解決できません。変換後に容量上限でキャッシュから削除された可能性があります。'
                + '走査予算内で epoch_difference を使うか、点群をサーバーのデータセットとして登録してジョブを投入してください。'
                + `（${error.message}）`, { cause: error });
        }
    }
    const body = new FormData();
    body.append('spec', JSON.stringify(spec));
    body.append('design', designFile, basename(design));
    return request(base, { method: 'POST', body });
}

function jobPath({ jobId }) {
    if (typeof jobId !== 'string' || !/^job-\d{8}T\d{6}Z-[a-f0-9]{16}$/.test(jobId)) {
        throw new Error('有効な jobId を指定してください。');
    }
    return `${base}/${jobId}`;
}

export const getJobStatus = args => request(jobPath(args));
export async function getJobResult(args) {
    const value = await request(jobPath(args) + '/result');
    return { ...value, artifacts: value.artifacts.map(artifact => ({
        ...artifact, url: new URL(artifact.path, server()).href,
    })) };
}

export function confirmJob({ jobId, person, dataset, items }) {
    return request(jobPath({ jobId }) + '/confirm', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ person, dataset, items }),
    });
}
