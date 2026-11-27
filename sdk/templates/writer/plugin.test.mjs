import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { checkWriter } from '../../check-writer.mjs';
import * as plugin from './plugin.mjs';

test('ライターが合成結果を載せたテキストを返す', async () => {
    const result = JSON.parse(await readFile(new URL('../../fixtures/volume.json', import.meta.url), 'utf8'));
    const expected = await readFile(new URL('./expected.txt', import.meta.url));
    await checkWriter(plugin, result, 'volume-text', expected);
});
