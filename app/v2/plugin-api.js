import { registerResultWriter } from './result-export.js';
export { registerResultWriter, RESULT_WRITER_API_VERSION } from './result-export.js';
export { validateRulePack, loadRulePackFile } from './rule-pack.js';
export { computeNorth } from './north.js';

export const PLUGIN_API_VERSION = 1;
const kinds = new Set(['overlay', 'writer']);
const setupTimeoutMs = 10_000;

function copyWriterResult(result) {
    try { return structuredClone(result); } catch (error) {
        throw new Error('結果を複製できないため、書き出しを中止しました。', { cause: error });
    }
}

export function startPlugins(host, plugins, openInitialDataset) {
    const registrations = plugins.map(({ manifest, setup }) => host.registerPlugin(manifest, setup));
    return { registrations, initialDataset: openInitialDataset() };
}

export function createPluginHost({ getMetadata = () => ({ pointCloud: null, design: null }), registerOverlay,
    reportError = reason => console.error(reason) } = {}) {
    const plugins = new Map();

    function reject(id, error) {
        const reason = `プラグイン ${id} を停止しました。 ${error?.message ?? String(error)}`;
        reportError(reason);
        return { ok: false, reason };
    }

    async function registerPlugin(manifest, setup) {
        const { id, name, apiVersion, kind } = manifest ?? {};
        if (apiVersion !== PLUGIN_API_VERSION) {
            return reject(id ?? '（識別子なし）', new Error(`未対応のプラグイン API 版です（${apiVersion}、対応版 ${PLUGIN_API_VERSION}）。`));
        }
        if (kind === 'rulepack') return reject(id, new Error('ルールパックは JSON として読み込んでください。'));
        if (typeof id !== 'string' || !/^[a-z0-9][a-z0-9-]*$/.test(id) || typeof name !== 'string' || !name.trim()
                || !kinds.has(kind) || typeof setup !== 'function' || plugins.has(id)) {
            return reject(id ?? '（識別子なし）', new Error('登録情報が無効か、同じ識別子が登録済みです。'));
        }
        const entry = { active: true, ready: false, cleanups: [], listeners: [] };
        plugins.set(id, entry);

        function stop(error) {
            entry.active = false;
            plugins.delete(id);
            for (const cleanup of entry.cleanups.reverse()) {
                try { cleanup(); } catch (cleanupError) { reject(id, cleanupError); }
            }
            return reject(id, error);
        }
        function ensure(expected) {
            if (!entry.active || kind !== expected) throw new Error('この種類では登録できません。');
        }
        function notify(listener) {
            try {
                const pending = listener(readMetadata());
                Promise.resolve(pending).catch(error => {
                    if (entry.active) stop(error);
                });
            } catch (error) {
                if (entry.active) stop(error);
            }
        }
        const readMetadata = () => structuredClone(getMetadata());
        entry.notify = () => {
            for (const listener of entry.listeners) {
                if (!entry.active) break;
                notify(listener);
            }
        };
        const context = Object.freeze({
            readMetadata,
            onDataChange(listener) {
                ensure('overlay');
                if (typeof listener !== 'function') throw new Error('データ変更の通知先が無効です。');
                entry.listeners.push(listener);
            },
            registerOverlay(options) {
                ensure('overlay');
                if (!registerOverlay) throw new Error('この環境では重ね表示を登録できません。');
                const overlay = registerOverlay(id, options);
                entry.cleanups.push(overlay.dispose);
                return Object.freeze({
                    update: draw => { if (entry.active) overlay.update(draw); },
                    setVisible: visible => { if (entry.active) overlay.setVisible(visible); },
                });
            },
            registerWriter(resultKind, writer) {
                ensure('writer');
                const { write, fileBase } = writer;
                if (typeof write !== 'function' || typeof fileBase !== 'function') throw new Error('ライターの登録情報が無効です。');
                entry.cleanups.push(registerResultWriter(resultKind, {
                    ...writer,
                    write: result => write.call(writer, copyWriterResult(result)),
                    fileBase: result => fileBase.call(writer, copyWriterResult(result)),
                }));
            },
        });
        let timer;
        try {
            await Promise.race([
                Promise.resolve().then(() => setup(context)),
                new Promise((_, rejectTimeout) => {
                    timer = setTimeout(() => rejectTimeout(new Error('setup が制限時間の10秒を超えました。')), setupTimeoutMs);
                }),
            ]);
            entry.ready = true;
        } catch (error) {
            return stop(error);
        } finally {
            clearTimeout(timer);
        }
        return { ok: true };
    }

    return {
        registerPlugin,
        notifyDataChange() {
            for (const entry of plugins.values()) {
                if (entry.ready) entry.notify();
            }
        },
    };
}

// Default host supports registration without a viewer, such as SDK checks.
export const { registerPlugin } = createPluginHost();
