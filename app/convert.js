const $ = id => document.getElementById(id);
const stages = {
    queued: '順番待ち',
    staging: '準備中',
    e57: 'E57 変換',
    converting: '変換中',
    companions: '付帯データを作成中',
    verifying: '検証中',
    done: '完了',
};
const unavailable = 'この環境では変換できません。サーバー版（完全版）が必要です。';
class ConnectionError extends Error {
    constructor() {
        super('サーバーに接続できません。');
    }
}

const files = [];
let timer;
let run;
let e57Enabled = false;

function validationMessage() {
    const counts = { cloud: 0, csv: 0, obj: 0 };
    for (const { name } of files) {
        if (/\.(las|laz|ply)$/i.test(name) || (e57Enabled && /\.e57$/i.test(name))) counts.cloud++;
        else if (/\.csv$/i.test(name)) counts.csv++;
        else if (/\.obj$/i.test(name)) counts.obj++;
        else if (!/\.jpe?g$/i.test(name)) return `「${name}」は対応していないファイル形式です。`;
    }
    if (counts.cloud !== 1) return `点群ファイル（${$('cloudFormats').textContent}）を1つ選んでください。`;
    if (counts.csv > 1) return '軌跡 CSV は1つまで選べます。';
    if (counts.obj > 1) return '土量 OBJ は1つまで選べます。';
    return '';
}

function listItem(value) {
    const item = document.createElement('li');
    item.textContent = value;
    return item;
}

function updateControls() {
    const locked = Boolean(run) || !$('result').hidden;
    $('files').disabled = locked;
    $('clear').disabled = locked || files.length === 0;
    $('start').disabled = locked || Boolean(validationMessage());
    $('fileList').replaceChildren(...files.map((file, index) => {
        const item = document.createElement('li');
        const name = document.createElement('span');
        name.textContent = file.name;
        const size = document.createElement('span');
        size.className = 'file-size';
        size.textContent = `${file.size.toLocaleString('ja-JP')} バイト`;
        const remove = document.createElement('button');
        remove.type = 'button';
        remove.className = 'btn';
        remove.textContent = '削除';
        remove.setAttribute('aria-label', `${file.name} を削除`);
        remove.disabled = locked;
        remove.addEventListener('click', () => {
            files.splice(index, 1);
            filesChanged();
        });
        item.append(name, size, remove);
        return item;
    }));
}

function filesChanged() {
    clearTimeout(timer);
    $('error').hidden = true;
    if ($('progress').dataset.stage === 'cancelled') $('progress').hidden = true;
    const message = validationMessage();
    $('validation').textContent = files.length ? (message || 'まもなく変換を開始します。') : '';
    updateControls();
    if (!message) timer = setTimeout(start, 1200);
}

function addFiles(incoming) {
    if ($('files').disabled || !incoming.length) return;
    for (const file of incoming) files.push(file);
    filesChanged();
}

function reset() {
    run?.abort();
    run = undefined;
    files.length = 0;
    $('files').value = '';
    $('cancel').hidden = true;
    $('cancel').onclick = null;
    $('progress').hidden = true;
    $('result').hidden = true;
    $('openViewer').removeAttribute('href');
    filesChanged();
}

async function request(url, options) {
    let response;
    let result;
    try {
        response = await fetch(url, { redirect: 'error', cache: 'no-store', ...options });
    } catch {
        options.signal?.throwIfAborted();
        throw new ConnectionError();
    }
    if (response.status === 501) throw new Error(unavailable);
    try {
        result = await response.json();
    } catch {
        options.signal?.throwIfAborted();
        if (response.ok || response.status === 404 || response.status === 405) {
            throw new Error(unavailable);
        }
        if ([502, 503, 504].includes(response.status)) throw new ConnectionError();
        if (response.status >= 500) throw new Error('サーバーでエラーが発生しました。');
        throw new Error(`HTTP ${response.status}`);
    }
    if (!response.ok || result?.ok === false) {
        throw new Error(result?.error ?? `HTTP ${response.status}`);
    }
    return result;
}

function showProgress(stage, elapsed) {
    $('progress').dataset.stage = stage;
    $('progress').dataset.elapsedSeconds = elapsed;
    $('progressText').textContent = `${stages[stage] ?? stages.staging}（${elapsed} 秒）`;
    $('progress').hidden = false;
}

function showCancelled(message) {
    $('progress').dataset.stage = 'cancelled';
    $('progress').removeAttribute('data-elapsed-seconds');
    $('progressText').textContent = message;
    $('progress').hidden = false;
    $('error').hidden = true;
}

function showError(error) {
    $('error').textContent = error.message;
    $('error').hidden = false;
}

