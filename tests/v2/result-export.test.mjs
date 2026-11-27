import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { buildDiffResult } from '../../app/v2/design-difference.js';
import { recordDatasetKey, withPointCloudRevision } from '../../app/v2/point-cloud-info.js';
import { buildSectionResult } from '../../app/v2/profile-extract.js';
import { createHttpRangeSource } from '../../app/v2/range-source.js';
import { csvCell, exportResult, EXPORT_LIMIT_BYTES, registeredFormats, registerResultWriter, resultFormats, roundDecimal, supportsResult, writeResultCsv } from '../../app/v2/result-export.js';
import { OUTPUT_SETTINGS, SIMA_FIELD_DEFINITIONS } from '../../app/v2/section-sima.js';
import { buildVolumeResult } from '../../app/v2/volume-core.js';
import { parseCsv } from '../helpers/csv-reader.mjs';

const computedAt = '2026-11-20T02:03:04.999Z';
const pointCloud = { name: 'C:\\folder\\現場:?*.laz', etag: '"cloud-1"', size: 128, lastModified: 'Fri, 20 Nov 2026 02:00:00 GMT' };
const sectionInput = {
    pointCloud, mode: 'trajectory', stage: 1, depth: 0, halfWidth: 1.0005,
    sampled: { points: [{ s: 1.00049, h: -1.0005, index: 1 }, { s: 2, h: 1.00051, index: 0 }], length: 4.2,
        referencedCount: 200, sampledCount: 50, thinned: true, complete: false, processedNodes: 4, totalNodes: 8 },
    displayStats: { budget: 100, displayedNodes: 3 }, computedAt,
};
const volumeInput = {
    pointCloud, design: { name: '=design.xml', sha256: null, surfaceName: '面, "A"\nB', surfaceIndex: 1 },
    crs: 'EPSG:6677', checkSummary: '警告あり・了承済み',
    grid: { originE: -1.0005, originN: 4, cellSize: 1.25, bounds: { minE: -2, minN: 0, maxE: 3, maxN: 4 } },
    statistics: {
        scannedPoints: 100, usedPoints: 80, excludedPoints: 20,
        targetCells: 8, validCells: 6, missingCells: 2, outsideCells: 4, ambiguousCells: 1,
        targetArea: 12.5, validArea: 9.375, missingArea: 3.125, outsideArea: 6.25, ambiguousArea: 1.5625,
        missingPct: 25.005, below: 4.6, above: 3.3, total: 7.9, net: -1.3,
    },
    computedAt,
};
const status = '予備確認（参考値）';

const sectionHeader = 'distance_m elevation_m status point_cloud point_cloud_revision section_name line_mode stage depth half_width_m line_length_m referenced_count extracted_count exported_count thinned complete processed_nodes total_nodes point_budget displayed_nodes computed_at_utc'.split(' ');
const volumeHeader = 'status method algorithm_version point_cloud point_cloud_revision design_file design_sha256 surface_name surface_index crs axes coordinate_check origin_e_m origin_n_m cell_size_m min_e_m min_n_m max_e_m max_n_m aggregation point_filter missing_policy scanned_points used_points excluded_points target_cells valid_cells missing_cells outside_cells ambiguous_cells target_area_m2 valid_area_m2 missing_area_m2 outside_area_m2 ambiguous_area_m2 missing_pct below_m3 above_m3 total_m3 net_m3 computed_at_utc design_area coverage_pct'.split(' ');

