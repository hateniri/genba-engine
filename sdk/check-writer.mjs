import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { registerPlugin } from '../app/v2/plugin-api.js';
import { exportResult, supportsResult } from '../app/v2/result-export.js';

export async function checkWriter(plugin, result, format, expected) {
    assert.equal(typeof result?.kind, 'string', '結果種類が必要です。');
    assert.ok(Number.isSafeInteger(result.version) && result.version >= 1, '結果の版が必要です。');
    assert.ok(Number.isFinite(Date.parse(result.computedAt)), '計算日時が必要です。');
    const registered = await registerPlugin(plugin.manifest, plugin.setup);
    assert.ok(registered.ok, registered.reason);
    assert.ok(supportsResult(result, format), '出力形式と結果種類・版の組が登録されていません。');
    const output = await exportResult(result, format);
    const bytes = output.blob ? Buffer.from(await output.blob.arrayBuffer()) : Buffer.concat(output.parts);
    assert.deepEqual(bytes, expected, '期待した出力バイト列と一致しません。');
    return output;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
    const [, , pluginPath, resultPath, format, expectedPath] = process.argv;
    if (!expectedPath) throw new Error('使い方: node sdk/check-writer.mjs プラグイン 結果JSON 形式 期待ファイル');
    const plugin = await import(pathToFileURL(resolve(pluginPath)));
    const result = JSON.parse(await readFile(resultPath, 'utf8'));
    const output = await checkWriter(plugin, result, format, await readFile(expectedPath));
    console.log(`一致: ${output.fileName}`);
}
