import { screenRotationDeg } from './north.js';

function degreesMinutesSeconds(angle) {
    const seconds = Math.round(Math.abs(angle) * 3600);
    return `${Math.floor(seconds / 3600)}°${Math.floor(seconds % 3600 / 60)}′${seconds % 60}″`;
}

function caption(north) {
    if (!north.available) return north.reason;
    if (north.basis === 'local-enu') return '真北（ローカル座標の原点における北。座標北と一致します）';
    const { convergenceDeg: gamma, crsLabel, latDeg, lonDeg } = north;
    if (Math.abs(gamma) < 0.0005) return `真北と座標北はほぼ一致しています（${crsLabel}）`;
    const direction = gamma > 0 ? '西' : '東';
    const signed = (gamma > 0 ? '+' : '') + gamma.toFixed(3);
    return `真北は座標北から${direction}へ ${degreesMinutesSeconds(gamma)}（子午線収差 ${signed}°、${crsLabel}、緯度 ${latDeg.toFixed(4)} 経度 ${lonDeg.toFixed(4)} で計算）`;
}

export function createNorthIndicator({ $, registry, requestRender }) {
    const element = $('northIndicator');
    const disk = $('northDisk');
    const dial = $('northDial');
    const arrow = $('northTrue');
    let north = null;
    let rotationDeg = 0;

    function setNorth(next) {
        north = next;
        disk.toggleAttribute('hidden', !north?.available);
        $('northCaption').textContent = north ? caption(north) : '';
        arrow.style.transform = `rotate(${north?.trueNorthGridBearingDeg ?? 0}deg)`;
        registry.setVisible('north', Boolean(north));
    }

    function updateCamera(cameraPosition, target) {
        const next = screenRotationDeg(cameraPosition, target);
        if (next === null || Math.abs((next - rotationDeg + 540) % 360 - 180) < 0.05) return;
        rotationDeg = next;
        if (north?.available) dial.style.transform = `rotate(${rotationDeg}deg)`;
    }

    function state() {
        return { available: north?.available ?? false, reason: north?.reason ?? '',
            basis: north?.basis ?? null, crsLabel: north?.crsLabel ?? null,
            latDeg: north?.latDeg ?? null, lonDeg: north?.lonDeg ?? null,
            convergenceDeg: north?.convergenceDeg ?? null, rotationDeg };
    }

    registry.register('north', { label: '方位', element, state,
        setVisible(visible) {
            element.hidden = !visible || !north;
            if (!element.hidden && north.available) dial.style.transform = `rotate(${rotationDeg}deg)`;
            requestRender();
        },
        gate: () => ({ allowed: north?.available ?? false, reason: north?.reason ?? '' }),
    });
    return { setNorth, updateCamera, state };
}
