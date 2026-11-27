import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { loadRulePackFile, validateRulePack } from '../../../app/v2/plugin-api.js';

test('合成のルールパックを読み込める', async () => {
    const bytes = await readFile(new URL('./pack.json', import.meta.url));
    assert.deepEqual(validateRulePack(await loadRulePackFile(new Blob([bytes]))), []);
});
