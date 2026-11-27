const NS = 'http://www.landxml.org/schema/LandXML-1.2';
const XSI = 'http://www.w3.org/2001/XMLSchema-instance';
const XML = 'http://www.w3.org/XML/1998/namespace';
const XMLNS = 'http://www.w3.org/2000/xmlns/';
export const LANDXML_SETTINGS = Object.freeze({
    bytes: 16 * 1024 * 1024, points: 100_000, faces: 200_000,
    overlap: 0.1, elevationGap: 5,
});

const reexport = '標準 LandXML 1.2 の TIN を再出力してください。';
export const NOT_LANDXML_12 = 'not-landxml-1.2';
const utf8 = 'UTF-8 の LandXML として再出力してください。';
const auxiliary = new Set([
    'Breaklines', 'Breakline', 'SourceData', 'Boundaries', 'Boundary',
    'CgPoints', 'Alignments', 'Alignment', 'CrossSects', 'CrossSect',
]);
// Accepted element paths and attributes. Extensions in other paths remain visible in the audit.
const schema = new Map(Object.entries({
    LandXML: 'version date time language readOnly desc LandXMLId crc',
    'LandXML/Units': '',
    'LandXML/Units/Metric': 'linearUnit areaUnit volumeUnit temperatureUnit pressureUnit angularUnit directionUnit diameterUnit widthUnit heightUnit elevationUnit latLongAngularUnit velocityUnit flowUnit timeUnit',
    'LandXML/Units/Imperial': 'linearUnit areaUnit volumeUnit temperatureUnit pressureUnit angularUnit directionUnit diameterUnit widthUnit heightUnit elevationUnit latLongAngularUnit velocityUnit flowUnit timeUnit',
    // rotationAngle stays uncertain because the parser does not apply coordinate system rotation.
    'LandXML/CoordinateSystem': 'name desc epsgCode horizontalDatum verticalDatum horizontalCoordinateSystemName verticalCoordinateSystemName fileLocation ellipsoidName geocentricCoordinateSystemName datum ogcWktCode ogcWkt compoundCoordinateSystemName fittedCoordinateSystemName geographicCoordinateSystemName localCoordinateSystemName projectedCoordinateSystemName',
    'LandXML/Application': 'desc manufacturer version manufacturerURL name timeStamp',
    'LandXML/Project': 'desc name state',
    'LandXML/Surfaces': 'name desc state',
    'LandXML/Surfaces/Surface': 'name desc OID state',
    'LandXML/Surfaces/Surface/Definition': 'surfType area2DSurf area3DSurf elevMin elevMax',
    'LandXML/Surfaces/Surface/Definition/Pnts': '',
    // pntRef supplies coordinates by reference. latitude, longitude and ellipsoidHeight
    // are alternative coordinates. Keep these uncertain because only inline N/E/U is read.
    'LandXML/Surfaces/Surface/Definition/Pnts/P': 'id desc code name state zone timeStamp determinedTimeStamp featureRef pointGeometry role DTMAttribute eastingStdError northingStdError elevationStdError',
    'LandXML/Surfaces/Surface/Definition/Faces': 'desc name state',
    'LandXML/Surfaces/Surface/Definition/Faces/F': 'i n b',
}).map(([path, attributes]) => [path, new Set(attributes.split(' '))]));
const globalCoordinatePaths = new Set(['LandXML', 'LandXML/Surfaces', 'LandXML/Units',
    'LandXML/Units/Metric', 'LandXML/Units/Imperial', 'LandXML/CoordinateSystem']);
const label = node => node.namespaceURI === NS
    ? node.localName : `{${node.namespaceURI ?? ''}}${node.localName}`;
const children = (node, name) => Array.from(node.children)
    .filter(child => child.namespaceURI === NS && child.localName === name);
const bump = (record, name) => { record[name] = (record[name] ?? 0) + 1; };
const tokens = text => text.trim().split(/\s+/);
const decimal = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
const idKey = value => {
    const token = value?.trim();
    if (!token || !/^\+?\d+$/.test(token)) throw new Error('点 ID は非負整数で指定してください。');
    return token.replace(/^\+/, '').replace(/^0+(?=\d)/, '');
};
const limitError = name => new Error(`${name} の上限を超えています。設計を分割して出力してください。`);

