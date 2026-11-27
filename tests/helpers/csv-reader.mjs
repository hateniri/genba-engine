import assert from 'node:assert/strict';

// Parse one record at the given offset, including quoted embedded line breaks.
export function readCsvRecord(text, offset = 0) {
    const field = /(?:"((?:[^"]|"")*)"|([^",\r\n]*))(,|\r\n)/y;
    const values = [];
    field.lastIndex = offset;
    for (;;) {
        const match = field.exec(text);
        assert.ok(match, `Invalid CSV at offset ${field.lastIndex || offset}`);
        values.push(match[1]?.replaceAll('""', '"') ?? match[2]);
        if (match[3] === '\r\n') return { values, next: field.lastIndex };
    }
}

export function parseCsv(text) {
    assert.equal(text[0], '\uFEFF');
    const records = [];
    for (let offset = 1; offset < text.length;) {
        const { values, next } = readCsvRecord(text, offset);
        records.push(values);
        offset = next;
    }
    return records;
}
