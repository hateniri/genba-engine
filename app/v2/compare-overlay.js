import { COMPARE_CELL } from './compare-core.js';
import { diffColorInto, specSide } from './design-difference.js';
import { clearGroup } from './overlay-utils.js';
import { toScene } from './rtc.js';

export const COMPARE_SINGLE_COLORS = {
    aOnly: { fill: [38, 38, 38], line: [255, 235, 59] },
    bOnly: { fill: [43, 166, 94], line: [225, 248, 255], lineOnWhite: [0, 59, 70] },
};
const bLineForBackground = background => COMPARE_SINGLE_COLORS.bOnly[background === 'white' ? 'lineOnWhite' : 'line'];
const outlineLimit = 262_144;
const { both, aOnly, bOnly } = COMPARE_CELL;
const layerNames = ['both', 'aOnly', 'bOnly', 'outline'];

function layer(count, indexCount = count * 6, vertices = count * 4) {
    return {
        count, positions: new Float32Array(vertices * 3), colors: new Float32Array(vertices * 3),
        indices: new Uint32Array(indexCount),
    };
}

function height(cells, i) {
    if (cells.state[i] === aOnly) return cells.meanZA[i];
    if (cells.state[i] === bOnly) return cells.meanZB[i];
    return Math.max(cells.meanZA[i], cells.meanZB[i]);
}

function paint(colors, offset, rgb, vertices = 4) {
    for (let vertex = 0; vertex < vertices; vertex++) {
        for (let channel = 0; channel < 3; channel++) colors[offset++] = rgb[channel] / 255;
    }
}

