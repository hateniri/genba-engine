export function createOverlayRegistry({ scene, requestRender }) {
    const root = new THREE.Group();
    root.name = 'overlays';
    scene.add(root);
    const overlays = new Map();

    function unregister(id) {
        const entry = overlays.get(id);
        if (!entry) return;
        if (entry.group) root.remove(entry.group);
        overlays.delete(id);
        requestRender();
    }

    function register(id, descriptor) {
        if (overlays.has(id)) throw new Error(`重ね表示は登録済みです: ${id}`);
        const entry = { ...descriptor };
        overlays.set(id, entry);
        if (entry.group) root.add(entry.group);
        return () => {
            if (overlays.get(id) === entry) unregister(id);
        };
    }

    function setVisible(id, visible) {
        const entry = overlays.get(id);
        if (!entry) return;
        const next = Boolean(visible);
        if (entry.setVisible) entry.setVisible(next);
        else if (entry.group) entry.group.visible = next;
        else if (entry.element) entry.element.hidden = !next;
        entry.visible = next;
        requestRender();
    }

    function isVisible(id) {
        const entry = overlays.get(id);
        const elementVisible = entry?.element ? !entry.element.hidden : undefined;
        return entry?.group?.visible ?? elementVisible ?? entry?.visible ?? false;
    }

    function list() {
        return [...overlays].map(([id, entry]) => ({
            label: entry.label, ...entry.state?.(), id, visible: isVisible(id), gate: entry.gate?.() ?? null,
        }));
    }

    return { register, unregister, setVisible, isVisible, list, state: list };
}
