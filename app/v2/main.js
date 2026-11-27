import { createEdl } from './edl.js';
import { fitDistance } from './framing.js';
import { recordDatasetKey } from './point-cloud-info.js';
import { createReleaseControls } from './release-info.js';
import { createOrbIndicator } from './orb-indicator.js';
import { createOverlayRegistry } from './overlay-registry.js';
import { computeNorth } from './north.js';
import { createPluginHost, startPlugins } from './plugin-api.js';
import { pluginOverlayView } from './plugin-overlay-view.js';
import { builtinPlugins } from './plugins/builtin.js';
import { createNorthIndicator } from './north-indicator.js';
import { packagedInputVersion } from './share-link.js';
import { isPackageSource, openPackage, packageCompanions, FORMAT_VERSION } from './package-source.js';
import { createDeliverPanel } from './deliver-panel.js';
import { createComparePanel } from './compare-panel.js';
import { createVolumePanel } from './volume-panel.js';
import { createDifferencePanel } from './design-difference.js';
import { createDesignPanel } from './design-panel.js';
import { loadLandXml } from './landxml.js';
import { createNotes } from './notes-bridge.js';
import { createMesh, createPhotos } from './companion-overlays.js';
import { validTriple } from './overlay-utils.js';
import { fileCompanions, folderCompanions, urlCompanions } from './companions.js';
import { CopcLoader } from './copc-loader.js';
import { CopcRenderer } from './renderer.js';
import { betweenOriginal } from './pick-core.js';
import { downloadResult } from './result-download.js';
import { withPointCloudRevision } from './point-cloud-info.js';
import { buildSectionResult, extractProfile } from './profile-extract.js';
import { createProfilePlot } from './profile-plot.js';
import { sourceFromDescriptor } from './range-source.js';
import { toOriginal, toScene } from './rtc.js';
import { apiFetch, canonicalCopc, datasetIdForUrl, datasetLocation, isDatasetUrl, parseShareReference,
    requestJson, setShareToken } from './share-link.js';

const $ = id => document.getElementById(id);
const releaseControls = createReleaseControls($, detectEnvironment);
function mountOrb(host, size, dark = false, label) {
    const orb = createOrbIndicator({ state: 'searching', size, dark, label });
    host.prepend(orb.canvas);
    return orb;
}
const statusOrb = mountOrb($('statusOrb'), 20);
const splash = $('releaseSplash');
const rgb = getComputedStyle(splash.querySelector('.release-card')).backgroundColor.match(/[\d.]+/g)?.map(Number);
const darkSplash = rgb?.length >= 3 && (rgb[0] * .2126 + rgb[1] * .7152 + rgb[2] * .0722) < 128;
const splashOrb = mountOrb($('splashOrb'), 64, darkSplash);
new MutationObserver(() => splashOrb.setVisible(!splash.hidden)).observe(splash, { attributes: true, attributeFilter: ['hidden'] });
for (const [id, busyMessage, label] of [
    ['packageOpeningStatus', 'パッケージを開いています。', '開封中'],
    ['packageVerifyStatus', 'SHA-256 を計算中です。', '照合中'],
    ['packageCreateStatus', 'パッケージを作成中です。', '作成中'],
]) {
    const message = $(id);
    const orb = mountOrb(message.parentElement, 20, false, label);
    new MutationObserver(() => orb.setVisible(message.textContent === busyMessage))
        .observe(message, { childList: true, characterData: true, subtree: true });
}
const params = new URLSearchParams(location.search);
const shareReference = parseShareReference(params);
setShareToken(shareReference.token);
const collectStats = params.get('stats') === '1';
const gl = $('gl');
const scene = new THREE.Scene();
const overlayRegistry = createOverlayRegistry({ scene, requestRender });
const camera = new THREE.PerspectiveCamera(55, 1, 0.05, 10000);
const webgl = new THREE.WebGLRenderer({ alpha: true, antialias: true, preserveDrawingBuffer: collectStats });
const edl = createEdl(webgl);
const edlCheckbox = $('viewEdl');
const EDL_STORAGE_KEY = 'genba.edl';
const FRAME_FILL = 0.82;
const FRAME_ELEVATION_DEG = 35;
webgl.setPixelRatio(Math.min(devicePixelRatio, 2));
gl.append(webgl.domElement);
const controls = new THREE.OrbitControls(camera, webgl.domElement);
const trajectory = new THREE.Group();
const measureGroup = new THREE.Group();
const profileGroup = new THREE.Group();
scene.add(trajectory, measureGroup, profileGroup);
const profilePlot = createProfilePlot($('profileCanvas'), $('profileMeasure'));

function autoTier() {
    if (/Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent)) return [1_000_000, 192];
    const context = webgl.getContext();
    const ext = context.getExtension('WEBGL_debug_renderer_info');
    if (ext && /NVIDIA|GeForce|RTX|Radeon/i.test(context.getParameter(ext.UNMASKED_RENDERER_WEBGL))) {
        return [5_000_000, 768];
    }
    return [2_000_000, 384];
}
const [autoBudget, cacheMiB] = autoTier();
const format = number => number.toLocaleString('ja-JP');
let currentCompanions;
let view, currentSource, datasetVersion = 0, datasetStartedAt, firstRenderMs = null;
let initialDisplayPending = false;
let resumeInitialOrb = false;
let frame = null, traversalTimer = null, nextTraversal = 0, needsTraversal = false;
let lastFrame = null, fps = 0, lost = false;
let conversionMessage = '', cancelConversionJob = null, conversionCancelling = false;
let statusMessage = '読み込み中…', trajectoryMessage = '', colorOverride = false;
let staticEnvironment = false;
let picking = false, measuring = false, noting = false, pointerStart = null;
let measureMessage = '';
let pendingMeasurement = null, measureRequest = null, measureNumber = 0;
const measurements = new Map();
let profileSelecting = false, profileEndpoints = [], profilePickRequest = null, profileRequest = null;
let profileResult = null, sectionResult = null, profileSummary = null, profileTrajectoryLine = null;
let profileTrajectoryReason = '軌跡がありません。';

const loader = new CopcLoader({
    workerUrls: {
        worker: new URL('./decode-worker.js', import.meta.url).href,
        wasm: new URL('../vendor/laz-perf/laz-perf.wasm', import.meta.url).href,
    },
    onHierarchyChanged() {
        updateProfileDepth();
        scheduleTraversal();
    },
    onDecoded(key, data) {
        if (key === '0-0-0-0' && !colorOverride) {
            const { rgb } = data;
            // A constant triplet across all points is uniform, even if R, G and B differ.
            const uniform = !rgb || rgb.every((value, i) => value === rgb[i % 3]);
            setColorMode(uniform ? 'elevation' : 'rgb');
        }
        view?.acceptDecoded(key, data);
        scheduleTraversal();
    },
    onError(message) {
        statusMessage = message;
        requestRender();
    },
});

function getStats() {
    return { ...view?.getStats(), ...loader.stats, firstRenderMs };
}

function requestRender() {
    if (frame === null && !lost) frame = requestAnimationFrame(render);
}

function scheduleTraversal() {
    needsTraversal = true;
    if (lost || !view) return;
    if (performance.now() >= nextTraversal) {
        requestRender();
    } else if (traversalTimer === null) {
        traversalTimer = setTimeout(() => {
            traversalTimer = null;
            requestRender();
        }, nextTraversal - performance.now());
    }
}

function finishInitialDisplay() {
    initialDisplayPending = false;
    resumeInitialOrb = false;
    statusOrb.setVisible(false);
    releaseControls.splash.end();
}

function render(now) {
    frame = null;
    if (lost) return;
    const delta = lastFrame === null ? Infinity : now - lastFrame;
    if (delta > 0 && delta < 150) fps = fps ? 0.85 * fps + 0.15 * (1000 / delta) : 1000 / delta;
    lastFrame = now;
    view?.updateNearFar(camera);
    if (view && needsTraversal) {
        if (now >= nextTraversal) {
            needsTraversal = false;
            view.update();
            nextTraversal = now + 150;
        } else {
            scheduleTraversal();
        }
    }
    const more = view?.pumpUploads();
    differencePanel.tick();
    volumePanel.tick();
    northIndicator.updateCamera(camera.position, controls.target);
    edl.render(scene, camera, edlCheckbox.checked);
    if (firstRenderMs === null && view?.getStats().displayedPoints > 0) {
        firstRenderMs = performance.now() - datasetStartedAt;
        finishInitialDisplay();
    } else if (initialDisplayPending && view && !needsTraversal && !more && !loader.hasPendingDisplay()) {
        finishInitialDisplay();
    } else if (resumeInitialOrb && view && !needsTraversal && !more && !loader.hasPendingDisplay()) {
        resumeInitialOrb = false;
        statusOrb.setVisible(false);
    }
    if (collectStats) window.__v2stats = getStats();
    if (more) requestRender();
}

