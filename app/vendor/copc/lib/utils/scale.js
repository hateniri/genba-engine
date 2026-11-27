export const Scale = {
    apply: (v, scale = 1, offset = 0) => (v - offset) / scale,
    unapply: (v, scale = 1, offset = 0) => v * scale + offset,
};
