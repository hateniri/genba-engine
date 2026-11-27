import { drawCut } from './draw-cut.js';
import { diffColorInto } from './design-difference.js';
import {
    childKey, keyParse, keyToString, nodeBounds, nodeCenter, nodeSpacing,
    sceneNodeOrigin, toOriginal, toScene,
} from './rtc.js';
import { selectPickCandidate } from './pick-core.js';

export const POINT_SIZE_MAX_PX = 14.0;

const root = '0-0-0-0';
// CPU: 33 B decoded attributes + 12 B positions + 3 B colors. GPU: 12 B positions + 3 B colors.
const bytesPerPoint = 63;
const heightStops = [[38, 70, 200], [0, 180, 220], [30, 190, 90], [240, 210, 40], [230, 60, 40]];
const vertexShader = `
uniform float uSpacing;
uniform float uScaleFactor;
uniform float uUserSize;
uniform float uMaxSize;
attribute vec3 aColor;
varying vec3 vColor;
void main() {
    vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
    gl_Position = projectionMatrix * mvPosition;
    gl_PointSize = clamp(uSpacing * uScaleFactor / -mvPosition.z * uUserSize, 1.0, uMaxSize);
    vColor = aColor;
}
`;
const fragmentShader = `
varying vec3 vColor;
void main() {
    vec2 offset = gl_PointCoord - vec2(0.5);
    if (dot(offset, offset) > 0.25) discard;
    gl_FragColor = vec4(vColor, 1.0);
}
`;

// Use the furthest projected corner for the radius so a node cannot hide
// an in-cone point in its far half. Minimize the ray-to-box distance on
// intervals where the closest box face on each axis stays the same.
function overlapsPickCone(bounds, origin, direction, coneTan, spacing) {
    const min = bounds.slice(0, 3).map((value, i) => value - origin[i]);
    const max = bounds.slice(3).map((value, i) => value - origin[i]);
    const far = direction.reduce((sum, d, i) => sum + d * (d < 0 ? min[i] : max[i]), 0);
    if (far <= 0) return false;
    const radiusSq = (far * coneTan + spacing) ** 2;
    const steps = [0, far];
    for (let i = 0; i < 3; i++) {
        if (!direction[i]) continue;
        for (const edge of [min[i], max[i]]) {
            const t = edge / direction[i];
            if (t > 0 && t < far) steps.push(t);
        }
    }
    steps.sort((a, b) => a - b);
    for (let j = 1; j < steps.length; j++) {
        const lo = steps[j - 1], hi = steps[j];
        const mid = (lo + hi) / 2;
        let slope = 0, weight = 0;
        for (let i = 0; i < 3; i++) {
            const d = direction[i], v = mid * d;
            if (v >= min[i] && v <= max[i]) continue;
            const edge = v < min[i] ? min[i] : max[i];
            slope += edge * d;
            weight += d * d;
        }
        const t = weight ? Math.max(lo, Math.min(hi, slope / weight)) : mid;
        const distanceSq = direction.reduce((sum, d, i) =>
            sum + Math.max(min[i] - t * d, t * d - max[i], 0) ** 2, 0);
        if (distanceSq <= radiusSq) return true;
    }
    return false;
}