function updateStatus() {
    const stats = getStats();
    const parts = [lost ? 'WebGL の復旧待ち。復旧しない場合はページを再読み込みしてください。' : measureRequest ? '詳細ピック中…' : measureMessage || statusMessage];
    statusOrb.setVisible((initialDisplayPending || resumeInitialOrb) && !lost && !measureRequest && !measureMessage);
    if (view) {
        const idle = lastFrame === null || performance.now() - lastFrame > 250;
        parts.push(`${format(stats.displayedPoints)} / ${format(stats.budget)} 点`,
            `${format(stats.displayedNodes)} ノード`, `${(stats.bytes / 1e6).toFixed(2)} MB`,
            `デコード平均 ${stats.averageDecodeMs.toFixed(1)} ms`,
            fps ? `${fps.toFixed(0)} fps${idle ? '（静止前の参考値）' : ''}` : 'fps —');
    } else if (staticEnvironment) {
        parts.push('この環境では変換できません。変換済みの COPC ファイル（.copc.laz）を開いてください。');
    }
    if (conversionMessage) parts.push(conversionMessage);
    if (profileRequest?.progress) parts.push(`断面 段${profileRequest.stage}：${profileRequest.progress}`);
    const cancelButton = $('cancelConversion');
    const cancelProfile = profileRequest?.stage === 3 && !profileRequest.signal.aborted;
    cancelButton.hidden = !cancelConversionJob && !cancelProfile;
    cancelButton.disabled = !!cancelConversionJob && conversionCancelling;
    const concurrent = !!cancelConversionJob && cancelProfile;
    cancelButton.textContent = cancelConversionJob ? '変換を中止' : '断面を中止';
    cancelButton.setAttribute('aria-label', cancelConversionJob ? '変換を中止' : '断面 段3を中止');
    $('cancelProfileConcurrent').hidden = !concurrent;
    if (comparePanel.progressMessage) parts.push(comparePanel.progressMessage);
    if (deliverPanel.progressMessage) parts.push(deliverPanel.progressMessage);
    if (trajectoryMessage) parts.push(trajectoryMessage);
    $('status').textContent = parts.filter(Boolean).join(' / ');
    if (collectStats) window.__v2stats = stats;
}

function setView(position, target) {
    camera.position.fromArray(position);
    controls.target.fromArray(target);
    controls.update();
    scheduleTraversal();
}
function resetView() {
    if (!view) return;
    const { min, max } = view.box;
    const center = view.box.getCenter(new THREE.Vector3());
    const corners = [min.x, max.x].flatMap(x =>
        [min.y, max.y].flatMap(y => [min.z, max.z].map(z => [x, y, z])));
    const elevation = THREE.MathUtils.degToRad(FRAME_ELEVATION_DEG);
    const horizontal = Math.cos(elevation) / Math.SQRT2;
    const direction = [horizontal, Math.sin(elevation), horizontal];
    const distance = fitDistance({ corners, direction, fovYDeg: camera.fov, aspect: camera.aspect, fill: FRAME_FILL });
    const offset = new THREE.Vector3(...direction).multiplyScalar(distance);
    setView(center.clone().add(offset).toArray(), center.toArray());
}
function setColorMode(mode) {
    view?.setColorMode(mode);
    for (const id of ['rgb', 'elevation']) {
        $(id).classList.toggle('active', id === mode);
        $(id).setAttribute('aria-pressed', id === mode);
    }
}
function updateBudgetDisplay() {
    const budget = $('budget');
    $('measureBudget').value = budget.value === 'auto'
        ? `自動（${format(autoBudget)}）` : budget.selectedOptions[0]?.text ?? budget.value;
}

function applyBudget() {
    updateBudgetDisplay();
    if (!view) return;
    view.setBudget($('budget').value === 'auto' ? autoBudget : Number($('budget').value));
    view.setCacheLimits({ maxBytes: cacheMiB * 2 ** 20 });
    scheduleTraversal();
}
function clearTrajectory() {
    for (const object of [...trajectory.children]) {
        trajectory.remove(object);
        object.geometry.dispose();
        object.material.dispose();
    }
    $('chkTraj').disabled = true;
}

async function loadTrajectory(trajectoryJson, center, version) {
    try {
        const data = await trajectoryJson;
        if (data == null || version !== datasetVersion) return;
        if (!validTriple(data.center_offset_used) || data.geo_origin
            || !Array.isArray(data.points) || !data.points.length
            || !data.points.every(point => validTriple(point?.p))) {
            throw new Error('位置基準または測点が無効です');
        }
        const line = data.points.map(({ p }) => toScene(...toOriginal(...p, data.center_offset_used), center));
        const vertices = line.flat();
        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute('position', new THREE.Float32BufferAttribute(vertices, 3));
        trajectory.add(
            new THREE.Line(geometry, new THREE.LineBasicMaterial({ color: 0xff9500 })),
            new THREE.Points(geometry.clone(), new THREE.PointsMaterial({ color: 0xff3b30, size: 2.6 })),
        );
        trajectory.visible = $('chkTraj').checked;
        $('chkTraj').disabled = false;
        if (line.some(([x, , z]) => x !== line[0][0] || z !== line[0][2])) {
            profileTrajectoryLine = line;
            profileTrajectoryReason = '';
        } else {
            profileTrajectoryReason = '軌跡に水平延長がありません。';
        }
        updateProfileControls();
        requestRender();
    } catch (error) {
        if (version === datasetVersion) {
            trajectoryMessage = `軌跡を表示できません（${error.message}）`;
            profileTrajectoryReason = trajectoryMessage;
            updateProfileControls();
        }
    }
}

let datasetInfo, pluginPointCloud;
let currentPackage;
let packageVerification;
let currentDatasetId;
let deliverPanel;

function getDatasetInfo() {
    return {
        ...datasetInfo,
        size: currentSource?.size,
        etag: currentSource?.etag ?? null,
        lastModified: currentSource?.lastModified ?? datasetInfo?.lastModified ?? null,
    };
}

// Source creation and header inspection share the same contract for both epochs.
function getDatasetSource(descriptor) {
    return sourceFromDescriptor(descriptor);
}

async function readDatasetHeader(loader, source, companions, datasetKey) {
    const [{ header, info, wkt }, companionMeta] = await Promise.all([
        loader.open(source),
        companions.getJson('meta.json').catch(() => null),
    ]);
    const { url, file } = source.descriptor;
    let basename = file?.name;
    if (url) {
        basename = new URL(url).pathname.split('/').at(-1);
        try {
            basename = decodeURIComponent(basename);
        } catch {
            // Keep the encoded segment when it is not valid UTF-8.
        }
    }
    const metaName = typeof companionMeta?.copc_file === 'string' ? companionMeta.copc_file : companionMeta?.source_file;
    const stem = name => name.replace(/(?:\.copc\.laz|\.laz|\.las|\.copc)$/i, '');
    // A package binds its companions to the COPC entry via the manifest.
    const meta = basename && typeof metaName === 'string' && stem(metaName) !== stem(basename) ? null : companionMeta;
    const valid = validTriple(header.min) && validTriple(header.max)
        && header.min.every((value, i) => value <= header.max[i]);
    const min = valid ? header.min : info.cube.slice(0, 3);
    const max = valid ? header.max : info.cube.slice(3);
    const displayBounds = { min, max };
    const dataset = url ? datasetIdForUrl(url, meta, location.origin) : null;
    return { header, wkt, meta, valid, displayBounds, bounds: valid ? displayBounds : null,
        dataset, datasetKey: dataset ? `dataset:${dataset}` : datasetKey,
        frame: meta?.frame, epsgCode: meta?.epsg, linearUnit: meta?.linear_unit };
}

function renderE57Info(details, meta) {
    details.hidden = meta?.source_format !== 'e57' || !meta.e57;
    if (details.hidden) return;
    const { scans, quantization, intensity, dropped_elements, images, warnings } = meta.e57;
    const range = ({ method, min, max }) => {
        const label = { declared: '宣言範囲', measured: '実測範囲', none: 'なし' }[method];
        return method === 'none' ? label : `${label}（${min} ～ ${max}）`;
    };
    const name = scan => scan.name || '無名';
    const scanRanges = scans.filter(scan => scan.intensity);
    const summary = range(intensity);
    const values = {
        scans: scans.map(scan =>
            `${name(scan)}（${format(scan.points)} 点${scan.dropped_invalid ? `、座標無効 ${format(scan.dropped_invalid)} 点` : ''}）`).join(' / '),
        scale: quantization.scale.join(' / '),
        offset: quantization.offset.join(' / '),
        intensity: scanRanges.some(scan => range(scan.intensity) !== summary)
            ? scanRanges.map(scan => `${name(scan)} ${range(scan.intensity)}`).join(' / ') : summary,
        dropped: dropped_elements.join('、') || 'なし',
        images: `${format(images)} 件`,
        warnings: warnings?.join(' / ') || 'なし',
    };
    for (const field of details.querySelectorAll('[data-field]')) {
        field.textContent = values[field.dataset.field];
    }
}

const comparePanel = createComparePanel({
    $, loader: new CopcLoader({ workerUrls: loader.workerUrls, lazyWorkers: true }),
    getSource: getDatasetSource, readHeader: readDatasetHeader,
    renderE57: meta => renderE57Info($('compareE57'), meta),
    registry: overlayRegistry, loaderA: loader, getView: () => view, requestRender, onProgress: updateStatus,
});

