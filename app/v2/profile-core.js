const MAX_POINTS = 2_000_000;
// Allow for rounding when coordinates are translated into scene space.
export const BAND_EPS = 1e-9;
const clamp = t => Math.max(0, Math.min(1, t));

export function sampleProfile(positions, count, linePts, halfWidth) {
    const sampler = createProfileSampler(linePts, halfWidth);
    sampler.add(positions, count);
    return sampler.finish();
}

export function createProfileSampler(linePts, halfWidth, strict = linePts.length === 2) {
    const bandLimit = halfWidth + BAND_EPS;
    const segments = [];
    const grid = new Map();
    let length = 0;
    let referencedCount = 0;
    let samples = new Float64Array(3 * 4096);
    let retained = 0;
    let sampledCount = 0;
    let stride = 1;
    let cellSize = Math.max(halfWidth * 2, 1);
    for (let i = 1; i < linePts.length; i++) {
        const [ax, , az] = linePts[i - 1];
        const [bx, , bz] = linePts[i];
        const dx = bx - ax, dz = bz - az;
        const span = Math.hypot(dx, dz);
        if (!span) continue;
        segments.push({
            ax, az, dx, dz, span, lengthSq: dx * dx + dz * dz, start: length,
            minX: Math.min(ax, bx) - bandLimit, maxX: Math.max(ax, bx) + bandLimit,
            minZ: Math.min(az, bz) - bandLimit, maxZ: Math.max(az, bz) + bandLimit,
            endpointTolerance: BAND_EPS / span,
        });
        length += span;
        // Keep the index bounded even for widely spaced trajectory vertices.
        cellSize = Math.max(cellSize, span / 32);
    }
    if (!strict) {
        for (const segment of segments) {
            for (let x = Math.floor(segment.minX / cellSize); x <= Math.floor(segment.maxX / cellSize); x++) {
                for (let z = Math.floor(segment.minZ / cellSize); z <= Math.floor(segment.maxZ / cellSize); z++) {
                    const key = `${x},${z}`;
                    if (!grid.has(key)) grid.set(key, []);
                    grid.get(key).push(segment);
                }
            }
        }
    }
    return {
        add(positions, count) {
            for (let i = 0; i < count; i++) {
                const x = positions[3 * i], z = positions[3 * i + 2];
                const candidates = strict ? segments : grid.get(`${Math.floor(x / cellSize)},${Math.floor(z / cellSize)}`);
                if (!candidates) continue;
                let bestD = Infinity, bestS = 0;
                for (const seg of candidates) {
                    if (x < seg.minX || x > seg.maxX || z < seg.minZ || z > seg.maxZ) continue;
                    const raw = ((x - seg.ax) * seg.dx + (z - seg.az) * seg.dz) / seg.lengthSq;
                    if (strict && (raw < -seg.endpointTolerance || raw > 1 + seg.endpointTolerance)) continue;
                    const t = clamp(raw);
                    const d = Math.hypot(x - seg.ax - t * seg.dx, z - seg.az - t * seg.dz);
                    if (d <= bandLimit && d < bestD) {
                        bestD = d;
                        bestS = seg.start + t * seg.span;
                    }
                }
                if (bestD === Infinity) continue;
                const ordinal = sampledCount++;
                if (ordinal % stride !== 0) continue;
                if (retained === MAX_POINTS) {
                    // Keep every other sample and apply the same stride to subsequent points.
                    stride *= 2;
                    retained /= 2;
                    for (let j = 1; j < retained; j++) {
                        samples.copyWithin(3 * j, 6 * j, 6 * j + 3);
                    }
                    if (ordinal % stride !== 0) continue;
                }
                if (retained * 3 === samples.length) {
                    const grown = new Float64Array(Math.min(samples.length * 2, MAX_POINTS * 3));
                    grown.set(samples);
                    samples = grown;
                }
                samples[3 * retained] = bestS;
                samples[3 * retained + 1] = positions[3 * i + 1];
                samples[3 * retained + 2] = referencedCount + i;
                retained++;
            }
            referencedCount += count;
        },
        finish() {
            const points = Array.from({ length: retained }, (_, i) => ({
                s: samples[3 * i], h: samples[3 * i + 1], index: samples[3 * i + 2],
            }));
            points.sort((a, b) => a.s - b.s);
            return { points, length, sampledCount, thinned: stride > 1 };
        },
    };
}

export function profileBetween(p, q) {
    const dAlong = Math.abs(q.s - p.s), dHeight = q.h - p.h;
    return { dAlong, dHeight, slope: Math.hypot(dAlong, dHeight) };
}

export function rectSegmentDistance2D({ minX, maxX, minZ, maxZ }, [ax, , az], [bx, , bz]) {
    const dx = bx - ax, dz = bz - az;
    let enter = 0, exit = 1;
    for (const [start, delta, min, max] of [[ax, dx, minX, maxX], [az, dz, minZ, maxZ]]) {
        if (delta === 0) {
            if (start < min || start > max) enter = Infinity;
        } else {
            const near = (min - start) / delta, far = (max - start) / delta;
            enter = Math.max(enter, Math.min(near, far));
            exit = Math.min(exit, Math.max(near, far));
        }
    }
    if (enter <= exit) return 0;
    const toRect = (x, z) => Math.hypot(Math.max(minX - x, x - maxX, 0), Math.max(minZ - z, z - maxZ, 0));
    let distance = Math.min(toRect(ax, az), toRect(bx, bz));
    const lengthSq = dx * dx + dz * dz;
    if (!lengthSq) return distance;
    for (const x of [minX, maxX]) {
        for (const z of [minZ, maxZ]) {
            const t = clamp(((x - ax) * dx + (z - az) * dz) / lengthSq);
            distance = Math.min(distance, Math.hypot(x - ax - t * dx, z - az - t * dz));
        }
    }
    return distance;
}
