import { frameFromWkt, projectionFromWkt } from './landxml.js';

const rad = Math.PI / 180;
const grs80 = { semiMajorAxis: 6378137, inverseFlattening: 298.257222101 };
const bessel = { semiMajorAxis: 6377397.155, inverseFlattening: 299.1528128 };
const wgs84 = { semiMajorAxis: 6378137, inverseFlattening: 298.257223563 };
const japanOrigins = [
    [33, 129.5], [33, 131], [36, 132 + 10 / 60], [33, 133.5], [36, 134 + 20 / 60],
    [36, 136], [36, 137 + 10 / 60], [36, 138.5], [36, 139 + 50 / 60], [40, 140 + 50 / 60],
    [44, 140.25], [44, 142.25], [44, 144.25], [26, 142], [26, 127.5], [26, 124],
    [26, 131], [20, 136], [26, 154],
];

function projectionForEpsg(value) {
    const code = Number(value);
    if (!Number.isInteger(code)) return null;
    for (const [first, ellipsoid] of [[6669, grs80], [2443, grs80], [30161, bessel]]) {
        const origin = japanOrigins[code - first];
        if (origin) {
            const [latitudeOfOriginDeg, centralMeridianDeg] = origin;
            return { latitudeOfOriginDeg, centralMeridianDeg, scaleFactor: 0.9999,
                falseEasting: 0, falseNorthing: 0, ...ellipsoid };
        }
    }
    const zone = code % 100;
    const band = Math.floor(code / 100);
    if ((band === 326 || band === 327) && zone >= 1 && zone <= 60) {
        return { latitudeOfOriginDeg: 0, centralMeridianDeg: 6 * zone - 183, scaleFactor: 0.9996,
            falseEasting: 500000, falseNorthing: band === 327 ? 10000000 : 0, ...wgs84 };
    }
    return null;
}

function eccentricitySquared(proj) {
    const f = 1 / proj.inverseFlattening;
    return f * (2 - f);
}

function meridianCoefficients(e2) {
    const e4 = e2 ** 2, e6 = e2 ** 3;
    return [
        1 - e2 / 4 - 3 * e4 / 64 - 5 * e6 / 256,
        3 * e2 / 8 + 3 * e4 / 32 + 45 * e6 / 1024,
        15 * e4 / 256 + 45 * e6 / 1024,
        35 * e6 / 3072,
    ];
}

function meridianArc(phi, a, [m0, m2, m4, m6]) {
    return a * (m0 * phi - m2 * Math.sin(2 * phi) + m4 * Math.sin(4 * phi) - m6 * Math.sin(6 * phi));
}

function longitudeDelta(lonDeg, centralMeridianDeg) {
    const delta = lonDeg - centralMeridianDeg;
    return (delta > 180 ? delta - 360 : delta < -180 ? delta + 360 : delta) * rad;
}

export function tmForward({ latDeg, lonDeg }, proj) {
    const { semiMajorAxis: a, scaleFactor: k, falseEasting, falseNorthing } = proj;
    const e2 = eccentricitySquared(proj), ep2 = e2 / (1 - e2);
    const phi = latDeg * rad, sin = Math.sin(phi), cos = Math.cos(phi);
    const t = Math.tan(phi) ** 2, c = ep2 * cos ** 2;
    const nu = a / Math.sqrt(1 - e2 * sin ** 2);
    const x = cos * longitudeDelta(lonDeg, proj.centralMeridianDeg);
    const coefficients = meridianCoefficients(e2);
    const arc = meridianArc(phi, a, coefficients) - meridianArc(proj.latitudeOfOriginDeg * rad, a, coefficients);
    return [
        falseEasting + k * nu * (x + (1 - t + c) * x ** 3 / 6
            + (5 - 18 * t + t ** 2 + 72 * c - 58 * ep2) * x ** 5 / 120),
        falseNorthing + k * (arc + nu * Math.tan(phi) * (x ** 2 / 2
            + (5 - t + 9 * c + 4 * c ** 2) * x ** 4 / 24
            + (61 - 58 * t + t ** 2 + 600 * c - 330 * ep2) * x ** 6 / 720)),
    ];
}