function datasetRevision(info) {
    const { revision, size, lastModified, etag } = withPointCloudRevision(info);
    return etag ? revision : `${revision} ／ サイズ ${size == null ? '不明' : `${size.toLocaleString()} B`} ／ 更新時刻 ${lastModified ?? '不明'}`;
}

async function openDataset(descriptor, label, datasetKey, companions) {
    datasetInfo = { name: descriptor.url ?? label, datasetKey, lastModified: descriptor.file?.lastModified };
    datasetStartedAt = performance.now();
    const version = ++datasetVersion;
    northIndicator.setNorth(null);
    pluginPointCloud = null;
    pluginHost.notifyDataChange();
    initialDisplayPending = !lost;
    resumeInitialOrb = lost;
    statusOrb.setVisible(initialDisplayPending);
    if (!lost) releaseControls.splash.start();
    currentDatasetId = null;
    currentPackage = null;
    packageVerification?.abort();
    packageVerification = null;
    $('packageInfo').hidden = true;
    $('packageOpeningStatus').textContent = '';
    $('packageVerifyStatus').textContent = '';
    $('verifyPackageCopc').disabled = false;
    void deliverPanel.setPackage(null);
    deliverPanel.setShareDataset(null);
    deliverPanel.showShareResolution([]);
    comparePanel.setA(null);
    currentCompanions?.dispose();
    currentCompanions = companions;
    loader.close();
    view?.dispose();
    view = null;
    currentSource = null;
    firstRenderMs = null;
    statusMessage = '読み込み中…';
    trajectoryMessage = '';
    colorOverride = false;
    setColorMode('rgb');
    clearTrajectory();
    noting = false;
    notes.clear();
    photos.clear();
    mesh.clear();
    const showDesign = designPanel.beginDataset();
    differencePanel.beginDataset();
    volumePanel.beginDataset();
    clearMeasurements();
    clearProfile();
    $('infoSource').textContent = label;
    $('infoRevision').textContent = '—';
    $('infoPoints').textContent = '—';
    $('infoE57').hidden = true;
    $('pickInfo').textContent = '表示点をクリックすると元座標と深さを確認できます。';
    requestRender();
    let openingPackage = false;
    try {
        let source = await getDatasetSource(descriptor);
        if (version !== datasetVersion) return;
        const extension = descriptor.file?.name ?? new URL(descriptor.url).pathname;
        let pkg = null;
        if (/\.(zip|gep)$/i.test(extension) || await isPackageSource(source)) {
            if (version !== datasetVersion) return;
            openingPackage = true;
            $('packageOpeningStatus').textContent = 'パッケージを開いています。';
            pkg = await openPackage(source);
            if (version !== datasetVersion) return;
            openingPackage = false;
            $('packageOpeningStatus').textContent = '';
            const packedCompanions = packageCompanions(pkg);
            if (version !== datasetVersion) {
                packedCompanions.dispose();
                return;
            }
            companions.dispose();
            currentCompanions = companions = packedCompanions;
            source = pkg.pointCloud;
            datasetKey = `package:${pkg.manifest.packageId}`;
        }
        if (version !== datasetVersion) return;
        currentSource = source;
        const { header, wkt, meta, valid, bounds, displayBounds, frame, epsgCode, linearUnit,
            dataset, datasetKey: resolvedKey } = await readDatasetHeader(loader, source, companions, datasetKey);
        if (version !== datasetVersion) return;
        datasetInfo.datasetKey = resolvedKey;
        datasetInfo.copcSha256 = pkg?.pointCloud.copcSha256 ?? meta?.copc_sha256 ?? meta?.copcSha256;
        const { min, max } = displayBounds;
        const northCenter = [min[0] / 2 + max[0] / 2, min[1] / 2 + max[1] / 2];
        const north = computeNorth({ wkt, epsgCode, frame, geoOrigin: meta?.geo_origin, center: northCenter });
        northIndicator.setNorth(north);
        pluginPointCloud = { id: recordDatasetKey(resolvedKey) ?? null, bounds: displayBounds,
            hasCrs: Boolean(wkt || epsgCode || frame === 'local-enu'), north };
        const center = validTriple(meta?.center_offset)
            ? meta.center_offset : min.map((value, i) => (value + max[i]) / 2);
        const metaMin = meta?.bbox_original?.min?.[2];
        const metaMax = meta?.bbox_original?.max?.[2];
        const elevationRange = !valid && Number.isFinite(metaMin) && Number.isFinite(metaMax) && metaMin <= metaMax
            ? [metaMin, metaMax] : [min[2], max[2]];
        view = new CopcRenderer({
            scene, camera, renderer: webgl, loader, centerOffset: center, elevationRange,
            onNeedRender: requestRender,
        });
        updateProfileDepth();
        updateProfileControls();
        view.setColorMode($('elevation').getAttribute('aria-pressed') === 'true' ? 'elevation' : 'rgb');
        view.setPointSize(Number($('pointSize').value));
        nextTraversal = 0;
        applyBudget();
        resetView();
        $('infoPoints').textContent = format(header.pointCount);
        if (header.pointCount === 0) finishInitialDisplay();
        $('infoRevision').textContent = datasetRevision(getDatasetInfo());
        renderE57Info($('infoE57'), meta);
        if (statusMessage === '読み込み中…') statusMessage = '';
        const trajectoryJson = companions.getJson('trajectory.json');
        loadTrajectory(trajectoryJson, center, version);
        const radius = view.sphere.radius;
        const isCurrent = () => version === datasetVersion;
        const previousNoteKey = dataset && `url:${descriptor.url}`;
        const restoreNotes = (annotations, error) => notes.restore(datasetInfo.datasetKey, center, displayBounds,
            Math.max(radius * 0.008, 0.3), meta?.source_file ?? label, previousNoteKey, annotations, error);
        const coordinates = { bounds, wkt, frame, epsgCode, linearUnit };
        if (pkg) {
            showDesign({ ...coordinates, center });
            void companions.getAnnotations().then(annotations => {
                if (isCurrent()) restoreNotes(annotations);
            }).catch(error => {
                if (isCurrent()) restoreNotes(null, error);
            });
            void companions.getLandXml().then(designFile => {
                if (isCurrent() && designFile) showDesign({ ...coordinates, center }, designFile);
            }).catch(error => {
                if (isCurrent()) $('designStatus').textContent = `設計を読み込めません（${error.message}）。パッケージを開き直すと再取得できます。`;
            });
        } else {
            restoreNotes();
            showDesign({ ...coordinates, center }, companions.getLandXml?.());
        }
        photos.load(companions, trajectoryJson, meta, center, displayBounds, Math.max(radius * 0.012, 0.4), isCurrent);
        mesh.load(companions, center, isCurrent);
        comparePanel.setA({ ...getDatasetInfo(), ...coordinates, pointCount: header.pointCount });
        currentDatasetId = dataset;
        deliverPanel.setShareDataset(dataset);
        if (pkg) {
            currentPackage = pkg;
            $('packageInfo').hidden = false;
            $('packageId').textContent = pkg.manifest.packageId;
            const formatVersion = pkg.manifest.formatVersion;
            $('packageVersion').textContent = formatVersion > FORMAT_VERSION ? `${formatVersion}（新しい形式）` : formatVersion;
            const manifestStatus = pkg.manifestVerified ? 'manifest の SHA-256 を照合済み' : 'manifest 自体の照合はできません';
            const deferred = pkg.deferredEntries.length ? ' 写真・大容量ファイル・原本には未照合のものがあります。取得時または明示操作で照合します。' : '';
            const unsupported = pkg.unsupportedEntries.length
                ? ` 未対応の圧縮方式で照合できないファイルがあります（${pkg.unsupportedEntries.join('、')}）。` : '';
            $('packageVerification').textContent = `${manifestStatus}。小さい付随ファイルは SHA-256、COPC はヘッダーと階層を照合済み。${deferred}${unsupported}`;
            $('verifyPackageCopc').textContent = pkg.deferredEntries.length ? 'COPC と未照合のファイルを照合' : 'COPC 全体を照合';
            void deliverPanel.setPackage(pkg);
        }
        return true;
    } catch (error) {
        if (version === datasetVersion) {
            if (openingPackage) $('packageOpeningStatus').textContent = `パッケージを開けません（${error.message}）`;
            northIndicator.setNorth(null);
            pluginPointCloud = null;
            pluginHost.notifyDataChange();
            comparePanel.setA(null);
            finishInitialDisplay();
            reportSourceError(`COPC を開けません（${error.message}）`);
        }
    }
}

