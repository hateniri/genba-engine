// Coordinate and point-picking helpers, independent of DOM and THREE.
(function () {
  'use strict';
  function toOriginal(v, center) {
    var east = v[0] + center[0], north = -v[2] + center[1], up = v[1] + center[2];
    return { east: east, north: north, up: up, planeX: north, planeY: east };
  }
  function between(a, b) {
    var e = b.east - a.east, n = b.north - a.north, u = b.up - a.up;
    return { dEast: e, dNorth: n, dUp: u, horizontal: Math.hypot(e, n), distance3d: Math.hypot(e, n, u) };
  }
  function nearestToRay(positions, count, origin, dir, maxDist, coneTan) {
    var best = null, bestSq = maxDist > 0 ? maxDist * maxDist : Infinity;
    for (var i = 0; i < count; i++) {
      var x = positions[i * 3], y = positions[i * 3 + 1], z = positions[i * 3 + 2];
      var dx = x - origin[0], dy = y - origin[1], dz = z - origin[2];
      var t = dx * dir[0] + dy * dir[1] + dz * dir[2];
      if (t <= 0) continue;
      var rx = dx - t * dir[0], ry = dy - t * dir[1], rz = dz - t * dir[2];
      var sq = rx * rx + ry * ry + rz * rz;
      if (coneTan !== undefined && Math.sqrt(sq) > t * coneTan) continue;
      if (sq <= bestSq && (!best || sq < bestSq ||
          (coneTan !== undefined && sq === bestSq && t < best.t))) {
        bestSq = sq;
        best = { index: i, point: [x, y, z], dist: Math.sqrt(sq), t: t };
      }
    }
    return best;
  }
  var api = { toOriginal: toOriginal, between: between, nearestToRay: nearestToRay };
  if (typeof window !== 'undefined') window.GenbaMeasure = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
