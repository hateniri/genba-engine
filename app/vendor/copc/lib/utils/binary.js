export const Binary = { toDataView, toCString };
export function toDataView(buffer) {
    return new DataView(buffer.buffer, buffer.byteOffset, buffer.length);
}
export function toCString(buffer) {
    const dv = toDataView(buffer);
    let s = '';
    for (let i = 0; i < dv.byteLength; ++i) {
        const c = dv.getInt8(i);
        if (c === 0)
            return s;
        s += String.fromCharCode(c);
    }
    return s;
}
