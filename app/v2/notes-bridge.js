import { addMarker, clearGroup, insideExpandedBounds } from './overlay-utils.js';
import { toScene } from './rtc.js';

const originalArray = ({ planeX, planeY, up }) => [planeY, planeX, up];

export function createNotes({ $, scene, requestRender, coordinate }) {
    const api = window.GenbaNotes;
    const group = new THREE.Group();
    const targetGroup = new THREE.Group();
    scene.add(group, targetGroup);
    const status = $('noteStatus');
    const name = $('noteName');
    const memo = $('noteMemo');
    const controls = $('noteControls');
    let dataset, selected, editingId, request;
    let items = [], writable = false, sequence = 0;
    let packageReadFailure = '';

    const rebase = original => toScene(...originalArray(original), dataset.center_offset);
    const nextName = () => {
        let number = 1;
        while (items.some(item => item.name === `N${number}`)) number++;
        return `N${number}`;
    };

    function showTarget() {
        clearGroup(targetGroup);
        if (selected && selected !== items.find(item => item.id === editingId)?.original) addMarker(targetGroup, rebase(selected), dataset.radius, 0xffcc00);
        $('noteTarget').textContent = selected ? `対象点：${coordinate(originalArray(selected))}` : '対象点：未選択';
        $('btnNoteCancelEdit').hidden = !selected;
        requestRender();
    }

    function resetForm() {
        selected = editingId = null;
        $('noteForm').reset();
        showTarget();
    }

    function button(label, action) {
        const element = document.createElement('button');
        element.type = 'button';
        element.className = 'btn';
        element.textContent = label;
        element.addEventListener('click', action);
        return element;
    }

    function render() {
        clearGroup(group);
        const list = $('noteList');
        list.replaceChildren();
        for (const item of items) {
            addMarker(group, item.viewer, dataset.radius, 0xffcc00);
            const row = document.createElement('li');
            for (const [index, text] of [item.name, coordinate(originalArray(item.original)), item.memo, item.created].entries()) {
                const line = document.createElement('div');
                if (index === 2) line.className = 'note-memo';
                line.textContent = text;
                row.append(line);
            }
            row.append(button('編集', () => {
                editingId = item.id;
                selected = item.original;
                name.value = item.name;
                memo.value = item.memo;
                showTarget();
                name.focus();
            }), button('削除', () => {
                if (save(items.filter(entry => entry.id !== item.id))) {
                    if (editingId === item.id) resetForm();
                    render();
                    status.textContent = '注釈を削除しました';
                }
            }));
            list.append(row);
        }
        requestRender();
    }

    function notice(message, changed = false) {
        const messages = [message];
        if (changed) messages.push('読み込んだ注釈の中心座標が現在の点群と異なります。元座標で配置しました');
        const outside = items.filter(item => !insideExpandedBounds(originalArray(item.original), dataset.bounds)).length;
        if (outside) messages.push(`注釈 ${outside} 件が現在の点群の範囲外にあります`);
        status.textContent = messages.filter(Boolean).join(' / ');
    }

    function save(next) {
        if (!dataset) return false;
        if (!writable) {
            status.textContent = packageReadFailure || '注釈の元データを退避できないため保存を停止しています';
            return false;
        }
        try {
            localStorage.setItem(dataset.key, api.serialize(next, dataset));
            items = next;
            return true;
        } catch {
            status.textContent = '注釈を保存できませんでした';
            return false;
        }
    }

    function restore(key, center, bounds, radius, sourceFile, previousKey, packageNotes, packageError) {
        dataset = { key: api.storageKey(key), center_offset: center, bounds, radius, source_file: sourceFile };
        packageReadFailure = packageError
            ? `注釈を読み込めません（${packageError.message}）。保存を停止しています。パッケージを開き直すと再取得できます。`
            : '';
        writable = !packageReadFailure;
        controls.disabled = $('btnNote').disabled = !writable;
        let stored = null;
        let storedKey = dataset.key;
        try {
            stored = api.readStorage(localStorage, storedKey);
            if (stored === null && previousKey) {
                storedKey = api.storageKey(previousKey);
                stored = api.readStorage(localStorage, storedKey);
            }
            const initial = stored ?? packageNotes;
            items = initial == null ? [] : api.parse(initial).map(item => ({ ...item, viewer: rebase(item.original) }));
            notice('');
        } catch (error) {
            let message = `注釈を復元できませんでした：${error.message}`;
            writable = false;
            if (!packageReadFailure && stored !== null) {
                try {
                    api.backUpInvalidStorage(localStorage, storedKey, stored);
                    writable = true;
                    message += '（元データを退避しました）';
                } catch {
                    message += '（元データを退避できないため保存を停止しています）';
                }
            }
            status.textContent = message;
        }
        if (packageReadFailure) status.textContent = packageReadFailure;
        render();
    }

    function cancelPick() {
        if (!request) return;
        request.abort();
        request = null;
        status.textContent = '';
    }

    async function pick(view, x, y) {
        if (request) return;
        const pending = request = new AbortController();
        status.textContent = '詳細ピック中…';
        try {
            const hit = await view.pickDetail(x, y, 10, { signal: pending.signal });
            if (pending.signal.aborted) return;
            if (hit) {
                const [planeY, planeX, up] = hit.original;
                selected = { planeX, planeY, up };
                if (!editingId && !name.value.trim()) name.value = nextName();
                showTarget();
            }
            status.textContent = hit ? '注釈の対象点を選択しました' : '付近に点がありません。';
        } catch (error) {
            if (!pending.signal.aborted) status.textContent = `詳細ピックに失敗しました（${error.message}）`;
        } finally {
            if (request === pending) request = null;
        }
    }

    $('btnNoteCancelEdit').addEventListener('click', () => {
        cancelPick();
        resetForm();
    });
    $('noteForm').addEventListener('submit', event => {
        event.preventDefault();
        if (!selected) {
            status.textContent = '注釈の対象点を選択してください';
            return;
        }
        const existing = items.find(item => item.id === editingId);
        const now = new Date().toISOString();
        let id = existing?.id;
        while (!id || (!existing && items.some(item => item.id === id))) id = `${now}-${++sequence}`;
        const item = api.createAnnotation({ id, name: name.value.trim() || nextName(), memo: memo.value,
            original: selected, viewer: rebase(selected), created: existing?.created ?? now, updated: now });
        if (save(existing ? items.map(entry => entry.id === id ? item : entry) : [...items, item])) {
            cancelPick();
            resetForm();
            render();
            status.textContent = '注釈を保存しました';
        }
    });

    $('btnNoteExport').addEventListener('click', () => {
        if (!dataset) return;
        const url = URL.createObjectURL(new Blob([api.serialize(items, dataset)], { type: 'application/json' }));
        const link = document.createElement('a');
        link.href = url;
        link.download = 'annotations.json';
        document.body.append(link);
        link.click();
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 0);
    });

    $('noteImport').addEventListener('change', async event => {
        const [file] = event.target.files;
        event.target.value = '';
        const current = dataset;
        if (!file || !current) return;
        try {
            const text = await file.text();
            if (current !== dataset) return;
            const next = api.parse(text).map(item => ({ ...item, viewer: rebase(item.original) }));
            const context = JSON.parse(text).dataset;
            const changed = context && !dataset.center_offset.every((value, i) => value === context.center_offset?.[i]);
            if (save(next)) {
                cancelPick();
                resetForm();
                render();
                notice('注釈を読み込みました', changed);
            }
        } catch (error) {
            if (current === dataset) status.textContent = `注釈の読み込みエラー：${error.message}`;
        }
    });

    return {
        restore, pick, cancelPick,
        clear() {
            cancelPick();
            dataset = null;
            items = [];
            writable = false;
            packageReadFailure = '';
            controls.disabled = $('btnNote').disabled = true;
            status.textContent = '';
            resetForm();
            render();
        },
        hook: {
            list: () => structuredClone(items),
            serialize: () => writable && dataset && items.length ? api.serialize(items, dataset) : null,
            count: () => items.length,
            storageKey: () => dataset?.key ?? null,
        },
    };
}