$('verifyPackageCopc').addEventListener('click', async () => {
    const pkg = currentPackage;
    if (!pkg || packageVerification) return;
    const controller = packageVerification = new AbortController();
    const button = $('verifyPackageCopc');
    const status = $('packageVerifyStatus');
    button.disabled = true;
    status.textContent = 'SHA-256 を計算中です。';
    try {
        await pkg.verifyDeferred(controller.signal);
        if (packageVerification === controller) {
            const checked = pkg.deferredEntries.length
                ? 'COPC と取得可能な未照合ファイルの SHA-256 が一致しました。'
                : 'COPC 全体の SHA-256 が一致しました。';
            const unavailable = [
                !pkg.manifestVerified && 'manifest',
                ...pkg.unsupportedEntries,
            ].filter(Boolean);
            status.textContent = checked + (unavailable.length
                ? ` 照合できない項目があります（${unavailable.join('、')}）。` : '');
        }
    } catch (error) {
        if (packageVerification === controller) status.textContent = error.message;
    } finally {
        if (packageVerification === controller) {
            packageVerification = null;
            button.disabled = false;
        }
    }
});

function reportSourceError(message) {
    statusMessage = message;
    updateStatus();
}

const openUrl = (value, open = openDataset, reportError = reportSourceError) => {
    let url;
    try {
        url = new URL(value, location.href).href;
    } catch (error) {
        reportError(`URL が無効です（${error.message}）`);
        return false;
    }
    return open({ type: 'http', url }, value, `url:${url}`, urlCompanions(url));
};
const openFile = (file, files, open = openDataset) => open({ type: 'file', file }, file.name,
    `${files ? 'folder' : 'file'}:${file.name}:${file.size}`, files ? folderCompanions(files, file.name) : fileCompanions);

const isCopc = name => /\.copc\.laz$/i.test(name);

controls.addEventListener('change', () => {
    scheduleTraversal();
    requestRender();
});
function syncPixelRatio() {
    const ratio = Math.min(devicePixelRatio, 2);
    if (ratio === webgl.getPixelRatio()) return;
    webgl.setPixelRatio(ratio);
    scheduleTraversal();
    requestRender();
}
new ResizeObserver(() => {
    const { clientWidth, clientHeight } = gl;
    if (!clientWidth || !clientHeight) return;
    webgl.setSize(clientWidth, clientHeight);
    camera.aspect = clientWidth / clientHeight;
    camera.updateProjectionMatrix();
    scheduleTraversal();
    requestRender();
}).observe(gl);

webgl.domElement.addEventListener('webglcontextlost', event => {
    event.preventDefault();
    lost = true;
    const resume = initialDisplayPending || resumeInitialOrb;
    finishInitialDisplay();
    resumeInitialOrb = resume;
    if (frame !== null) cancelAnimationFrame(frame);
    frame = null;
    updateStatus();
});
webgl.domElement.addEventListener('webglcontextrestored', () => {
    lost = false;
    updateStatus();
    nextTraversal = 0;
    scheduleTraversal();
    requestRender();
});

const conversionStages = {
    queued: '変換待ち', staging: '準備中', e57: 'E57 変換', converting: '変換中', verifying: '検証中', companions: '付帯データを変換中',
};
const conversionUnavailable = '自動変換は補助サーバー（server.py）経由でのみ利用できます';

async function startConversion(body) {
    let response, result;
    try {
        response = await apiFetch('/api/convert', { method: 'POST', body, redirect: 'error' });
        if ([404, 405, 501].includes(response.status)) throw new Error();
        result = await response.json();
        if (typeof result?.ok !== 'boolean') throw new Error();
    } catch {
        throw new Error(conversionUnavailable);
    }
    if (!response.ok || !result.ok) throw new Error(result.error || `HTTP ${response.status}`);
    return result;
}

const conversionInputs = [$('convertFiles'), $('compareConvertFiles')];

async function convertFiles(input, finish) {
    if (input.matches(':disabled') || !input.files.length) return;
    const body = new FormData();
    for (const file of input.files) body.append('files', file);
    input.value = '';
    for (const control of conversionInputs) control.disabled = true;
    conversionMessage = '変換するファイルを送信中…';
    updateStatus();
    const polling = new AbortController();
    try {
        let result = await startConversion(body);
        const endpoint = `/api/jobs/${encodeURIComponent(result.job)}`;
        if (result.state === 'running') {
            cancelConversionJob = async () => {
                conversionCancelling = true;
                updateStatus();
                try {
                    const response = await apiFetch(endpoint, { method: 'DELETE' });
                    if (polling.signal.aborted || response.status === 404) return;
                    if (!response.ok) throw new Error(`HTTP ${response.status}`);
                    polling.abort();
                    conversionMessage = '変換を中止しました。';
                    updateStatus();
                } catch (error) {
                    if (!polling.signal.aborted) {
                        conversionMessage = `変換を中止できませんでした（${error.message}）`;
                        updateStatus();
                    }
                } finally {
                    if (!polling.signal.aborted) {
                        conversionCancelling = false;
                        updateStatus();
                    }
                }
            };
        }
        while (result.state === 'running') {
            conversionMessage = `${conversionStages[result.stage] ?? '準備中'}（${Math.floor(result.elapsed_seconds ?? 0)} 秒）`;
            updateStatus();
            await new Promise(resolve => setTimeout(resolve, 2000));
            polling.signal.throwIfAborted();
            const response = await apiFetch(endpoint, { cache: 'no-store', signal: polling.signal });
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            result = await response.json();
        }
        if (result.error === 'cancelled') {
            conversionMessage = '変換を中止しました。';
        } else {
            if (result.state !== 'done') throw new Error(result.error || '変換ジョブが見つかりません');
            conversionMessage = ['変換が完了しました。', ...(result.warnings ?? [])].join(' / ');
            finish(result.dataset.copc_url);
        }
    } catch (error) {
        if (!polling.signal.aborted) conversionMessage = error.message;
    } finally {
        polling.abort();
        cancelConversionJob = null;
        conversionCancelling = false;
        for (const control of conversionInputs) control.disabled = false;
        updateStatus();
    }
}

function openFolder(files, open, reportError) {
    for (const [path, file] of files) {
        if (!path.includes('/') && isCopc(path)) {
            openFile(file, files, open);
            return;
        }
    }
    reportError('フォルダに COPC ファイル（*.copc.laz）が見つかりません。');
}

function bindDatasetInputs({ form, url, fileInput, folderButton, folderInput, conversionInput, bindOpen, reportError = reportSourceError }) {
    form.addEventListener('submit', event => {
        event.preventDefault();
        openUrl(url.value.trim(), bindOpen(), reportError);
    });
    conversionInput.addEventListener('change', () => {
        const finish = bindOpen({ conversion: true });
        convertFiles(conversionInput, value => {
            if (openUrl(value, finish, reportError) !== false) url.value = value;
        });
    });
    fileInput.addEventListener('click', async event => {
        if (!window.showOpenFilePicker) return;
        const finish = bindOpen();
        event.preventDefault();
        try {
            // File System Access returns a handle. Its File uses the same range source as the input.
            const [handle] = await window.showOpenFilePicker({
                types: [{ description: '点群', accept: { 'application/octet-stream': ['.laz', '.las'] } },
                    ...(fileInput.id === 'copcFile' ? [{ description: 'パッケージ', accept: { 'application/zip': ['.zip', '.gep'] } }] : [])],
            });
            openFile(await handle.getFile(), undefined, finish);
        } catch (error) {
            if (error.name === 'AbortError') return;
            try {
                fileInput.showPicker();
            } catch {
                reportError(`ファイルを開けません（${error.message}）`);
            }
        }
    });
    fileInput.addEventListener('change', event => {
        const file = event.target.files[0];
        if (file) openFile(file, undefined, bindOpen());
        event.target.value = '';
    });
    folderButton.addEventListener('click', async () => {
        if (typeof window.showDirectoryPicker !== 'function') {
            folderInput.click();
            return;
        }
        const finish = bindOpen();
        try {
            const directory = await window.showDirectoryPicker();
            const files = new Map();
            for await (const entry of directory.values()) {
                if (entry.kind === 'file') {
                    files.set(entry.name, await entry.getFile());
                } else {
                    for await (const child of entry.values()) {
                        if (child.kind === 'file') files.set(`${entry.name}/${child.name}`, await child.getFile());
                    }
                }
            }
            openFolder(files, finish, reportError);
        } catch (error) {
            if (error.name !== 'AbortError') reportError(`フォルダを開けません（${error.message}）`);
        }
    });
    folderInput.addEventListener('change', event => {
        const input = event.target;
        const files = new Map(Array.from(input.files, file =>
            [file.webkitRelativePath.split('/').slice(1).join('/'), file]));
        input.value = '';
        openFolder(files, bindOpen(), reportError);
    });
}

bindDatasetInputs({
    form: $('sourceForm'), url: $('copcUrl'), fileInput: $('copcFile'),
    folderButton: $('btnFolder'), folderInput: $('copcFolder'), conversionInput: $('convertFiles'),
    bindOpen: () => openDataset,
});
bindDatasetInputs({
    form: $('compareSourceForm'), url: $('compareUrl'), fileInput: $('compareFile'),
    folderButton: $('compareFolderButton'), folderInput: $('compareFolder'), conversionInput: $('compareConvertFiles'),
    reportError(message) {
        reportSourceError(message);
        comparePanel.setLoadStatus(message);
    },
    bindOpen({ conversion = false } = {}) {
        const aVersion = datasetVersion;
        const generation = comparePanel.generation();
        return (descriptor, label, key, companions) => {
            if (generation === comparePanel.generation()) {
                return comparePanel.openB(descriptor, label, key, companions);
            }
            companions.dispose();
            if (conversion && aVersion !== datasetVersion) {
                $('compareConversionNotice').textContent = '時期Aが切り替わったため、時期Bの変換結果を開きませんでした。';
            }
            return false;
        };
    },
});

