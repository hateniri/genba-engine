export const release = Object.freeze({
    version: '1.2.0',
    name: 'みせる',
    artwork: new URL('./splash/1.2.0.png', import.meta.url).href,
    changes: Object.freeze([
        { text: '点群に陰影が付き、粗い点が細かい点を覆わなくなったことで、建物や樹木の形と表面の凹凸が読み取りやすくなりました。' },
        { text: '点群を開いた直後の視点が、全体が画面に収まる距離と角度から始まるようになりました。' },
        { text: 'Genba Engine で点群を開き、距離や土量を測り、異なる時期の点群を比較できます。' },
    ]),
});

export function releaseChanges({ mode, e57 } = {}, changes = release.changes) {
    return changes.filter(change => !change.requiresE57 || mode === 'server' && e57).map(change => change.mode === 'server' && mode !== 'server'
        ? '（サーバー版）' + change.text : change.text);
}

export function createSplash(overlay) {
    return {
        get visible() { return !overlay.hidden; },
        start() { overlay.hidden = false; },
        end() { overlay.hidden = true; },
    };
}

export function feedbackPayload(body, mode, userAgent, screen) {
    return { body: body.trim(), version: release.version, environment: {
        mode, userAgent, screen: { width: screen.width, height: screen.height },
    } };
}

export async function submitFeedback(payload, fetcher = globalThis.fetch) {
    if (payload.environment.mode === 'unknown') return { message: 'サーバーを確認できません。時間をおいてもう一度送信してください。' };
    if (payload.environment.mode !== 'server') {
        return { message: 'この版では送信できません', copy: JSON.stringify(payload, null, 2) };
    }
    const response = await fetcher('/api/feedback', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
    });
    const data = await response.json();
    if (!response.ok || !data.ok) throw new Error(data.error ?? '意見・要望を記録できませんでした。');
    return { message: '意見・要望を受け付けました。' };
}

export function createReleaseControls($, detectEnvironment) {
    const splash = createSplash($('releaseSplash'));
    const versionDialog = $('versionDialog');
    const feedbackDialog = $('feedbackDialog');
    $('versionButton').textContent = release.version;
    for (const prefix of ['splash', 'version']) {
        $(prefix + 'Number').textContent = release.version;
        $(prefix + 'Name').textContent = release.name;
        $(prefix + 'Artwork').src = release.artwork;
    }
    let environment = {};
    function renderChanges() {
        $('versionChanges').replaceChildren(...releaseChanges(environment).map(change => {
            const item = document.createElement('li');
            item.textContent = change;
            return item;
        }));
    }
    renderChanges();
    $('dismissSplash').addEventListener('click', splash.end);
    for (const id of ['versionButton', 'splashUpdates']) {
        $(id).addEventListener('click', () => {
            splash.end();
            versionDialog.showModal();
        });
    }
    const form = $('feedbackForm');
    const body = $('feedbackBody');
    const status = $('feedbackStatus');
    const send = $('feedbackSend');
    const copyArea = $('feedbackCopyArea');
    const copyText = $('feedbackCopyText');
    let revision = 0;
    function clearFeedbackStatus() {
        revision++;
        status.textContent = '';
        copyArea.hidden = true;
        copyText.value = '';
    }
    $('feedbackButton').addEventListener('click', () => {
        if (!body.readOnly) clearFeedbackStatus();
        feedbackDialog.showModal();
    });
    body.addEventListener('input', clearFeedbackStatus);
    const payload = () => feedbackPayload(body.value, environment.mode, navigator.userAgent, screen);

    form.addEventListener('submit', async event => {
        event.preventDefault();
        if (!environment.mode || send.disabled) return;
        const originalBody = body.value.trim();
        if (!originalBody) {
            status.textContent = '本文を入力してください。';
            return;
        }
        clearFeedbackStatus();
        send.disabled = body.readOnly = true;
        try {
            if (environment.mode === 'unknown') {
                environment = await detectEnvironment();
                renderChanges();
            }
            const result = await submitFeedback(feedbackPayload(originalBody, environment.mode, navigator.userAgent, screen));
            status.textContent = result.message;
            if (result.copy) {
                copyText.value = result.copy;
                copyArea.hidden = false;
            } else if (environment.mode === 'server' && body.value.trim() === originalBody) {
                body.value = '';
            }
        } catch (error) {
            status.textContent = `送信できませんでした（${error.message}）。`;
        } finally {
            send.disabled = body.readOnly = false;
        }
    });
    $('feedbackCopy').addEventListener('click', async () => {
        const latest = payload();
        if (!latest.body || !['static', 'standalone'].includes(environment.mode)) return;
        const current = revision;
        const copy = JSON.stringify(latest, null, 2);
        copyText.value = copy;
        copyArea.hidden = false;
        try {
            await navigator.clipboard.writeText(copy);
            if (revision === current) status.textContent = 'この版では送信できません。送信用の内容をコピーしました。';
        } catch {
            if (revision !== current) return;
            copyText.focus();
            copyText.select();
            status.textContent = 'この版では送信できません。選択した内容をコピーしてください。';
        }
    });
    return { splash, setEnvironment(value) { environment = value; send.disabled = false; renderChanges(); } };
}
