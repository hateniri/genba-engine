import { PLUGIN_API_VERSION, RESULT_WRITER_API_VERSION } from '../../../app/v2/plugin-api.js';

export const manifest = {
    id: 'volume-text-example', name: '土量テキストの例', apiVersion: PLUGIN_API_VERSION, kind: 'writer',
};

export function setup(context) {
    context.registerWriter('volume', {
        apiVersion: RESULT_WRITER_API_VERSION, format: 'volume-text', version: 1,
        label: '土量テキスト', extension: 'txt', mediaType: 'text/plain',
        fileBase: () => 'volume-summary',
        *write(entry) {
            yield `合計 ${entry.result.total} m³\n`;
        },
    });
}
