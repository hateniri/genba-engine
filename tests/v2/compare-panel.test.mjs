import assert from 'node:assert/strict';
import test from 'node:test';
import { comparisonLocked, comparisonPair, diagnoseComparison } from '../../app/v2/compare-panel.js';

const bounds = (e = 20, n = 40, z = 50) => ({ min: [e, n, z], max: [e + 10, n + 10, z + 1] });
const wkt = (name, code, factor = 1) => `PROJCS["${name}",UNIT["unit",${factor}]`
    + (code ? `,AUTHORITY["EPSG","${code}"]` : '') + ']';
const cloud = { bounds: bounds(), wkt: wkt('A', 6677) };
const diagnose = (a = {}, b = {}) => diagnoseComparison({ ...cloud, ...a }, { ...cloud, ...b });
const confirmed = { Zone: true, Height: true, Unit: true, Site: true };

test('WKT CRS and horizontal and vertical datum codes lock on a known mismatch', () => {
    for (const [before, after] of [
        [wkt('A', 6677), wkt('A', 6678)],
        ['PROJCS["A",GEOGCS["h",DATUM["d",AUTHORITY["EPSG",1]]]]',
            'PROJCS["A",GEOGCS["h",DATUM["d",AUTHORITY["EPSG",2]]]]'],
        ['COMPD_CS["a",PROJCS["A"],VERT_CS["v",VERT_DATUM["d",AUTHORITY["EPSG",1]]]]',
            'COMPD_CS["a",PROJCS["A"],VERT_CS["v",VERT_DATUM["d",AUTHORITY["EPSG",2]]]]'],
        ['COMPD_CS["a",PROJCS["A"],VERT_CS["v",AUTHORITY["EPSG",1]]]',
            'COMPD_CS["a",PROJCS["A"],VERT_CS["v",AUTHORITY["EPSG",2]]]'],
    ]) {
        const result = diagnose({ wkt: before }, { wkt: after });
        assert.match(result.blockers[0], /コード/);
        assert.equal(comparisonLocked(result, { ...confirmed, acknowledged: true }), true);
    }
});

test('Compound metadata EPSG matches the enclosing WKT and preserves component checks', () => {
    const compound = (code, vertical = 6695) =>
        `COMPD_CS["compound",${wkt('A', 6677)},VERT_CS["v",AUTHORITY["EPSG",${vertical}]],AUTHORITY["EPSG",${code}]]`;
    const a = { wkt: compound(10174), epsgCode: 'EPSG:10174' };
    assert.deepEqual(diagnose(a, { wkt: a.wkt, epsgCode: 6677 }).blockers, []);
    assert.match(diagnose(a, { wkt: a.wkt, epsgCode: 6678 }).blockers[0], /EPSG/);
    assert.match(diagnose(a, { wkt: compound(10175), epsgCode: 10175 }).blockers[0], /EPSG/);
    assert.match(diagnose(a, { wkt: compound(10174, 6696), epsgCode: 6677 }).blockers[0], /EPSG/);
});

test('Uncoded WKT difference needs acknowledgement, matching codes tolerate label changes', () => {
    const result = diagnose({ wkt: wkt('a') }, { wkt: wkt('b') });
    assert.equal(result.wktDifference, true);
    assert.equal(result.acknowledgementRequired, true);
    assert.deepEqual(result.blockers, []);
    assert.equal(comparisonLocked(result, confirmed), true);
    assert.equal(comparisonLocked(result, { ...confirmed, acknowledged: true }), false);
    assert.equal(diagnose({}, { wkt: wkt('B', 6677) }).acknowledgementRequired, false);
});

test('Non-metre length factors and geographic CRS independently lock', () => {
    assert.match(diagnose({}, { wkt: wkt('A', 6677, .3048) }).blockers[0], /長さ単位/);
    assert.match(diagnose({ wkt: 'GEOGCS["A"]' }).blockers[0], /地理座標系/);
});

test('Missing WKT is informational with either or both missing', () => {
    for (const [a, b] of [[null, cloud.wkt], [cloud.wkt, null], [null, null]]) {
        const result = diagnose({ wkt: a }, { wkt: b });
        assert.equal(result.crsUnknown, true);
        assert.equal(result.acknowledgementRequired, false);
        assert.equal(comparisonLocked(result, confirmed), false);
    }
});

test('Vertical CRS in just one epoch requires acknowledgement and WKT comparison', () => {
    const compound = `COMPD_CS["A with height",${cloud.wkt},VERT_CS["Height",AUTHORITY["EPSG",6695]]]`;
    for (const [before, after] of [[compound, cloud.wkt], [cloud.wkt, compound]]) {
        const result = diagnose({ wkt: before }, { wkt: after });
        assert.deepEqual(result.blockers, []);
        assert.equal(result.wktDifference, true);
        assert.equal(result.acknowledgementRequired, true);
        assert.equal(comparisonLocked(result, confirmed), true);
        assert.equal(comparisonLocked(result, { ...confirmed, acknowledged: true }), false);
    }
    assert.match(diagnose({ wkt: compound }, { wkt: wkt('B', 6678) }).blockers[0], /コード/);
});

test('Companion local frame locks', () => {
    assert.match(diagnose({}, { frame: 'local-enu' }).blockers[0], /local-enu/);
});

test('Any explicit non-metre companion unit locks, while metre aliases agree', () => {
    for (const [a, b] of [[undefined, 'ftUS'], ['ftUS', undefined], ['foot', 'foot']]) {
        assert.match(diagnose({ linearUnit: a }, { linearUnit: b }).blockers[0], /長さ単位/);
    }
    for (const alias of ['m', 'metre', ' MeTeR ']) {
        assert.deepEqual(diagnose({ linearUnit: alias }, { linearUnit: 'meter' }).blockers, []);
    }
});

