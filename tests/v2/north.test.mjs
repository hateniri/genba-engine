import assert from 'node:assert/strict';
import test from 'node:test';
import { projectionFromWkt } from '../../app/v2/landxml.js';
import { computeNorth, meridianConvergenceDeg, screenRotationDeg, tmForward, tmInverse } from '../../app/v2/north.js';
import { createNorthIndicator } from '../../app/v2/north-indicator.js';

const wkt = 'PROJCS["Zone IX",GEOGCS["JGD2011",DATUM["JGD2011",SPHEROID["GRS 1980",6378137,298.257222101]],PRIMEM["Greenwich",0],UNIT["degree",0.0174532925199433]],PROJECTION["Transverse_Mercator"],PARAMETER["latitude_of_origin",36],PARAMETER["central_meridian",139.833333333333],PARAMETER["scale_factor",0.9999],UNIT["metre",1],AXIS["Easting",EAST],AXIS["Northing",NORTH],AUTHORITY["EPSG","6677"]]';
const parsed = projectionFromWkt(wkt);
const ix = { ...parsed.parameters, ...parsed.ellipsoid };
const utm54 = { latitudeOfOriginDeg: 0, centralMeridianDeg: 141, scaleFactor: .9996, falseEasting: 500000,
    falseNorthing: 0, semiMajorAxis: 6378137, inverseFlattening: 298.257223563 };
const center = [25006, -39996];
const close = (actual, expected, tolerance) => assert.ok(Math.abs(actual - expected) < tolerance,
    `${actual} differs from ${expected} by ${Math.abs(actual - expected)}`);

test('Snyder TM round trips Japan IX, UTM north and UTM south', () => {
    for (const [proj, latDeg, lonDeg] of [[ix, 35.6392, ix.centralMeridianDeg + 3.5],
        [utm54, 45, 138.1], [{ ...utm54, falseNorthing: 10000000 }, -33.5, 144.4]]) {
        const [e, n] = tmForward({ latDeg, lonDeg }, proj);
        const location = tmInverse([e, n], proj);
        close(location.latDeg, latDeg, 1e-9);
        close(location.lonDeg, lonDeg, 1e-9);
        const [east, north] = tmForward(location, proj);
        assert.ok(Math.hypot(east - e, north - n) < 1e-6);
    }
});

test('convergence is the negative grid bearing of increasing geodetic latitude', () => {
    for (const [proj, latDeg, delta] of [[ix, 35.64, .28], [ix, 36.25, -.28], [utm54, 43, 2.7]]) {
        const lonDeg = proj.centralMeridianDeg + delta;
        const [e, n] = tmForward({ latDeg, lonDeg }, proj);
        const [e2, n2] = tmForward({ latDeg: latDeg + .001, lonDeg }, proj);
        close(Math.atan2(e2 - e, n2 - n) * 180 / Math.PI, -meridianConvergenceDeg({ latDeg, lonDeg }, proj), .001);
    }
    close(meridianConvergenceDeg({ latDeg: 36, lonDeg: ix.centralMeridianDeg }, ix), 0, 1e-12);
    close(meridianConvergenceDeg({ latDeg: 36, lonDeg: ix.centralMeridianDeg + 1 }, ix), .58782482, 1e-5);
});

test('computeNorth uses local origin, metre TM WKT and supported EPSG definitions', () => {
    const local = computeNorth({ frame: 'local-enu', geoOrigin: { lat: 35, lon: 139 } });
    assert.equal(local.basis, 'local-enu');
    assert.equal(local.latDeg, 35);
    assert.equal(local.lonDeg, 139);
    assert.equal(local.convergenceDeg, 0);
    assert.equal(local.trueNorthGridBearingDeg, 0);
    assert.match(computeNorth({ frame: 'local-enu', geoOrigin: { lat: 35 } }).reason, /原点/);
    for (const input of [{ wkt }, { epsgCode: 6677 }, { wkt: wkt.replace(/,PARAMETER\["scale_factor",0\.9999\]/, '') }]) {
        const north = computeNorth({ ...input, center });
        assert.equal(north.available, true);
        assert.equal(north.crsLabel, 'EPSG:6677');
        close(north.convergenceDeg, .16088727, 1e-5);
        assert.equal(north.trueNorthGridBearingDeg, -north.convergenceDeg);
    }
    for (const code of [2443, 2461, 30161, 30179, 6669, 6687]) {
        assert.equal(computeNorth({ epsgCode: code, center: [0, 0] }).convergenceDeg, 0);
    }
    assert.ok(computeNorth({ epsgCode: 32754, center: [550000, 6200000] }).convergenceDeg < 0);
});

test('computeNorth gives distinct reasons for unsupported or incomplete CRS and bounds', () => {
    const cases = [
        [{}, /座標系が不明/],
        [{ wkt: 'GEOGCS["経緯度"]', epsgCode: 6677 }, /経緯度/],
        [{ wkt: wkt.replace('Transverse_Mercator', 'Mercator') }, /投影法/],
        [{ wkt: wkt.replace('"metre",1', '"foot",0.3048') }, /単位がメートルでない/],
        [{ wkt: wkt.replace('"Greenwich",0', '"Paris",2.337').replace(',AUTHORITY["EPSG","6677"]', '') }, /投影パラメータ/],
        [{ epsgCode: 6677, center: [NaN, 0] }, /点群の範囲/],
    ];
    for (const [input, reason] of cases) {
        const result = computeNorth({ center, ...input });
        assert.equal(result.available, false);
        assert.match(result.reason, reason);
        assert.equal(result.convergenceDeg, null);
    }
});

