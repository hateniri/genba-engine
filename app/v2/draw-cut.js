import { childKey, keyParse, keyToString, parentKey } from './rtc.js';

export function drawCut(selected, materialized, { pagePending, slotIrrelevant }) {
    const drawable = new Set();
    const slotsByAncestor = new Map();
    for (const id of selected) {
        if (!materialized.has(id)) continue;
        drawable.add(id);
        let slot = keyParse(id);
        for (let parent = parentKey(slot); parent; parent = parentKey(slot)) {
            const ancestor = keyToString(parent);
            let slots = slotsByAncestor.get(ancestor);
            if (!slots) slotsByAncestor.set(ancestor, slots = new Set());
            slots.add(keyToString(slot));
            slot = parent;
        }
    }
    for (const [id, slots] of slotsByAncestor) {
        // An actual descendant is required. A leaf remains drawable even with eight absent slots.
        if (!drawable.has(id) || pagePending(id)) continue;
        const key = keyParse(id);
        let covered = true;
        for (let i = 0; i < 8; i++) {
            const child = childKey(key, i >> 2, (i >> 1) & 1, i & 1);
            const childId = keyToString(child);
            if (!slots.has(childId) && !slotIrrelevant(child, childId)) {
                covered = false;
                break;
            }
        }
        if (covered) drawable.delete(id);
    }
    return drawable;
}
