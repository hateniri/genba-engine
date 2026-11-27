import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { LANDXML_SETTINGS, diagnoseLandXml, loadLandXml, NOT_LANDXML_12, parseLandXml, tinPermissions } from '../../app/v2/landxml.js';
import { tinRenderCoordinates } from '../../app/v2/tin-overlay.js';
import { folderCompanions } from '../../app/v2/companions.js';
import { design, fixture, largeTin, variants } from '../fixtures/stage1-s3/variants.mjs';

// A DOM fixture adapter for these simple XML tokens. The browser suite
// separately exercises the production DOMParser and XML well-formedness.
const parser = {
    parseFromString(source) {
        const stack = [];
        let root;
        function nodeName(name, namespaces, attribute = false) {
            const prefix = name.includes(':') ? name.split(':')[0] : '';
            return {
                name, localName: name.split(':').at(-1),
                namespaceURI: prefix === 'xmlns' || name === 'xmlns'
                    ? 'http://www.w3.org/2000/xmlns/' : (prefix || !attribute ? namespaces[prefix] : null),
            };
        }
        for (const token of source.match(/<!--[\s\S]*?-->|<[^>]+>|[^<]+/g) ?? []) {
            if (token.startsWith('<?') || token.startsWith('<!--')) continue;
            if (token.startsWith('</')) {
                if (stack.pop()?.name !== token.slice(2, -1)) return {};
            } else if (token.startsWith('<')) {
                const parent = stack.at(-1);
                const name = token.match(/^<([^\s/>]+)/)?.[1];
                const pairs = [...token.matchAll(/([^\s=]+)=(["'])(.*?)\2/g)];
                const namespaces = { xml: 'http://www.w3.org/XML/1998/namespace', ...parent?.namespaces };
                for (const [, key, , value] of pairs) {
                    if (key === 'xmlns' || key.startsWith('xmlns:')) namespaces[key.slice(6)] = value;
                }
                const attributes = pairs.map(([, key, , value]) => ({ ...nodeName(key, namespaces, true), value }));
                const node = { ...nodeName(name, namespaces), namespaces, attributes, children: [], childNodes: [],
                    textContent: '', getAttribute: key => attributes.find(attr => attr.name === key)?.value ?? null };
                if (parent) parent.children.push(node);
                else root = node;
                if (!token.endsWith('/>')) stack.push(node);
            } else if (stack.length) {
                const node = stack.at(-1);
                node.textContent += token;
                node.childNodes.push({ nodeType: 3, nodeValue: token });
            }
        }
        const documentElement = stack.length ? null : root;
        return {
            documentElement,
            getElementsByTagNameNS(namespaceURI, localName) {
                const matches = [];
                function visit(node) {
                    if ((namespaceURI === '*' || node.namespaceURI === namespaceURI) && node.localName === localName) {
                        matches.push(node);
                    }
                    for (const child of node.children) visit(child);
                }
                if (documentElement) visit(documentElement);
                return matches;
            },
        };
    },
};
const parse = source => parseLandXml(source, parser);
const cloud = { bounds: { min: [25000, -40000, 9], max: [25012, -39992, 14] } };

test('LandXML validates geometry and reports independent extensions', () => {
    const input = parse(design);
    const [surface] = input.surfaces;
    assert.equal(surface.pointCount, 4);
    assert.equal(surface.faceCount, 2);
    assert.deepEqual([...surface.triangles], [0, 1, 2, 0, 2, 3]);
    assert.equal(surface.wire.length, 10);
    assert.equal(surface.boundary.length, 8);
    assert.equal(input.unknownElements.Property, 2);
    assert.equal(input.unknownElements['{urn:example:design}Info'], 1);
    assert.equal(input.unknownAttributes['{urn:example:design}Info@{urn:example:design}flag'], 1);
    assert.deepEqual(surface.ignored, []);
    assert.deepEqual(parse(variants.sameName).surfaces.map(({ name, order }) => [name, order]),
        [['計画面', 1], ['計画面', 2]]);
    const [hidden] = parse(variants.hidden).surfaces;
    assert.equal(hidden.excludedCount, 1);
    assert.equal(hidden.boundary.length, 6);
    assert.deepEqual([...hidden.triangles], [0, 1, 2]);
});

test('bad TINs report a Surface-specific error', () => {
    for (const [source, reason] of [
        [variants.broken, /点参照/], [variants.degenerate, /縮退/],
        [variants.dupPoints, /点 ID .*重複/],
        [variants.dupFaces, /面が重複/],
        [variants.nonFinite, /有限数/],
        [variants.vendor, /構造/],
        [design.replace('<F>1 3 8', '<F i="true">1 3 8'), /Faces\/F@i は 0 または 1/],
    ]) {
        const [surface] = parse(source).surfaces;
        assert.match(surface.error, reason);
        assert.equal(surface.triangles, undefined);
    }
    const multi = parse(variants.sameName.replace('<F>1 8 11', '<F>1 8 99'));
    assert.ok(multi.surfaces[0].error);
    assert.ok(multi.surfaces[1].triangles);
});

test('standard descriptive attributes are accepted and allow calculation after confirmation', () => {
    const input = parse(variants.standardAttrs);
    const [surface] = input.surfaces;
    assert.deepEqual(surface.uncertain, []);
    assert.deepEqual({ ...input.unknownAttributes }, { ...parse(design).unknownAttributes });
    const diagnosis = diagnoseLandXml(input, surface, cloud);
    const confirmation = { coordinates: true, warnings: true, faces: true };
    assert.equal(tinPermissions(surface, diagnosis, confirmation).calculationLocked, false);
});

test('unsupported coordinate attributes keep calculation locked after confirmation', () => {
    const confirmation = { coordinates: true, warnings: true, faces: true };
    for (const [source, uncertain] of [
        [design.replace('<P id="001">', '<P id="001" pntRef="3">'), 'P@pntRef'],
        [design.replace('<P id="001">', '<P id="001" latitude="35">'), 'P@latitude'],
        [design.replace('<CoordinateSystem ', '<CoordinateSystem rotationAngle="1" '),
            'CoordinateSystem@rotationAngle'],
    ]) {
        const input = parse(source);
        const [surface] = input.surfaces;
        assert.deepEqual(surface.uncertain, [uncertain]);
        const diagnosis = diagnoseLandXml(input, surface, cloud);
        const permissions = tinPermissions(surface, diagnosis, confirmation);
        assert.equal(permissions.canDisplay, true);
        assert.equal(permissions.calculationLocked, true);
    }
});

test('invalid encoding, DTD, includes and reference attributes are rejected', async () => {
    assert.throws(() => parse(design.replace('UTF-8', 'Shift_JIS')), /UTF-8/);
    await assert.rejects(loadLandXml(new File([Uint8Array.of(0xff)], 'bad.xml'), { parser }), /UTF-8/);
    assert.throws(() => parse(design.replace('<LandXML ', '<!DOCTYPE LandXML SYSTEM "remote.dtd"><LandXML ')), /DTD/);
    assert.throws(() => parse(design.replace('<Surfaces>', '<Surfaces><?xml-stylesheet href="remote.xsl"?>')), /処理命令/);
    assert.throws(() => parse(design.replace('<Surfaces>', '<Surfaces><xi:include xmlns:xi="http://www.w3.org/2001/XInclude" href="remote.xml"/>')), /外部参照/);
    for (const source of [
        design.replace('version="1.2"', 'version="1.1"'),
        design.replace('http://www.landxml.org/schema/LandXML-1.2', 'urn:other'),
        design.replace('<LandXML ', '<Survey ').replace('</LandXML>', '</Survey>'),
    ]) {
        assert.throws(() => parse(source), { code: NOT_LANDXML_12, message: /LandXML 1.2/ });
    }
    assert.throws(() => parse(design.replace('</Faces>', '')), error =>
        /XML.*不正/.test(error.message) && error.code !== NOT_LANDXML_12);
});

test('Chrome-style embedded XHTML parsererror is rejected', () => {
    // The adapter does not recover malformed XML. Supply the element Chrome inserts into its recovered DOM.
    const source = design.replace('<Surfaces>', '<Surfaces><parsererror xmlns="http://www.w3.org/1999/xhtml"/>');
    assert.throws(() => parse(source), /XML の構造または文字列が不正です/);
});

test('diagnostic thresholds, axes, CRS, units and confirmation gates', () => {
    function get(source, reference = cloud) {
        const input = parse(source);
        const [surface] = input.surfaces;
        return [surface, diagnoseLandXml(input, surface, reference)];
    }
    const [surface, normal] = get(design);
    assert.equal(normal.overlap, 1);
    assert.deepEqual(normal.designElevation, [9, 13.4]);
    assert.equal(tinPermissions(surface, normal, {}).calculationLocked, true);
    assert.equal(tinPermissions(surface, normal, { coordinates: true }).calculationLocked, false);
    const [, swapped] = get(readFileSync(fixture('swapped.landxml'), 'utf8'));
    assert.equal(swapped.overlap, 0);
    assert.equal(swapped.swappedOverlap, 1);
    assert.equal(swapped.axisSuspect, true);
    assert.equal(tinPermissions(surface, swapped, {}).canDisplay, false);
    assert.deepEqual(tinPermissions(surface, swapped, { coordinates: true, override: true }),
        { displayOnly: true, canDisplay: true, calculationLocked: true });
    assert.equal(get(variants.distant)[1].axisSuspect, false);
    assert.equal(get(variants.noFrame)[1].warnings.length, 1);
    assert.match(get(variants.feet)[1].blockers.join(), /単位/);
    const conflictingWkt = 'PROJCS["test",GEOGCS["base",DATUM["datum",AUTHORITY["EPSG","6668"]]],UNIT["Foot",0.3048],AUTHORITY["EPSG","6676"]]';
    assert.equal(get(design, { ...cloud, wkt: conflictingWkt })[1].blockers.length, 2);
    const compoundWkt = 'COMPOUNDCRS["test",PROJCRS["horizontal",LENGTHUNIT["metre",1],ID["EPSG",6677]],VERTCRS["vertical",VDATUM["vertical datum",ID["EPSG",5101]],LENGTHUNIT["metre",1],ID["EPSG",5701]]]';
    assert.match(get(design.replace('epsgCode="6677"', 'epsgCode="6677" verticalDatum="EPSG:5102"'),
        { ...cloud, wkt: compoundWkt })[1].blockers.join(), /標高基準/);
    const [, elevated] = get(variants.high);
    assert.equal(elevated.elevationGap, 25);
    assert.equal(tinPermissions(surface, elevated, { coordinates: true }).calculationLocked, true);
    assert.equal(tinPermissions(surface, elevated, { coordinates: true, warnings: true }).calculationLocked, false);
    const [, low] = get(design, { bounds: { min: [25011, -40000, 19], max: [25023, -39992, 25] } });
    assert.equal(low.overlap, 1 / 12);
    assert.equal(low.elevationGap, 19 - 13.4);
    assert.equal(low.acknowledgments.length, 2);
    assert.equal(low.blockers.length, 0);
    const supplementary = variants.auxiliaries;
    const [aux, auxDiag] = get(supplementary);
    assert.deepEqual(aux.ignored, ['SourceData', 'Breaklines']);
    assert.equal(tinPermissions(aux, auxDiag, { coordinates: true }).calculationLocked, true);
    assert.equal(tinPermissions(aux, auxDiag, { coordinates: true, faces: true }).calculationLocked, false);
    const [unknown, uncertainDiag] = get(variants.unknownAttr);
    assert.equal(tinPermissions(unknown, uncertainDiag, { coordinates: true, faces: true }).calculationLocked, true);
});

test('RTC retains N/E/U precision before Float32 upload', () => {
    const [surface] = parse(design).surfaces;
    const { positions, origin } = tinRenderCoordinates(surface, [25002, -39997, 10]);
    assert.deepEqual(origin, [4, 11.2 - 10, -1]);
    const expected = [-2, -1, 3];
    [...positions.slice(0, 3)].forEach((value, axis) => {
        assert.ok(Math.abs(value + origin[axis] - expected[axis]) < 1e-6);
    });
});

test('an overlapping axis swap still requires checking an asymmetric known point', () => {
    const shiftToOrigin = design.replace(/(<P id="\d+">)(-?\d+) (\d+)/g, (_, tag, n, e) =>
        `${tag}${Number(n) + 40000} ${Number(e) - 25000}`);
    const swapped = shiftToOrigin.replace(/(<P id="\d+">)(\d+) (\d+)/g, '$1$3 $2');
    const reference = { bounds: { min: [0, 0, 9], max: [12, 8, 14] } };
    const [correct, reversed] = [shiftToOrigin, swapped].map(source => {
        const input = parse(source);
        const [surface] = input.surfaces;
        const diagnosis = diagnoseLandXml(input, surface, reference);
        assert.ok(diagnosis.overlap >= LANDXML_SETTINGS.overlap);
        assert.equal(diagnosis.axisSuspect, false);
        assert.equal(tinPermissions(surface, diagnosis, {}).calculationLocked, true);
        return surface.coordinates;
    });
    assert.deepEqual([...correct.slice(3, 6)], [12, 0, 12.6]);
    assert.deepEqual([...reversed.slice(3, 6)], [0, 12, 12.6]);

    // Sample the same interior E/N in both surfaces using their planar gradients.
    function elevationAt(coordinates, e, n) {
        const [, , u1, e2, n2, u2, , , , e4, n4, u4] = coordinates;
        return u1 + (u2 - u1) * (e2 ? e / e2 : n / n2)
            + (u4 - u1) * (e4 ? e / e4 : n / n4);
    }
    assert.ok(Math.abs(elevationAt(correct, 6, 2) - 11) < 1e-12);
    assert.ok(Math.abs(elevationAt(reversed, 6, 2) - 10.2) < 1e-12);
});

test('standard attributes and WKT spelling preserve unit diagnostics', () => {
    const meters = 'PROJCS["test",UNIT["metre",1]]';
    const feet = 'PROJCS["test",UNIT["foot",0.3048]]';
    const source = design.replace('<Surface name=', '<Surface state="existing" OID="12" name=')
        .replace('linearUnit="meter"', 'linearUnit="meter" elevationUnit="metre"')
        .replace('epsgCode="6677"', `epsgCode="6677" ogcWktCode='${meters}' ogcWkt='${feet}'`);
    function evaluate(xml) {
        const input = parse(xml);
        const [surface] = input.surfaces;
        return { surface, diagnosis: diagnoseLandXml(input, surface, cloud) };
    }
    const { surface, diagnosis } = evaluate(source);
    assert.deepEqual(surface.uncertain, []);
    assert.deepEqual(diagnosis.inputFrame.lengthFactors, [1]);
    assert.equal(tinPermissions(surface, diagnosis, { coordinates: true }).calculationLocked, false);
    for (const xml of [
        source.replace(meters, feet),
        source.replace(` ogcWktCode='${meters}'`, ''),
        source.replace('elevationUnit="metre"', 'elevationUnit="foot"'),
    ]) {
        const result = evaluate(xml);
        assert.match(result.diagnosis.blockers.join(), /単位/);
        assert.equal(tinPermissions(result.surface, result.diagnosis, { coordinates: true }).calculationLocked, true);
    }
});

test('exact point, face and byte limits are accepted', async () => {
    const source = largeTin('', true);
    const comment = '<!--' + ' '.repeat(LANDXML_SETTINGS.bytes - Buffer.byteLength(source) - 7) + '-->';
    const file = new File([source, comment], 'exact.landxml');
    assert.equal(file.size, 16_777_216);
    const input = await loadLandXml(file, { parser, crypto: {} });
    assert.equal(input.pointCount, 100_000);
    assert.equal(input.faceCount, 200_000);
    const [surface] = input.surfaces;
    assert.equal(surface.error, undefined);
    assert.equal(surface.pointCount, 100_000);
    assert.equal(surface.faceCount, 200_000);
    assert.ok(surface.triangles.length > 0);
});

test('exactly ten percent overlap does not require warning acknowledgment', () => {
    const input = parse(design);
    const surface = { bounds: { min: [0, 0, 9], max: [10, 10, 10] } };
    const reference = { epsgCode: '6677', bounds: { min: [9, 0, 9], max: [19, 10, 10] } };
    const diagnosis = diagnoseLandXml(input, surface, reference);
    assert.equal(diagnosis.overlap, 0.1);
    assert.deepEqual(diagnosis.acknowledgments, []);
    assert.deepEqual(diagnosis.warnings, []);
    assert.deepEqual(diagnosis.blockers, []);
});

test('byte limit precedes reading and version is blank without SubtleCrypto', async () => {
    await assert.rejects(loadLandXml({ size: 16 * 1024 ** 2 + 1, arrayBuffer: () => assert.fail('read') },
        { parser }), /分割/);
    const file = new File(['\uFEFF', design], 'bom.landxml');
    const hashed = await loadLandXml(file, { parser });
    assert.match(hashed.sha256, /^[a-f0-9]{64}$/);
    const unknown = await loadLandXml(file, { parser, crypto: {} });
    assert.equal(unknown.sha256, '');
    assert.equal(unknown.versionKnown, false);
});

test('folder lookup only uses the same directory and basename', () => {
    const files = new Map([['nested/survey.landxml', 1], ['survey.XML', 2], ['survey-other.landxml', 3]]);
    assert.equal(folderCompanions(files, 'survey.copc.laz').getLandXml(), 2);
    files.set('survey.LandXML', 4);
    assert.equal(folderCompanions(files, 'survey.copc.laz').getLandXml(), 4);
    assert.equal(folderCompanions(files, 'missing.copc.laz').getLandXml(), null);
});

test('file-wide DOM limits reject before validating or publishing any Surface', () => {
    for (const [elementName, limit, reason] of [
        ['P', LANDXML_SETTINGS.points, /点数.*分割/],
        ['F', LANDXML_SETTINGS.faces, /面数.*分割/],
    ]) {
        const dom = parser.parseFromString(design);
        const surfaces = dom.documentElement.children.find(node => node.localName === 'Surfaces');
        const placeholder = { localName: elementName, namespaceURI: 'urn:vendor', children: [], attributes: [] };
        surfaces.children.push(...Array(10).fill(null).map(() => ({
            localName: 'Batch', namespaceURI: 'urn:vendor', attributes: [], children: Array(limit / 10).fill(placeholder),
        })));
        assert.throws(() => parseLandXml(design, { parseFromString: () => dom }), reason);
    }
});
