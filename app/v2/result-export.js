import { COMPARE_CELL, COMPARE_CELL_NAMES, COMPARE_CONFIRMATION_KEYS } from './compare-core.js';
import { OUTPUT_SETTINGS } from './section-sima.js';

// Round the decimal digits of Number#toString, including its exponent.
export function roundDecimal(value, places) {
    if (!Number.isFinite(value)) return '';
    const [mantissa, exponent = '0'] = Math.abs(value).toString().split('e');
    const [integer, fraction = ''] = mantissa.split('.');
    const digits = integer + fraction;
    const end = integer.length + Number(exponent) + places;
    let scaled = end <= 0 ? '0' : digits.slice(0, end).padEnd(end, '0');
    if (end >= 0 && digits[end] >= '5') {
        scaled = (BigInt(scaled) + 1n).toString();
    }
    scaled = scaled.padStart(places + 1, '0');
    const sign = value < 0 && /[1-9]/.test(scaled) ? '-' : '';
    return sign + (places ? scaled.slice(0, -places) + '.' + scaled.slice(-places) : scaled);
}

export function csvCell(value, places) {
    if (value == null) return '';
    if (typeof value === 'number') return roundDecimal(value, places ?? 0);
    if (typeof value === 'boolean') return String(value);
    const safe = /^[=+\-@\t\r]/.test(value) ? "'" + value : value;
    return /[,"\r\n]/.test(safe) ? '"' + safe.replaceAll('"', '""') + '"' : safe;
}

function dataBase(name) {
    const path = /^https?:\/\//i.test(name) ? new URL(name).pathname : name;
    return path.split(/[\\/]/).at(-1).replace(/(?<=.)\.[^.]*$/s, '')
        .replace(/[<>:"|?*\p{Cc}]/gu, '_');
}

function fileName(label, name, computedAt, combined, extension) {
    // Each half of a comparison name is already normalized and may still contain dots.
    const base = combined ? name : dataBase(name);
    const stamp = new Date(computedAt).toISOString().replaceAll(/[-:.]/g, '');
    return `予備確認_${label}_${base}_${stamp}.${extension}`;
}

const sectionColumns = 'distance_m,elevation_m,status,point_cloud,point_cloud_revision,section_name,line_mode,stage,depth,half_width_m,line_length_m,referenced_count,extracted_count,exported_count,thinned,complete,processed_nodes,total_nodes,point_budget,displayed_nodes,computed_at_utc';

function* writeSection(result) {
    const { inputs: { pointCloud }, sectionName, lineMode, stage, depth, halfWidthM, lineLengthM,
        referencedCount, extractedCount, exportedCount, thinned, complete, processedNodes,
        totalNodes, pointBudget, displayedNodes, computedAt, status, points } = result;
    const suffix = [
        status, pointCloud.name, pointCloud.revision, sectionName, lineMode, stage, stage === 2 ? depth : null,
        halfWidthM, lineLengthM, referencedCount, extractedCount, exportedCount, thinned,
        stage === 3 ? complete : null, stage === 3 ? processedNodes : null, stage === 3 ? totalNodes : null,
        stage === 1 ? pointBudget : null, stage === 1 ? displayedNodes : null, computedAt,
    ].map((value, i) => csvCell(value, i === 7 || i === 8 ? 3 : 0)).join(',');
    for (const { s, h } of points) yield `${csvCell(s, 3)},${csvCell(h, 3)},${suffix}\r\n`;
}

const volumeColumns = 'status,method,algorithm_version,point_cloud,point_cloud_revision,design_file,design_sha256,surface_name,surface_index,crs,axes,coordinate_check,origin_e_m,origin_n_m,cell_size_m,min_e_m,min_n_m,max_e_m,max_n_m,aggregation,point_filter,missing_policy,scanned_points,used_points,excluded_points,target_cells,valid_cells,missing_cells,outside_cells,ambiguous_cells,target_area_m2,valid_area_m2,missing_area_m2,outside_area_m2,ambiguous_area_m2,missing_pct,below_m3,above_m3,total_m3,net_m3,computed_at_utc,design_area,coverage_pct';

function* writeVolume({ status, inputs: { pointCloud, design }, coordinates, parameters: p, result: r, computedAt }) {
    const { minE, minN, maxE, maxN } = p.bounds;
    const row = [
        status, p.method, p.algorithmVersion, pointCloud.name, pointCloud.revision, design.name, design.sha256,
        design.surfaceName, design.surfaceIndex, coordinates.crs, coordinates.axes, coordinates.checkSummary,
        p.originE, p.originN, p.cellSize, minE, minN, maxE, maxN, p.aggregation, p.pointFilter, p.missingPolicy,
        r.scannedPoints, r.usedPoints, r.excludedPoints, r.targetCells, r.validCells, r.missingCells,
        r.outsideCells, r.ambiguousCells, r.targetArea, r.validArea, r.missingArea, r.outsideArea,
        r.ambiguousArea, r.missingPct, r.below, r.above, r.total, r.net, computedAt,
    ].map((value, i) => {
        const places = i === 35 ? 2 : (i >= 12 && i <= 18) || (i >= 30 && i <= 39) ? 3 : 0;
        return csvCell(value, places);
    });
    row.push(csvCell(r.designArea, 3), csvCell(r.coveragePct, 2));
    yield row.join(',') + '\r\n';
}

const compareColumns = 'status,judgement,method,algorithm_version,point_cloud_a,point_cloud_a_revision,point_cloud_b,point_cloud_b_revision,crs_a,crs_b,coordinate_check,origin_e_m,origin_n_m,cell_size_m,min_e_m,min_n_m,max_e_m,max_n_m,aggregation,point_filter,missing_policy,density_threshold_pts_per_m2,density_evaluated,density_reason,density_a_pts_per_m2,density_b_pts_per_m2,density_ok_cells,below_density_cells_a,below_density_cells_b,spec_low_mm,spec_high_mm,spec_source,spec_denominator_cells,spec_below_cells,spec_above_cells,spec_rate_pct,delta_mean_m,delta_std_m,delta_min_m,delta_max_m,delta_ok_mean_m,delta_ok_std_m,delta_ok_min_m,delta_ok_max_m,scanned_points_a,used_points_a,excluded_nonfinite_a,excluded_outside_a,excluded_classification_a,excluded_margin_a,scanned_points_b,used_points_b,excluded_nonfinite_b,excluded_outside_b,excluded_classification_b,excluded_margin_b,target_cells,both_cells,a_only_cells,b_only_cells,none_cells,margin_cells,target_area_m2,both_area_m2,a_only_area_m2,b_only_area_m2,none_area_m2,margin_area_m2,missing_pct,increase_m3,decrease_m3,total_change_m3,net_m3,checklist_confirmed,checklist_confirmed_at_utc,computed_at_utc';
const compareCellsColumns = 'cell_col,cell_row,center_e_m,center_n_m,cell_state,count_a,count_b,mean_z_a_m,mean_z_b_m,delta_z_m,status,method,point_cloud_a,point_cloud_a_revision,point_cloud_b,point_cloud_b_revision,coordinate_check,origin_e_m,origin_n_m,cell_size_m,min_e_m,min_n_m,max_e_m,max_n_m,aggregation,point_filter,missing_policy,density_threshold_pts_per_m2,spec_low_mm,spec_high_mm,spec_source,computed_at_utc';

const csv3 = value => csvCell(value, 3);
const csv2 = value => csvCell(value, 2);
const compareBase = ({ inputs: { pointCloudA, pointCloudB } }) =>
    `${dataBase(pointCloudA.name)}_vs_${dataBase(pointCloudB.name)}`;
const pointCloudBase = result => result.inputs.pointCloud.name;

function compareInputs({ pointCloudA: a, pointCloudB: b }) {
    return [a.name, a.revision, b.name, b.revision].map(value => csvCell(value));
}

function compareGridParameters(p) {
    const { minE, minN, maxE, maxN } = p.bounds;
    return [
        ...[p.originE, p.originN, p.cellSize, minE, minN, maxE, maxN].map(csv3),
        csvCell(p.aggregation), csvCell(p.pointFilter), csvCell(p.missingPolicy), csv2(p.densityThreshold),
    ];
}

function compareSpecParameters(spec) {
    return spec ? [csv3(spec.low * 1000), csv3(spec.high * 1000), csvCell(spec.source)] : ['', '', ''];
}

function deltaFields(delta) {
    return [delta?.mean, delta?.std, delta?.min, delta?.max].map(csv3);
}

function epochFields({ scannedPoints, usedPoints, exclusions }) {
    const { nonFinite, outsideBounds, classification, margin } = exclusions;
    return [scannedPoints, usedPoints, nonFinite, outsideBounds, classification, margin].map(value => csvCell(value));
}

function* writeCompare({ status, inputs, coordinates, parameters: p, result: r, confirmation, computedAt }) {
    const confirmed = COMPARE_CONFIRMATION_KEYS.every(key => confirmation?.items?.[key] === true);
    const judgement = confirmed && r.spec?.available;
    const spec = judgement ? r.spec : null;
    const d = r.density;
    yield [
        csvCell(status), judgement ? '予備判定' : '', csvCell(p.method), csvCell(p.algorithmVersion),
        ...compareInputs(inputs), ...[coordinates.crsA, coordinates.crsB, coordinates.checkSummary].map(value => csvCell(value)),
        ...compareGridParameters(p),
        csvCell(d.evaluated), csvCell(d.reason), csv2(d.meanDensityA), csv2(d.meanDensityB),
        csvCell(d.densityOkCells), csvCell(d.belowDensityCellsA), csvCell(d.belowDensityCellsB),
        ...compareSpecParameters(p.spec),
        csvCell(spec?.denominatorCells), csvCell(spec?.belowCells), csvCell(spec?.aboveCells), csv2(spec?.ratePct),
        ...deltaFields(r.delta), ...deltaFields(judgement ? r.deltaOk : null),
        ...epochFields(r.epochs.a), ...epochFields(r.epochs.b),
        ...[r.targetCells, r.bothCells, r.aOnlyCells, r.bOnlyCells, r.noneCells, r.marginCells].map(value => csvCell(value)),
        ...[r.targetArea, r.bothArea, r.aOnlyArea, r.bOnlyArea, r.noneArea, r.marginArea].map(csv3),
        csv2(r.missingPct), ...[r.increase, r.decrease, r.total, r.net].map(csv3),
        csvCell(confirmed), csvCell(confirmation?.confirmedAt), csvCell(computedAt),
    ].join(',') + '\r\n';
}

function* writeCompareCells({ status, inputs, coordinates, parameters: p, grid, cells, computedAt }) {
    const suffix = [
        csvCell(status), csvCell(p.method), ...compareInputs(inputs), csvCell(coordinates.checkSummary),
        ...compareGridParameters(p), ...compareSpecParameters(p.spec), csvCell(computedAt),
    ].join(',');
    const { columns } = grid;
    const { state, countA, countB, meanZA, meanZB, deltaZ } = cells;
    for (let i = 0; i < state.length; i++) {
        const kind = state[i];
        if (kind === COMPARE_CELL.margin) continue;
        const row = Math.floor(i / columns), col = i % columns;
        yield [
            col, row, csv3(p.originE + (col + 0.5) * p.cellSize), csv3(p.originN + (row + 0.5) * p.cellSize),
            COMPARE_CELL_NAMES[kind], countA[i], countB[i],
            countA[i] ? csv3(meanZA[i]) : '', countB[i] ? csv3(meanZB[i]) : '',
            kind === COMPARE_CELL.both ? csv3(deltaZ[i]) : '', suffix,
        ].join(',') + '\r\n';
    }
}

const builtins = [
    ['section', { version: 1, label: '断面', fileBase: pointCloudBase, header: sectionColumns, write: writeSection }],
    ['volume', { version: 1, label: '土量', fileBase: pointCloudBase, header: volumeColumns, write: writeVolume }],
    ['epoch-difference', { version: 1, label: '比較集計', fileBase: compareBase, combined: true,
        header: compareColumns, write: writeCompare }],
    ['epoch-difference-cells', { version: 1, label: '比較セル', fileBase: compareBase, combined: true,
        header: compareCellsColumns, write: writeCompareCells, stream: true }],
];

const writers = new Map();
export const EXPORT_LIMIT_BYTES = 128 * 1024 * 1024;
export class ExportSizeError extends Error {
    constructor(bytes) {
        super(`出力サイズの上限（${EXPORT_LIMIT_BYTES} バイト）を超えました。`);
        this.bytes = bytes;
    }
}
export const RESULT_WRITER_API_VERSION = 1;

export function registerResultWriter(kind, writer) {
    if (writer.apiVersion !== undefined && writer.apiVersion !== RESULT_WRITER_API_VERSION) {
        throw new Error(`未対応のライター API 版です（${writer.apiVersion}）。`);
    }
    if (!kind || kind === 'design-difference' || !/^[a-z0-9-]+$/.test(writer.format ?? '')
            || !/^[a-z0-9]+$/.test(writer.extension ?? '') || !Number.isSafeInteger(writer.version)
            || typeof writer.write !== 'function' || typeof writer.fileBase !== 'function'
            || !writer.label || !writer.mediaType || writer.format === 'sima' && !OUTPUT_SETTINGS.sima) {
        throw new Error('ライターの登録情報が無効です。');
    }
    const formats = writers.get(kind) ?? new Map();
    if (formats.has(writer.format)) throw new Error(`登録済みのライターです（${kind} / ${writer.format}）。`);
    const record = Object.freeze({ ...writer });
    formats.set(record.format, record);
    writers.set(kind, formats);
    return () => {
        if (formats.get(record.format) !== record) return;
        formats.delete(record.format);
        if (!formats.size) writers.delete(kind);
    };
}

export function registeredFormats() {
    return [...new Set([...writers.values()].flatMap(formats => [...formats.keys()]))];
}

export function resultFormats(result) {
    return [...(writers.get(result?.kind)?.values() ?? [])]
        .filter(writer => writer.version === result.version).map(writer => writer.format);
}

export function supportsResult(result, format) {
    const writer = writers.get(result?.kind)?.get(format);
    return Boolean(writer && writer.version === result.version);
}

export const supportsResultCsv = result => supportsResult(result, 'csv');

const JSON_CHUNK_CHARS = 16 * 1024;

function* jsonString(value) {
    yield '"';
    for (let start = 0; start < value.length;) {
        let end = Math.min(start + JSON_CHUNK_CHARS, value.length);
        if (end < value.length && /[\uD800-\uDBFF]/.test(value[end - 1])) end--;
        yield JSON.stringify(value.slice(start, end)).slice(1, -1);
        start = end;
    }
    yield '"';
}

function jsonValue(value, key) {
    if (value && typeof value.toJSON === 'function') value = value.toJSON(key);
    if (value instanceof Number || value instanceof String || value instanceof Boolean) return value.valueOf();
    return value;
}

const omitted = value => value === undefined || typeof value === 'function' || typeof value === 'symbol';

function* jsonTokens(value, ancestors) {
    if (typeof value === 'string') {
        yield* jsonString(value);
        return;
    }
    if (value === null || typeof value !== 'object') {
        yield JSON.stringify(value);
        return;
    }
    if (ancestors.has(value)) throw new TypeError('循環参照を JSON に出力できません。');
    ancestors.add(value);
    try {
        const typed = ArrayBuffer.isView(value) && !(value instanceof DataView);
        if (Array.isArray(value) || typed) {
            yield '[';
            const length = value.length;
            for (let index = 0; index < length; index++) {
                if (index) yield ',';
                const child = jsonValue(value[index], String(index));
                yield* jsonTokens(typed && typeof child === 'bigint' ? child.toString() : omitted(child) ? null : child,
                    ancestors);
            }
            yield ']';
        } else {
            yield '{';
            let separator = '';
            for (const key of Object.keys(value)) {
                const child = jsonValue(value[key], key);
                if (omitted(child)) continue;
                if (separator) yield separator;
                yield* jsonString(key);
                yield ':';
                yield* jsonTokens(child, ancestors);
                separator = ',';
            }
            yield '}';
        }
    } finally {
        ancestors.delete(value);
    }
}

function* writeJson(result) {
    const value = jsonValue(result, '');
    if (omitted(value)) throw new TypeError('結果を JSON に出力できません。');
    let chunk = '';
    for (const token of jsonTokens(value, new Set())) {
        chunk += token;
        if (chunk.length >= JSON_CHUNK_CHARS) {
            yield chunk;
            chunk = '';
        }
    }
    if (chunk) yield chunk;
}

const jsonAttributes = { format: 'json', extension: 'json', mediaType: 'application/json', bom: false, write: writeJson };
for (const [kind, { header, write, stream, ...attributes }] of builtins) {
    registerResultWriter(kind, { ...attributes, header, write, stream,
        format: 'csv', extension: 'csv', mediaType: 'text/csv;charset=utf-8', bom: true });
    registerResultWriter(kind, { ...attributes, ...jsonAttributes });
}
registerResultWriter('judgement', { ...jsonAttributes, version: 1, label: '判定',
    fileBase: result => result.pack.packId });

function resultWriter(result, format) {
    if (format === 'sima' && !OUTPUT_SETTINGS.sima) {
        throw new Error('SIMA は規格照合が未完了のため公開しません。');
    }
    if (!registeredFormats().includes(format)) throw new Error(`未登録の出力形式です（${format}）。`);
    if (result.kind === 'design-difference') throw new Error('段階1ではファイル出力の対象外です。');
    const formats = writers.get(result.kind);
    if (!formats) throw new Error(`未登録の結果種類です（${result.kind}）。`);
    const writer = formats.get(format);
    if (!writer) throw new Error(`結果種類に対応しない出力形式です（${result.kind} / ${format}）。`);
    if (result.version !== writer.version) throw new Error(`未対応の結果版です（${result.kind} / ${result.version}）。`);
    return writer;
}

const outputName = (result, writer) => fileName(writer.label, writer.fileBase(result),
    result.computedAt, writer.combined, writer.extension);
const outputHeader = writer => (writer.bom ? '\uFEFF' : '')
    + (writer.header == null ? '' : writer.header + '\r\n');
const outputChunks = content => typeof content === 'string' || content instanceof Uint8Array ? [content] : content;

function encodePart(part, encoder) {
    if (typeof part === 'string') return encoder.encode(part);
    if (part instanceof Uint8Array) return part;
    throw new Error('ライターは文字列か Uint8Array を返してください。');
}

function prepareCsv(writer, separateHeader, rowsToWrite) {
    const encoder = new TextEncoder();
    const header = outputHeader(writer);
    let rowCount = 0;
    function* chunks() {
        if (separateHeader && header) yield encoder.encode(header);
        let rows = !separateHeader && header ? [header] : [];
        for (const row of rowsToWrite) {
            rowCount++;
            if (typeof row === 'string') {
                rows.push(row);
                if (rowCount % 4096 !== 0) continue;
            }
            if (rows.length) yield encoder.encode(rows.join(''));
            rows = [];
            if (typeof row !== 'string') yield encodePart(row, encoder);
        }
        if (rows.length) yield encoder.encode(rows.join(''));
    }
    return { chunks: chunks(), rowCount: () => rowCount };
}

export async function writeResultCsv(result, sink) {
    const writer = resultWriter(result, 'csv');
    const fileName = outputName(result, writer);
    const rows = await writer.write(result);
    if (rows?.[Symbol.asyncIterator]) {
        let rowCount = 0;
        async function* chunks() {
            const encoder = new TextEncoder();
            const header = outputHeader(writer);
            if (header) yield encoder.encode(header);
            for await (const row of rows) {
                rowCount++;
                yield encodePart(row, encoder);
            }
        }
        await sink(chunks());
        return { fileName, rowCount };
    }
    const csv = prepareCsv(writer, true, outputChunks(rows));
    await sink(csv.chunks);
    return { fileName, rowCount: csv.rowCount() };
}

function outputCollector(result, writer, stream = writer.stream) {
    const name = outputName(result, writer);
    const encoder = new TextEncoder();
    const parts = [];
    let bytes = 0;
    let rowCount = 0;
    let blob = stream ? new Blob([], { type: writer.mediaType }) : null;
    function add(chunk) {
        const part = encodePart(chunk, encoder);
        bytes += part.byteLength;
        if (!stream && bytes > EXPORT_LIMIT_BYTES) {
            throw new ExportSizeError(bytes);
        }
        if (stream) blob = new Blob([blob, part], { type: writer.mediaType });
        else parts.push(part);
    }
    return {
        add,
        row(chunk) { add(chunk); rowCount++; },
        result: (metadata = {}) => ({ fileName: name, mediaType: writer.mediaType, rowCount,
            ...metadata, ...(stream ? { blob } : { parts }) }),
    };
}

async function collectAsync(result, writer, rows, stream = writer.stream) {
    const output = outputCollector(result, writer, stream);
    const header = outputHeader(writer);
    if (header) output.add(header);
    for await (const row of rows) output.row(row);
    return output.result();
}

function collect(result, writer, content, stream) {
    if (content?.[Symbol.asyncIterator]) return collectAsync(result, writer, content, stream);
    const output = outputCollector(result, writer, stream);
    if (writer.format === 'csv') {
        const csv = prepareCsv(writer, writer.stream, outputChunks(content));
        for (const chunk of csv.chunks) output.add(chunk);
        return output.result({ rowCount: csv.rowCount() });
    }
    const header = outputHeader(writer);
    if (header) output.add(header);
    for (const chunk of outputChunks(content)) output.row(chunk);
    return output.result();
}

export function exportResult(result, format = 'csv', { stream } = {}) {
    const writer = resultWriter(result, format);
    const content = writer.write(result);
    return content?.then ? Promise.resolve(content).then(value => collect(result, writer, value, stream))
        : collect(result, writer, content, stream);
}
