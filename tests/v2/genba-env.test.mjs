import assert from 'node:assert/strict';
import test from 'node:test';
import { genbaEnv } from '../../tools/mcp-server/lib/jobs.mjs';

test('MCP prefers the nonempty Genba environment value and accepts the old name', () => {
    assert.equal(genbaEnv('SERVER_URL', { GENBA_SERVER_URL: 'new', LRTK_SERVER_URL: 'old' }), 'new');
    assert.equal(genbaEnv('SERVER_URL', { GENBA_SERVER_URL: '', LRTK_SERVER_URL: 'old' }), 'old');
    assert.equal(genbaEnv('SERVER_URL', { LRTK_SERVER_URL: 'old' }), 'old');
});