export class CopcRenderer {
    constructor({ scene, camera, renderer, loader, centerOffset, elevationRange, onNeedRender }) {
        Object.assign(this, { scene, camera, renderer, loader, centerOffset, elevationRange, onNeedRender });
        this.cache = new Map();
        this.pending = new Map();
        this.selected = new Set();
        this.pinned = new Set();
        this.pinOwners = new Map();
        this.selectionVersion = 0;
        this.diffView = null;
        this.budget = 1_000_000;
        this.maxBytes = Infinity;
        this.approxBytes = 0;
        this.lastTraversalMs = 0;
        this.colorMode = 'rgb';
        this.rgbShift = null;
        this.provisionalColors = new Set();
        this.userSize = { value: 1 };
        this.maxPointSize = { value: POINT_SIZE_MAX_PX * renderer.getPixelRatio() };
        this.scale = { value: 1 };
        this.viewport = new THREE.Vector2();
        const { header, info: { cube } } = loader.copc;
        const validBounds = header.min.every((value, axis) =>
            Number.isFinite(value) && Number.isFinite(header.max[axis]) && value <= header.max[axis]);
        this.box = this.sceneBox(validBounds ? [...header.min, ...header.max] : cube);
        this.sphere = this.box.getBoundingSphere(new THREE.Sphere());
        this.lost = renderer.getContext().isContextLost();
        this.onLost = event => {
            event.preventDefault();
            this.lost = true;
            this.invalidateGpu();
        };
        this.onRestored = () => {
            this.lost = false;
            this.onNeedRender?.();
        };
        renderer.domElement.addEventListener('webglcontextlost', this.onLost);
        renderer.domElement.addEventListener('webglcontextrestored', this.onRestored);
    }

    setBudget(points) {
        this.budget = points;
    }

    setCacheLimits({ maxBytes }) {
        this.maxBytes = maxBytes;
    }

    setPointSize(size) {
        this.userSize.value = size;
    }

    sceneBox(bounds) {
        const a = new THREE.Vector3(...toScene(...bounds.slice(0, 3), this.centerOffset));
        const b = new THREE.Vector3(...toScene(...bounds.slice(3), this.centerOffset));
        return new THREE.Box3(a.clone().min(b), a.max(b));
    }

    projectionScale() {
        return this.renderer.getDrawingBufferSize(this.viewport).y
            / (2 * Math.tan(THREE.MathUtils.degToRad(this.camera.fov) / 2));
    }

    updateNearFar(camera) {
        const { sphere } = this;
        const d = camera.position.distanceTo(sphere.center);
        const near = Math.max(d - sphere.radius, 0.05);
        const far = Math.max(d + sphere.radius, near + 0.05);
        if (camera.near > near || camera.far < far
            || Math.abs(near / camera.near - 1) > 0.05 || Math.abs(far / camera.far - 1) > 0.05) {
            Object.assign(camera, { near, far });
            camera.updateProjectionMatrix();
        }
    }

