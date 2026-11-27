export const TIN_INDEX_SETTINGS = Object.freeze({
    maxReferences: 4_000_000, barycentricEps: 1e-9, heightTolerance: 1e-6, degenerateDet: 2e-9,
});

const NONE = Object.freeze({ status: 'none' });
const HIDDEN = Object.freeze({ status: 'hidden' });
const AMBIGUOUS = Object.freeze({ status: 'ambiguous' });

export function createTinIndex({ coordinates, triangles, hiddenTriangles }, settings) {
    const { maxReferences, barycentricEps, heightTolerance, degenerateDet } = {
        ...TIN_INDEX_SETTINGS, ...settings,
    };
    const faces = [];
    const validBounds = [];
    let degenerateFaces = 0;
    let minE = Infinity, minN = Infinity, maxE = -Infinity, maxN = -Infinity;
    let minU = Infinity, maxU = -Infinity;
    let originE = Infinity, originN = Infinity;
    function collect(indices, hidden) {
        for (let offset = 0; offset < indices.length; offset += 3) {
            const a = indices[offset] * 3, b = indices[offset + 1] * 3, c = indices[offset + 2] * 3;
            const e = coordinates[a], n = coordinates[a + 1], z = coordinates[a + 2];
            const be = coordinates[b] - e, bn = coordinates[b + 1] - n;
            const ce = coordinates[c] - e, cn = coordinates[c + 1] - n;
            const det = be * cn - ce * bn;
            if (Math.abs(det) < degenerateDet || det === 0) {
                degenerateFaces++;
                continue;
            }
            const bounds = [Math.min(e, coordinates[b], coordinates[c]),
                Math.min(n, coordinates[b + 1], coordinates[c + 1]),
                Math.max(e, coordinates[b], coordinates[c]),
                Math.max(n, coordinates[b + 1], coordinates[c + 1])];
            const [loE, loN, hiE, hiN] = bounds;
            if (!hidden) {
                validBounds.push(bounds);
                minE = Math.min(minE, loE);
                minN = Math.min(minN, loN);
                maxE = Math.max(maxE, hiE);
                maxN = Math.max(maxN, hiN);
                minU = Math.min(minU, z, coordinates[b + 2], coordinates[c + 2]);
                maxU = Math.max(maxU, z, coordinates[b + 2], coordinates[c + 2]);
            }
            // Include the small margin admitted by the barycentric test.
            const padE = 2 * barycentricEps * (hiE - loE);
            const padN = 2 * barycentricEps * (hiN - loN);
            originE = Math.min(originE, loE - padE);
            originN = Math.min(originN, loN - padN);
            faces.push({ e, n, z, be, bn, ce, cn, det, hidden, order: offset / 3,
                bz: coordinates[b + 2], cz: coordinates[c + 2],
                bounds: [loE - padE, loN - padN, hiE + padE, hiN + padN] });
        }
    }
    collect(triangles, false);
    if (hiddenTriangles) collect(hiddenTriangles, true);
    if (faces.length > maxReferences) throw new RangeError('TIN の面数が索引の参照上限を超えています。');
    let cellSize = 1;
    if (validBounds.length) {
        const width = maxE - minE, height = maxN - minN;
        cellSize = Math.sqrt(width * height / validBounds.length);
        if (!Number.isFinite(cellSize) || cellSize === 0) {
            cellSize = Math.sqrt(width / validBounds.length) * Math.sqrt(height);
        }
    }
    const gridE = e => Math.floor((e - originE) / cellSize);
    const gridN = n => Math.floor((n - originN) / cellSize);
    let references;
    while (true) {
        if (!Number.isFinite(cellSize) || cellSize <= 0) throw new RangeError('TIN の索引範囲が大きすぎます。');
        references = 0;
        for (const face of faces) {
            const [loE, loN, hiE, hiN] = face.bounds;
            face.cells = [gridE(loE), gridN(loN), gridE(hiE), gridN(hiN)];
            const [i, j, right, top] = face.cells;
            const count = (right - i + 1) * (top - j + 1);
            references += count;
            if (!Number.isSafeInteger(right) || !Number.isSafeInteger(top)) references = Infinity;
            if (references > maxReferences) break;
        }
        if (references <= maxReferences) break;
        cellSize *= 2;
    }
    const cells = new Map();
    const visitCells = (face, visit) => {
        const [loE, loN, hiE, hiN] = face.cells;
        for (let j = loN; j <= hiN; j++) {
            for (let i = loE; i <= hiE; i++) visit(`${i},${j}`);
        }
    };
    for (const face of faces) {
        visitCells(face, key => cells.set(key, (cells.get(key) ?? 0) + 1));
    }
    const faceIds = new Uint32Array(references);
    let start = 0;
    for (const [key, count] of cells) {
        cells.set(key, { start, end: start });
        start += count;
    }
    faces.forEach((face, id) => visitCells(face, key => {
        faceIds[cells.get(key).end++] = id;
    }));
    let candidateTests = 0;
    const inside = weight => weight >= -barycentricEps && weight <= 1 + barycentricEps;

    return {
        validBounds,
        validExtent: validBounds.length ? { min: [minE, minN, minU], max: [maxE, maxN, maxU] } : null,
        stats: { validFaces: validBounds.length, hiddenFaces: faces.length - validBounds.length,
            degenerateFaces, cellSize, references, cells: cells.size },
        get candidateTests() { return candidateTests; },
        heightAt(e, n) {
            const cell = cells.get(`${gridE(e)},${gridN(n)}`);
            if (!cell) return NONE;
            candidateTests += cell.end - cell.start;
            let first, low = Infinity, high = -Infinity, hidden = false;
            for (let i = cell.start; i < cell.end; i++) {
                const face = faces[faceIds[i]];
                const de = e - face.e, dn = n - face.n;
                const b = (de * face.cn - dn * face.ce) / face.det;
                const c = (face.be * dn - face.bn * de) / face.det;
                const a = 1 - b - c;
                if (!inside(a) || !inside(b) || !inside(c)) continue;
                if (face.hidden) {
                    hidden = true;
                    continue;
                }
                const z = face.z + b * (face.bz - face.z) + c * (face.cz - face.z);
                first ??= { status: 'ok', z, face: face.order };
                low = Math.min(low, z);
                high = Math.max(high, z);
            }
            if (high - low > heightTolerance) return AMBIGUOUS;
            return first ?? (hidden ? HIDDEN : NONE);
        },
    };
}