function only(node, name, optional = false) {
    const matches = children(node, name);
    if (matches.length !== 1 && !(optional && !matches.length)) {
        throw new Error(`${node.localName}/${name} の構造が不正です。`);
    }
    return matches[0];
}

function readSurface(surface, result) {
    const definition = only(surface, 'Definition');
    if (definition.getAttribute('surfType') !== 'TIN') throw new Error('Definition@surfType が TIN ではありません。');
    const points = children(only(definition, 'Pnts'), 'P');
    const faces = children(only(definition, 'Faces'), 'F');
    Object.assign(result, { pointCount: points.length, faceCount: faces.length,
        excludedCount: faces.filter(face => face.getAttribute('i') === '1').length });
    if (result.structureError) throw new Error(result.structureError);
    if (!points.length || !faces.length) throw new Error('Pnts/P と Faces/F が必要です。');
    const coordinates = new Float64Array(points.length * 3);
    const indices = new Map();
    points.forEach((point, index) => {
        const id = idKey(point.getAttribute('id'));
        if (indices.has(id)) throw new Error(`点 ID ${id} が重複しています。`);
        const parts = tokens(point.textContent);
        const [n, e, u] = parts.map(Number);
        if (parts.length !== 3 || parts.some(part => !decimal.test(part)) || ![n, e, u].every(Number.isFinite)) {
            throw new Error(`点 ID ${id} の座標は有限数3個で指定してください。`);
        }
        indices.set(id, index);
        coordinates.set([e, n, u], index * 3);
    });

    const min = [Infinity, Infinity, Infinity];
    const max = [-Infinity, -Infinity, -Infinity];
    const triangles = new Uint32Array((faces.length - result.excludedCount) * 3);
    const hiddenTriangles = new Uint32Array(result.excludedCount * 3);
    let hiddenOffset = 0;
    const seen = new Set();
    const edges = new Map();
    let offset = 0;
    for (const face of faces) {
        const parts = tokens(face.textContent);
        if (parts.length !== 3) throw new Error('面の点 ID は3個必要です。');
        const vertices = parts.map(part => indices.get(idKey(part)));
        if (vertices.includes(undefined) || new Set(vertices).size !== 3) {
            throw new Error(`面の点参照が不正です（${parts.join(' ')}）。`);
        }
        const key = [...vertices].sort((a, b) => a - b).join(',');
        if (seen.has(key)) throw new Error(`面が重複しています（${parts.join(' ')}）。`);
        seen.add(key);
        const [a, b, c] = vertices.map(index => index * 3);
        const det = (coordinates[b] - coordinates[a]) * (coordinates[c + 1] - coordinates[a + 1])
            - (coordinates[c] - coordinates[a]) * (coordinates[b + 1] - coordinates[a + 1]);
        if (!Number.isFinite(det) || det === 0) throw new Error(`水平投影で縮退する面があります（${parts.join(' ')}）。`);
        const invisible = face.getAttribute('i');
        if (invisible !== null && !['0', '1'].includes(invisible)) throw new Error('Faces/F@i は 0 または 1 が必要です。');
        if (invisible === '1') {
            hiddenTriangles.set(vertices, hiddenOffset);
            hiddenOffset += 3;
            continue;
        }
        triangles.set(vertices, offset);
        offset += 3;
        vertices.forEach((vertex, side) => {
            for (let axis = 0; axis < 3; axis++) {
                const value = coordinates[vertex * 3 + axis];
                min[axis] = Math.min(min[axis], value);
                max[axis] = Math.max(max[axis], value);
            }
            const next = vertices[(side + 1) % 3];
            const lo = Math.min(vertex, next);
            const hi = Math.max(vertex, next);
            const edgeKey = lo * points.length + hi;
            edges.set(edgeKey, (edges.get(edgeKey) ?? 0) + 1);
        });
    }
    if (!triangles.length) throw new Error('有効面がありません。');
    const wire = new Uint32Array(edges.size * 2);
    const boundary = [];
    let edgeOffset = 0;
    for (const [key, count] of edges) {
        const a = Math.floor(key / points.length);
        const b = key % points.length;
        wire[edgeOffset++] = a;
        wire[edgeOffset++] = b;
        if (count === 1) boundary.push(a, b);
    }
    return { coordinates, triangles, hiddenTriangles, wire, boundary: Uint32Array.from(boundary), bounds: { min, max } };
}

