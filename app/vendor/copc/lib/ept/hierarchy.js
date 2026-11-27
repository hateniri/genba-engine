export const Hierarchy = { parse };
function parse(e) {
    return Object.entries(e).reduce((h, [keystring, pointCount]) => {
        if (pointCount === -1)
            h.pages[keystring] = {};
        else if (pointCount)
            h.nodes[keystring] = { pointCount };
        return h;
    }, { nodes: {}, pages: {} });
}
