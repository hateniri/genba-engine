export function keyToString(key) {
    return key.join('-');
}

export function keyParse(str) {
    return str.split('-').map(Number);
}

export function childKey([depth, x, y, z], a, b, c) {
    return [depth + 1, 2 * x + a, 2 * y + b, 2 * z + c];
}

export function parentKey([depth, x, y, z]) {
    if (depth === 0) return null;
    return [depth - 1, Math.floor(x / 2), Math.floor(y / 2), Math.floor(z / 2)];
}

export function nodeBounds([depth, ...indices], cube) {
    const divisions = 2 ** depth;
    const min = [];
    const max = [];
    for (let axis = 0; axis < 3; axis++) {
        const step = (cube[axis + 3] - cube[axis]) / divisions;
        min.push(cube[axis] + indices[axis] * step);
        max.push(cube[axis] + (indices[axis] + 1) * step);
    }
    return [...min, ...max];
}

export function nodeCenter(key, cube) {
    const [minE, minN, minU, maxE, maxN, maxU] = nodeBounds(key, cube);
    return [(minE + maxE) / 2, (minN + maxN) / 2, (minU + maxU) / 2];
}

export function nodeSpacing(spacing0, depth) {
    return spacing0 / 2 ** depth;
}

export function toLocal(E, N, U, [cE, cN, cU]) {
    return [E - cE, U - cU, -(N - cN)];
}

export function toOriginal(lx, ly, lz, [cE, cN, cU]) {
    return [lx + cE, cN - lz, ly + cU];
}

export function toScene(E, N, U, center) {
    return toLocal(E, N, U, center);
}

export function sceneNodeOrigin(key, cube, center) {
    return toScene(...nodeCenter(key, cube), center);
}
