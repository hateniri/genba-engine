import { profileBetween } from './profile-core.js';

export function createProfilePlot(canvas, measurement) {
    const context = canvas.getContext('2d');
    const prompt = '断面図の点を2つクリックすると計測できます。';
    let result = null, selection = [], project = null;

    function draw() {
        const { width, height } = canvas.getBoundingClientRect();
        if (!width || !height || !context) return;
        const ratio = devicePixelRatio || 1;
        canvas.width = Math.round(width * ratio);
        canvas.height = Math.round(height * ratio);
        context.setTransform(ratio, 0, 0, ratio, 0, 0);
        context.font = '12px sans-serif';
        context.fillStyle = '#455469';
        project = null;
        if (!result?.points.length) {
            context.fillText(result ? '帯内に点がありません' : '断面は未作成です', 12, 24);
            return;
        }
        let low = Infinity, high = -Infinity;
        for (const { h } of result.points) {
            low = Math.min(low, h);
            high = Math.max(high, h);
        }
        const pad = Math.max((high - low) * 0.1, 0.5);
        low -= pad;
        high += pad;
        const left = Math.max(50, context.measureText(low.toFixed(2)).width + 12,
            context.measureText(high.toFixed(2)).width + 12);
        const right = width - 26, top = 23, bottom = height - 40;
        if (right <= left || bottom <= top) return;
        const scaleX = (right - left) / result.length, scaleY = (bottom - top) / (high - low);
        project = { x: p => left + p.s * scaleX, y: p => bottom - (p.h - low) * scaleY };

        context.strokeStyle = '#dbe2ea';
        context.beginPath();
        for (let i = 0; i <= 4; i++) {
            const f = i / 4, x = left + f * (right - left), y = bottom - f * (bottom - top);
            context.moveTo(x, top);
            context.lineTo(x, bottom);
            context.moveTo(left, y);
            context.lineTo(right, y);
            context.textAlign = 'right';
            context.fillText((low + f * (high - low)).toFixed(2), left - 7, y + 4);
            context.textAlign = 'center';
            context.fillText((f * result.length).toFixed(2), x, bottom + 16, (right - left) / 4);
        }
        context.stroke();
        context.fillText('ライン沿い距離 (m)', (left + right) / 2, height - 5);
        context.textAlign = 'left';
        context.fillText('元標高 (m)', 8, 14);
        context.fillStyle = '#0071e3';
        for (const p of result.points) context.fillRect(project.x(p) - 1, project.y(p) - 1, 2, 2);
        context.fillStyle = context.strokeStyle = '#d62828';
        if (selection.length === 2) {
            context.beginPath();
            context.moveTo(project.x(selection[0]), project.y(selection[0]));
            context.lineTo(project.x(selection[1]), project.y(selection[1]));
            context.stroke();
        }
        for (const p of selection) {
            context.beginPath();
            context.arc(project.x(p), project.y(p), 4, 0, 2 * Math.PI);
            context.fill();
        }
    }

    canvas.addEventListener('click', event => {
        if (!project) return;
        const rect = canvas.getBoundingClientRect();
        const x = event.clientX - rect.left, y = event.clientY - rect.top;
        let best, bestSq = 24 ** 2;
        for (const p of result.points) {
            const sq = (project.x(p) - x) ** 2 + (project.y(p) - y) ** 2;
            if (sq <= bestSq) {
                best = p;
                bestSq = sq;
            }
        }
        if (!best) return;
        if (selection.length === 2) selection = [];
        selection.push(best);
        if (selection.length === 2) {
            const { dAlong, dHeight, slope } = profileBetween(selection[0], best);
            measurement.textContent = `ライン沿い距離 ${dAlong.toFixed(3)} m / 高低差 ${dHeight < 0 ? '' : '+'}${dHeight.toFixed(3)} m / 斜距離 ${slope.toFixed(3)} m`;
        } else {
            measurement.textContent = `点1 距離 ${best.s.toFixed(3)} m / 元標高 ${best.h.toFixed(3)} m`;
        }
        draw();
    });
    new ResizeObserver(draw).observe(canvas);
    return {
        draw,
        show(sampled) {
            result = sampled;
            selection = [];
            measurement.textContent = result?.points.length ? prompt : '';
            draw();
        },
        cancelPending() {
            if (selection.length !== 1) return;
            selection = [];
            measurement.textContent = prompt;
            draw();
        },
    };
}