$('budget').addEventListener('change', applyBudget);
const backgroundSelect = $('viewBackground');
const backgroundStorageKey = 'genba.viewBackground';
try {
    const saved = window.GenbaNotes.readStorage(localStorage, backgroundStorageKey);
    if (Array.from(backgroundSelect.options).some(option => option.value === saved)) {
        backgroundSelect.value = saved;
    }
} catch {
    // Storage can be unavailable, for example in embedded viewers.
}
gl.dataset.background = backgroundSelect.value;
comparePanel.setBackground(backgroundSelect.value);
backgroundSelect.addEventListener('change', () => {
    gl.dataset.background = backgroundSelect.value;
    comparePanel.setBackground(backgroundSelect.value);
    try {
        localStorage.setItem(backgroundStorageKey, backgroundSelect.value);
    } catch {
        // The background still changes for the current page.
    }
});

try {
    edlCheckbox.checked = window.GenbaNotes.readStorage(localStorage, EDL_STORAGE_KEY) !== 'false';
} catch {
    // Storage can be unavailable in embedded viewers.
}
edlCheckbox.addEventListener('change', () => {
    try {
        localStorage.setItem(EDL_STORAGE_KEY, String(edlCheckbox.checked));
    } catch {
        // The checkbox still applies for the current page.
    }
    requestRender();
});

$('pointSize').addEventListener('input', event => {
    $('pointSizeVal').value = event.target.value;
    view?.setPointSize(Number(event.target.value));
    requestRender();
});
for (const mode of ['rgb', 'elevation']) {
    $(mode).addEventListener('click', () => {
        colorOverride = true;
        setColorMode(mode);
    });
}
$('chkTraj').addEventListener('change', event => {
    trajectory.visible = event.target.checked;
    requestRender();
});
$('btnReset').addEventListener('click', resetView);
const measureColor = 0x0071e3;
const meters = value => `${value.toFixed(3)} m`;
const signedMeters = value => `${value < 0 ? '' : '+'}${meters(value)}`;
const coordinate = ([e, n, u]) => `平面直角 X（北距）= ${meters(n)} / Y（東距）= ${meters(e)} / 標高 = ${meters(u)}`;

const notes = createNotes({ $, scene, requestRender, coordinate });
const photos = createPhotos({ $, registry: overlayRegistry, camera, requestRender });
const mesh = createMesh({ $, registry: overlayRegistry, requestRender });
const pluginHost = createPluginHost({
    getMetadata: () => {
        const surface = designPanel.surface;
        const { sha256, diagnosis } = designPanel.state;
        return { pointCloud: pluginPointCloud ?? null, design: surface?.bounds ? {
            id: sha256 || null, bounds: surface.bounds, hasCrs: Boolean(diagnosis?.inputCode || diagnosis?.inputFrame?.horizontalName),
        } : null };
    },
    registerOverlay: pluginOverlayView({ registry: overlayRegistry, controls: $('pluginOverlays'),
        requestRender, getCenter: () => view?.centerOffset }),
    reportError: reason => {
        const message = document.createElement('p');
        message.textContent = reason;
        $('pluginOverlays').append(message);
    },
});
const designPanel = createDesignPanel({ $, registry: overlayRegistry, requestRender, onSelection: () => {
    deliverPanel?.updateShareDesign();
    pluginHost.notifyDataChange();
} });
const northIndicator = createNorthIndicator({ $, registry: overlayRegistry, requestRender });
const differencePanel = createDifferencePanel({
    $, designPanel, getView: () => view, getCameraState, snapshotFrustum, getDatasetInfo, requestRender, loader,
    openJobs: () => selectWorkTab(workTabs.find(tab => tab.id === 'deliver')),
});

const volumePanel = createVolumePanel({
    $, scene, designPanel, getView: () => view, loader, getDatasetInfo, requestRender,
});

function getCameraState() {
    return { position: camera.position.toArray(), quaternion: camera.quaternion.toArray(),
        fov: camera.fov, aspect: camera.aspect, zoom: camera.zoom };
}

function snapshotFrustum() {
    camera.updateMatrixWorld();
    const matrix = new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    const frustum = new THREE.Frustum().setFromProjectionMatrix(matrix);
    return { planes: frustum.planes.map(({ normal, constant }) => ({ normal: normal.toArray(), constant })),
        ...getCameraState() };
}

function updateMeasurePanel() {
    $('measureCurrent').textContent = pendingMeasurement ? `点1：${coordinate(pendingMeasurement.original)}`
        : measuring ? '点1を選択してください。' : '計測を有効にして点群をクリックしてください。';
    $('btnMeasureClear').disabled = !pendingMeasurement && !measurements.size && !measureRequest;
}

function removeMeasureObject(object) {
    measureGroup.remove(object);
    object.geometry.dispose();
    object.material.dispose();
}

function cancelMeasureRequest() {
    measureRequest?.abort();
    measureRequest = null;
}

function clearMeasurements() {
    measureMessage = '';
    cancelMeasureRequest();
    pointerStart = null;
    for (const object of [...measureGroup.children]) removeMeasureObject(object);
    pendingMeasurement = null;
    measurements.clear();
    measureNumber = 0;
    $('measureList').replaceChildren();
    updateMeasurePanel();
    updateStatus();
    requestRender();
}

function addMeasurementPoint(original) {
    const position = new THREE.Vector3(...toScene(...original, view.centerOffset));
    const radius = Math.max(view.sphere.radius * 0.008, 0.3);
    const marker = new THREE.Mesh(new THREE.SphereGeometry(radius, 16, 12),
        new THREE.MeshBasicMaterial({ color: measureColor }));
    marker.position.copy(position);
    measureGroup.add(marker);
    if (!pendingMeasurement) {
        pendingMeasurement = { original, marker };
    } else {
        const first = pendingMeasurement;
        const result = betweenOriginal(first.original, original);
        const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints([first.marker.position, position]),
            new THREE.LineBasicMaterial({ color: measureColor }));
        measureGroup.add(line);

        const item = document.createElement('li');
        const rows = [
            `計測 ${++measureNumber}`,
            `点1：${coordinate(first.original)}`,
            `点2：${coordinate(original)}`,
            `ΔE = ${signedMeters(result.dEast)} / ΔN = ${signedMeters(result.dNorth)} / 高低差 = ${signedMeters(result.dUp)}`,
            `水平距離 = ${meters(result.horizontal)} / 3D 距離 = ${meters(result.distance3d)}`,
        ];
        for (const value of rows) {
            const row = document.createElement('div');
            row.textContent = value;
            item.append(row);
        }
        const remove = document.createElement('button');
        remove.className = 'btn';
        remove.type = 'button';
        remove.textContent = '削除';
        remove.addEventListener('click', () => {
            for (const object of [first.marker, marker, line]) removeMeasureObject(object);
            measurements.delete(item);
            item.remove();
            updateMeasurePanel();
            requestRender();
        });
        item.append(remove);
        $('measureList').append(item);
        measurements.set(item, { a: first.original, b: original, result });
        pendingMeasurement = null;
    }
    updateMeasurePanel();
    requestRender();
}

function updatePickModes() {
    pointerStart = null;
    if (!measuring) {
        cancelMeasureRequest();
        measureMessage = '';
    }
    $('btnPick').setAttribute('aria-pressed', picking);
    $('btnMeasure').setAttribute('aria-pressed', measuring);
    $('btnNote').setAttribute('aria-pressed', noting);
    if (!noting) notes.cancelPick();
    gl.classList.toggle('measuring', picking || measuring || profileSelecting || noting);
    updateProfileControls();
    updateMeasurePanel();
    updateStatus();
}

async function measureAt(x, y) {
    if (measureRequest) return;
    const request = measureRequest = new AbortController();
    updateMeasurePanel();
    updateStatus();
    try {
        const hit = await view.pickDetail(x, y, 10, { signal: request.signal });
        if (request.signal.aborted) return;
        measureMessage = hit ? '' : '付近に点がありません。';
        if (hit) addMeasurementPoint(hit.original);
    } catch (error) {
        if (!request.signal.aborted && error.name !== 'AbortError') {
            measureMessage = `詳細ピックに失敗しました（${error.message}）`;
        }
    } finally {
        if (measureRequest === request) {
            measureRequest = null;
            updateMeasurePanel();
            updateStatus();
        }
    }
}

function updateProfileDepth() {
    const maxDepth = view ? loader.maxDepth : -1;
    const select = $('profileDepth');
    const oldMax = select.options.length - 1;
    if (oldMax === maxDepth) return;
    const oldDepth = Number(select.value);
    select.replaceChildren(...Array.from({ length: maxDepth + 1 }, (_, i) => new Option(i, i)));
    if (maxDepth >= 0) select.value = oldDepth === oldMax || oldMax < 0 ? maxDepth : Math.min(oldDepth, maxDepth);
}