export function compareRenderData(cells, grid, { range, spec, judgementAvailable, densityThreshold, background }) {
    const { originE, originN, rows, columns, cellSize } = grid;
    const area = cellSize ** 2;
    const counts = [0, 0, 0, 0];
    const exceeded = new Uint8Array(cells.state.length);
    let exceedanceCells = 0, minZ = Infinity, maxZ = -Infinity;
    for (let i = 0; i < cells.state.length; i++) {
        const state = cells.state[i];
        if (state < both || state > bOnly) continue;
        counts[state]++;
        const z = height(cells, i);
        minZ = Math.min(minZ, z);
        maxZ = Math.max(maxZ, z);
        if (state === both && judgementAvailable && spec
            && cells.countA[i] / area >= densityThreshold && cells.countB[i] / area >= densityThreshold
            && specSide(cells.deltaZ[i], spec) !== 0) {
            exceeded[i] = 1;
            exceedanceCells++;
        }
    }
    const center = [originE + columns * cellSize / 2, originN + rows * cellSize / 2,
        minZ <= maxZ ? minZ / 2 + maxZ / 2 : 0];
    const singleCount = counts[aOnly] + counts[bOnly];
    const diagonalCount = Math.min(singleCount, outlineLimit);
    const outlineCount = Math.min(singleCount, Math.floor((outlineLimit - diagonalCount) / 4));
    let bLine = bLineForBackground(background);
    const layers = {
        both: layer(counts[both]), aOnly: layer(counts[aOnly]), bOnly: layer(counts[bOnly]),
        outline: layer(diagonalCount, 2 * (diagonalCount + outlineCount * 4), 2 * (diagonalCount + outlineCount)),
    };
    const nextFace = [0, 0, 0, 0];
    const bothIndices = new Uint32Array(counts[both]);
    let nextExceeded = 0, nextRegular = exceedanceCells, nextOutline = 0;
    const triangles = [0, 1, 2, 0, 2, 3];
    const edges = [0, 1, 1, 2, 2, 3, 3, 0];
    let negative = -1, positive = -1;
    for (let i = 0; i < cells.state.length; i++) {
        const state = cells.state[i];
        if (state < both || state > bOnly) continue;
        const name = layerNames[state - 1];
        const face = nextFace[state]++;
        const { positions, colors, indices } = layers[name];
        const offset = face * 12;
        const e = originE + i % columns * cellSize;
        const n = originN + Math.floor(i / columns) * cellSize;
        const z = height(cells, i);
        positions.set(toScene(e, n, z, center), offset);
        positions.set(toScene(e + cellSize, n, z, center), offset + 3);
        positions.set(toScene(e + cellSize, n + cellSize, z, center), offset + 6);
        positions.set(toScene(e, n + cellSize, z, center), offset + 9);
        let indexFace = face;
        if (state === both) {
            bothIndices[face] = i;
            indexFace = exceeded[i] ? nextExceeded++ : nextRegular++;
            if (negative < 0 && cells.deltaZ[i] < 0) negative = i;
            if (positive < 0 && cells.deltaZ[i] > 0) positive = i;
        } else {
            const single = COMPARE_SINGLE_COLORS[name];
            paint(colors, offset, single.fill);
            if (nextOutline < diagonalCount) {
                const border = nextOutline < outlineCount;
                const corner = border ? nextOutline * 4 : (outlineCount + nextOutline) * 2;
                const outlineOffset = corner * 3;
                const first = state === aOnly ? 0 : 1;
                if (border) {
                    layers.outline.positions.set(positions.subarray(offset, offset + 12), outlineOffset);
                    const borderOffset = diagonalCount * 2 + nextOutline * 8;
                    for (let edge = 0; edge < edges.length; edge++) {
                        layers.outline.indices[borderOffset + edge] = corner + edges[edge];
                    }
                } else {
                    const start = offset + first * 3;
                    layers.outline.positions.set(positions.subarray(start, start + 3), outlineOffset);
                    layers.outline.positions.set(positions.subarray(start + 6, start + 9), outlineOffset + 3);
                }
                paint(layers.outline.colors, outlineOffset, state === bOnly ? bLine : single.line, border ? 4 : 2);
                layers.outline.indices[nextOutline * 2] = corner + (border ? first : 0);
                layers.outline.indices[nextOutline * 2 + 1] = corner + (border ? first + 2 : 1);
                nextOutline++;
            }
        }
        for (let j = 0; j < triangles.length; j++) indices[indexFace * 6 + j] = face * 4 + triangles[j];
    }

    const rgb = new Uint8Array(3);
    function sample(index, colorRange) {
        if (index < 0) return null;
        const deltaZ = cells.deltaZ[index];
        diffColorInto(rgb, 0, deltaZ, colorRange, exceeded[index] ? spec : null);
        return { index, deltaZ, z: height(cells, index),
            meanZA: cells.meanZA[index], meanZB: cells.meanZB[index], color: Array.from(rgb) };
    }
    const data = {
        center, layers, exceedanceCells, outlineSegments: outlineCount * 4, outlineTruncated: outlineCount < singleCount,
        diagonalSegments: diagonalCount, diagonalTruncated: diagonalCount < singleCount,
        setBackground(background) {
            const next = bLineForBackground(background);
            if (next === bLine) return false;
            const colors = layers.outline.colors;
            // Both B line colors have a red component distinct from A's.
            const previousRed = Math.fround(bLine[0] / 255);
            for (let i = 0; i < colors.length; i += 3) {
                if (colors[i] !== previousRed) continue;
                for (let channel = 0; channel < 3; channel++) colors[i + channel] = next[channel] / 255;
            }
            bLine = next;
            return true;
        },
        recolor(colorRange) {
            for (let face = 0; face < bothIndices.length; face++) {
                const i = bothIndices[face];
                diffColorInto(rgb, 0, cells.deltaZ[i], colorRange, exceeded[i] ? spec : null);
                paint(layers.both.colors, face * 12, rgb);
            }
            data.range = colorRange;
            data.sampleNegative = sample(negative, colorRange);
            data.samplePositive = sample(positive, colorRange);
        },
    };
    data.recolor(range);
    return data;
}

