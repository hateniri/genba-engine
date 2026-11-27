import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { once } from 'node:events';
import puppeteer from 'puppeteer-core';

const root = fileURLToPath(new URL('../../', import.meta.url));
const port = Number(process.env.GENBA_BROWSER_TEST_PORT || 15821);
const base = `http://127.0.0.1:${port}`;
const server = spawn('python3', ['-m', 'http.server', String(port), '--bind', '127.0.0.1'],
    { cwd: root, stdio: 'ignore' });
let browser;
try {
    for (let attempts = 0; ; attempts++) {
        if (server.exitCode !== null || attempts === 50) throw new Error('Static test server did not start');
        if (await fetch(base).then(response => response.ok, () => false)) break;
        await new Promise(resolve => setTimeout(resolve, 100));
    }
    browser = await puppeteer.launch({ pipe: true, executablePath: process.env.CHROME_PATH || '/usr/bin/google-chrome',
        args: ['--no-sandbox', '--disable-dev-shm-usage', '--enable-unsafe-swiftshader'] });
    const page = await browser.newPage();
    await page.goto(base + '/app/v2.html', { waitUntil: 'domcontentloaded' });
    const input = await page.waitForSelector('#copcFile');
    await input.uploadFile(root + 'sdk/fixtures/projected.copc.laz');
    await page.waitForFunction(() => window.__v2?.getStats().displayedPoints === 96, { timeout: 45_000 });
    assert.equal(await page.$eval('#versionButton', node => node.textContent), '1.2.0');
    console.log('Synthetic COPC: 96 points displayed');
} finally {
    await browser?.close();
    if (server.exitCode === null) {
        const closed = once(server, 'close');
        server.kill();
        await closed;
    }
}