export function parseLandXml(source, parser = new DOMParser()) {
    const declaration = source.match(/^<\?xml\s+[^?]*\?>/i);
    const encoding = declaration?.[0].match(/\bencoding\s*=\s*(['"])(.*?)\1/i)?.[2];
    if (encoding && !/^utf-8$/i.test(encoding)) throw new Error(utf8);
    // Skip comments and CDATA when looking for declarations in the XML markup.
    const xml = source.slice(declaration?.[0].length ?? 0).replace(/<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>/g, '');
    if (/<!DOCTYPE|<!ENTITY|<\?/i.test(xml)) throw new Error('DTD・外部参照・処理命令は受理できません。');
    const doc = parser.parseFromString(source, 'application/xml');
    const root = doc.documentElement;
    if (doc.doctype || !root || doc.getElementsByTagNameNS('*', 'parsererror').length) {
        throw new Error(`XML の構造または文字列が不正です。${utf8}`);
    }
    if (root.namespaceURI !== NS || root.localName !== 'LandXML' || root.getAttribute('version') !== '1.2') {
        throw Object.assign(new Error(reexport), { code: NOT_LANDXML_12 });
    }

    const containers = children(root, 'Surfaces');
    const entries = containers.flatMap(node => children(node, 'Surface'));
    const surfaces = entries.map((node, index) => ({
        order: index + 1, name: node.getAttribute('name') || '（名称なし）',
        pointCount: 0, faceCount: 0, excludedCount: 0, ignored: new Set(), uncertain: new Set(),
    }));
    const owners = new Map(entries.map((node, index) => [node, surfaces[index]]));
    const unknownElements = Object.create(null);
    const unknownAttributes = Object.create(null);
    const globalIgnored = new Set();
    const globalUncertain = new Set();
    let pointCount = 0;
    let faceCount = 0;
    const stack = [[root, '', null, false]];
    while (stack.length) {
        const [node, parentPath, inherited, independent] = stack.pop();
        const name = label(node);
        const path = parentPath ? `${parentPath}/${name}` : name;
        const surface = owners.get(node) ?? inherited;
        const ignored = surface?.ignored ?? globalIgnored;
        const uncertain = surface?.uncertain ?? globalUncertain;
        const attributes = schema.get(path);
        const standalone = independent || (node.namespaceURI === NS && ['Feature', 'Property'].includes(name));
        const supplemental = node.namespaceURI === NS && auxiliary.has(name);
        const coordinateScope = surface || globalCoordinatePaths.has(path);
        if (node.localName === 'P' && ++pointCount > LANDXML_SETTINGS.points) throw limitError('点数');
        if (node.localName === 'F' && ++faceCount > LANDXML_SETTINGS.faces) throw limitError('面数');
        if (node.namespaceURI === 'http://www.w3.org/2001/XInclude') throw new Error('外部参照は受理できません。');
        if (!attributes) {
            bump(unknownElements, name);
            if (supplemental || (!standalone && coordinateScope)) ignored.add(name);
        }
        for (const attr of node.attributes) {
            if (attr.namespaceURI === XMLNS) continue;
            // Schema location hints are inert in DOMParser's local, non-validating parse.
            if (attr.namespaceURI === XSI && ['schemaLocation', 'noNamespaceSchemaLocation'].includes(attr.localName)) continue;
            if (['href', 'src', 'schemaLocation', 'noNamespaceSchemaLocation'].includes(attr.localName)
                || (attr.namespaceURI === XML && attr.localName === 'base')) {
                throw new Error('外部参照は受理できません。');
            }
            if (!attr.namespaceURI && attributes?.has(attr.localName)) continue;
            const qualified = attr.namespaceURI ? `{${attr.namespaceURI}}${attr.localName}` : attr.localName;
            const key = `${name}@${qualified}`;
            bump(unknownAttributes, key);
            if (attributes && coordinateScope) uncertain.add(key);
        }

        const structural = attributes && (path.endsWith('/P') || path.endsWith('/F')
            ? node.children.length : path.includes('/Surfaces') &&
                Array.from(node.childNodes).some(child => [3, 4].includes(child.nodeType) && child.nodeValue.trim()));
        if (structural && surface) surface.structureError = `${name} の構造が不正です。`;
        else if (structural) uncertain.add(`${name} の構造`);
        // Drop unknown paths here so descendants cannot masquerade as standard elements.
        for (let i = node.children.length - 1; i >= 0; i--) {
            stack.push([node.children[i], attributes ? path : '?', surface, standalone]);
        }
    }

    const units = only(root, 'Units', true);
    const metric = units && only(units, 'Metric', true);
    const imperial = units && only(units, 'Imperial', true);
    if (metric && imperial) throw new Error(`Units に複数の単位系があります。${reexport}`);
    const crs = only(root, 'CoordinateSystem', true);
    const coordinateSystem = crs && {
        attributes: Object.fromEntries(Array.from(crs.attributes)
            .filter(attr => attr.namespaceURI !== XMLNS).map(attr => [attr.name, attr.value])),
        text: crs.textContent.trim(),
    };
    for (let index = 0; index < surfaces.length; index++) {
        const result = surfaces[index];
        result.ignored = [...new Set([...globalIgnored, ...result.ignored])];
        result.uncertain = [...new Set([...globalUncertain, ...result.uncertain])];
        try {
            if (containers.length !== 1) throw new Error('Surfaces が複数あります。');
            Object.assign(result, readSurface(entries[index], result));
        } catch (error) {
            result.error = `${error.message} ${reexport}`;
        }
    }
    return { surfaces, units: {
        present: Boolean(units), system: metric ? 'Metric' : imperial ? 'Imperial' : null,
        linearUnit: (metric ?? imperial)?.getAttribute('linearUnit') ?? null,
        elevationUnit: (metric ?? imperial)?.getAttribute('elevationUnit') ?? null,
    }, coordinateSystem: coordinateSystem ?? null, pointCount, faceCount, unknownElements, unknownAttributes };
}

export async function loadLandXml(file, { crypto = globalThis.crypto, parser } = {}) {
    if (file.size > LANDXML_SETTINGS.bytes) throw limitError(`ファイルサイズ（${LANDXML_SETTINGS.bytes / (1024 * 1024)} MiB）`);
    const bytes = await file.arrayBuffer();
    let source;
    try {
        const declaration = new TextDecoder('ascii').decode(bytes.slice(0, 256))
            .match(/^<\?xml\s[^?]*\bencoding\s*=\s*['"]([^'"]+)['"]/i);
        const encoding = /^(?:shift[-_]jis|sjis|x-sjis|ms932|windows-31j|cp932)$/i.test(declaration?.[1] ?? '') ? 'shift_jis' : 'utf-8';
        source = new TextDecoder(encoding, { fatal: true }).decode(bytes);
        if (encoding === 'shift_jis') {
            source = source.replace(/^(<\?xml\s[^?]*\bencoding\s*=\s*['"])[^'"]+/i, '$1UTF-8');
        }
    } catch {
        throw new Error(utf8);
    }
    const design = parseLandXml(source, parser);
    let sha256 = '';
    try {
        if (crypto?.subtle) {
            const digest = await crypto.subtle.digest('SHA-256', bytes);
            sha256 = Array.from(new Uint8Array(digest), value => value.toString(16).padStart(2, '0')).join('');
        }
    } catch {
        // Local or unsecured origins may lack access to Web Crypto.
    }
    return { ...design, name: file.name, originalFile: file, sha256, versionKnown: Boolean(sha256) };
}

function wktTree(wkt) {
    if (typeof wkt !== 'string') return null;
    const terms = wkt.match(/"(?:[^"]|"")*"|[A-Za-z_][\w]*|[+-]?(?:\d+\.?\d*|\.\d+)(?:[Ee][+-]?\d+)?|[\[\](),]/g) ?? [];
    const stack = [];
    let root;
    for (let i = 0; i < terms.length; i++) {
        const token = terms[i];
        if (terms[i + 1] === '[' || terms[i + 1] === '(') {
            const node = { type: token.toUpperCase(), values: [], children: [] };
            if (stack.length) stack.at(-1).children.push(node);
            else if (!root) root = node;
            else return null;
            stack.push(node);
            i++;
        } else if (token === ']' || token === ')') {
            if (!stack.length) return null;
            stack.pop();
        } else if (token !== ',') {
            stack.at(-1)?.values.push(token.replace(/^"|"$/g, ''));
        }
    }
    return stack.length ? null : root;
}

export function frameFromWkt(wkt) {
    const root = wktTree(wkt);
    const child = (node, ...types) => node?.children.find(item => types.includes(item.type));
    const axisUnits = (node, type = 'LENGTHUNIT') => node?.children
        .filter(item => item.type === 'AXIS').map(axis => child(axis, type)).filter(Boolean) ?? [];
    const authority = node => node?.children.find(item => ['AUTHORITY', 'ID'].includes(item.type)
        && item.values[0]?.toUpperCase() === 'EPSG')?.values[1];
    const compound = ['COMPD_CS', 'COMPOUNDCRS'].includes(root?.type);
    const horizontal = compound
        ? child(root, 'PROJCS', 'PROJCRS', 'GEOGCS', 'GEOGCRS', 'GEODCRS', 'GEOGRAPHICCRS', 'PROJECTEDCRS') : root;
    const vertical = child(root, 'VERT_CS', 'VERTCRS', 'VERTICALCRS');
    const projected = ['PROJCS', 'PROJCRS', 'PROJECTEDCRS'].includes(horizontal?.type);
    const geographic = ['GEOGCS', 'GEOGCRS', 'GEOGRAPHICCRS'].includes(horizontal?.type)
        || (horizontal?.type === 'GEODCRS' && child(horizontal, 'CS')?.values[0]?.toLowerCase() === 'ellipsoidal');
    const base = child(horizontal, 'GEOGCS', 'BASEGEOGCRS', 'BASEGEODCRS', 'BASEGEOGRAPHICCRS') ?? horizontal;
    const lengthUnits = [child(horizontal, ...(projected ? ['LENGTHUNIT', 'UNIT'] : ['LENGTHUNIT'])),
        ...axisUnits(horizontal), child(vertical, 'LENGTHUNIT', 'UNIT'), ...axisUnits(vertical)].filter(Boolean);
    return {
        compoundCode: compound ? authority(root) : undefined,
        horizontalCode: authority(horizontal), horizontalDatum: authority(child(base, 'DATUM', 'GEODETICDATUM', 'ENSEMBLE')),
        verticalCode: authority(vertical), verticalDatum: authority(child(vertical, 'VDATUM', 'VERT_DATUM')),
        geographic, lengthFactors: lengthUnits.map(unit => Number(unit.values[1])).filter(Number.isFinite),
        axes: horizontal?.children.filter(item => item.type === 'AXIS').map(axis => axis.values.join(' ')) ?? [],
        horizontalName: horizontal?.values[0], verticalName: vertical?.values[0],
    };
}

export function projectionFromWkt(wkt) {
    const root = wktTree(wkt);
    if (!root) return null;
    const child = (node, ...types) => node?.children.find(item => types.includes(item.type));
    const projectedTypes = ['PROJCS', 'PROJCRS', 'PROJECTEDCRS'];
    const geographicTypes = ['GEOGCS', 'GEOGCRS', 'GEODCRS', 'GEOGRAPHICCRS'];
    const horizontal = ['COMPD_CS', 'COMPOUNDCRS'].includes(root.type)
        ? child(root, ...projectedTypes, ...geographicTypes) : root;
    const projected = projectedTypes.includes(horizontal?.type);
    const frame = frameFromWkt(wkt);
    const base = child(horizontal, 'GEOGCS', 'BASEGEOGCRS', 'BASEGEODCRS', 'BASEGEOGRAPHICCRS');
    const datum = child(base, 'DATUM', 'GEODETICDATUM', 'ENSEMBLE');
    const ellipsoidNode = child(datum, 'SPHEROID', 'ELLIPSOID');
    const semiMajorAxis = Number(ellipsoidNode?.values[1]) * (Number(child(ellipsoidNode, 'LENGTHUNIT')?.values[1] ?? 1));
    const inverseFlattening = Number(ellipsoidNode?.values[2]);
    const ellipsoid = semiMajorAxis > 0 && Number.isFinite(semiMajorAxis)
        && inverseFlattening > 1 && Number.isFinite(inverseFlattening) ? { semiMajorAxis, inverseFlattening } : null;
    const conversion = child(horizontal, 'CONVERSION');
    const projectionName = child(conversion ?? horizontal, 'METHOD', 'PROJECTION')?.values[0] ?? null;
    const names = value => value?.toLowerCase().trim().replace(/[\s_]+/g, '_');
    const nodes = (conversion ?? horizontal)?.children.filter(item => item.type === 'PARAMETER') ?? [];
    const angularFactor = Number(child(base, 'ANGLEUNIT', 'UNIT')?.values[1] ?? Math.PI / 180);
    function parameter(aliases, unitType, fallback) {
        const node = nodes.find(item => aliases.includes(names(item.values[0])));
        if (!node) return fallback;
        const unit = child(node, unitType);
        const factor = unitType === 'ANGLEUNIT' ? Number(unit?.values[1] ?? angularFactor) * 180 / Math.PI
            : Number(unit?.values[1] ?? 1);
        return Number(node.values[1]) * factor;
    }
    const parameters = {
        latitudeOfOriginDeg: parameter(['latitude_of_origin', 'latitude_of_natural_origin'], 'ANGLEUNIT'),
        centralMeridianDeg: parameter(['central_meridian', 'longitude_of_origin', 'longitude_of_natural_origin'], 'ANGLEUNIT'),
        scaleFactor: parameter(['scale_factor', 'scale_factor_at_natural_origin'], 'SCALEUNIT'),
        falseEasting: parameter(['false_easting'], 'LENGTHUNIT', 0),
        falseNorthing: parameter(['false_northing'], 'LENGTHUNIT', 0),
    };
    const primeMeridian = Number(child(base, 'PRIMEM')?.values[1] ?? 0);
    return { projected, geographic: frame.geographic, name: frame.horizontalName ?? null,
        authorityCode: frame.horizontalCode ?? null, projectionName,
        parameters: projected && primeMeridian === 0 && Object.values(parameters).every(Number.isFinite)
            && Math.abs(parameters.latitudeOfOriginDeg) < 90 && parameters.scaleFactor > 0 ? parameters : null,
        ellipsoid, lengthFactors: frame.lengthFactors };
}

export function overlapRatio(a, b) {
    const area = ({ min, max }) => (max[0] - min[0]) * (max[1] - min[1]);
    const smaller = Math.min(area(a), area(b));
    if (!Number.isFinite(smaller) || smaller <= 0) return null;
    const side = axis => Math.max(0, Math.min(a.max[axis], b.max[axis]) - Math.max(a.min[axis], b.min[axis]));
    return side(0) * side(1) / smaller;
}

export const normalizeEpsg = token => String(token ?? '').trim().match(/^(?:EPSG\s*:\s*)?(\d+)$/i)?.[1];
export const normalizeLinearUnit = value => String(value ?? '').trim().toLowerCase().replace(/^(metre|m)$/, 'meter');

export function diagnoseLandXml(design, surface, cloud, settings = LANDXML_SETTINGS) {
    const warnings = [];
    const blockers = [];
    const attrs = design.coordinateSystem?.attributes ?? {};
    const inputFrame = frameFromWkt(attrs.ogcWktCode ?? attrs.ogcWkt);
    const cloudFrame = frameFromWkt(cloud?.wkt);
    const inputCode = normalizeEpsg(attrs.epsgCode) ?? inputFrame.horizontalCode;
    const cloudCode = cloudFrame.horizontalCode ?? normalizeEpsg(cloud?.epsgCode);
    const unit = normalizeLinearUnit(design.units.linearUnit);
    const elevationUnit = normalizeLinearUnit(design.units.elevationUnit);
    if (design.units.system === 'Imperial' || (unit && unit !== 'meter')
        || (elevationUnit && elevationUnit !== (unit || 'meter'))
        || [...inputFrame.lengthFactors, ...cloudFrame.lengthFactors].some(factor => factor !== 1)
        || cloudFrame.geographic || inputFrame.geographic
        || (cloud?.linearUnit && !/^(meter|metre|m)$/i.test(String(cloud.linearUnit).trim()))) {
        blockers.push('座標の単位がメートルと一致しません。');
    }
    const different = (a, b) => a && b && a !== b;
    if (different(inputCode, cloudCode)
        || different(inputFrame.horizontalCode, normalizeEpsg(attrs.epsgCode))
        || different(inputFrame.horizontalDatum ?? normalizeEpsg(attrs.horizontalDatum), cloudFrame.horizontalDatum)
        || different(inputFrame.verticalDatum ?? normalizeEpsg(attrs.verticalDatum), cloudFrame.verticalDatum)
        || different(inputFrame.verticalCode, cloudFrame.verticalCode)
        || cloud?.frame === 'local-enu') {
        blockers.push('座標系または水平・標高基準が一致しません。');
    }
    if (!unit || !design.coordinateSystem || (!cloudCode && !cloudFrame.horizontalName)) {
        warnings.push('座標系・単位の記述が不足しています。出力設定と既知点を照合してください。');
    }

    const bounds = surface.bounds;
    const reference = cloud?.bounds;
    const overlap = bounds && reference ? overlapRatio(bounds, reference) : null;
    const swap = ([e, n, u]) => [n, e, u];
    const swappedOverlap = bounds && reference
        ? overlapRatio({ min: swap(bounds.min), max: swap(bounds.max) }, reference) : null;
    const axisSuspect = overlap !== null && overlap < settings.overlap && swappedOverlap >= settings.overlap;
    const elevation = range => range ? [range.min[2], range.max[2]] : null;
    const designElevation = elevation(bounds);
    const cloudElevation = elevation(reference);
    const elevationGap = designElevation && cloudElevation
        ? Math.max(0, designElevation[0] - cloudElevation[1], cloudElevation[0] - designElevation[1]) : null;
    if (cloud && !reference) blockers.push('比較可能な COPC ヘッダー外接矩形がありません。');
    if (reference && overlap === null) blockers.push('点群と設計の二次元の重なりを確認できません。');
    if (overlap === 0) blockers.push('点群と設計の水平範囲に重なりがありません。');
    if (axisSuspect) blockers.push('N/E を逆にした場合に重なりが回復します。P の軸順を確認してください。');
    const acknowledgments = [];
    if (overlap > 0 && overlap < settings.overlap) acknowledgments.push('点群と設計の水平範囲の重なりが小さいです。');
    if (elevationGap !== null && elevationGap >= settings.elevationGap) acknowledgments.push('点群と設計の標高区間が離れています。');
    return { overlap, swappedOverlap, axisSuspect, designElevation, cloudElevation, elevationGap,
        thresholds: { overlap: settings.overlap, elevationGap: settings.elevationGap },
        warnings, blockers, acknowledgments, cloudFrame, inputFrame, inputCode, cloudCode,
        designBounds: bounds ?? null, cloudBounds: reference ?? null,
        hasCloud: Boolean(cloud), hasReference: Boolean(reference), cloudWkt: cloud?.wkt ?? null };
}

export function tinPermissions(surface, diagnosis, confirmation) {
    const available = Boolean(surface?.triangles && diagnosis?.hasCloud);
    const displayOnly = available && diagnosis.blockers.length > 0;
    return {
        displayOnly,
        canDisplay: available && (!displayOnly || Boolean(confirmation.override)),
        calculationLocked: !available || displayOnly || Boolean(surface.uncertain.length)
            || !confirmation.coordinates || (diagnosis.acknowledgments.length > 0 && !confirmation.warnings)
            || (surface.ignored.length > 0 && !confirmation.faces),
    };
}