    cameraFrustum() {
        const { camera } = this;
        camera.updateMatrixWorld();
        return new THREE.Frustum().setFromProjectionMatrix(
            new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse),
        );
    }

    update(loader = this.loader) {
        this.loader = loader;
        const started = performance.now();
        const { camera } = this;
        if (this.lost) return;
        this.updateNearFar(camera);
        const frustum = this.cameraFrustum();
        this.scale.value = this.projectionScale();
        this.maxPointSize.value = POINT_SIZE_MAX_PX * this.renderer.getPixelRatio();
        const { cube, spacing } = loader.copc.info;
        const selected = new Set();
        const requests = [];
        const frontier = [];
        let reserved = 0;
        let reservedBytes = 0;

        const enqueue = (key, id) => {
            if (id !== root && !frustum.intersectsBox(this.sceneBox(nodeBounds(key, cube)))) return;
            const center = new THREE.Vector3(...sceneNodeOrigin(key, cube, this.centerOffset));
            const distance = camera.position.distanceTo(center);
            const sse = nodeSpacing(spacing, key[0]) * this.scale.value / Math.max(distance, 1);
            // Keep the frontier ordered so newly eligible children compete with queued siblings.
            let lo = 0, hi = frontier.length;
            while (lo < hi) {
                const mid = (lo + hi) >>> 1;
                const candidate = frontier[mid];
                if (candidate.sse < sse || (candidate.sse === sse && candidate.distance > distance)) {
                    lo = mid + 1;
                } else {
                    hi = mid;
                }
            }
            frontier.splice(lo, 0, { key, id, distance, sse });
        };
        enqueue(keyParse(root), root);
        while (frontier.length) {
            // Pop the highest SSE, breaking ties by choosing the closest node.
            const { id, key, sse } = frontier.pop();
            const node = loader.nodes[id];
            if (!node) {
                if (loader.childrenState(id) === 'page-pending') loader.ensurePage(id);
                continue;
            }
            const { pointCount } = node;
            // Unknown nodes reserve the maximum per-point estimate until decoded.
            const bytes = this.cache.get(id)?.bytes ?? this.pending.get(id)?.bytes ?? pointCount * bytesPerPoint;
            if (id !== root && (reserved + pointCount > this.budget
                || reservedBytes + bytes > this.maxBytes)) continue;
            // Empty hierarchy nodes lead to children but have no drawable points.
            if (pointCount) selected.add(id);
            reserved += pointCount;
            reservedBytes += bytes;
            if (pointCount && !this.cache.has(id) && !this.pending.has(id)) {
                requests.push([id, id === root ? Infinity : sse]);
            }
            if (sse <= 1) continue;
            const state = loader.childrenState(id);
            if (state === 'page-pending') loader.ensurePage(id);
            if (state !== 'loaded') continue;
            for (let i = 0; i < 8; i++) {
                const child = childKey(key, i >> 2, (i >> 1) & 1, i & 1);
                const childId = keyToString(child);
                if (loader.nodes[childId] || loader.pages[childId]) enqueue(child, childId);
            }
        }

        for (const id of this.selected) {
            if (selected.has(id)) continue;
            loader.cancelQueued(id);
            const entry = this.cache.get(id);
            if (entry?.points) this.scene.remove(entry.points);
            this.pending.delete(id);
            if (!entry) loader.releaseNode(id);
        }
        if (selected.size !== this.selected.size || [...selected].some(id => !this.selected.has(id))) {
            this.selectionVersion++;
        }
        this.selected = selected;
        for (const id of selected) {
            const entry = this.cache.get(id);
            if (!entry) continue;
            if (entry.points && !entry.points.parent) this.scene.add(entry.points);
            // Map insertion order tracks the last use for LRU eviction.
            this.cache.delete(id);
            this.cache.set(id, entry);
        }
        for (const [id, priority] of requests) loader.requestNode(id, priority);
        this.evict();
        this.updateDrawCut(frustum);
        this.lastTraversalMs = performance.now() - started;
    }

    acceptDecoded(id, data) {
        if (!this.selected.has(id)) {
            this.loader.releaseNode(id);
            return;
        }
        const bytes = data.pointCount * bytesPerPoint;
        this.pending.set(id, { data, bytes, points: null });
        this.evict();
        this.onNeedRender?.();
    }

    pumpUploads(maxPerFrame = 4) {
        if (this.lost) return false;
        let uploaded = 0, more = false;
        for (const id of this.selected) {
            const entry = this.cache.get(id) ?? this.pending.get(id);
            if (!entry || entry.points) continue;
            if (uploaded === maxPerFrame) {
                more = true;
                break;
            }
            entry.points = this.createPoints(id, entry.data);
            if (this.pending.delete(id)) {
                this.cache.set(id, entry);
                this.approxBytes += entry.bytes;
            }
            this.scene.add(entry.points);
            uploaded++;
        }
        if (!more) this.evict();
        if (uploaded) this.updateDrawCut();
        return more;
    }

    updateDrawCut(frustum = this.cameraFrustum()) {
        const materialized = new Set();
        for (const [id, entry] of this.cache) {
            if (entry.points) materialized.add(id);
        }
        const { loader } = this;
        const { cube } = loader.copc.info;
        const drawable = drawCut(this.selected, materialized, {
            pagePending: id => loader.childrenState(id) === 'page-pending',
            slotIrrelevant: (key, id) => (!loader.nodes[id] && !loader.pages[id])
                || !frustum.intersectsBox(this.sceneBox(nodeBounds(key, cube))),
        });
        for (const id of materialized) this.cache.get(id).points.visible = drawable.has(id);
    }

    createPoints(id, data) {
        const key = keyParse(id);
        const { cube, spacing } = this.loader.copc.info;
        const [cx, cy, cz] = nodeCenter(key, cube);
        const { origX, origY, origZ, pointCount } = data;
        const positions = new Float32Array(pointCount * 3);
        for (let i = 0; i < pointCount; i++) {
            positions[3 * i] = origX[i] - cx;
            positions[3 * i + 1] = origZ[i] - cz;
            positions[3 * i + 2] = -(origY[i] - cy);
        }
        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
        geometry.setAttribute('aColor', new THREE.BufferAttribute(this.buildColors(id, data), 3, true));
        const material = new THREE.ShaderMaterial({
            vertexShader, fragmentShader,
            uniforms: {
                uSpacing: { value: nodeSpacing(spacing, key[0]) },
                uScaleFactor: this.scale,
                uUserSize: this.userSize,
                uMaxSize: this.maxPointSize,
            },
        });
        const points = new THREE.Points(geometry, material);
        points.position.set(...sceneNodeOrigin(key, cube, this.centerOffset));
        points.frustumCulled = id !== root;
        return points;
    }

    buildColors(id, { rgb, origZ, pointCount }) {
        if (this.rgbShift === null && id === root && rgb) {
            let max = 0;
            for (const value of rgb) max = Math.max(max, value);
            this.rgbShift = max > 255 ? 8 : 0;
            for (const provisionalId of this.provisionalColors) {
                const entry = this.cache.get(provisionalId);
                if (entry?.points) this.updateColors(provisionalId, entry);
            }
            this.provisionalColors.clear();
        }
        const colors = new Uint8Array(pointCount * 3);
        if (this.colorMode === 'rgb' && rgb) {
            if (this.rgbShift === null) this.provisionalColors.add(id);
            const shift = this.rgbShift ?? 0;
            for (let i = 0; i < rgb.length; i++) colors[i] = rgb[i] >> shift;
        } else {
            const [min, max] = this.elevationRange;
            const span = Math.max(max - min, 1e-9);
            for (let i = 0; i < pointCount; i++) {
                const t = Math.max(0, Math.min(1, (origZ[i] - min) / span)) * (heightStops.length - 1);
                const lo = Math.floor(t);
                const hi = Math.min(lo + 1, heightStops.length - 1);
                const f = t - lo;
                for (let c = 0; c < 3; c++) {
                    colors[i * 3 + c] = Math.round(heightStops[lo][c] * (1 - f) + heightStops[hi][c] * f);
                }
            }
        }
        const differences = this.diffView?.values.get(id);
        if (differences) {
            const { range, spec, specCorrections } = this.diffView;
            const corrections = specCorrections?.get(id);
            for (let i = 0; i < pointCount; i++) {
                if (Number.isFinite(differences[i])) {
                    diffColorInto(colors, i * 3, corrections?.get(i) ?? differences[i], range, spec);
                }
            }
        }
        return colors;
    }

    setColorMode(mode) {
        if (mode === this.colorMode) return;
        this.colorMode = mode;
        for (const [id, entry] of this.cache) {
            if (entry.points) this.updateColors(id, entry);
        }
        this.onNeedRender?.();
    }

    updateColors(id, { data, points }) {
        const attr = points.geometry.getAttribute('aColor');
        attr.array.set(this.buildColors(id, data));
        attr.needsUpdate = true;
    }

    pinNodes(owner, ids) {
        this.pinOwners.set(owner, new Set(ids));
        this.refreshPins();
    }

    unpinNodes(owner) {
        if (typeof owner !== 'string' || owner.length === 0) throw new TypeError('A pin owner is required.');
        this.pinOwners.delete(owner);
        this.refreshPins();
        this.evict();
    }

    refreshPins() {
        this.pinned.clear();
        for (const ids of this.pinOwners.values()) {
            for (const id of ids) this.pinned.add(id);
        }
    }

    displaySnapshot() {
        const ids = [...this.selected];
        let ready = (this.loader?.pageLoads?.size ?? 0) === 0, bytes = 0;
        for (const id of ids) {
            const entry = this.cache.get(id);
            ready &&= Boolean(entry?.points) && !this.pending.has(id);
            bytes += entry?.bytes ?? 0;
        }
        return { ids, ready, bytes };
    }

    hasNodeData(id) {
        return Boolean(this.cache.get(id)?.data);
    }

    setDiffView(view) {
        this.diffView = view;
        for (const [id, entry] of this.cache) {
            if (entry.points) this.updateColors(id, entry);
        }
        this.onNeedRender?.();
    }

    clearDiffView() {
        this.setDiffView(null);
    }

    evict() {
        const pendingBytes = [...this.pending.values()].reduce((sum, entry) => sum + entry.bytes, 0);
        for (const [id, entry] of this.cache) {
            if (this.approxBytes + pendingBytes <= this.maxBytes) break;
            if (this.selected.has(id) || this.pending.has(id) || this.pinned.has(id)) continue;
            this.disposePoints(entry);
            this.cache.delete(id);
            this.provisionalColors.delete(id);
            this.approxBytes -= entry.bytes;
            this.loader.releaseNode(id);
        }
    }

    disposePoints(entry) {
        if (!entry.points) return;
        this.scene.remove(entry.points);
        entry.points.geometry.dispose();
        entry.points.material.dispose();
        entry.points = null;
    }

    invalidateGpu() {
        for (const entry of this.cache.values()) this.disposePoints(entry);
    }

    dispose() {
        this.invalidateGpu();
        this.cache.clear();
        this.pending.clear();
        this.selected.clear();
        this.pinOwners.clear();
        this.pinned.clear();
        this.diffView = null;
        this.provisionalColors.clear();
        this.approxBytes = 0;
        const canvas = this.renderer.domElement;
        canvas.removeEventListener('webglcontextlost', this.onLost);
        canvas.removeEventListener('webglcontextrestored', this.onRestored);
    }

    pick(ndcX, ndcY, conePx = 10) {
        this.camera.updateMatrixWorld();
        const raycaster = new THREE.Raycaster();
        raycaster.setFromCamera(new THREE.Vector2(ndcX, ndcY), this.camera);
        const { origin, direction } = raycaster.ray;
        const [e, n, u] = toOriginal(origin.x, origin.y, origin.z, this.centerOffset);
        const [de, dn, du] = [direction.x, -direction.z, direction.y];
        const cone = conePx * this.renderer.getPixelRatio() / this.projectionScale();
        let best = null;
        let bestSq = Infinity;
        let bestT = Infinity;
        for (const key of this.selected) {
            const entry = this.cache.get(key);
            if (!entry?.points) continue;
            const { origX, origY, origZ, pointCount } = entry.data;
            for (let i = 0; i < pointCount; i++) {
                const x = origX[i] - e, y = origY[i] - n, z = origZ[i] - u;
                const t = x * de + y * dn + z * du;
                if (t <= 0) continue;
                const sq = (x - t * de) ** 2 + (y - t * dn) ** 2 + (z - t * du) ** 2;
                if (sq > (t * cone) ** 2 || sq > bestSq || (sq === bestSq && t >= bestT)) continue;
                bestSq = sq;
                bestT = t;
                best = { original: [origX[i], origY[i], origZ[i]], key,
                    depth: keyParse(key)[0], rayDistance: Math.sqrt(sq) };
            }
        }
        return best;
    }

    async pickDetail(ndcX, ndcY, conePx = 10, { signal } = {}) {
        const { loader, camera, renderer, centerOffset } = this;
        const datasetSignal = loader.controller.signal;
        const pickSignal = signal ? AbortSignal.any([signal, datasetSignal]) : datasetSignal;
        pickSignal.throwIfAborted();
        camera.updateMatrixWorld();
        const raycaster = new THREE.Raycaster();
        raycaster.setFromCamera(new THREE.Vector2(ndcX, ndcY), camera);
        const { origin, direction } = raycaster.ray;
        const enuOrigin = toOriginal(origin.x, origin.y, origin.z, centerOffset);
        const enuDirection = [direction.x, -direction.z, direction.y];
        const [e, n, u] = enuOrigin;
        const [de, dn, du] = enuDirection;
        const coneTan = conePx * renderer.getPixelRatio() / this.projectionScale();
        const { cube, spacing: rootSpacing } = loader.copc.info;
        const stack = [keyParse(root)];
        const targets = [];
        while (stack.length) {
            pickSignal.throwIfAborted();
            const key = stack.pop();
            const depth = key[0];
            const id = keyToString(key);
            const spacing = nodeSpacing(rootSpacing, depth);
            if (!overlapsPickCone(nodeBounds(key, cube), enuOrigin, enuDirection, coneTan, spacing)) continue;
            while (loader.pages[id]) await loader.loadPage(id, { signal: pickSignal });
            pickSignal.throwIfAborted();
            if (loader.nodes[id]?.pointCount) targets.push({ key: id, depth, spacing });
            for (let i = 0; i < 8; i++) {
                const child = childKey(key, i >> 2, (i >> 1) & 1, i & 1);
                const childId = keyToString(child);
                if (loader.nodes[childId] || loader.pages[childId]) stack.push(child);
            }
        }

        const candidates = [];
        const scans = new AbortController();
        const scanSignal = AbortSignal.any([pickSignal, scans.signal]);
        let next = 0;
        const scan = async () => {
            while (next < targets.length) {
                scanSignal.throwIfAborted();
                const { key, depth, spacing } = targets[next++];
                const { origX, origY, origZ, pointCount } = await loader.fetchNodeData(key, { signal: scanSignal });
                for (let i = 0; i < pointCount; i++) {
                    const x = origX[i] - e, y = origY[i] - n, z = origZ[i] - u;
                    const t = x * de + y * dn + z * du;
                    if (t <= 0) continue;
                    const perpSq = (x - t * de) ** 2 + (y - t * dn) ** 2 + (z - t * du) ** 2;
                    if (perpSq <= (t * coneTan) ** 2) {
                        candidates.push({ t, perpSq, spacing, key, depth, original: [origX[i], origY[i], origZ[i]] });
                    }
                }
            }
        };
        try {
            await Promise.all(Array.from({ length: Math.min(4, targets.length) }, scan));
        } catch (error) {
            scans.abort();
            throw error;
        }
        pickSignal.throwIfAborted();
        const best = selectPickCandidate(candidates, coneTan);
        if (!best) return null;
        const { original, key, depth, perpSq, t } = best;
        return { original, key, depth, rayDistance: Math.sqrt(perpSq), t,
            candidateCount: candidates.length, nodeCount: targets.length };
    }

    *getCachedData() {
        for (const id of this.selected) {
            const entry = this.cache.get(id);
            if (entry?.points) yield entry.data;
        }
    }

    getStats() {
        let displayedPoints = 0, displayedNodes = 0, drawnPoints = 0, drawnNodes = 0, cachedPoints = 0;
        for (const [id, entry] of this.cache) {
            const { data, points } = entry;
            cachedPoints += data.pointCount;
            if (points && this.selected.has(id)) {
                displayedPoints += data.pointCount;
                displayedNodes++;
            }
            if (points?.visible) {
                drawnPoints += data.pointCount;
                drawnNodes++;
            }
        }
        return { displayedPoints, displayedNodes, drawnPoints, drawnNodes, cachedPoints, cachedNodes: this.cache.size,
            approxBytes: this.approxBytes, budget: this.budget, lastTraversalMs: this.lastTraversalMs };
    }
}
