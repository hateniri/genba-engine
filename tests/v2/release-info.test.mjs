import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { createSplash, feedbackPayload, release, releaseChanges, submitFeedback } from '../../app/v2/release-info.js';

test('the stage-three artwork, splash and feedback use the same release definition', async () => {
    assert.match(release.version, /^\d+\.\d+\.\d+$/);
    assert.ok(release.name.trim());
    assert.ok(new URL(release.artwork).pathname.endsWith('/' + release.version + '.png'));
    const bytes = await readFile(new URL(release.artwork));
    assert.deepEqual([...bytes.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
    const overlay = { hidden: true };
    const splash = createSplash(overlay);
    splash.start();
    assert.equal(overlay.hidden, false);
    splash.end();
    assert.equal(overlay.hidden, true);
    assert.equal(feedbackPayload('要望', 'static', 'Chrome', { width: 100, height: 200 }).version, release.version);
});

test('static and standalone feedback cannot send and provide a copy with environment data', async () => {
    for (const mode of ['static', 'standalone']) {
        const payload = feedbackPayload(' 要望 ', mode, 'Chrome', { width: 1024, height: 768 });
        const result = await submitFeedback(payload, () => assert.fail('offline mode called fetch'));
        assert.equal(result.message, 'この版では送信できません');
        assert.deepEqual(JSON.parse(result.copy), {
            body: '要望', version: release.version,
            environment: { mode, userAgent: 'Chrome', screen: { width: 1024, height: 768 } },
        });
    }
});

test('server feedback confirms only a recorded response', async () => {
    const payload = feedbackPayload('要望', 'server', 'Chrome', { width: 1024, height: 768 });
    const success = await submitFeedback(payload, async (url, request) => {
        assert.equal(url, '/api/feedback');
        assert.equal(request.method, 'POST');
        assert.deepEqual(JSON.parse(request.body), payload);
        return Response.json({ ok: true }, { status: 201 });
    });
    assert.match(success.message, /受け付けました/);
    await assert.rejects(submitFeedback(payload, async () =>
        Response.json({ ok: false, error: '保存失敗' }, { status: 500 })), /保存失敗/);
});

test('release changes filter E57 and label server-only features across environments', () => {
    const changes = [
        { text: '共通機能' },
        { text: '自動処理', mode: 'server' },
        { text: 'E57 の取り込み', mode: 'server', requiresE57: true },
    ];
    assert.deepEqual(releaseChanges({ mode: 'server', e57: true }, changes),
        ['共通機能', '自動処理', 'E57 の取り込み']);
    assert.deepEqual(releaseChanges({ mode: 'server', e57: false }, changes),
        ['共通機能', '自動処理']);
    assert.deepEqual(releaseChanges({ mode: 'static', e57: true }, changes),
        ['共通機能', '（サーバー版）自動処理']);
    assert.deepEqual(releaseChanges({ mode: 'static', e57: false }, changes),
        ['共通機能', '（サーバー版）自動処理']);
    assert.deepEqual(releaseChanges({ mode: 'standalone', e57: true }, changes),
        ['共通機能', '（サーバー版）自動処理']);
    assert.deepEqual(releaseChanges({ mode: 'standalone', e57: false }, changes),
        ['共通機能', '（サーバー版）自動処理']);
    assert.deepEqual(releaseChanges({ mode: 'unknown', e57: true }, changes),
        ['共通機能', '（サーバー版）自動処理']);
    assert.deepEqual(releaseChanges({ mode: 'unknown', e57: false }, changes),
        ['共通機能', '（サーバー版）自動処理']);
});

test('an unknown environment reports unavailability separately without posting', async () => {
    const result = await submitFeedback(feedbackPayload('要望', 'unknown', '', { width: 1, height: 1 }),
        () => assert.fail('unknown mode called fetch'));
    assert.match(result.message, /サーバーを確認できません/);
    assert.equal(result.copy, undefined);
});