export function createCompareOverlay({ registry, requestRender }) {
    const group = new THREE.Group();
    group.visible = false;
    const display = { visible: true, showSingleEpoch: true, exceedanceOnly: false, frontMost: false };
    let data = null, lastBuildMs = 0;
    let background;
    let gate = { allowed: true, reason: '' };
    let objects = {};

    function setDisplay(options) {
        Object.assign(display, options);
        group.visible = Boolean(data && display.visible);
        for (const [name, object] of Object.entries(objects)) {
            object.material.depthTest = !display.frontMost;
            object.visible = name === 'both' || (display.showSingleEpoch && !display.exceedanceOnly);
        }
        objects.both?.geometry.setDrawRange(0, 6 * (display.exceedanceOnly
            ? data.exceedanceCells : data.layers.both.count));
        requestRender();
    }

    const overlay = {
        update(cells, grid, options, centerOffset) {
            const start = performance.now();
            const nextData = cells ? compareRenderData(cells, grid, { ...options, background }) : null;
            clearGroup(group);
            objects = {};
            data = nextData;
            if (data) {
                for (const [name, { count, positions, colors, indices }] of Object.entries(data.layers)) {
                    if (!count) continue;
                    const geometry = new THREE.BufferGeometry();
                    geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
                    geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
                    geometry.setIndex(new THREE.BufferAttribute(indices, 1));
                    const material = { vertexColors: true, transparent: true, depthWrite: false };
                    const object = name === 'outline'
                        ? new THREE.LineSegments(geometry, new THREE.LineBasicMaterial(material))
                        : new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({
                            ...material, opacity: name === 'aOnly' ? 0.72 : 0.4, side: THREE.DoubleSide,
                        }));
                    object.position.fromArray(toScene(...data.center, centerOffset));
                    object.renderOrder = 10;
                    group.add(object);
                    objects[name] = object;
                }
            }
            lastBuildMs = data ? performance.now() - start : 0;
            setDisplay({});
        },
        setDisplay,
        setBackground(next) {
            background = next;
            if (data?.setBackground(next) && objects.outline) {
                objects.outline.geometry.attributes.color.needsUpdate = true;
                requestRender();
            }
        },
        setGate(next) { gate = next; },
        updateColors(range) {
            if (!data) return;
            data.recolor(range);
            if (objects.both) objects.both.geometry.attributes.color.needsUpdate = true;
            requestRender();
        },
        state() {
            let positionBytes = 0, colorBytes = 0, indexBytes = 0;
            for (const { positions, colors, indices } of Object.values(data?.layers ?? {})) {
                positionBytes += positions.byteLength;
                colorBytes += colors.byteLength;
                indexBytes += indices.byteLength;
            }
            const bothCells = data?.layers.both.count ?? 0;
            const exceedanceCells = data?.exceedanceCells ?? 0;
            const singleVisible = group.visible && display.showSingleEpoch && !display.exceedanceOnly;
            return {
                visible: group.visible, frontMost: display.frontMost, depthTest: !display.frontMost, renderOrder: 10,
                bothCells, exceedanceCells, drawnBoth: group.visible ? (display.exceedanceOnly ? exceedanceCells : bothCells) : 0,
                drawnSingleA: singleVisible ? data.layers.aOnly.count : 0,
                drawnSingleB: singleVisible ? data.layers.bOnly.count : 0,
                outlineSegments: data?.outlineSegments ?? 0, outlineTruncated: data?.outlineTruncated ?? false,
                diagonalSegments: data?.diagonalSegments ?? 0, diagonalTruncated: data?.diagonalTruncated ?? false,
                range: data?.range ?? null, positionBytes, colorBytes, indexBytes,
                totalBytes: positionBytes + colorBytes + indexBytes, lastBuildMs,
                sampleNegative: data?.sampleNegative ?? null, samplePositive: data?.samplePositive ?? null,
            };
        },
    };
    registry.register('compare-change', { label: '変化マップ', group,
        setVisible: visible => setDisplay({ visible }), gate: () => gate, state: overlay.state });
    return overlay;
}
