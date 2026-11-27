// Horizontal section sampling, independent of DOM and THREE.
(function () {
  'use strict';
  var MAX_POINTS = 2000000;
  function projectToSegment(px, pz, ax, az, bx, bz) {
    var dx = bx - ax, dz = bz - az, lengthSq = dx * dx + dz * dz;
    if (lengthSq === 0) return { s: 0, d: Math.hypot(px - ax, pz - az), t: 0, inside: false };
    var t = ((px - ax) * dx + (pz - az) * dz) / lengthSq;
    return { s: t * Math.sqrt(lengthSq),
      d: Math.hypot(px - ax - t * dx, pz - az - t * dz),
      t: t, inside: t >= 0 && t <= 1 };
  }
  function sampleLine(positions, count, a, b, halfWidth) {
    return sample(positions, count, [a, b], halfWidth, true);
  }
  function samplePolyline(positions, count, linePts, halfWidth) {
    return sample(positions, count, linePts, halfWidth, false);
  }
  function sample(positions, count, linePts, halfWidth, strict) {
    var segments = [], grid = new Map(), length = 0, points = [];
    var cellSize = Math.max(halfWidth * 2, 1);
    for (var j = 1; j < linePts.length; j++) {
      var a = linePts[j - 1], b = linePts[j];
      var dx = b[0] - a[0], dz = b[2] - a[2], span = Math.hypot(dx, dz);
      if (span === 0) continue;
      var seg = { a: a, dx: dx, dz: dz, lengthSq: dx * dx + dz * dz, start: length,
        minX: Math.min(a[0], b[0]) - halfWidth, maxX: Math.max(a[0], b[0]) + halfWidth,
        minZ: Math.min(a[2], b[2]) - halfWidth, maxZ: Math.max(a[2], b[2]) + halfWidth };
      var index = segments.length;
      segments.push(seg);
      if (!strict) {
        for (var cx = Math.floor(seg.minX / cellSize); cx <= Math.floor(seg.maxX / cellSize); cx++) {
          for (var cz = Math.floor(seg.minZ / cellSize); cz <= Math.floor(seg.maxZ / cellSize); cz++) {
            var key = cx + ',' + cz, cell = grid.get(key);
            if (!cell) { cell = []; grid.set(key, cell); }
            cell.push(index);
          }
        }
      }
      length += span;
    }
    var singleCandidates = segments.length ? [0] : [];
    for (var i = 0; i < count; i++) {
      var x = positions[i * 3], z = positions[i * 3 + 2], bestS = 0, bestD = Infinity;
      var candidates = strict ? singleCandidates :
        (grid.get(Math.floor(x / cellSize) + ',' + Math.floor(z / cellSize)) || []);
      for (var k = 0; k < candidates.length; k++) {
        var segment = segments[candidates[k]];
        if (x < segment.minX || x > segment.maxX || z < segment.minZ || z > segment.maxZ) continue;
        var t = ((x - segment.a[0]) * segment.dx + (z - segment.a[2]) * segment.dz) / segment.lengthSq;
        if (strict && (t < 0 || t > 1)) continue;
        if (!strict) t = Math.max(0, Math.min(1, t));
        var d = Math.hypot(x - segment.a[0] - t * segment.dx, z - segment.a[2] - t * segment.dz);
        if (d <= halfWidth && d < bestD) {
          bestD = d;
          bestS = segment.start + t * Math.sqrt(segment.lengthSq);
        }
      }
      if (bestD < Infinity) points.push({ s: bestS, h: positions[i * 3 + 1], index: i });
    }
    points.sort(function (p, q) { return p.s - q.s; });
    var sampledCount = points.length, thinned = sampledCount > MAX_POINTS;
    if (thinned) {
      var retained = new Array(MAX_POINTS);
      for (var n = 0; n < MAX_POINTS; n++) retained[n] = points[Math.floor(n * (sampledCount - 1) / (MAX_POINTS - 1))];
      points = retained;
    }
    return { points: points, length: length, sampledCount: sampledCount, thinned: thinned };
  }
  function profileBetween(p, q) {
    var along = Math.abs(q.s - p.s), height = q.h - p.h;
    return { dAlong: along, dHeight: height, slope: Math.hypot(along, height) };
  }
  var api = { projectToSegment: projectToSegment, sampleLine: sampleLine,
    samplePolyline: samplePolyline, profileBetween: profileBetween };
  if (typeof window !== 'undefined') window.GenbaProfile = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