function showResult({ dataset, warnings = [], elapsed_seconds: elapsed = 0 }) {
    $('inputNames').replaceChildren(...files.map(file => listItem(file.name)));
    $('pointCount').textContent = `${dataset.input_points.toLocaleString('ja-JP')} 点`;
    $('warnings').replaceChildren(...warnings.map(listItem));
    $('warningPanel').hidden = warnings.length === 0;
    $('openViewer').href = './?copc=' + encodeURIComponent(dataset.copc_url);
    showProgress('done', elapsed);
    $('result').hidden = false;
}

async function cancel(endpoint, controller) {
    $('cancel').disabled = true;
    $('error').hidden = true;
    try {
        await request(endpoint, { method: 'DELETE', signal: controller.signal });
        if (run === controller) {
            reset();
            showCancelled('中止しました');
        }
    } catch (error) {
        if (run === controller) {
            showError(error);
            $('cancel').disabled = false;
        }
    }
}

async function start() {
    if ($('start').disabled) return;
    clearTimeout(timer);
    const controller = new AbortController();
    const { signal } = controller;
    run = controller;
    updateControls();
    $('validation').textContent = '';
    $('error').hidden = true;
    $('progress').removeAttribute('data-stage');
    $('progress').removeAttribute('data-elapsed-seconds');
    $('progressText').textContent = '変換するファイルを送信中…';
    $('progress').hidden = false;
    $('cancel').onclick = () => {
        $('cancel').disabled = true;
        controller.abort();
    };
    $('cancel').disabled = false;
    $('cancel').hidden = false;

    let cancellation;
    const body = new FormData();
    for (const file of files) body.append('files', file);
    try {
        let result = await request('/api/convert', { method: 'POST', body, signal });
        if (signal.aborted && result?.job) {
            const endpoint = `/api/jobs/${encodeURIComponent(result.job)}`;
            await request(endpoint, { method: 'DELETE' }).catch(() => {});
        }
        signal.throwIfAborted();
        if (result.state === 'running') {
            const endpoint = `/api/jobs/${encodeURIComponent(result.job)}`;
            $('cancel').onclick = () => { cancellation = cancel(endpoint, controller); };
            let failures = 0;
            while (result.state === 'running') {
                showProgress(result.stage ?? 'queued', result.elapsed_seconds ?? 0);
                await new Promise(resolve => setTimeout(resolve, 1000));
                signal.throwIfAborted();
                try {
                    result = await request(endpoint, { signal });
                    failures = 0;
                } catch (error) {
                    if (!(error instanceof ConnectionError) || ++failures > 3) throw error;
                }
                await cancellation;
                signal.throwIfAborted();
            }
        }
        if (result.error === 'cancelled') {
            showCancelled('中止されました');
        } else if (result.state === 'done') {
            $('error').hidden = true;
            showResult(result);
        } else {
            throw new Error(result.error ?? '変換ジョブが見つかりません。');
        }
    } catch (error) {
        await cancellation;
        if (run === controller) {
            if (signal.aborted) {
                showCancelled('中止しました');
            } else {
                $('progress').hidden = true;
                showError(error);
            }
        }
    } finally {
        if (run === controller) {
            controller.abort();
            run = undefined;
            $('cancel').hidden = true;
            $('cancel').onclick = null;
            updateControls();
        }
    }
}

const dropZone = $('dropZone');
dropZone.addEventListener('dragover', event => {
    event.preventDefault();
    const allowed = event.dataTransfer.types.includes('Files') && !$('files').disabled;
    event.dataTransfer.dropEffect = allowed ? 'copy' : 'none';
    dropZone.classList.toggle('dragging', allowed);
});
dropZone.addEventListener('dragleave', event => {
    if (!dropZone.contains(event.relatedTarget)) dropZone.classList.remove('dragging');
});
dropZone.addEventListener('drop', event => {
    event.preventDefault();
    dropZone.classList.remove('dragging');
    addFiles(event.dataTransfer.files);
});
$('files').addEventListener('change', ({ target }) => {
    addFiles(target.files);
    target.value = '';
});
$('start').addEventListener('click', start);
$('clear').addEventListener('click', reset);
$('reset').addEventListener('click', reset);

fetch('/api/config')
    .then(response => response.ok ? response.json() : null)
    .then(config => {
        if (config?.e57 !== true) return;
        e57Enabled = true;
        $('files').accept += ',.e57';
        $('cloudFormats').textContent += ' / E57';
        if (!run && $('result').hidden && files.some(file => /\.e57$/i.test(file.name))) filesChanged();
    })
    .catch(() => {});
