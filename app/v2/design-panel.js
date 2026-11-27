import { diagnoseLandXml, loadLandXml, NOT_LANDXML_12, tinPermissions } from './landxml.js';
import { createTinOverlay } from './tin-overlay.js';

const emptyConfirmation = () => ({ coordinates: false, faces: false, warnings: false, override: false });
const counts = record => Object.entries(record).map(([name, count]) => `${name} × ${count}`).join('、') || 'なし';
const range = values => values ? values.join(' ～ ') : '不明';
const percent = value => value === null ? '算出不可' : `${(value * 100).toFixed(1)}%`;
const entries = (record = {}) => Object.entries(record).map(([key, value]) => `${key}=${value}`).join('、');
const alertTitles = new Set(['識別状態', '反映されない項目', '計算できない項目', '警告', '座標確認・警告了承', '計算ロック']);

export function createDesignPanel({ $, registry, requestRender, onSelection }) {
    const overlay = createTinOverlay({ registry, requestRender });
    const select = $('designSurface');
    const mode = $('designMode');
    const toggle = $('designVisible');
    const fileInput = $('designFile');
    const override = $('designOverride');
    const controls = {
        coordinates: $('designConfirm'), faces: $('designConfirmFaces'), warnings: $('designAcknowledge'),
    };
    let design, surface, cloud, diagnosis, failure;
    let loadVersion = 0;
    let loading = false;
    let fromCompanion = false;
    let confirmations = new Map();
    let state = { calculationLocked: true };

    function render() {
        const confirmation = confirmations.get(surface?.order) ?? emptyConfirmation();
        const permissions = tinPermissions(surface, diagnosis, confirmation);
        state = { ...permissions, confirmation: { ...confirmation }, diagnosis, surfaceOrder: surface?.order,
            fileName: design?.name, surfaceName: surface?.name,
            sha256: design?.sha256 ?? '', versionKnown: design?.versionKnown ?? false };
        onSelection?.();
        const validSurface = Boolean(surface?.triangles);
        select.disabled = (design?.surfaces.length ?? 0) < 2;
        $('designSurfaceControl').hidden = !design?.surfaces.length;
        controls.coordinates.closest('label').hidden = !validSurface || permissions.displayOnly || !diagnosis?.hasReference;
        controls.faces.closest('label').hidden = controls.coordinates.closest('label').hidden || !surface?.ignored.length;
        controls.warnings.closest('label').hidden = controls.coordinates.closest('label').hidden || !diagnosis?.acknowledgments.length;
        for (const [key, control] of Object.entries(controls)) control.checked = confirmation[key];
        override.hidden = !permissions.displayOnly;
        override.setAttribute('aria-pressed', String(confirmation.override));
        $('designDisplayControls').hidden = !validSurface;
        mode.disabled = toggle.disabled = !permissions.canDisplay;
        overlay.setGate({ allowed: permissions.canDisplay, reason: diagnosis?.blockers[0] ?? '' });
        overlay.update(surface?.triangles && cloud ? surface : null, cloud?.center, mode.value,
            permissions.canDisplay && toggle.checked);

        $('designStatus').textContent = failure || (loading ? '設計ファイルを読み込み中…'
            : design ? (surface?.error || (!design.surfaces.length
                ? '標準の Surfaces/Surface がありません。標準 LandXML 1.2 の TIN を再出力してください。'
                : !surface ? 'Surface を選択してください。' : '')) : '');
        const info = $('designInfo');
        const alerts = $('designAlerts');
        info.replaceChildren();
        alerts.replaceChildren();
        if (!design) return;
        function line(title, value) {
            const row = document.createElement('p');
            row.textContent = `${title}：${value}`;
            const target = alertTitles.has(title) ? alerts : info;
            target.append(row);
        }
        line('ファイル', design.name);
        line('SHA-256', design.sha256);
        if (!design.sha256) line('識別状態', '版不明');
        if (surface) {
            line('Surface', `#${surface.order} ${surface.name} ／ 点 ${surface.pointCount} ／ 面 ${surface.faceCount} ／ 除外面 ${surface.excludedCount}`);
            line('反映されない項目', surface.ignored.join('、') || 'なし');
            if (surface.uncertain.length) line('計算できない項目',
                `${surface.uncertain.join('、')}。標準 LandXML 1.2 の TIN を再出力してください。`);
        }
        line('Units', design.units.present
            ? `${design.units.system ?? '単位系記述なし'} / ${design.units.linearUnit ?? 'linearUnit 記述なし'}` : '記述なし');
        line('CoordinateSystem', design.coordinateSystem
            ? [entries(design.coordinateSystem.attributes), design.coordinateSystem.text].filter(Boolean).join(' / ') || '値の記述なし'
            : '記述なし');
        line('対象外・未知要素', counts(design.unknownElements));
        line('未知属性', counts(design.unknownAttributes));
        if (diagnosis && validSurface) {
            line('水平重なり率', `${percent(diagnosis.overlap)}（COPC ヘッダー外接矩形との比較）`);
            line('標高区間（入力値）', `設計 ${range(diagnosis.designElevation)} ／ 点群 ${range(diagnosis.cloudElevation)}`);
            line('点群 CRS・単位', cloud ? [diagnosis.cloudFrame.horizontalName, diagnosis.cloudFrame.verticalName,
                diagnosis.cloudCode && `EPSG:${diagnosis.cloudCode}`, cloud.frame,
                cloud.linearUnit, ...diagnosis.cloudFrame.lengthFactors.map(factor => `単位係数 ${factor} m`),
                ...diagnosis.cloudFrame.axes].filter(Boolean).join(' / ') || '記述なし' : '点群未選択');
            if (diagnosis.cloudWkt) {
                const details = document.createElement('details');
                const summary = document.createElement('summary');
                summary.textContent = 'LAS WKT';
                const wkt = document.createElement('p');
                wkt.textContent = diagnosis.cloudWkt;
                details.append(summary, wkt);
                info.append(details);
            }
            if (cloud) line('表示用相対座標（RTC v1）',
                `中心 E/N/U = ${cloud.center.join(', ')} ／ X=E−E0、Y=U−U0、Z=N0−N`);
            line('軸順照合', diagnosis.axisSuspect
                ? `逆順の疑いあり（仮の N/E 逆順で ${percent(diagnosis.swappedOverlap)}）`
                : 'E/N/U の既知点を照合してください。');
            for (const message of [...diagnosis.blockers, ...diagnosis.acknowledgments, ...diagnosis.warnings]) line('警告', message);
            line('座標確認・警告了承', `${confirmation.coordinates ? '確認済み' : '未確認'} ／ ${
                diagnosis.acknowledgments.length ? (confirmation.warnings ? '了承済み' : '未了承') : '了承対象なし'}${
                surface.ignored.length ? (confirmation.faces ? ' ／ 有効面確認済み' : ' ／ 有効面未確認') : ''}`);
        }
        line('計算ロック', permissions.calculationLocked ? (confirmation.override ? 'ロック中（表示専用）' : 'ロック中') : '解除');
    }

    function selectSurface() {
        surface = design?.surfaces.find(candidate => String(candidate.order) === select.value);
        diagnosis = surface?.bounds ? diagnoseLandXml(design, surface, cloud) : null;
        render();
    }

    function setDesign(next) {
        design = next;
        confirmations = new Map();
        select.replaceChildren(new Option('Surface を選択', ''));
        const candidates = design?.surfaces.filter(item => item.triangles) ?? [];
        for (const item of design?.surfaces ?? []) {
            select.add(new Option(`#${item.order} ${item.name}（${item.faceCount} 面）${item.error ? ' ／ 読込不可' : ''}`, item.order));
        }
        if (candidates.length === 1) select.value = candidates[0].order;
        else if (design?.surfaces.length === 1) select.value = design.surfaces[0].order;
        selectSurface();
    }

    async function load(file, companion = false) {
        const version = ++loadVersion;
        fromCompanion = companion;
        failure = '';
        loading = true;
        setDesign(null);
        try {
            const next = await loadLandXml(file);
            if (version !== loadVersion) return;
            loading = false;
            setDesign(next);
        } catch (error) {
            if (version !== loadVersion) return;
            loading = false;
            if (!(companion && error.code === NOT_LANDXML_12)) {
                failure = `${file.name} ／ ${error.message}`;
            }
            render();
        }
    }

    fileInput.addEventListener('change', () => {
        const file = fileInput.files[0];
        fileInput.value = '';
        if (file) load(file);
    });
    select.addEventListener('change', selectSurface);
    mode.addEventListener('change', render);
    toggle.addEventListener('change', render);
    function confirm(key, value) {
        if (!surface?.triangles) return;
        const current = confirmations.get(surface.order) ?? emptyConfirmation();
        confirmations.set(surface.order, { ...current, [key]: value });
        render();
    }
    for (const [key, control] of Object.entries(controls)) {
        control.addEventListener('change', () => confirm(key, control.checked));
    }
    override.addEventListener('click', () => confirm('override', !state.confirmation.override));
    $('designInfo').style.overflowWrap = 'anywhere';
    $('designAlerts').style.overflowWrap = 'anywhere';
    render();

    return {
        sharedDesignInstaller() {
            const version = loadVersion;
            return (next, order) => {
                if (version !== loadVersion) return false;
                loadVersion++;
                fromCompanion = true;
                loading = false;
                failure = '';
                setDesign(next);
                select.value = String(order);
                selectSurface();
                return true;
            };
        },
        get originalFile() { return design?.originalFile; },
        get sharedSurface() {
            return fromCompanion && surface?.triangles ? { order: surface.order, name: surface.name } : null;
        },
        beginDataset() {
            if (fromCompanion) {
                loadVersion++;
                fromCompanion = loading = false;
                failure = '';
                setDesign(null);
            }
            cloud = null;
            confirmations = new Map();
            selectSurface();
            const version = loadVersion;
            return (next, companion) => {
                cloud = next;
                selectSurface();
                if (companion && version === loadVersion) load(companion, true);
            };
        },
        // The calculation stages share the same gate and selected CPU geometry.
        get state() { return state; },
        get surface() { return surface; },
        hook: { state: () => structuredClone(state), overlay: overlay.state },
    };
}
