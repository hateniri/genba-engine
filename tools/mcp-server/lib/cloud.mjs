// ローカルファイルから COPC を読むための薄いアダプタ。
// 画面側の Range 取得（HTTP / File）を Node のファイル読み込みに置き換えるだけで、
// 階層の走査と点のデコードは受け入れスクリプト（tests/browser/stage1-s5-oracle.mjs）
// と同じ経路（copc パッケージ＋laz-perf＋app/v2/decode-core.js）を使う。
import { open, stat } from 'node:fs/promises';
import { basename } from 'node:path';
import { createRequire } from 'node:module';
import { Copc } from 'copc';
import { createDecoder } from '../../../app/v2/decode-core.js';

const require = createRequire(import.meta.url);
const { createLazPerf } = require('laz-perf/lib/node/index.js');
let lazPerf;

// ファイルの版情報。ETag は server.py と同じ形式（サイズと更新時刻の16進表記）で作り、
// 結果オブジェクトの inputs.pointCloud.revision と画面側の値が一致するようにする。
export async function fileInfo(path) {
    const [info, big] = await Promise.all([stat(path), stat(path, { bigint: true })]);
    return {
        name: basename(path),
        size: info.size,
        etag: `"${big.size.toString(16)}-${big.mtimeNs.toString(16)}"`,
        lastModified: info.mtimeMs,
    };
}

// 結果オブジェクトの inputs.pointCloud に渡す形（getDatasetInfo と同じ項目）。
export function pointCloudInput(info) {
    return { name: info.name, size: info.size, etag: info.etag, lastModified: info.lastModified };
}

// COPC を開き、画面側ローダーと同じ形（copc / nodes / pages / loadPage / fetchNodeData）を返す。
export async function openCloud(path) {
    const handle = await open(path, 'r');
    try {
        const { size } = await handle.stat();
        async function read(begin, end) {
            const bytes = new Uint8Array(end - begin);
            const { bytesRead } = await handle.read(bytes, 0, bytes.length, begin);
            if (bytesRead !== bytes.length) throw new Error('点群ファイルの読み取りが不足しました。');
            return bytes;
        }
        const getter = (begin, end) => read(begin, Math.min(size, end));
        const copc = await Copc.create(getter);
        const root = await Copc.loadHierarchyPage(getter, copc.info.rootHierarchyPage);
        const nodes = { ...root.nodes };
        const pages = { ...root.pages };
        let decoder;
        const loader = {
            copc, nodes, pages,
            async loadPage(key) {
                const page = await Copc.loadHierarchyPage(getter, pages[key]);
                delete pages[key];
                Object.assign(nodes, page.nodes);
                Object.assign(pages, page.pages);
            },
            async fetchNodeData(key) {
                decoder ??= createDecoder({ lazPerf: await (lazPerf ??= createLazPerf()) });
                const node = nodes[key];
                const bytes = await Copc.loadCompressedPointDataBuffer(getter, node);
                return decoder.decode(bytes, copc.header, copc.eb, node);
            },
        };
        return { loader, copc, close: () => handle.close() };
    } catch (error) {
        await handle.close();
        throw error;
    }
}

// 残っている階層ページをすべて読み込む（全ノード列挙用）。
export async function loadAllPages(loader) {
    while (Object.keys(loader.pages).length) {
        await loader.loadPage(Object.keys(loader.pages)[0]);
    }
}