function readExport(output) {
    const bytes = Buffer.concat(output.parts);
    assert.deepEqual([...bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
    return parseCsv(bytes.toString('utf8'));
}

test('rounds the shortest round-trip decimal half away from zero', () => {
    for (const [digits, cases] of [
        [2, [[1.0049, '1.00'], [1.005, '1.01'], [1.0051, '1.01'], [9.995, '10.00'], [9.999, '10.00']]],
        [3, [[1.00049, '1.000'], [1.0005, '1.001'], [1.00051, '1.001'], [1e-7, '0.000'], [5e-7, '0.000'], [1.23e5, '123000.000']]],
        [7, [[1e-7, '0.0000001']]],
    ]) {
        for (const [value, expected] of cases) {
            assert.equal(roundDecimal(value, digits), expected);
            assert.equal(roundDecimal(-value, digits), Number(expected) === 0 ? expected : '-' + expected);
        }
    }
    assert.equal(roundDecimal(-0, 3), '0.000');
    assert.equal(roundDecimal(1.23e21, 3), '1230000000000000000000.000');
    assert.equal(roundDecimal(5e-324, 323), '0.' + '0'.repeat(322) + '1');
});

test('quotes CSV and prefixes only dangerous string values', () => {
    const inputs = ['=formula', '+text', '-text', '@text', '\ttext', '\rtext', 'a,"b"\r\nc', null, -3, false];
    assert.equal(csvCell('a,"b"\r\nc'), '"a,""b""\r\nc"');
    assert.equal(csvCell('\rtext'), '"\'\rtext"');
    assert.deepEqual(parseCsv('\uFEFF' + inputs.map(value => csvCell(value)).join(',') + '\r\n'), [
        ["'=formula", "'+text", "'-text", "'@text", "'\ttext", "'\rtext", 'a,"b"\r\nc', '', '-3', 'false'],
    ]);
});

test('result file names distinguish calculations in the same UTC second', () => {
    const first = buildSectionResult(sectionInput);
    const second = buildSectionResult({ ...sectionInput, computedAt: '2026-11-20T02:03:04.998Z' });
    for (const format of ['csv', 'json']) {
        assert.ok(exportResult(first, format).fileName.endsWith(`_20261120T020304999Z.${format}`));
        assert.ok(exportResult(second, format).fileName.endsWith(`_20261120T020304998Z.${format}`));
    }
});

test('section CSV uses all retained points and stage-specific conditions', () => {
    for (const stage of [1, 2, 3]) {
        const section = buildSectionResult({ ...sectionInput, stage });
        assert.deepEqual(section.points, [{ s: 1.00049, h: -1.0005 }, { s: 2, h: 1.00051 }]);
        const output = exportResult(section);
        assert.equal(output.fileName, '予備確認_断面_現場____20261120T020304999Z.csv');
        assert.equal(output.rowCount, 2);
        const metadata = [status, pointCloud.name, pointCloud.etag,
            pointCloud.name + (stage === 3 ? '（途中）' : ''), '軌跡', String(stage), stage === 2 ? '0' : '',
            '1.001', '4.200', '200', '50', '2', 'true',
            ...(stage === 3 ? ['false', '4', '8'] : ['', '', '']),
            ...(stage === 1 ? ['100', '3'] : ['', '']), computedAt];
        assert.deepEqual(readExport(output), [sectionHeader, ['1.000', '-1.001', ...metadata], ['2.000', '1.001', ...metadata]]);
    }
});

test('section chunks preserve the row order and one BOM', () => {
    const points = Array.from({ length: 4097 }, (_, s) => ({ s, h: -1 }));
    const section = buildSectionResult({ ...sectionInput, sampled: { ...sectionInput.sampled, points } });
    const output = exportResult(section);
    assert.equal(output.parts.length, 2);
    const [header, ...rows] = readExport(output);
    assert.deepEqual(header, sectionHeader);
    assert.equal(output.rowCount, points.length);
    assert.deepEqual(rows.map(row => row[0]), points.map(({ s }) => s + '.000'));
});

test('volume CSV contains the 43 specified columns and one summary row', () => {
    const output = exportResult(buildVolumeResult(volumeInput));
    assert.equal(output.fileName, '予備確認_土量_現場____20261120T020304999Z.csv');
    assert.equal(output.rowCount, 1);
    const expected = [status, 'メッシュ法（点高法）', '1', pointCloud.name, pointCloud.etag, "'=design.xml", '',
        '面, "A"\nB', '1', 'EPSG:6677', 'P は Northing Easting Elevation、内部は E/N/U', '警告あり・了承済み',
        '-1.001', '4.000', '1.250', '-2.000', '0.000', '3.000', '4.000', '算術平均', '全点', '補間なし・除外',
        '100', '80', '20', '8', '6', '2', '4', '1', '12.500', '9.375', '3.125', '6.250', '1.563',
        '25.01', '4.600', '3.300', '7.900', '-1.300', computedAt, '', ''];
    assert.equal(expected.length, 43);
    assert.deepEqual(readExport(output), [volumeHeader, expected]);
    const missing = buildVolumeResult({ ...volumeInput, statistics: { ...volumeInput.statistics, net: null } });
    expected[39] = '';
    assert.deepEqual(readExport(exportResult(missing)), [volumeHeader, expected]);
});

test('volume CSV writes an empty missing percentage even with no valid cells', () => {
    const volume = buildVolumeResult({
        ...volumeInput,
        statistics: { ...volumeInput.statistics, targetCells: 0, validCells: 0, missingPct: null },
    });
    const output = exportResult(volume);
    assert.equal(output.rowCount, 1);
    const [header, row] = readExport(output);
    assert.deepEqual(header, volumeHeader);
    assert.equal(row[header.indexOf('valid_cells')], '0');
    assert.equal(row[header.indexOf('missing_pct')], '');
});

test('result builders use the URL basename without its query and fragment', () => {
    const input = { name: 'https://example.test/folder/cloud.laz?token=1/2.3#fragment' };
    const section = buildSectionResult({ ...sectionInput, pointCloud: input, stage: 3 });
    const volume = buildVolumeResult({ ...volumeInput, pointCloud: input });
    const diff = buildDiffResult({ pointCloud: input, design: {}, nodeKeys: [], statistics: {} });
    for (const result of [section, volume, diff]) {
        assert.equal(result.inputs.pointCloud.name, 'cloud.laz');
    }
    assert.equal(section.sectionName, 'cloud.laz（途中）');
    assert.equal(readExport(exportResult(section))[1][3], 'cloud.laz');
    assert.equal(input.name, 'https://example.test/folder/cloud.laz?token=1/2.3#fragment');
});

test('result cloud names decode a URL basename and preserve invalid escapes', () => {
    assert.equal(withPointCloudRevision({ name: 'https://example.test/%E7%82%B9%E7%BE%A4%20A.laz' }).name, '点群 A.laz');
    assert.equal(withPointCloudRevision({ name: 'https://example.test/bad%FF.laz' }).name, 'bad%FF.laz');
});

test('result cloud names preserve ordinary filenames', () => {
    const name = '点群 %20#A.laz';
    assert.equal(withPointCloudRevision({ name }).name, name);
});

test('result cloud metadata converts file timestamps and preserves HTTP timestamps', () => {
    assert.equal(withPointCloudRevision({ lastModified: Date.parse(computedAt) }).lastModified, computedAt);
    assert.equal(withPointCloudRevision({ lastModified: 0 }).lastModified, '1970-01-01T00:00:00.000Z');
    assert.equal(withPointCloudRevision(pointCloud).lastModified, pointCloud.lastModified);
    assert.equal(withPointCloudRevision({}).lastModified, null);
});

test('section version 1 optionally retains a snapshot of the scene-relative line', () => {
    const line = [[1, 2, 3], [4, 5, 6]];
    const section = buildSectionResult({ ...sectionInput, line });
    line[0][0] = 100;
    assert.equal(section.version, 1);
    assert.deepEqual(section.line, { coordinateBasis: 'scene-relative', vertices: [[1, 2, 3], [4, 5, 6]] });
    assert.equal(Object.hasOwn(buildSectionResult(sectionInput), 'line'), false);
    assert.deepEqual(readExport(exportResult(section))[0], sectionHeader);
});

test('file names use the basename, reserved-character substitutions and UTC', () => {
    const section = buildSectionResult({ ...sectionInput, pointCloud: { name: '/dir/現場<>"|\t\u0001\u007f.copc.laz' },
        computedAt: '2026-11-20T11:03:04+09:00' });
    assert.equal(exportResult(section).fileName, '予備確認_断面_現場_______.copc_20261120T020304000Z.csv');
    const url = buildSectionResult({ ...sectionInput, pointCloud: { name: 'https://example.test/folder/cloud.laz?token=1/2.3' } });
    assert.equal(exportResult(url).fileName, '予備確認_断面_cloud_20261120T020304999Z.csv');
    const volume = buildVolumeResult({ ...volumeInput, pointCloud: { name: '/dir/現場?.copc.laz' },
        computedAt: '2026-11-20T11:03:04+09:00' });
    assert.equal(exportResult(volume).fileName, '予備確認_土量_現場_.copc_20261120T020304000Z.csv');
});

test('export rejects unsupported kinds, versions and SIMA with specific reasons', () => {
    assert.throws(() => exportResult({ kind: 'section', version: 2 }), /未対応の結果版.*section.*2/);
    assert.throws(() => exportResult({ kind: 'other', version: 1 }), /未登録の結果種類.*other/);
    assert.throws(() => exportResult({ kind: 'design-difference', version: 1 }), /段階1ではファイル出力の対象外/);
    assert.equal(OUTPUT_SETTINGS.sima, false);
    assert.ok(Object.isFrozen(SIMA_FIELD_DEFINITIONS));
    for (const definition of Object.values(SIMA_FIELD_DEFINITIONS)) {
        assert.ok(Object.isFrozen(definition));
        for (const fields of Object.values(definition)) assert.ok(Object.isFrozen(fields));
    }
    assert.deepEqual(Object.keys(SIMA_FIELD_DEFINITIONS).filter(key => /^[GIZ]/.test(key)), ['G00', 'I00', 'I99', 'I01', 'I02', 'Z00']);
    assert.throws(() => exportResult({ kind: 'section', version: 1 }, 'sima'), /規格照合が未完了/);
});

test('HTTP metadata is fixed from the initial range and all result revisions depend on ETag', async () => {
    for (const etag of ['"cloud-1"', null]) {
        const lastModified = etag ? pointCloud.lastModified : null;
        const source = await createHttpRangeSource('https://fixture.invalid/file.laz', async (_, { headers }) => {
            const index = headers.Range === 'bytes=0-0' ? 0 : 1;
            const responseHeaders = { 'Content-Range': `bytes ${index}-${index}/2` };
            if (index || etag) {
                responseHeaders.ETag = index ? '"changed"' : etag;
                responseHeaders['Last-Modified'] = index ? 'Sun, 22 Nov 2026 02:00:00 GMT' : lastModified;
            }
            return new Response(Uint8Array.of(index), { status: 206, headers: responseHeaders });
        });
        assert.deepEqual([...await source.getRange(1, 2)], [1]);
        assert.equal(source.etag, etag);
        assert.equal(source.lastModified, lastModified);
        const input = { name: 'file.laz', size: source.size, etag, lastModified, revision: 'stale' };
        const section = buildSectionResult({ ...sectionInput, pointCloud: input });
        const volume = buildVolumeResult({ ...volumeInput, pointCloud: input });
        const diff = buildDiffResult({ pointCloud: input, design: {}, nodeKeys: [], statistics: {} });
        for (const result of [section, volume, diff]) {
            assert.deepEqual(result.inputs.pointCloud, { ...input, revision: etag ?? '版不明' });
        }
    }
});

const compareColumns = 'status,judgement,method,algorithm_version,point_cloud_a,point_cloud_a_revision,point_cloud_b,point_cloud_b_revision,crs_a,crs_b,coordinate_check,origin_e_m,origin_n_m,cell_size_m,min_e_m,min_n_m,max_e_m,max_n_m,aggregation,point_filter,missing_policy,density_threshold_pts_per_m2,density_evaluated,density_reason,density_a_pts_per_m2,density_b_pts_per_m2,density_ok_cells,below_density_cells_a,below_density_cells_b,spec_low_mm,spec_high_mm,spec_source,spec_denominator_cells,spec_below_cells,spec_above_cells,spec_rate_pct,delta_mean_m,delta_std_m,delta_min_m,delta_max_m,delta_ok_mean_m,delta_ok_std_m,delta_ok_min_m,delta_ok_max_m,scanned_points_a,used_points_a,excluded_nonfinite_a,excluded_outside_a,excluded_classification_a,excluded_margin_a,scanned_points_b,used_points_b,excluded_nonfinite_b,excluded_outside_b,excluded_classification_b,excluded_margin_b,target_cells,both_cells,a_only_cells,b_only_cells,none_cells,margin_cells,target_area_m2,both_area_m2,a_only_area_m2,b_only_area_m2,none_area_m2,margin_area_m2,missing_pct,increase_m3,decrease_m3,total_change_m3,net_m3,checklist_confirmed,checklist_confirmed_at_utc,computed_at_utc'.split(',');

const compareCellsColumns = 'cell_col,cell_row,center_e_m,center_n_m,cell_state,count_a,count_b,mean_z_a_m,mean_z_b_m,delta_z_m,status,method,point_cloud_a,point_cloud_a_revision,point_cloud_b,point_cloud_b_revision,coordinate_check,origin_e_m,origin_n_m,cell_size_m,min_e_m,min_n_m,max_e_m,max_n_m,aggregation,point_filter,missing_policy,density_threshold_pts_per_m2,spec_low_mm,spec_high_mm,spec_source,computed_at_utc'.split(',');

const compareFixture = {
    version: 1, kind: 'epoch-difference', status, computedAt,
    inputs: {
        pointCloudA: { name: 'folder/A:?.laz', revision: 'rev A' },
        pointCloudB: { name: 'https://example.test/folder/B.copc.laz?token=1/2.3', revision: 'rev B' },
    },
    coordinates: { crsA: 'EPSG:6677', crsB: 'EPSG:6676', checkSummary: '確認済み' },
    parameters: {
        method: 'メッシュ法（点高法）・2時期比較', algorithmVersion: 1,
        originE: .0005, originN: -.0005, cellSize: 1,
        bounds: { minE: .0005, minN: -.0005, maxE: 3.0005, maxN: 1.9995 },
        aggregation: '算術平均', pointFilter: 'クラス 2', missingPolicy: '補間なし・片時期と両時期欠測は面積のみ',
        densityThreshold: 2.675, spec: { low: -.025, high: .030125, source: '=規格,"第1版"\r\n現場', unit: 'm' },
    },
    result: {
        epochs: {
            a: { scannedPoints: 40, usedPoints: 30, exclusions: { nonFinite: 1, outsideBounds: 2, classification: 3, margin: 4 } },
            b: { scannedPoints: 60, usedPoints: 38, exclusions: { nonFinite: 7, outsideBounds: 6, classification: 5, margin: 4 } },
        },
        targetCells: 4, bothCells: 1, aOnlyCells: 1, bOnlyCells: 1, noneCells: 1, marginCells: 2,
        targetArea: 4, bothArea: 1, aOnlyArea: 1, bOnlyArea: 1, noneArea: 1, marginArea: 2, missingPct: 75,
        delta: { mean: -.0325, std: .0005, min: -2.6755, max: 2.6755 },
        increase: .2005, decrease: .3005, total: .501, net: -.1,
        density: { evaluated: true, reason: null, meanDensityA: 2.675, meanDensityB: 3.334,
            densityOkCells: 9, belowDensityCellsA: 10, belowDensityCellsB: 11 },
        deltaOk: { mean: .005, std: .007, min: -.012, max: .023 },
        spec: { available: true, denominatorCells: 9, belowCells: 1, aboveCells: 2, ratePct: 66.665 },
    },
    confirmation: {
        items: { singleEpochMissing: true, noInterpolation: true, specSource: true,
            inputsIdentified: true, noAlignment: true, coordinateCheck: true },
        confirmedAt: '2026-11-20T03:00:00.000Z',
    },
};
const compareGridFields = ['0.001', '-0.001', '1.000', '0.001', '-0.001', '3.001', '2.000',
    '算術平均', 'クラス 2', '補間なし・片時期と両時期欠測は面積のみ', '2.68'];
const compareSpecFields = ['-25.000', '30.125', '\'=規格,"第1版"\r\n現場'];
const compareInputFields = ['folder/A:?.laz', 'rev A', 'https://example.test/folder/B.copc.laz?token=1/2.3', 'rev B'];
const compareExpected = [status, '予備判定', 'メッシュ法（点高法）・2時期比較', '1', ...compareInputFields,
    'EPSG:6677', 'EPSG:6676', '確認済み', ...compareGridFields,
    'true', '', '2.68', '3.33', '9', '10', '11', ...compareSpecFields,
    '9', '1', '2', '66.67', '-0.033', '0.001', '-2.676', '2.676', '0.005', '0.007', '-0.012', '0.023',
    '40', '30', '1', '2', '3', '4', '60', '38', '7', '6', '5', '4', '4', '1', '1', '1', '1', '2',
    '4.000', '1.000', '1.000', '1.000', '1.000', '2.000', '75.00', '0.201', '0.301', '0.501', '-0.100',
    'true', '2026-11-20T03:00:00.000Z', computedAt];

function verifyCompareSummary(result, overrides = {}) {
    const exported = exportResult(result);
    assert.equal(exported.fileName, '予備確認_比較集計_A___vs_B.copc_20261120T020304999Z.csv');
    assert.equal(exported.rowCount, 1);
    const expected = compareColumns.map((name, i) => overrides[name] ?? compareExpected[i]);
    assert.deepEqual(readExport(exported), [compareColumns, expected]);
}

const blank = names => Object.fromEntries(names.split(' ').map(name => [name, '']));
const blankJudgement = blank('judgement spec_denominator_cells spec_below_cells spec_above_cells spec_rate_pct delta_ok_mean_m delta_ok_std_m delta_ok_min_m delta_ok_max_m');

test('comparison summary writes all columns when confirmed and judgement is available', () => {
    verifyCompareSummary(compareFixture);
});

test('comparison summary gates judgement fields until every checklist item is confirmed', () => {
    const fixture = structuredClone(compareFixture);
    fixture.confirmation.items.noInterpolation = false;
    fixture.confirmation.confirmedAt = null;
    const expected = { ...blankJudgement, checklist_confirmed: 'false', checklist_confirmed_at_utc: '' };
    verifyCompareSummary(fixture, expected);
    for (const confirmation of [undefined, {}, { items: {} }, { items: { singleEpochMissing: true } }]) {
        verifyCompareSummary({ ...fixture, confirmation }, expected);
    }
});

test('comparison summary rounds positive and negative metre-to-millimetre conversion errors', () => {
    for (const [low, formatted] of [[.07, '70.000'], [-.07, '-70.000']]) {
        const fixture = structuredClone(compareFixture);
        Object.assign(fixture.parameters.spec, { low, high: .1 });
        verifyCompareSummary(fixture, { spec_low_mm: formatted, spec_high_mm: '100.000' });
    }
});

test('comparison summary leaves judgement fields empty without a specification', () => {
    const fixture = structuredClone(compareFixture);
    fixture.parameters.spec = fixture.result.spec = null;
    verifyCompareSummary(fixture, { ...blankJudgement, ...blank('spec_low_mm spec_high_mm spec_source') });
});

test('comparison summary preserves the reason when density has not been evaluated', () => {
    const fixture = structuredClone(compareFixture);
    fixture.result.density = { evaluated: false, reason: '密度未評価', meanDensityA: null, meanDensityB: null,
        densityOkCells: null, belowDensityCellsA: null, belowDensityCellsB: null };
    fixture.result.spec.available = false;
    verifyCompareSummary(fixture, { ...blankJudgement, density_evaluated: 'false', density_reason: '密度未評価',
        ...blank('density_a_pts_per_m2 density_b_pts_per_m2 density_ok_cells below_density_cells_a below_density_cells_b') });
});

test('comparison summary leaves volumes and delta statistics empty with no both-epoch cells', () => {
    const fixture = structuredClone(compareFixture);
    Object.assign(fixture.result, { bothCells: 0, bothArea: 0, delta: null, deltaOk: null,
        increase: null, decrease: null, total: null, net: null });
    fixture.result.spec.available = false;
    verifyCompareSummary(fixture, { ...blankJudgement, both_cells: '0', both_area_m2: '0.000',
        ...blank('delta_mean_m delta_std_m delta_min_m delta_max_m increase_m3 decrease_m3 total_change_m3 net_m3') });
});

function comparisonCellsFixture() {
    const { inputs, coordinates, parameters } = compareFixture;
    return {
        version: 1, kind: 'epoch-difference-cells', status, inputs, coordinates, parameters, computedAt,
        grid: { ...parameters, columns: 3, rows: 2 },
        cells: {
            state: Uint8Array.of(1, 2, 0, 3, 4, 0),
            countA: Uint32Array.of(2, 1, 0, 0, 0, 0), countB: Uint32Array.of(3, 0, 0, 4, 0, 0),
            meanZA: Float64Array.of(3, 10, 99, 99, 99, 99),
            meanZB: Float64Array.of(2, 99, 99, 20, 99, 99),
            deltaZ: Float64Array.of(-1, 99, 99, 99, 99, 99),
        },
    };
}

test('comparison cells CSV reads back every state and reproduction field from its Blob', async () => {
    const fixture = comparisonCellsFixture();
    const { parameters } = fixture;
    const exported = exportResult(fixture);
    const written = [];
    const metadata = await writeResultCsv(fixture, async chunks => {
        for (const bytes of chunks) written.push(bytes);
    });
    assert.deepEqual(metadata, { fileName: exported.fileName, rowCount: exported.rowCount });
    assert.deepEqual(Buffer.concat(written), Buffer.from(await exported.blob.arrayBuffer()));
    assert.equal(exported.fileName, '予備確認_比較セル_A___vs_B.copc_20261120T020304999Z.csv');
    assert.equal(exported.rowCount, 4);
    assert.ok(!Object.hasOwn(exported, 'parts'));
    assert.ok(exported.blob instanceof Blob);
    assert.equal(exported.blob.type, 'text/csv;charset=utf-8');
    const suffix = [status, parameters.method, ...compareInputFields, '確認済み',
        ...compareGridFields, ...compareSpecFields, computedAt];
    const bytes = Buffer.from(await exported.blob.arrayBuffer());
    assert.deepEqual(parseCsv(bytes.toString('utf8')), [compareCellsColumns,
        ['0', '0', '0.501', '0.500', 'both', '2', '3', '3.000', '2.000', '-1.000', ...suffix],
        ['1', '0', '1.501', '0.500', 'aOnly', '1', '0', '10.000', '', '', ...suffix],
        ['0', '1', '0.501', '1.500', 'bOnly', '0', '4', '', '20.000', '', ...suffix],
        ['1', '1', '1.501', '1.500', 'none', '0', '0', '', '', '', ...suffix],
    ]);
});

test('comparison CSV rejects unknown versions and unregistered kinds with a reason', () => {
    for (const kind of ['epoch-difference', 'epoch-difference-cells']) {
        assert.throws(() => exportResult({ kind, version: 2 }), new RegExp(`未対応の結果版.*${kind}.*2`));
    }
    assert.throws(() => exportResult({ kind: 'epoch-other', version: 1 }), /未登録の結果種類.*epoch-other/);
});

test('comparison cell Blob preserves order and a single BOM and header across the 4096-row boundary', async () => {
    const rows = 4098;
    const state = new Uint8Array(rows).fill(4);
    state[123] = 0;
    const zero = new Uint32Array(rows);
    const height = new Float64Array(rows).fill(NaN);
    const fixture = {
        ...compareFixture, kind: 'epoch-difference-cells', grid: { columns: 1, rows },
        cells: { state, countA: zero, countB: zero, meanZA: height, meanZB: height, deltaZ: height },
    };
    const { blob, rowCount } = exportResult(fixture);
    const chunks = [];
    await writeResultCsv(fixture, bytes => {
        for (const chunk of bytes) chunks.push(chunk);
    });
    assert.equal(chunks.length, 3);
    const bytes = Buffer.from(await blob.arrayBuffer());
    assert.deepEqual(Buffer.concat(chunks), bytes);
    const text = bytes.toString('utf8');
    assert.equal(text[0], '\uFEFF');
    assert.equal(text.indexOf('\uFEFF', 1), -1);
    const [header, ...records] = parseCsv(text);
    assert.deepEqual(header, compareCellsColumns);
    assert.equal(rowCount, 4097);
    assert.equal(records.length, rowCount);
    assert.deepEqual(records.map(row => Number(row[1])),
        Array.from({ length: rows }, (_, i) => i).filter(i => i !== 123));
});

test('registered formats expose versioned writers and compact JSON encodes typed arrays', () => {
    const section = buildSectionResult(sectionInput);
    assert.deepEqual(registeredFormats(), ['csv', 'json']);
    assert.deepEqual(resultFormats(section), ['csv', 'json']);
    assert.equal(supportsResult(section, 'json'), true);
    assert.equal(supportsResult({ ...section, version: 2 }, 'json'), false);
    assert.deepEqual(resultFormats({ kind: 'design-difference', version: 1 }), []);
    assert.throws(() => exportResult({ kind: 'design-difference', version: 1 }, 'json'), /段階1ではファイル出力の対象外/);
    const result = { ...section, sample: new Float64Array([1, 2.5]) };
    const json = exportResult(result, 'json');
    assert.equal(json.fileName, exportResult(section).fileName.replace(/\.csv$/, '.json'));
    assert.equal(json.mediaType, 'application/json');
    assert.equal(Buffer.concat(json.parts).toString('utf8'), JSON.stringify({ ...result, sample: [1, 2.5] }));
});

test('writer errors and non-stream output over the budget stop only that export', async () => {
    const result = { kind: 'test-export', version: 1, computedAt };
    const writer = { version: 1, label: '試験', extension: 'txt', mediaType: 'text/plain',
        fileBase: () => 'sample' };
    registerResultWriter(result.kind, { ...writer, format: 'async-test', async write() { throw new Error('非同期失敗'); } });
    registerResultWriter(result.kind, { ...writer, format: 'large-test', write: function* () {
        const bytes = new Uint8Array(1024 * 1024);
        for (let index = 0; index <= EXPORT_LIMIT_BYTES / bytes.length; index++) yield bytes;
    } });
    await assert.rejects(exportResult(result, 'async-test'), /非同期失敗/);
    assert.throws(() => exportResult(result, 'large-test'), /出力サイズの上限/);
    assert.equal(supportsResult(buildSectionResult(sectionInput), 'csv'), true);
});

test('CSV and judgement JSON have stable output hashes', async () => {
    const fixtures = [
        [buildSectionResult(sectionInput), 'csv', 'c66a56e945940ceff53eff7b3da01d2583eecf8107878f1638c8830b8e01f634'],
        [buildVolumeResult({ ...volumeInput, statistics: { ...volumeInput.statistics, designArea: 25, coveragePct: 50 } }), 'csv', '3cb81706176245258c3f211dad12cfb41e617f1151307ebe9026bb7d7b0a731b'],
        [compareFixture, 'csv', 'd75a4061e6898bb8af0e264e4e494ba537ad301dd758d3f1e24041cb113fabd2'],
        [comparisonCellsFixture(), 'csv', '83630f45d1654d9872e4cd7d93bcd2b1d1c5f03877adfb8db0570fcef925b297'],
        [{ kind: 'judgement', version: 1, status, computedAt, pack: { packId: 'fixture', version: 1 },
            target: { kind: 'design-difference', computedAt, designSha256: '0'.repeat(64) },
            rules: [{ ruleId: 'rule', item: '標高較差', outcome: '判定材料不足', measured: { meanMm: 3 } }] },
        'json', 'd6ae5664cb252708cd080502b7b933712ec0feb20456d016fbec7df884376aca'],
    ];
    for (const [result, format, expected] of fixtures) {
        const { parts, blob } = exportResult(result, format);
        const bytes = blob ? Buffer.from(await blob.arrayBuffer()) : Buffer.concat(parts);
        assert.equal(createHash('sha256').update(bytes).digest('hex'), expected, result.kind);
    }
});

test('JSON writes chunks with native escaping and stops iterating at the byte limit', () => {
    const base = buildSectionResult(sectionInput);
    const sample = { ...base, note: 'あ'.repeat(16383) + '😀\n"\\', values: [undefined, NaN, new Date(computedAt)],
        numbers: Float64Array.of(1, NaN, -0) };
    const output = exportResult(sample, 'json');
    assert.ok(output.parts.length > 1);
    assert.equal(Buffer.concat(output.parts).toString(), JSON.stringify({ ...sample, numbers: [1, NaN, -0] }));
    const oversized = Array(150).fill('a'.repeat(1024 * 1024));
    Object.defineProperty(oversized, 149, { get() { throw new Error('read past budget'); } });
    assert.throws(() => exportResult({ ...base, oversized }, 'json'), /出力サイズの上限/);
});

test('recorded point-cloud identity strips URL secrets and host and is stable across signatures', () => {
    const key = 'url:https://user:secret@internal.example/path/cloud.copc.laz?sig=first#private';
    const publicKey = recordDatasetKey(key);
    assert.match(publicKey, /^url:sha256:[0-9a-f]{64}$/);
    assert.equal(recordDatasetKey('url:https://internal.example/path/cloud.copc.laz?sig=second'), publicKey);
    assert.notEqual(recordDatasetKey('url:https://other.example/path/cloud.copc.laz'), publicKey);
    assert.equal(recordDatasetKey(publicKey), publicKey);
    assert.equal(recordDatasetKey('package:example'), 'package:example');
    const pointCloud = { ...volumeInput.pointCloud, name: key.slice(4), datasetKey: key };
    const result = buildVolumeResult({ ...volumeInput, pointCloud });
    assert.equal(result.inputs.pointCloud.name, 'cloud.copc.laz');
    assert.equal(result.inputs.pointCloud.datasetKey, publicKey);
    assert.equal(pointCloud.datasetKey, key);
    assert.doesNotMatch(JSON.stringify(result), /secret|internal|private|sig=/);
});