function updateProfileControls() {
    $('profileCsv').disabled = !sectionResult?.points.length;
    const custom = $('profileMode').value === 'custom';
    $('profileTrajectory').disabled = !profileTrajectoryLine;
    $('profileTrajectoryStatus').textContent = profileTrajectoryReason;
    $('profilePick').disabled = !view || !custom;
    $('profilePick').setAttribute('aria-pressed', profileSelecting);
    $('profileDepthLabel').hidden = $('profileStage').value !== '2';
    const unavailable = !view || (custom ? profileEndpoints.length !== 2 : !profileTrajectoryLine);
    const fullDetailRunning = profileRequest?.stage === 3;
    $('profileRun').disabled = unavailable || fullDetailRunning;
    $('profileStage3').disabled = unavailable || fullDetailRunning;
    $('profileStage3Cancel').hidden = !fullDetailRunning;
    $('profileStage3Cancel').disabled = !!profileRequest?.signal.aborted;
    $('profileLineStatus').textContent = custom
        ? profilePickRequest ? '詳細ピック中…'
            : profileSelecting ? `点${profileEndpoints.length + 1}を選択してください。`
                : profileEndpoints.length === 2 ? '端点を2点選択済み' : '端点を選択してください。'
        : '';
    profileGroup.visible = custom;
}

function clearProfileEndpoints() {
    profileEndpoints = [];
    for (const object of [...profileGroup.children]) {
        profileGroup.remove(object);
        object.geometry.dispose();
        object.material.dispose();
    }
    requestRender();
}

function stopProfilePicking() {
    if (!profileSelecting) return;
    profileSelecting = false;
    profilePickRequest?.abort();
    profilePickRequest = null;
    if (profileEndpoints.length < 2) clearProfileEndpoints();
}

function clearProfile() {
    profileRequest?.abort();
    profileRequest = null;
    stopProfilePicking();
    clearProfileEndpoints();
    profileTrajectoryLine = null;
    profileTrajectoryReason = '軌跡がありません。';
    $('profileMode').value = 'custom';
    profileResult = sectionResult = profileSummary = null;
    $('profileExportStatus').textContent = '';
    $('profileStatus').textContent = $('profileSummary').textContent = '';
    profilePlot.show(null);
    $('profileEmpty').hidden = false;
    updateProfileDepth();
    updatePickModes();
}

async function selectProfileEndpoint(x, y) {
    if (profilePickRequest) return;
    const request = profilePickRequest = new AbortController();
    updateProfileControls();
    $('profileStatus').textContent = '';
    try {
        const hit = await view.pickDetail(x, y, 10, { signal: request.signal });
        request.signal.throwIfAborted();
        if (!hit) {
            $('profileStatus').textContent = '付近に点がありません。';
            return;
        }
        const point = toScene(...hit.original, view.centerOffset);
        const first = profileEndpoints[0];
        if (first && first[0] === point[0] && first[2] === point[2]) {
            $('profileStatus').textContent = '水平位置が異なる2点を選択してください。';
            return;
        }
        profileEndpoints.push(point);
        const radius = Math.max(view.sphere.radius * 0.008, 0.3);
        const marker = new THREE.Mesh(new THREE.SphereGeometry(radius, 16, 12),
            new THREE.MeshBasicMaterial({ color: 0xff9500 }));
        marker.position.fromArray(point);
        profileGroup.add(marker);
        if (profileEndpoints.length === 2) {
            profileGroup.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(
                profileEndpoints.map(p => new THREE.Vector3().fromArray(p))),
                new THREE.LineBasicMaterial({ color: 0xff9500 })));
            profileSelecting = false;
        }
        requestRender();
    } catch (error) {
        if (!request.signal.aborted) $('profileStatus').textContent = `詳細ピックに失敗しました（${error.message}）`;
    } finally {
        if (profilePickRequest === request) {
            profilePickRequest = null;
            updatePickModes();
        }
    }
}

async function runProfile({ mode = $('profileMode').value, stage = Number($('profileStage').value),
    depth = Number($('profileDepth').value), halfWidth = $('profileWidth').valueAsNumber } = {}) {
    if (stage === 3 && profileRequest?.stage === 3) return;
    profileRequest?.abort();
    const request = profileRequest = new AbortController();
    request.stage = stage;
    updateProfileControls();
    const { signal } = request;
    const status = $('profileStatus');
    try {
        if (!view) throw new Error('点群が読み込まれていません。');
        if (!Number.isFinite(halfWidth) || halfWidth < 0) throw new Error('帯幅を0以上の数値で指定してください。');
        if (![1, 2, 3].includes(stage)) throw new Error('段1、段2、段3のいずれかを指定してください。');
        if (stage === 2 && (!Number.isInteger(depth) || depth < 0 || depth > loader.maxDepth)) {
            throw new Error('有効な深さを指定してください。');
        }
        const line = mode === 'trajectory' ? profileTrajectoryLine : mode === 'custom' ? profileEndpoints.slice() : null;
        if (!line || line.length < 2) throw new Error('断面ラインを指定してください。');

        status.textContent = request.progress = stage === 1 ? '表示点を走査中…' : '対象ノードを検索中…';
        updateStatus();
        const pointCloud = getDatasetInfo();
        const displayStats = stage === 1 ? view.getStats() : null;
        const sampled = await extractProfile({ view, loader, mode, line, stage, depth, halfWidth, signal,
            partialOnAbort: stage === 3,
            onProgress(done, total) {
                const label = stage === 3 ? '処理ノード' : '取得済みノード';
                if (profileRequest === request) status.textContent = request.progress = `${label} ${format(done)} / ${format(total)}`;
            },
        });
        if (profileRequest !== request || !request.userCancelled) signal.throwIfAborted();
        const { referencedCount, sampledCount, thinned, length, points, complete, processedNodes, totalNodes } = sampled;
        sectionResult = buildSectionResult({ pointCloud, mode, line, stage, depth, halfWidth, sampled, displayStats });
        profileResult = sampled;
        $('profileExportStatus').textContent = '';
        profileSummary = { mode, stage, depth: stage === 2 ? depth : null, halfWidth,
            referencedCount, sampledCount, thinned, length };
        if (stage === 3) Object.assign(profileSummary, {
            complete, processedNodes, totalNodes, displayedCount: points.length,
        });
        const method = stage === 3
            ? `段3 全詳細・${complete ? '完了' : '途中結果'}（処理ノード ${format(processedNodes)}/${totalNodes === null ? '未確定' : format(totalNodes)}）`
            : stage === 2 ? `段2 視点非依存・深さ ${depth}` : '段1 即時・表示 LOD に依存';
        let thinning = '間引きなし';
        if (thinned) {
            thinning = stage === 3
                ? `表示上限 2,000,000 点により間引き（抽出 ${format(sampledCount)} 点 → 表示 ${format(points.length)} 点）`
                : `間引きあり（表示 ${format(points.length)} 点）`;
        }
        $('profileSummary').textContent = [
            method, mode === 'trajectory' ? '軌跡' : '任意ライン', `帯幅 ±${meters(halfWidth)}`, `参照${stage === 3 ? '（検査）' : ''} ${format(referencedCount)} 点`,
            `抽出 ${format(sampledCount)} 点`,
            thinning,
            `ライン長 ${meters(length)}`,
        ].join(' / ');
        if (stage !== 2) status.textContent = '';
        profilePlot.show({ points: sectionResult.points, length });
        $('profileEmpty').hidden = true;
        return { ...profileSummary };
    } catch (error) {
        if (!signal.aborted) status.textContent = error.message;
        throw error;
    } finally {
        if (profileRequest === request) {
            profileRequest = null;
            updateProfileControls();
            updateStatus();
        }
    }
}

function abortProfileForLineChange() {
    if (profileRequest?.stage !== 3) return;
    profileRequest.abort();
    profileRequest = null;
    $('profileStatus').textContent = '';
    updateStatus();
}

$('profileMode').addEventListener('change', () => {
    abortProfileForLineChange();
    stopProfilePicking();
    updatePickModes();
    requestRender();
});
$('profileCsv').addEventListener('click', () => {
    if (sectionResult?.points.length) downloadResult(sectionResult, $('profileExportStatus'));
});
$('profileStage').addEventListener('change', updateProfileControls);
$('profilePick').addEventListener('click', () => {
    if (profileSelecting) {
        stopProfilePicking();
    } else {
        abortProfileForLineChange();
        clearProfileEndpoints();
        profileSelecting = true;
        picking = measuring = noting = false;
    }
    $('profileStatus').textContent = '';
    updatePickModes();
});
$('profileRun').addEventListener('click', () => { runProfile().catch(() => {}); });
$('profileStage3').addEventListener('click', () => { runProfile({ stage: 3 }).catch(() => {}); });
function cancelProfileStage3() {
    if (profileRequest?.stage !== 3 || profileRequest.signal.aborted) return;
    profileRequest.userCancelled = true;
    profileRequest.abort();
    updateProfileControls();
    updateStatus();
}
$('profileStage3Cancel').addEventListener('click', cancelProfileStage3);
$('cancelProfileConcurrent').addEventListener('click', cancelProfileStage3);
$('cancelConversion').addEventListener('click', () => {
    if (cancelConversionJob) cancelConversionJob();
    else cancelProfileStage3();
});

