import { exportResult } from './result-export.js';

export function downloadResult(result, status, format = 'csv') {
    const label = format.toUpperCase();
    const reportError = error => {
        status.textContent = `${label} 出力に失敗しました（${error?.message ?? String(error)}）。`;
    };
    function save({ fileName, blob, parts, rowCount, mediaType }) {
        const url = URL.createObjectURL(blob ?? new Blob(parts, { type: mediaType }));
        try {
            const link = document.createElement('a');
            link.href = url;
            link.download = fileName;
            document.body.append(link);
            try {
                link.click();
            } finally {
                link.remove();
            }
        } finally {
            setTimeout(() => URL.revokeObjectURL(url), 60_000);
        }
        const rows = format === 'csv' ? `、${rowCount} 行` : '';
        status.textContent = `${label} を出力しました（${fileName}${rows}）。`;
    }

    try {
        // Section CSV can exceed the non-streaming budget on the normal UI path.
        const stream = format === 'csv' && result.kind === 'section' ? true : undefined;
        const output = exportResult(result, format, { stream });
        if (output?.then) return output.then(save).catch(reportError);
        save(output);
    } catch (error) {
        reportError(error);
    }
}