test('Companion EPSG fills in absent WKT codes', () => {
    const uncoded = wkt('Uncoded');
    assert.match(diagnose({ wkt: uncoded, epsgCode: 6677 },
        { wkt: uncoded, epsgCode: 'EPSG:6678' }).blockers[0], /EPSG/);
    assert.match(diagnose({}, { wkt: uncoded, epsgCode: 6678 }).blockers[0], /EPSG/);
    assert.ok(diagnose({ epsgCode: 6678 }, { wkt: uncoded, epsgCode: 'EPSG:6677' }).blockers.length);
});

test('Companion EPSG mismatch locks even when WKT codes match', () => {
    const result = diagnose({ epsgCode: 'EPSG:6677' }, { epsgCode: 6678 });
    assert.ok(result.blockers.some(message => /付随ファイルの EPSG/.test(message)));
    assert.ok(result.blockers.some(message => /時期B の WKT/.test(message)));
    assert.equal(comparisonLocked(result, { ...confirmed, acknowledged: true }), true);
    assert.match(diagnose({ epsgCode: 6678 }).blockers[0], /時期A の WKT/);
    assert.deepEqual(diagnose({ epsgCode: 6677 }, { epsgCode: ' EPSG:6677 ' }).blockers, []);
});

test('Horizontal overlap uses smaller area and distinguishes 0%, below 10%, and 10%', () => {
    const low = diagnose({}, { bounds: bounds(29.5) });
    assert.equal(low.overlap, .05);
    assert.equal(low.acknowledgementRequired, true);
    assert.deepEqual(low.blockers, []);
    const boundary = diagnose({}, { bounds: bounds(29) });
    assert.equal(boundary.overlap, .1);
    assert.equal(boundary.acknowledgementRequired, false);
    const zero = diagnose({}, { bounds: bounds(30) });
    assert.equal(zero.overlap, 0);
    assert.equal(zero.acknowledgementRequired, false);
    assert.match(zero.blockers[0], /計算できません/);
    assert.equal(diagnose({}, { bounds: { min: [20, 40, 50], max: [25, 45, 51] } }).overlap, 1);
});

test('Elevation gap uses nearest endpoints and warns at exactly 5 m', () => {
    const boundary = diagnose({}, { bounds: bounds(20, 40, 56) });
    assert.deepEqual(boundary.elevationRanges, [[50, 51], [56, 57]]);
    assert.equal(boundary.elevationGap, 5);
    assert.equal(boundary.acknowledgementRequired, true);
    assert.deepEqual(boundary.blockers, []);
    assert.equal(diagnose({}, { bounds: bounds(20, 40, 46.001) }).acknowledgementRequired, false);
});

test('Axis diagnosis has priority over the zero-overlap blocker', () => {
    const result = diagnose({}, { bounds: bounds(40, 20) });
    assert.equal(result.overlap, 0);
    assert.equal(result.swappedOverlap, 1);
    assert.equal(result.axisSuspected, true);
    assert.equal(result.acknowledgementRequired, false);
    assert.deepEqual(result.blockers.map(reason => reason.slice(0, 3)), ['軸順の']);
    const low = diagnose({ bounds: bounds(20, 30) }, { bounds: bounds(29.5, 20.5) });
    assert(low.overlap > 0 && low.overlap < .1);
    assert.equal(low.axisSuspected, true);
    assert.equal(low.acknowledgementRequired, false);
    assert.equal(diagnose({ bounds: bounds(20, 20) }, { bounds: bounds(20, 20) }).axisSuspected, false);
});

test('A zero-area header extent prevents checking horizontal overlap', () => {
    const result = diagnose({}, { bounds: { min: [20, 40, 50], max: [20, 50, 51] } });
    assert.equal(result.overlap, null);
    assert.equal(result.acknowledgementRequired, false);
    assert.match(result.blockers[0], /重なりを確認できません/);
    assert.equal(comparisonLocked(result, confirmed), true);
});

test('Missing header bounds lock even when display bounds exist', () => {
    const result = diagnose({}, { bounds: null, displayBounds: bounds() });
    assert.equal(result.overlap, null);
    assert.deepEqual(result.blockers, ['比較可能なヘッダー外接矩形がありません。']);
});

test('All four checks are required even without warnings', () => {
    for (const key of Object.keys(confirmed)) {
        assert.equal(comparisonLocked(diagnose(), { ...confirmed, [key]: false }), true);
    }
    assert.equal(comparisonLocked(diagnose(), confirmed), false);
    assert.equal(comparisonLocked(null, confirmed), true);
});

test('Pair identity uses all source fields and B generation resets saved confirmation', () => {
    const file = { datasetKey: 'file:a.copc.laz:10', size: 10, lastModified: 123, etag: null };
    const first = comparisonPair(file, file, 1);
    assert.deepEqual(JSON.parse(first.pairKey), [
        [file.datasetKey, 10, 123, null], [file.datasetKey, 10, 123, null], 1,
    ]);
    assert.equal(first.sameFile, true);
    for (const [key, value] of Object.entries({
        datasetKey: 'folder:a.copc.laz:10', size: 11, lastModified: 124, etag: '"v2"',
    })) {
        const changed = comparisonPair(file, { ...file, [key]: value }, 1);
        assert.notEqual(changed.pairKey, first.pairKey);
        assert.equal(changed.sameFile, false);
    }
    const saved = new Map([[first.pairKey, confirmed]]);
    const reloaded = comparisonPair(file, file, 2);
    assert.equal(reloaded.sameFile, true);
    assert.equal(comparisonLocked(diagnose(), saved.get(reloaded.pairKey)), true);
});
