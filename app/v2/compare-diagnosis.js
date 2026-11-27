import { frameFromWkt, LANDXML_SETTINGS, normalizeEpsg, normalizeLinearUnit, overlapRatio } from './landxml.js';

export const checks = Object.freeze(['Zone', 'Height', 'Unit', 'Site']);
const wktCodes = ['horizontalCode', 'horizontalDatum', 'verticalCode', 'verticalDatum', 'compoundCode'];
const known = value => value != null && String(value).trim() !== '';
const different = (a, b) => known(a) && known(b) && String(a) !== String(b);

export function diagnoseComparison(a, b) {
    const blockers = [];
    const warnings = [];
    const clouds = [a, b];
    const missingWkt = ['時期A', '時期B'].filter((_, index) => !clouds[index].wkt?.trim());
    const crsUnknown = missingWkt.length > 0;
    const metadataCodes = clouds.map(cloud => normalizeEpsg(cloud.epsgCode));
    const [first, second] = clouds.map((cloud, index) => {
        const frame = frameFromWkt(cloud.wkt);
        // A metadata code for the enclosing compound CRS describes this same frame.
        if (frame.compoundCode && metadataCodes[index] === frame.compoundCode) {
            metadataCodes[index] = frame.horizontalCode;
        }
        if (different(frame.horizontalCode, metadataCodes[index])) {
            blockers.push(`時期${index === 0 ? 'A' : 'B'} の WKT と付随ファイルの EPSG が一致しません。`);
        }
        frame.horizontalCode ??= metadataCodes[index];
        return frame;
    });
    if (different(...metadataCodes)) blockers.push('時期A・Bの付随ファイルの EPSG が一致しません。');
    const codeMismatch = wktCodes.some(key => different(first[key], second[key]));
    if (codeMismatch) blockers.push('座標系または水平・標高基準のコード（EPSG）が一致しません。');
    if (first.geographic || second.geographic) blockers.push('地理座標系の点群は比較できません。');
    if ([...first.lengthFactors, ...second.lengthFactors].some(factor => factor !== 1)) {
        blockers.push('WKT の長さ単位がメートルと一致しません。');
    }
    const wktDifference = !crsUnknown && a.wkt !== b.wkt && !codeMismatch
        && (known(first.verticalName) !== known(second.verticalName)
            || [first, second].some(frame => !frame.horizontalCode || (frame.verticalName && !frame.verticalCode)));
    if (wktDifference) warnings.push('WKT の記述が異なり、コードで照合できない座標系があります。');

    if ([a, b].some(cloud => cloud.frame === 'local-enu')) {
        blockers.push('付随ファイルに local-enu が指定されています。');
    }
    if (clouds.map(cloud => normalizeLinearUnit(cloud.linearUnit)).some(unit => unit && unit !== 'meter')) {
        blockers.push('付随ファイルの長さ単位がメートルと一致しません。');
    }

    let overlap = null, swappedOverlap = null, elevationGap = null;
    let axisSuspected = false;
    let elevationRanges = null;
    if (!a.bounds || !b.bounds) {
        blockers.push('比較可能なヘッダー外接矩形がありません。');
    } else {
        overlap = overlapRatio(a.bounds, b.bounds);
        const swap = ([e, n, z]) => [n, e, z];
        swappedOverlap = overlapRatio(a.bounds, { min: swap(b.bounds.min), max: swap(b.bounds.max) });
        const threshold = LANDXML_SETTINGS.overlap;
        axisSuspected = overlap !== null && overlap < threshold
            && swappedOverlap !== null && swappedOverlap >= threshold;
        if (axisSuspected) {
            blockers.unshift('軸順の疑いがあります。時期Bの東距・北距の書き出し設定を確認してください。');
        } else if (overlap === null) {
            blockers.push('水平の重なりを確認できません。外接矩形の面積を確認してください。');
        } else if (overlap === 0) {
            blockers.push('水平の重なりがないため計算できません。');
        }
        if (!axisSuspected && overlap > 0 && overlap < threshold) warnings.push('水平の重なりが 10% 未満です。');

        elevationRanges = [a.bounds, b.bounds].map(({ min, max }) => [min[2], max[2]]);
        const [[aMin, aMax], [bMin, bMax]] = elevationRanges;
        elevationGap = Math.max(0, aMin - bMax, bMin - aMax);
        if (elevationGap >= LANDXML_SETTINGS.elevationGap) {
            warnings.push('標高区間の空きが 5 m 以上です。標高基準と現場の変化を確認してください。');
        }
    }
    return {
        blockers, warnings, acknowledgementRequired: warnings.length > 0, crsUnknown, missingWkt,
        wktDifference, overlap, swappedOverlap, axisSuspected, elevationRanges, elevationGap,
    };
}

export function comparisonLocked(diagnostic, confirmation) {
    return !diagnostic || diagnostic.blockers.length > 0
        || !checks.every(key => confirmation?.[key] === true)
        || (diagnostic.acknowledgementRequired && confirmation?.acknowledged !== true);
}

export function comparisonCrs(cloud) {
    const code = normalizeEpsg(cloud.epsgCode) ?? frameFromWkt(cloud.wkt).horizontalCode;
    return code ? `EPSG:${code}` : cloud.wkt?.trim() || '不明';
}

export function comparisonCheck(diagnostic, confirmation) {
    const { blockers, warnings, overlap, swappedOverlap, elevationGap, axisSuspected, crsUnknown, missingWkt } = diagnostic;
    return {
        check: { blockers, warnings, overlap, swappedOverlap, elevationGap, axisSuspected, crsUnknown, missingWkt,
            ...Object.fromEntries([...checks, 'acknowledged'].map(key => [key.toLowerCase(), confirmation?.[key] === true])) },
        checkSummary: warnings.length ? '警告あり・了承済み' : crsUnknown ? 'CRS不明・確認済み' : '一致',
    };
}

export function comparisonBounds(a, b) {
    return {
        minE: Math.max(a.min[0], b.min[0]), minN: Math.max(a.min[1], b.min[1]),
        maxE: Math.min(a.max[0], b.max[0]), maxN: Math.min(a.max[1], b.max[1]),
    };
}