export function tmInverse([east, north], proj) {
    const { semiMajorAxis: a, scaleFactor: k, falseEasting, falseNorthing } = proj;
    const e2 = eccentricitySquared(proj), ep2 = e2 / (1 - e2);
    const coefficients = meridianCoefficients(e2);
    const arc = meridianArc(proj.latitudeOfOriginDeg * rad, a, coefficients) + (north - falseNorthing) / k;
    const mu = arc / (a * coefficients[0]);
    const e1 = (1 - Math.sqrt(1 - e2)) / (1 + Math.sqrt(1 - e2));
    const phi = mu + (3 * e1 / 2 - 27 * e1 ** 3 / 32) * Math.sin(2 * mu)
        + (21 * e1 ** 2 / 16 - 55 * e1 ** 4 / 32) * Math.sin(4 * mu)
        + 151 * e1 ** 3 / 96 * Math.sin(6 * mu) + 1097 * e1 ** 4 / 512 * Math.sin(8 * mu);
    const sin = Math.sin(phi), cos = Math.cos(phi), tan = Math.tan(phi);
    const t = tan ** 2, c = ep2 * cos ** 2;
    const w = 1 - e2 * sin ** 2;
    const nu = a / Math.sqrt(w), rho = a * (1 - e2) / w ** 1.5;
    const d = (east - falseEasting) / (nu * k);
    let latDeg = (phi - nu * tan / rho * (d ** 2 / 2
        - (5 + 3 * t + 10 * c - 4 * c ** 2 - 9 * ep2) * d ** 4 / 24
        + (61 + 90 * t + 298 * c + 45 * t ** 2 - 252 * ep2 - 3 * c ** 2) * d ** 6 / 720)) / rad;
    let lonDeg = proj.centralMeridianDeg + (d - (1 + 2 * t + c) * d ** 3 / 6
        + (5 - 2 * c + 28 * t - 3 * c ** 2 + 8 * ep2 + 24 * t ** 2) * d ** 5 / 120) / (cos * rad);
    // Refine the inverse against the same truncated forward series.
    for (let i = 0; i < 3; i++) {
        const [e, n] = tmForward({ latDeg, lonDeg }, proj);
        const de = east - e, dn = north - n;
        if (Math.hypot(de, dn) < 1e-8) break;
        const step = 1e-5;
        const [eLat, nLat] = tmForward({ latDeg: latDeg + step, lonDeg }, proj);
        const [eLon, nLon] = tmForward({ latDeg, lonDeg: lonDeg + step }, proj);
        const determinant = (eLat - e) * (nLon - n) - (eLon - e) * (nLat - n);
        if (!Number.isFinite(determinant) || determinant === 0) break;
        latDeg += step * (de * (nLon - n) - dn * (eLon - e)) / determinant;
        lonDeg += step * (dn * (eLat - e) - de * (nLat - n)) / determinant;
    }
    if (lonDeg > 180) lonDeg -= 360;
    if (lonDeg < -180) lonDeg += 360;
    return { latDeg, lonDeg };
}

export function meridianConvergenceDeg({ latDeg, lonDeg }, proj) {
    const delta = longitudeDelta(lonDeg, proj.centralMeridianDeg);
    const phi = latDeg * rad, sin = Math.sin(phi), cos2 = Math.cos(phi) ** 2;
    const e2 = eccentricitySquared(proj);
    const eta2 = e2 / (1 - e2) * cos2;
    return (Math.atan(Math.tan(delta) * sin)
        + delta ** 3 / 3 * sin * cos2 * (3 * eta2 + 2 * eta2 ** 2)) / rad;
}

function unavailable(reason, gridNorthAvailable = false) {
    return { available: false, gridNorthAvailable, reason, basis: null, crsLabel: null, latDeg: null, lonDeg: null,
        convergenceDeg: null, trueNorthGridBearingDeg: null };
}

