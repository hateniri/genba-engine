let engine;
function loadEngine() {
    return engine ??= import('./vendor/thinking-orbs/index.js');
}

export function createOrbIndicator({ state, size, dark, label = '読み込み中' }) {
    const canvas = document.createElement('canvas');
    canvas.className = 'orb-indicator';
    canvas.hidden = true;
    canvas.style.width = canvas.style.height = `${size}px`;
    canvas.setAttribute('role', 'img');
    canvas.setAttribute('aria-label', label);

    const motion = matchMedia('(prefers-reduced-motion: reduce)');
    let active = false, onScreen = false, frame = null, draw, speed, ctx, dpr;
    let prepared = false, paintedStatic = false, failed = false;

    function paint(t) {
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.clearRect(0, 0, size, size);
        draw(ctx, t);
    }

    function sync() {
        const visible = active && !canvas.hidden && onScreen && document.visibilityState !== 'hidden';
        if (!visible) {
            if (frame !== null) cancelAnimationFrame(frame);
            frame = null;
            return;
        }
        if (!prepared) {
            prepared = true;
            void loadEngine().then(({ resolvePreset, MODE_DRAWS }) => {
                ctx = canvas.getContext('2d');
                if (!ctx) throw new Error('2D canvas context unavailable');
                dpr = Math.min(2, devicePixelRatio || 1);
                canvas.width = canvas.height = Math.round(size * dpr);
                const preset = resolvePreset(state, size);
                speed = preset.speed;
                draw = (context, t) => MODE_DRAWS[preset.mode](context, size, t, dark, preset.opts);
                sync();
            }).catch(error => {
                failed = true;
                setVisible(false);
                console.warn('ThinkingOrbs could not start', error);
            });
        }
        if (!draw || frame !== null || (motion.matches && paintedStatic)) return;
        frame = requestAnimationFrame(() => {
            frame = null;
            if (motion.matches) {
                if (!paintedStatic) paint(.6);
                paintedStatic = true;
            } else {
                paint(performance.now() / 1000 * speed);
            }
            sync();
        });
    }

    if (typeof IntersectionObserver === 'undefined') {
        onScreen = true;
    } else {
        const observer = new IntersectionObserver(([entry]) => {
            onScreen = entry.isIntersecting;
            sync();
        });
        observer.observe(canvas);
    }
    document.addEventListener('visibilitychange', sync);
    motion.addEventListener('change', () => {
        paintedStatic = false;
        sync();
    });

    function start() { active = true; sync(); }
    function stop() { active = false; sync(); }
    function setVisible(visible) {
        if (visible && failed) return;
        if (canvas.hidden === !visible) return;
        canvas.hidden = !visible;
        if (visible) start();
        else stop();
    }
    return { canvas, start, stop, setVisible };
}
