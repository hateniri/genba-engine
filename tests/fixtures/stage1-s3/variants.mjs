import { readFileSync } from 'node:fs';

export const fixture = name => new URL(name, import.meta.url);
export const design = readFileSync(fixture('design.landxml'), 'utf8');
const surface = design.match(/<Surface .*?<\/Surface>/s)[0];
const timeStamp = '2026-11-20T00:00:00';
const metersWkt = 'PROJCS["test",UNIT["metre",1]]';
export const variants = {
    standardAttrs: design
        .replace('version="1.2"', 'version="1.2" LandXMLId="design" crc="123"')
        .replace('epsgCode="6677"', [
            'epsgCode="6677"', `ogcWktCode='${metersWkt}'`,
            'compoundCoordinateSystemName="Compound"', 'fittedCoordinateSystemName="Fitted"',
            'geographicCoordinateSystemName="Geographic"', 'localCoordinateSystemName="Local"',
            'projectedCoordinateSystemName="Projected"',
        ].join(' '))
        .replace('<Surfaces>', `<Project name="Design" state="proposed"/>
  <Application name="Test" timeStamp="${timeStamp}"/>
  <Surfaces state="proposed">`)
        .replace('<P id="001">', [
            '<P id="001" code="test" name="Point 1" state="proposed" zone="1"',
            `timeStamp="${timeStamp}" determinedTimeStamp="${timeStamp}"`,
            'featureRef="test" pointGeometry="point" role="test" DTMAttribute="spot"',
            'eastingStdError="0.01" northingStdError="0.02" elevationStdError="0.03">',
        ].join(' '))
        .replace('<Faces>', '<Faces desc="TIN faces" name="Faces" state="proposed">')
        .replace('<F>1 3 8', '<F b="1" n="0 0 2">1 3 8'),
    sameName: design.replace('</Surfaces>', surface + '</Surfaces>'),
    hidden: design.replace('<F>1 8 11', '<F i="1">1 8 11'),
    broken: design.replace('<F>1 8 11', '<F>1 8 99'),
    degenerate: design.replace('-40000 25012 12.6', '-39996 25006 12.6'),
    dupPoints: design.replace('id="3"', 'id="+01"'),
    dupFaces: design.replace('1 8 11', '8 3 1'),
    nonFinite: design.replace('25012 12.6', '25012 Infinity'),
    vendor: design.replaceAll('Pnts', 'vendor:Pnts'),
    unknownAttr: design.replace('<Faces>', '<Faces clip="yes">'),
    auxiliaries: design.replace('</Definition>', '<SourceData><Breaklines/></SourceData></Definition>'),
    noFrame: design.replace(/<Units>.*?<\/Units>|<CoordinateSystem.*?\/>/g, ''),
    feet: design.replace('linearUnit="meter"', 'linearUnit="foot"'),
    high: design.replace(/(<P id="\d+">-?\d+ \d+ )(\d+(?:\.\d+)?)/g, (_, prefix, z) => prefix + (30 + Number(z))),
    distant: design.replace(/(<P id="\d+">-?\d+ )(\d+)/g, (_, prefix, e) => prefix + (1000 + Number(e))),
};

export function largeTin(extra = '', exactLimits = false) {
    const width = exactLimits ? 400 : 399;
    const height = 250;
    const points = [];
    const faces = [];
    for (let row = 0; row < height; row++) {
        for (let column = 0; column < width; column++) {
            const id = row * width + column + 1;
            points.push(`<P id="${id}">${row - 40000} ${column + 25000} 9</P>`);
            if (row && column) {
                faces.push(`<F>${id - width - 1} ${id - width} ${id}</F><F>${id - width - 1} ${id} ${id - 1}</F>`);
            }
        }
    }
    for (let id = width * height + 1; id <= 99_999; id++) {
        points.push(`<P id="${id}">-40000 25000 9</P>`);
    }
    // Count additional excluded faces toward the limit without changing the active grid.
    const extraFaces = [];
    for (let index = 0; exactLimits && faces.length * 2 + index < 200_000; index++) {
        const id = index + 1 + 2 * Math.floor(index / (width - 2));
        extraFaces.push(`<F i="1">${id} ${id + 2} ${id + width}</F>`);
    }
    return design.replace(/<Pnts>.*?<\/Pnts>/s, '<Pnts>' + points.join('') + extra + '</Pnts>')
        .replace(/<Faces>.*?<\/Faces>/s, '<Faces>' + faces.join('') + extraFaces.join('') + '</Faces>');
}

// Translate the existing phase 2 COPC in the LAS header and the COPC info VLR.
// The integer LAZ coordinates and the hierarchy remain unchanged.
export function translatedCopc() {
    const bytes = readFileSync(new URL('../../../datasets/acc2plane/plane.copc.laz', import.meta.url));
    const shift = [24008, -41992];
    const headerSize = bytes.readUInt16LE(94);
    if (bytes.toString('ascii', headerSize + 2, headerSize + 6) !== 'copc') {
        throw new Error('Expected the phase 2 fixture to start with the COPC info VLR');
    }
    for (const [axis, delta] of shift.entries()) {
        for (const offset of [155 + axis * 8, 179 + axis * 16, 187 + axis * 16, headerSize + 54 + axis * 8]) {
            bytes.writeDoubleLE(bytes.readDoubleLE(offset) + delta, offset);
        }
    }
    return bytes;
}