$('btnMeasureClear').addEventListener('click', clearMeasurements);
$('btnPick').addEventListener('click', () => {
    picking = !picking;
    if (picking) {
        measuring = noting = false;
        stopProfilePicking();
    }
    updatePickModes();
});
$('btnMeasure').addEventListener('click', () => {
    measuring = !measuring;
    if (measuring) {
        picking = noting = false;
        stopProfilePicking();
    }
    updatePickModes();
});
$('btnNote').addEventListener('click', () => {
    noting = !noting;
    if (noting) {
        measuring = picking = false;
        stopProfilePicking();
        $('noteStatus').textContent = '注釈を付ける点をクリックしてください。';
    }
    updatePickModes();
});
webgl.domElement.addEventListener('pointerdown', event => {
    pointerStart = event.button === 0 ? [event.clientX, event.clientY] : null;
});
webgl.domElement.addEventListener('pointercancel', () => { pointerStart = null; });
webgl.domElement.addEventListener('click', event => {
    const start = pointerStart;
    pointerStart = null;
    if (!view || !start
        || Math.hypot(event.clientX - start[0], event.clientY - start[1]) > 4) return;
    const bounds = webgl.domElement.getBoundingClientRect();
    const x = 2 * (event.clientX - bounds.left) / bounds.width - 1;
    const y = 1 - 2 * (event.clientY - bounds.top) / bounds.height;
    if (profileSelecting) {
        selectProfileEndpoint(x, y);
        return;
    }
    if (measuring) {
        measureAt(x, y);
        return;
    }
    if (noting) {
        notes.pick(view, x, y);
        return;
    }
    if (!picking) {
        photos.click(x, y);
        return;
    }
    const hit = view.pick(x, y);
    if (!hit) {
        $('pickInfo').textContent = '付近に表示点がありません。';
        return;
    }
    const [e, n, u] = hit.original.map(value => value.toFixed(3));
    $('pickInfo').textContent = `E ${e} / N ${n} / U ${u}（表示 LOD 深さ ${hit.depth}）`;
});

function leaveWorkTab() {
    picking = measuring = noting = false;
    stopProfilePicking();
    if (pendingMeasurement) {
        removeMeasureObject(pendingMeasurement.marker);
        pendingMeasurement = null;
        requestRender();
    }
    profilePlot.cancelPending();
    updatePickModes();
}

deliverPanel = createDeliverPanel({
    $, onProgress: updateStatus, getSharedSurface: () => designPanel.sharedSurface,
    getPackageInputs: () => ({
        results: [sectionResult, volumePanel.hook.state().result, differencePanel.hook.state().result, differencePanel.hook.judgement(),
            comparePanel.hook.state().result, comparePanel.hook.cellsResult()].filter(Boolean),
        annotations: notes.hook.serialize(),
        design: designPanel.originalFile ?? null,
    }),
});

const workTabs = [
    {
        id: 'view', label: 'みる', visible: () => true,
        toolbar: $('viewToolbar'), panel: $('viewPanel'),
        enter() { $('viewLinks').hidden = false; },
        leave() {
            $('viewLinks').hidden = true;
            leaveWorkTab();
        },
    },
    {
        id: 'measure', label: 'はかる', visible: () => true,
        toolbar: $('measureToolbar'), panel: $('measurePanel'),
        enter() {
            updateBudgetDisplay();
            profilePlot.draw();
        },
        leave: leaveWorkTab,
    },
    {
        id: 'compare', label: 'くらべる', visible: () => true,
        toolbar: $('compareToolbar'), panel: $('comparePanel'),
        enter() {},
        leave: leaveWorkTab,
    },
    {
        id: 'deliver', label: 'わたす', visible: () => true,
        toolbar: $('deliverToolbar'), panel: $('deliverPanel'),
        enter: deliverPanel.enter,
        leave: leaveWorkTab,
    },
].filter(tab => tab.visible());

let activeWorkTab;
function selectWorkTab(tab) {
    if (tab === activeWorkTab) return;
    activeWorkTab?.leave();
    activeWorkTab = tab;
    for (const entry of workTabs) {
        const selected = entry === tab;
        entry.button.setAttribute('aria-selected', selected);
        entry.button.tabIndex = selected ? 0 : -1;
        entry.toolbar.hidden = entry.panel.hidden = !selected;
    }
    tab.enter();
}

$('shareNoticeButton').addEventListener('click', () => {
    selectWorkTab(workTabs.find(tab => tab.id === 'deliver'));
    $('shareResolution').scrollIntoView({ block: 'start' });
});

for (const [index, tab] of workTabs.entries()) {
    const button = tab.button = document.createElement('button');
    button.type = 'button';
    button.id = `tab-${tab.id}`;
    button.className = 'seg-btn';
    button.textContent = tab.label;
    button.setAttribute('role', 'tab');
    button.setAttribute('aria-controls', tab.panel.id);
    button.addEventListener('click', () => selectWorkTab(tab));
    button.addEventListener('keydown', event => {
        const last = workTabs.length - 1;
        const nextIndex = {
            ArrowLeft: (index + last) % workTabs.length,
            ArrowRight: (index + 1) % workTabs.length,
            Home: 0,
            End: last,
        }[event.key];
        if (nextIndex === undefined) return;
        event.preventDefault();
        const next = workTabs[nextIndex];
        selectWorkTab(next);
        next.button.focus();
    });
    $('workTabs').append(button);
}

selectWorkTab(workTabs[0]);
$('btnBudgetSettings').addEventListener('click', () => {
    selectWorkTab(workTabs.find(tab => tab.id === 'view'));
    $('budget').focus();
});

window.__v2 = {
    loader, get renderer() { return view; }, source: () => currentSource, setView, getStats,
    viewState: () => ({ position: camera.position.toArray(), target: controls.target.toArray() }),
    detailPick: async (x, y) => view?.pickDetail(x, y) ?? null,
    profile: {
        sample: runProfile,
        result: () => structuredClone(sectionResult),
        endpoints: () => structuredClone(profileEndpoints),
        data: () => profileResult?.points.map(({ s, h }) => ({ s, h })) ?? [],
        summary: () => profileSummary && { ...profileSummary },
    },
    notes: notes.hook, photos: photos.hook, mesh: mesh.hook, design: designPanel.hook, diff: differencePanel.hook, volume: volumePanel.hook,
    compare: comparePanel.hook,
    overlays: () => overlayRegistry.state(), north: () => northIndicator.state(),
    setOverlayVisible: (id, visible) => overlayRegistry.setVisible(id, visible),
    measureState: () => structuredClone([...measurements.values()]),
};
setInterval(() => {
    syncPixelRatio();
    updateStatus();
}, 500);

async function detectEnvironment() {
    for (let attempt = 0; attempt < 3; attempt++) {
        if (attempt > 0) await new Promise(resolve => setTimeout(resolve, 500));
        try {
            const response = await apiFetch('/api/config');
            if (response.status === 404 || response.status === 405) return { mode: 'static', e57: false };
            if (response.status >= 500) continue;
            if (!response.ok) return { mode: 'unknown', e57: false };

            const config = await response.json();
            if (typeof config?.standalone !== 'boolean') return { mode: 'static', e57: false };
            if (!config.standalone && config.e57 === true) {
                for (const input of conversionInputs) {
                    if (!input.accept.split(',').includes('.e57')) input.accept += ',.e57';
                }
            }
            return { mode: config.standalone ? 'standalone' : 'server', e57: !config.standalone && config.e57 === true };
        } catch (error) {
            if (error instanceof SyntaxError) return { mode: 'static', e57: false };
        }
    }
    return { mode: 'unknown', e57: false };
}

async function openSharedDataset(reference, open) {
    if (isDatasetUrl(reference)) {
        const url = new URL(reference, location.href);
        if (!['http:', 'https:'].includes(url.protocol)) throw new Error('HTTP または HTTPS の URL を指定してください。');
        return openUrl(reference, open);
    }
    const { id, directory } = datasetLocation(reference);
    let file;
    try {
        const meta = await requestJson(`${directory}meta.json`, { cache: 'no-store' });
        if (!meta || typeof meta !== 'object' || Array.isArray(meta)) throw new Error('meta.json が無効です。');
        file = canonicalCopc(id, meta);
        if (!file) throw new Error('copc_file が無効です。');
    } catch (error) {
        throw new Error(`データセット ${id} の COPC を特定できません（${error.message}）。`);
    }
    const value = directory + encodeURIComponent(file);
    const url = new URL(value, location.href).href;
    return open({ type: 'http', url }, value, `dataset:${id}`, urlCompanions(url));
}

