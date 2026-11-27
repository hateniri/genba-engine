import assert from 'node:assert/strict';
import test from 'node:test';
import { drawCut } from '../../app/v2/draw-cut.js';

const root = '0-0-0-0';
const children = Array.from({ length: 8 }, (_, i) => `1-${i >> 2}-${(i >> 1) & 1}-${i & 1}`);
const [child, ...siblings] = children;
const grandchild = '2-1-1-1';
const cut = (selected, ready = selected, { pending = [], irrelevant = [] } = {}) =>
    drawCut(new Set(selected), new Set(ready), {
        pagePending: id => pending.includes(id),
        slotIrrelevant: (_, id) => irrelevant.includes(id),
    });

test('draw cut retains the parent when only one of its eight child slots is covered', () => {
    assert.deepEqual(cut([root, child]), new Set([root, child]));
});

test('draw cut hides a parent once all eight child slots are covered', () => {
    assert.deepEqual(cut([root, ...children]), new Set(children));
    assert.deepEqual(cut([root, ...children], undefined, { pending: [root] }), new Set([root, ...children]));
});

test('a materialized grandchild covers the corresponding ancestor slot', () => {
    assert.deepEqual(cut([root, grandchild, ...siblings]), new Set([grandchild, ...siblings]));
});

test('a selected descendant still loading or a cached unselected descendant provides no coverage', () => {
    assert.deepEqual(cut([root, child], [root, grandchild]), new Set([root]));
    assert.deepEqual(cut([root, ...children], [root, ...siblings]), new Set([root, ...siblings]));
});

test('draw cut ignores absent or out-of-view slots but retains a root with no materialized descendant', () => {
    assert.deepEqual(cut([root, child], undefined, { irrelevant: siblings }), new Set([child]));
    assert.deepEqual(cut([root], undefined, { irrelevant: children }), new Set([root]));
});