function available(basis, crsLabel, { latDeg, lonDeg }, convergenceDeg) {
    return { available: true, gridNorthAvailable: true, reason: '', basis, crsLabel, latDeg, lonDeg, convergenceDeg,
        trueNorthGridBearingDeg: convergenceDeg ? -convergenceDeg : 0 };
}

export function computeNorth({ wkt, epsgCode, frame, geoOrigin, center }) {
    if (frame === 'local-enu') {
        if (!Number.isFinite(geoOrigin?.lat) || !Number.isFinite(geoOrigin?.lon)) {
            return unavailable('ローカル座標の原点（緯度・経度）が記録されていないため、方位を確定できません。');
        }
        return available('local-enu', 'ローカル座標（ENU）', { latDeg: geoOrigin.lat, lonDeg: geoOrigin.lon }, 0);
    }

    const parsed = projectionFromWkt(wkt);
    if (parsed?.geographic) return unavailable('座標系が経緯度のため、平面の方位を表示できません。');
    let proj, label;
    if (parsed?.projected) {
        const { authorityCode, projectionName, parameters, ellipsoid, lengthFactors, name } = parsed;
        const code = authorityCode ?? epsgCode;
        const axes = frameFromWkt(wkt).axes.map(axis => axis.trim().split(/\s+/).at(-1).toLowerCase());
        // A known EPSG definition supplies the orientation when WKT1 omits AXIS.
        const axesConfirmed = axes.length === 0
            ? Boolean(projectionForEpsg(code))
            : axes.length === 2 && axes.includes('east') && axes.includes('north');
        if (!axesConfirmed) return unavailable('座標軸が東向き・北向きと確認できないため、方位を表示できません。');
        const gridNorthAvailable = lengthFactors.length > 0 && lengthFactors.every(factor => factor === 1)
            && Number.isFinite(center?.[0]) && Number.isFinite(center?.[1]);
        if (projectionName && projectionName.toLowerCase().replace(/[\s_]+/g, '') !== 'transversemercator') {
            return unavailable('この座標系の投影法には対応していないため、方位を表示できません。',
                gridNorthAvailable);
        }
        if (lengthFactors.some(factor => factor !== 1)) {
            return unavailable('座標の単位がメートルでないため、方位を表示できません。');
        }
        if (projectionName && parameters && ellipsoid && lengthFactors.length) {
            proj = { ...parameters, ...ellipsoid };
            label = authorityCode ? `EPSG:${authorityCode}` : name;
        } else {
            proj = projectionForEpsg(code);
            label = `EPSG:${code}`;
        }
        if (!proj) return unavailable('座標系の投影パラメータが不足しているため、方位を表示できません。', gridNorthAvailable);
    } else {
        proj = wkt?.trim() ? null : projectionForEpsg(epsgCode);
        if (!proj) return unavailable('座標系が不明なため、方位を表示できません。');
        label = `EPSG:${epsgCode}`;
    }
    if (!Number.isFinite(center?.[0]) || !Number.isFinite(center?.[1])) {
        return unavailable('点群の範囲が不明なため、方位を表示できません。');
    }
    const location = tmInverse(center, proj);
    const gamma = meridianConvergenceDeg(location, proj);
    if (!Number.isFinite(gamma) || Math.abs(location.latDeg) >= 90) {
        return unavailable('点群の範囲が不明なため、方位を表示できません。');
    }
    return available('projected', label, location, gamma);
}

export function screenRotationDeg(cameraPosition, target) {
    const east = (target.x ?? target[0]) - (cameraPosition.x ?? cameraPosition[0]);
    const north = (cameraPosition.z ?? cameraPosition[2]) - (target.z ?? target[2]);
    const horizontal = Math.hypot(east, north);
    if (!Number.isFinite(horizontal) || horizontal < 1e-9) return null;
    return -Math.atan2(east, north) / rad || 0;
}