test('projectionFromWkt extracts the accS7 COPC projection and defaults omitted offsets to zero', () => {
    assert.equal(parsed.projected, true);
    assert.equal(parsed.projectionName, 'Transverse_Mercator');
    assert.equal(parsed.authorityCode, '6677');
    close(parsed.parameters.latitudeOfOriginDeg, 36, 1e-12);
    close(parsed.parameters.centralMeridianDeg, 139.833333333333, 1e-12);
    assert.equal(parsed.parameters.scaleFactor, .9999);
    assert.equal(parsed.parameters.falseEasting, 0);
    assert.equal(parsed.parameters.falseNorthing, 0);
    assert.deepEqual(parsed.ellipsoid, { semiMajorAxis: 6378137, inverseFlattening: 298.257222101 });
    assert.deepEqual(parsed.lengthFactors, [1]);
});

test('WKT2 reads natural origin names and nested parameter units without transposing axes', () => {
    const wkt2 = 'PROJCRS["IX",BASEGEOGCRS["JGD2011",DATUM["JGD2011",ELLIPSOID["GRS 1980",6378137,298.257222101,LENGTHUNIT["metre",1]]],PRIMEM["Greenwich",0]],CONVERSION["IX",METHOD["Transverse Mercator"],PARAMETER["Latitude of natural origin",36,ANGLEUNIT["degree",0.0174532925199433]],PARAMETER["Longitude of natural origin",139.833333333333,ANGLEUNIT["degree",0.0174532925199433]],PARAMETER["Scale factor at natural origin",0.9999,SCALEUNIT["unity",1]]],CS[Cartesian,2],AXIS["northing",north],AXIS["easting",east],LENGTHUNIT["metre",1]]';
    const north = computeNorth({ wkt: wkt2, center });
    assert.equal(north.crsLabel, 'IX');
    close(north.convergenceDeg, .16088727, 1e-5);
    const withOffsets = wkt2.replace('SCALEUNIT["unity",1]]]',
        'SCALEUNIT["unity",1]],PARAMETER["False easting",100,LENGTHUNIT["foot",0.3048]],PARAMETER["False northing",200]]');
    const { parameters } = projectionFromWkt(withOffsets);
    close(parameters.falseEasting, 30.48, 1e-12);
    assert.equal(parameters.falseNorthing, 200);
    assert.equal(parameters.scaleFactor, .9999);
});

test('north indicator updates the dial but preserves it near vertical and below the rotation threshold', () => {
    const elements = {
        northIndicator: { hidden: true }, northDisk: { toggleAttribute() {} },
        northDial: { style: {} }, northTrue: { style: {} }, northCaption: {},
    };
    let setVisible;
    const registry = { register(id, descriptor) { setVisible = descriptor.setVisible; },
        setVisible(id, visible) { setVisible(visible); } };
    const indicator = createNorthIndicator({ $: id => elements[id], registry, requestRender() {} });
    indicator.setNorth(computeNorth({ frame: 'local-enu', geoOrigin: { lat: 35, lon: 139 } }));
    const target = [0, 0, 0];
    indicator.updateCamera([-1, 1, 0], target);
    assert.equal(indicator.state().rotationDeg, -90);
    assert.equal(elements.northDial.style.transform, 'rotate(-90deg)');
    for (const camera of [[1e-10, 1, 0], [-1, 1, .0001]]) {
        indicator.updateCamera(camera, target);
        assert.equal(indicator.state().rotationDeg, -90);
        assert.equal(elements.northDial.style.transform, 'rotate(-90deg)');
    }
    indicator.updateCamera([0, 1, 1], target);
    assert.equal(elements.northDial.style.transform, 'rotate(0deg)');
});

test('north indicator shows the unavailable reason as a complete caption', () => {
    const elements = {
        northIndicator: {}, northDisk: { toggleAttribute() {} },
        northDial: { style: {} }, northTrue: { style: {} }, northCaption: {},
    };
    const registry = { register() {}, setVisible() {} };
    const indicator = createNorthIndicator({ $: id => elements[id], registry, requestRender() {} });
    indicator.setNorth(computeNorth({}));
    assert.equal(elements.northCaption.textContent, '座標系が不明なため、方位を表示できません。');
});

test('dial rotation is inverse camera heading and preserves vertical views', () => {
    const target = { x: 0, y: 0, z: 0 };
    for (const [camera, angle] of [[[0, 1, 1], 0], [[-1, 1, 0], -90],
        [[0, 1, -1], -180], [[1, 1, 0], 90], [[0, 1, 0], null]]) {
        assert.equal(screenRotationDeg(camera, target), angle);
    }
});


test('north stops for south and west axes, including unsupported projected methods', () => {
    const reversed = wkt.replace(',EAST]', ',WEST]').replace(',NORTH]', ',SOUTH]');
    for (const source of [reversed, reversed.replace('Transverse_Mercator', 'Krovak')]) {
        const north = computeNorth({ wkt: source, center });
        assert.equal(north.available, false);
        assert.equal(north.gridNorthAvailable, false);
        assert.match(north.reason, /座標軸/);
    }
    const unspecified = wkt.replace(/,AXIS\[[^\]]+\]/g, '').replace(',AUTHORITY["EPSG","6677"]', '');
    assert.match(computeNorth({ wkt: unspecified, center }).reason, /座標軸/);
});
