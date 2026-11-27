export function selectPickCandidate(candidates, coneTan) {
    const sorted = candidates.filter(({ t, perpSq }) => t > 0 && perpSq <= (t * coneTan) ** 2)
        .sort((a, b) => a.t - b.t);
    let best = sorted[0] ?? null;
    let bestPerp = best ? Math.sqrt(best.perpSq) : Infinity;
    for (let i = 1; i < sorted.length; i++) {
        const previous = sorted[i - 1];
        const candidate = sorted[i];
        if (candidate.t - previous.t > 2 * Math.max(candidate.spacing, previous.spacing)) break;
        const perp = Math.sqrt(candidate.perpSq);
        if (perp < bestPerp) {
            best = candidate;
            bestPerp = perp;
        }
    }
    return best;
}

export function betweenOriginal(a, b) {
    const dEast = b[0] - a[0];
    const dNorth = b[1] - a[1];
    const dUp = b[2] - a[2];
    return { dEast, dNorth, dUp, horizontal: Math.hypot(dEast, dNorth),
        distance3d: Math.hypot(dEast, dNorth, dUp) };
}