async function openSharedDesign(dataset, reference, isCurrent) {
    const install = designPanel.sharedDesignInstaller();
    const location = datasetLocation(dataset);
    const cache = location.directory.startsWith('/cache/');
    const entries = await requestJson(cache ? '/api/cache' : '/api/datasets', { cache: 'no-store' });
    const files = entries.find(entry => (cache ? entry.key : entry.id) === dataset)?.design_files ?? [];
    if (!files.length) throw new Error('データセットに付随する設計ファイルがありません。');
    const reasons = new Set();
    const matches = [];
    let selected;
    for (const name of files) {
        if (!isCurrent()) return;
        try {
            const response = await fetch(location.directory + encodeURIComponent(name));
            if (!response.ok) throw new Error(`HTTP ${response.status}`);
            const file = new File([await response.blob()], name);
            const design = await loadLandXml(file);
            const candidate = design.surfaces.find(item => item.order === reference.order);
            if (!candidate) reasons.add('指定の順序の Surface がありません。');
            else if (candidate.name !== reference.name) reasons.add('指定の順序の Surface 名が一致しません。');
            else {
                matches.push(name);
                selected ??= { design, candidate };
            }
        } catch (error) {
            reasons.add(`${name} ／ ${error.message}`);
        }
    }
    if (!isCurrent()) return;
    if (matches.length > 1) throw new Error(`複数の設計ファイルに同じ Surface があります（${matches.join('、')}）。`);
    if (!selected) throw new Error([...reasons].join(' ／ '));
    if (!selected.candidate.triangles) throw new Error(selected.candidate.error || '指定の Surface を読み込めません。');
    if (!install(selected.design, reference.order)) throw new Error('別の設計ファイルが選択されました。');
    return `設計を解決しました（${matches[0]} ／ ${reference.order}: ${reference.name}）。`;
}

async function openSharedResult(dataset, reference, opened, isCurrent) {
    const response = await requestJson(`/api/datasets/${encodeURIComponent(dataset)}/results`, { cache: 'no-store' });
    const entry = response.results.find(item => item.kind === reference.kind && item.computedAt === reference.computedAt);
    if (!entry) throw new Error('指定された種類と計算日時の結果がありません。');
    if (!isCurrent()) return;
    if (entry.source === 'package') {
        const { result, judgement } = await requestJson(entry.resultPath);
        if (!isCurrent()) return;
        deliverPanel.showPackageResult(result, judgement);
    } else {
        await deliverPanel.showJob(entry.jobId, isCurrent);
    }
    const current = entry.source === 'package' && response.datasetVersion
        ? response.datasetVersion.etag : (opened && getDatasetInfo().etag) || response.datasetVersion?.etag;
    const target = entry.source === 'package' ? { kind: entry.kind, computedAt: entry.computedAt } : { jobId: entry.jobId };
    return { target, lines: sharedResultLines(entry, entry.inputVersion?.etag, current) };
}

function sharedResultLines(reference, input, current) {
    const versions = `結果の入力版 ${input || '不明'} ／ 現在の版 ${current || '不明'}`;
    const comparison = !current || !input ? '（照合できません）' : input === current ? '（一致）'
        : '。結果の入力版とデータセットの現在の版が異なります。この結果は現在のデータではなく、入力版のデータに対するものです。';
    return [`結果を解決しました（${reference.kind} ／ ${reference.computedAt}）。`, versions + comparison];
}

function showSkippedShare() {
    deliverPanel.showShareResolution(['別のデータセットが先に開かれたため、共有参照の解決を省略しました。']);
}

async function resolveShareReference(environment) {
    const { dataset, design, result, errors } = shareReference;
    const lines = [];
    let sharedTarget;
    if (errors.token) lines.push(`トークンを適用できません（${errors.token}）。`);
    let opened;
    let currentVersion = datasetVersion;
    if (params.has('dataset')) {
        try {
            if (errors.dataset) throw new Error(errors.dataset);
            opened = await openSharedDataset(dataset, (descriptor, label, key, companions) => {
                if (datasetVersion !== currentVersion) return;
                $('copcUrl').value = label;
                const pending = openDataset(descriptor, label, key, companions);
                currentVersion = datasetVersion;
                return pending;
            });
            if (!opened) throw new Error(statusMessage || '点群を開けません。');
        } catch (error) {
            if (currentVersion === datasetVersion && statusMessage !== error.message) reportSourceError(error.message);
            lines.push(`データセットを解決できません（${error.message}）。`);
        }
    } else if (environment !== 'standalone' || params.has('copc')) {
        const url = params.get('copc') || 'data/sample.copc.laz';
        $('copcUrl').value = url;
        const pending = openUrl(url);
        currentVersion = datasetVersion;
        opened = await pending;
    } else {
        reportSourceError('データセットの参照がありません。変換済みの COPC ファイルまたはパッケージを開いてください。');
    }
    if (currentVersion !== datasetVersion) return showSkippedShare();
    const isCurrent = () => currentVersion === datasetVersion;
    const id = dataset && opened && currentDatasetId;
    if (dataset && opened) lines.push(`データセットを解決しました（${id || dataset}）。`,
        `データセットの版 ${datasetRevision(getDatasetInfo())}`);
    if (design || errors.design) {
        try {
            if (!params.has('dataset')) throw new Error('データセットの参照がないため解決できません。');
            if (errors.design) throw new Error(errors.design);
            if (opened && currentPackage) {
                const file = await currentCompanions.getLandXml();
                if (!file) throw new Error('パッケージに設計原本がありません。');
                const install = designPanel.sharedDesignInstaller();
                const parsed = await loadLandXml(file);
                const surface = parsed.surfaces.find(item => item.order === design.order && item.name === design.name && item.triangles);
                if (!surface) throw new Error('指定された Surface がパッケージにありません。');
                if (isCurrent() && install(parsed, design.order)) lines.push(`設計を解決しました（${design.order}: ${design.name}）。`);
            } else {
                if (!id) throw new Error('付随設計を検索できるデータセット識別がありません。');
                lines.push(await openSharedDesign(id, design, isCurrent));
            }
        } catch (error) {
            lines.push(`設計を解決できません（${error.message}）。`);
        }
    }
    if (!isCurrent()) return showSkippedShare();
    if (result || errors.result) {
        try {
            if (!params.has('dataset')) throw new Error('データセットの参照がないため解決できません。');
            if (errors.result) throw new Error(errors.result);
            if (opened && currentPackage) {
                const pkg = currentPackage;
                const resolved = await deliverPanel.showPackageReference(pkg, result);
                sharedTarget = { kind: resolved.kind, computedAt: resolved.computedAt };
                lines.push(...sharedResultLines(result, packagedInputVersion(resolved, pkg.manifest.dataset), pkg.pointCloud.etag));
            } else {
                if (dataset && isDatasetUrl(dataset)) throw new Error('URL のデータセットでは結果の一覧を取得できません。');
                const resultId = dataset && datasetLocation(dataset)?.id;
                if (!resultId) throw new Error('結果を検索できるデータセット識別がありません。');
                const resolved = await openSharedResult(resultId, result, opened, isCurrent);
                if (resolved) {
                    sharedTarget = resolved.target;
                    lines.push(...resolved.lines);
                }
            }
        } catch (error) {
            lines.push(`結果を解決できません（${error.message}）。`);
        }
    }
    if (!isCurrent()) return showSkippedShare();
    deliverPanel.showShareResolution(lines, sharedTarget);
    selectWorkTab(workTabs.find(tab => tab.id === 'deliver'));
    if (!window.matchMedia('(min-width: 901px)').matches) return;
    const resolution = $('shareResolution');
    const target = resolution.childElementCount ? resolution
        : [$('packageResultDetail'), $('deliverResult'), $('openedPackage')].find(element => !element.hidden);
    target?.scrollIntoView({ block: 'start' });
}

async function openInitialDataset() {
    const config = await detectEnvironment();
    const environment = config.mode;
    staticEnvironment = environment === 'static';
    deliverPanel.setEnvironment(environment);
    differencePanel.setEnvironment(environment);
    releaseControls.setEnvironment(config);
    const standaloneWithoutCopc = environment === 'standalone' && !params.has('copc');
    if (staticEnvironment || standaloneWithoutCopc) {
        for (const id of ['legacyLink', 'convertLink']) {
            const link = $(id);
            if (link) link.hidden = true;
        }
    }
    if (staticEnvironment) {
        for (const id of ['convertFiles', 'compareConvertFiles']) $(id).closest('label').style.display = 'none';
    }
    if (shareReference.errors.token || ['dataset', 'design', 'result'].some(key => params.has(key))) {
        if (datasetVersion === 0) await resolveShareReference(environment);
        else showSkippedShare();
    } else if (standaloneWithoutCopc) {
        if (datasetVersion === 0) {
            statusMessage = '単体版では変換できません。変換済みの COPC ファイル（.copc.laz）を『ローカルファイル / フォルダ』から開いてください。';
            updateStatus();
        }
    } else if (datasetVersion === 0) {
        const url = params.get('copc') || 'data/sample.copc.laz';
        $('copcUrl').value = url;
        openUrl(url);
    }
}

startPlugins(pluginHost, builtinPlugins, openInitialDataset);
