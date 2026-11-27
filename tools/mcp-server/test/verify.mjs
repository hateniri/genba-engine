import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const cloud = fileURLToPath(new URL('../../../sdk/fixtures/projected.copc.laz', import.meta.url));
const server = fileURLToPath(new URL('../server.mjs', import.meta.url));
const client = new Client({ name: 'genba-public-verify', version: '1.0.0' });
try {
    await client.connect(new StdioClientTransport({ command: process.execPath, args: [server] }));
    const { tools } = await client.listTools();
    assert.ok(tools.some(tool => tool.name === 'pointcloud_info'));
    const result = await client.callTool({ name: 'pointcloud_info', arguments: { path: cloud } });
    assert.equal(result.isError ?? false, false, result.content[0].text);
    assert.equal(JSON.parse(result.content[0].text).pointCount, 96);
    console.log('MCP: synthetic COPC, 96 points');
} finally {
    await client.close();
}
