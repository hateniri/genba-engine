// Genba Engine (MVP) - Three.js r128 (global build, self-hosted)
(function () {
  'use strict';
  var statusEl = document.getElementById('status');
  function setStatus(t) { statusEl.textContent = t; }
  function fmtNum(n) { return Number(n).toLocaleString('ja-JP'); }
  function fmtSize(arr) {
    if (!arr) return '—';
    return arr.map(function (v) { return v.toFixed(1); }).join(' × ');
  }

  var container = document.getElementById('gl');
  var scene = new THREE.Scene();
  var camera = new THREE.PerspectiveCamera(55, 1, 0.1, 100000);
  var renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  renderer.setPixelRatio(window.devicePixelRatio || 1);
  container.appendChild(renderer.domElement);
  var controls = new THREE.OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;

  var grid = new THREE.GridHelper(200, 40, 0xc7ccd6, 0xdfe2ea);
  grid.position.y = -0.01;
  scene.add(grid);
  scene.add(new THREE.AmbientLight(0xffffff, 1.0));

  function resize() {
    var w = container.clientWidth, h = container.clientHeight;
    if (w === 0 || h === 0) return;
    renderer.setSize(w, h);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }
  window.addEventListener('resize', resize);
  resize();

  function animate() {
    requestAnimationFrame(animate);
    controls.update();
    renderer.render(scene, camera);
  }
  animate();

  // height color gradient (blue -> cyan -> green -> yellow -> red)
  var STOPS = [[38, 70, 200], [0, 180, 220], [30, 190, 90], [240, 210, 40], [230, 60, 40]];
  function heightRGB(t) {
    t = Math.max(0, Math.min(1, t)) * (STOPS.length - 1);
    var lo = Math.floor(t), hi = Math.min(lo + 1, STOPS.length - 1), f = t - lo;
    return [
      (STOPS[lo][0] * (1 - f) + STOPS[hi][0] * f) / 255,
      (STOPS[lo][1] * (1 - f) + STOPS[hi][1] * f) / 255,
      (STOPS[lo][2] * (1 - f) + STOPS[hi][2] * f) / 255
    ];
  }

  var pointsObj = null, rgbColors = null, heightColors = null, meta = null;
  var pointPositions = null, pointCount = 0, dataDiag = 0;
  var datasetVersion = 0;
  var measuring = false, pendingPoint = null, measurementNumber = 0, pointerStart = null;
  var measureGroup = new THREE.Group();
  scene.add(measureGroup);
  var btnMeasure = document.getElementById('btnMeasure');
  var measureCurrent = document.getElementById('measureCurrent');
  var measureList = document.getElementById('measureList');
  var hint = document.querySelector('.hint');
  var normalHint = hint.textContent;
  var measureHint = '計測モード：点をクリックで選択';
  var raycaster = new THREE.Raycaster();

  function updateMeasureCurrent() {
    measureCurrent.textContent = pendingPoint ? '点1: ' + formatCoordinate(pendingPoint.original) :
      (measuring ? '点1を選択してください' : '計測モードをONにして点群をクリックしてください');
  }
  function formatCoordinate(p) {
    return '平面直角 X（北距）= ' + p.planeX.toFixed(3) + ' m / Y（東距）= ' +
      p.planeY.toFixed(3) + ' m / 標高 = ' + p.up.toFixed(3) + ' m';
  }
  function removeMeasureObject(obj) {
    measureGroup.remove(obj);
    obj.geometry.dispose();
    obj.material.dispose();
  }
  function clearMeasurements() {
    measureGroup.children.slice().forEach(removeMeasureObject);
    pendingPoint = null;
    pointerStart = null;
    measurementNumber = 0;
    measureList.textContent = '';
    updateMeasureCurrent();
  }
  document.getElementById('btnMeasureClear').addEventListener('click', clearMeasurements);
  btnMeasure.setAttribute('aria-pressed', 'false');
  btnMeasure.addEventListener('click', function () {
    measuring = !measuring;
    if (measuring) { setProfileLineMode(false); setNoteMode(false); }
    pointerStart = null;
    btnMeasure.classList.toggle('active', measuring);
    btnMeasure.setAttribute('aria-pressed', String(measuring));
    container.classList.toggle('measuring', measuring || profileSelecting || noting);
    hint.textContent = measuring ? measureHint : (profileSelecting ? profileHint : (noting ? noteHint : normalHint));
    setStatus(measuring ? measureHint : '表示中：' + fmtNum(pointCount) + ' 点');
    updateMeasureCurrent();
  });
  renderer.domElement.addEventListener('pointerdown', function (e) {
    pointerStart = e.button === 0 ? { x: e.clientX, y: e.clientY, id: e.pointerId } : null;
  });
  renderer.domElement.addEventListener('pointercancel', function () { pointerStart = null; });
  renderer.domElement.addEventListener('pointerup', function (e) {
    var start = pointerStart;
    pointerStart = null;
    if (!start || start.id !== e.pointerId || e.button !== 0 ||
        Math.hypot(e.clientX - start.x, e.clientY - start.y) >= 6) return;
    var rect = renderer.domElement.getBoundingClientRect();
    camera.updateMatrixWorld();
    raycaster.setFromCamera(new THREE.Vector2(
      (e.clientX - rect.left) / rect.width * 2 - 1,
      -(e.clientY - rect.top) / rect.height * 2 + 1), camera);
    if (!measuring && !profileSelecting && !noting) {
      photoGroup.updateMatrixWorld(true);
      var intersections = raycaster.intersectObjects(photoGroup.children, false);
      if (intersections.length) openPhoto(intersections[0].object.userData.photo, photoBase);
      return;
    }
    if (!pointPositions) return;
    var coneTan = 10 * (2 * Math.tan(camera.fov * Math.PI / 360)) / rect.height;
    var hit = GenbaMeasure.nearestToRay(pointPositions, pointCount,
      raycaster.ray.origin.toArray(), raycaster.ray.direction.toArray(), dataDiag * 0.01, coneTan);
    if (!hit) { setStatus('点が見つかりませんでした'); return; }
    if (profileSelecting) { selectProfilePoint(hit.point); return; }
    if (noting) { selectNotePoint(hit.point); return; }
    var marker = new THREE.Mesh(new THREE.SphereGeometry(Math.max(dataDiag * 0.004, 0.3), 16, 12),
      new THREE.MeshBasicMaterial({ color: 0x0071e3 }));
    marker.position.fromArray(hit.point);
    measureGroup.add(marker);
    var selected = { point: hit.point, original: GenbaMeasure.toOriginal(hit.point, meta.center_offset), marker: marker };
    setStatus(measureHint);
    if (!pendingPoint) {
      pendingPoint = selected;
      updateMeasureCurrent();
      return;
    }
    var first = pendingPoint;
    var result = GenbaMeasure.between(first.original, selected.original);
    var line = new THREE.Line(new THREE.BufferGeometry().setFromPoints([
      new THREE.Vector3().fromArray(first.point), new THREE.Vector3().fromArray(selected.point)
    ]), new THREE.LineBasicMaterial({ color: 0x0071e3 }));
    measureGroup.add(line);
    var item = document.createElement('li');
    ['計測 ' + (++measurementNumber), '点1: ' + formatCoordinate(first.original),
      '点2: ' + formatCoordinate(selected.original), '3D距離 = ' + result.distance3d.toFixed(3) +
      ' m / 水平距離 = ' + result.horizontal.toFixed(3) + ' m / 高低差 = ' +
      (result.dUp < 0 ? '' : '+') + result.dUp.toFixed(3) + ' m'].forEach(function (text) {
      var row = document.createElement('div');
      row.textContent = text;
      item.appendChild(row);
    });
    var del = document.createElement('button');
    del.type = 'button';
    del.className = 'btn del';
    del.textContent = '削除';
    del.addEventListener('click', function () {
      [first.marker, selected.marker, line].forEach(removeMeasureObject);
      item.remove();
    });
    item.appendChild(del);
    measureList.appendChild(item);
    pendingPoint = null;
    updateMeasureCurrent();
  });

  var profileLine = null, profileData = null, profilePlot = null;
  var profileSelecting = false, profilePending = null, profilePendingMarker = null;
  var trajectoryPoints = [], profileSelection = [], trajectoryAligned = false;
  var trajectoryUnaligned = '軌跡が点群と位置合わせされていないため、軌跡断面は使えません (緯度経度のみの軌跡です)';
  var btnProfileTraj = document.getElementById('btnProfileTraj');
  function sameCenter(a, b, tolerance) {
    return Array.isArray(a) && Array.isArray(b) && a.length === 3 && b.length === 3 &&
      a.every(function (value, index) { return typeof value === 'number' && Number.isFinite(value) &&
        typeof b[index] === 'number' && Number.isFinite(b[index]) && Math.abs(value - b[index]) <= tolerance; });
  }
  function updateTrajectoryAlignment(aligned) {
    trajectoryAligned = aligned;
    btnProfileTraj.classList.toggle('unaligned', !aligned);
    btnProfileTraj.title = aligned ? '' : trajectoryUnaligned;
    btnProfileTraj.setAttribute('aria-disabled', String(!aligned));
  }
  var profileHint = '断面ライン指定：点群上の2点をクリックで選択';
  var profilePrompt = '断面図をクリックすると、その付近の実点を選んで距離・高低差を測れます';
  var profileLineGroup = new THREE.Group();
  scene.add(profileLineGroup);
  var btnProfileLine = document.getElementById('btnProfileLine');
  var profileWidth = document.getElementById('profileWidth');
  var profileCanvas = document.getElementById('profileCanvas');
  var profileInfo = document.getElementById('profileInfo');
  var profileMeasure = document.getElementById('profileMeasure');
  var profileContext = profileCanvas.getContext('2d');

  function removeProfileObject(obj) {
    profileLineGroup.remove(obj);
    obj.geometry.dispose();
    obj.material.dispose();
  }
  function setProfileLineMode(on) {
    profileSelecting = on;
    pointerStart = null;
    profilePending = null;
    if (profilePendingMarker) removeProfileObject(profilePendingMarker);
    profilePendingMarker = null;
    if (on) {
      setNoteMode(false);
      measuring = false;
      btnMeasure.classList.remove('active');
      btnMeasure.setAttribute('aria-pressed', 'false');
      updateMeasureCurrent();
    }
    btnProfileLine.classList.toggle('active', on);
    btnProfileLine.setAttribute('aria-pressed', String(on));
    container.classList.toggle('measuring', measuring || on || noting);
    hint.textContent = on ? profileHint : (measuring ? measureHint : (noting ? noteHint : normalHint));
  }
  btnProfileLine.setAttribute('aria-pressed', 'false');
  btnProfileLine.addEventListener('click', function () {
    setProfileLineMode(!profileSelecting);
    setStatus(profileSelecting ? profileHint : '表示中：' + fmtNum(pointCount) + ' 点');
  });
  function selectProfilePoint(point) {
    if (!profilePending) {
      profilePending = point.slice();
      profilePendingMarker = new THREE.Mesh(
        new THREE.SphereGeometry(Math.max(dataDiag * 0.004, 0.3), 16, 12),
        new THREE.MeshBasicMaterial({ color: 0xff9500 }));
      profilePendingMarker.position.fromArray(point);
      profileLineGroup.add(profilePendingMarker);
      setStatus('断面ライン指定：2点目をクリックで選択');
      return;
    }
    if (Math.hypot(point[0] - profilePending[0], point[2] - profilePending[2]) === 0) {
      setStatus('水平位置が異なる2点を選択してください');
      return;
    }
    profileLine = { type: 'custom', a: profilePending.slice(), b: point.slice() };
    setProfileLineMode(false);
    sampleProfile();
  }
  btnProfileTraj.addEventListener('click', function () {
    if (trajectoryPoints.length && !trajectoryAligned) {
      profileInfo.textContent = trajectoryUnaligned;
      setStatus(trajectoryUnaligned);
      return;
    }
    if (trajectoryPoints.length < 2) { setStatus('断面に使用できる軌跡がありません'); return; }
    setProfileLineMode(false);
    profileLine = { type: 'trajectory', points: trajectoryPoints };
    sampleProfile();
  });
  profileWidth.addEventListener('change', function () {
    if (profileSelecting && profilePending) {
      setProfileLineMode(false);
      setStatus('断面ライン指定を取り消しました');
    }
    if (profileLine) sampleProfile();
  });
  function clearProfileMeasurement() {
    profileSelection = [];
    profileMeasure.textContent = profilePrompt;
    drawProfile();
  }
  document.getElementById('btnProfileClear').addEventListener('click', clearProfileMeasurement);
  function clearProfile() {
    setProfileLineMode(false);
    profileLineGroup.children.slice().forEach(removeProfileObject);
    profileLine = profileData = profilePlot = null;
    trajectoryPoints = [];
    updateTrajectoryAlignment(false);
    profileInfo.textContent = '断面は未作成です';
    clearProfileMeasurement();
  }
  function sampleProfile() {
    if (!pointPositions || !meta) { setStatus('点群が読み込まれていません'); return; }
    var width = Number(profileWidth.value);
    if (!Number.isFinite(width) || width < 0.1 || width > 50) {
      setStatus('断面の幅は0.1〜50 mで指定してください');
      return;
    }
    var sampled = profileLine.type === 'trajectory' ?
      GenbaProfile.samplePolyline(pointPositions, pointCount, profileLine.points, width) :
      GenbaProfile.sampleLine(pointPositions, pointCount, profileLine.a, profileLine.b, width);
    profileLineGroup.children.slice().forEach(removeProfileObject);
    profilePendingMarker = null;
    var linePts = profileLine.type === 'trajectory' ? profileLine.points : [profileLine.a, profileLine.b];
    profileLineGroup.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(
      linePts.map(function (p) { return new THREE.Vector3().fromArray(p); })),
      new THREE.LineBasicMaterial({ color: 0xff9500 })));
    sampled.points.forEach(function (p) { p.h += meta.center_offset[2]; });
    profileData = sampled;
    profileInfo.textContent = 'ライン長 ' + sampled.length.toFixed(3) + ' m／帯幅 ±' +
      width.toFixed(3) + ' m／' + (sampled.thinned ? '抽出 ' + fmtNum(sampled.sampledCount) +
        ' 点 (表示 ' + fmtNum(sampled.points.length) + ' 点に間引き)' : 'サンプル ' + fmtNum(sampled.points.length) + ' 点');
    clearProfileMeasurement();
    setStatus(sampled.length > 0 ? (sampled.points.length ? '断面を作成しました' : '帯内に点がありません') :
      '軌跡の水平延長がありません');
  }
  function drawProfile() {
    if (!profileContext) return;
    var rect = profileCanvas.getBoundingClientRect(), w = rect.width, h = rect.height;
    if (w <= 0 || h <= 0) return;
    var ratio = window.devicePixelRatio || 1;
    profileCanvas.width = Math.round(w * ratio);
    profileCanvas.height = Math.round(h * ratio);
    var ctx = profileContext;
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.clearRect(0, 0, w, h);
    ctx.font = '12px sans-serif';
    ctx.fillStyle = '#6e6e73';
    profilePlot = null;
    if (!profileData) { ctx.fillText('断面は未作成です', 16, 28); return; }
    var pts = profileData.points, low = Infinity, high = -Infinity;
    pts.forEach(function (p) { low = Math.min(low, p.h); high = Math.max(high, p.h); });
    if (!pts.length) { low = meta ? meta.center_offset[2] : 0; high = low; }
    var pad = Math.max((high - low) * 0.1, 0.5);
    low -= pad; high += pad;
    var left = Math.max(64, ctx.measureText(low.toFixed(3)).width + 12,
      ctx.measureText(high.toFixed(3)).width + 12);
    var right = w - 24, top = 24, bottom = h - 44;
    if (right <= left || bottom <= top) return;
    var length = Math.max(profileData.length, 1e-9);
    profilePlot = { x: function (p) { return left + p.s / length * (right - left); },
      y: function (p) { return bottom - (p.h - low) / (high - low) * (bottom - top); } };
    ctx.lineWidth = 1;
    for (var tick = 0; tick <= 4; tick++) {
      var f = tick / 4, x = left + f * (right - left), y = bottom - f * (bottom - top);
      ctx.strokeStyle = '#e3e5ea';
      ctx.beginPath(); ctx.moveTo(x, top); ctx.lineTo(x, bottom); ctx.stroke();
      ctx.beginPath(); ctx.moveTo(left, y); ctx.lineTo(right, y); ctx.stroke();
      ctx.fillStyle = '#6e6e73';
      ctx.textAlign = 'center'; ctx.fillText((f * profileData.length).toFixed(3), x, bottom + 17);
      ctx.textAlign = 'right'; ctx.fillText((low + f * (high - low)).toFixed(3), left - 8, y + 4);
    }
    ctx.textAlign = 'left'; ctx.fillText('標高 m', 8, 14);
    ctx.textAlign = 'center'; ctx.fillText('距離 m', (left + right) / 2, h - 5);
    ctx.strokeStyle = '#86868b';
    [left, right].forEach(function (x, index) {
      ctx.beginPath(); ctx.moveTo(x, top); ctx.lineTo(x, bottom); ctx.stroke();
      ctx.fillText(index === 0 ? 'A' : 'B', x, 14);
    });
    ctx.fillStyle = '#0071e3';
    pts.forEach(function (p) { ctx.fillRect(profilePlot.x(p) - 1, profilePlot.y(p) - 1, 2, 2); });
    if (!pts.length) { ctx.textAlign = 'center'; ctx.fillText('帯内に点がありません', (left + right) / 2, (top + bottom) / 2); }
    ctx.strokeStyle = '#ff3b30'; ctx.fillStyle = '#ff3b30'; ctx.lineWidth = 2;
    if (profileSelection.length === 2) {
      ctx.beginPath();
      ctx.moveTo(profilePlot.x(profileSelection[0]), profilePlot.y(profileSelection[0]));
      ctx.lineTo(profilePlot.x(profileSelection[1]), profilePlot.y(profileSelection[1])); ctx.stroke();
    }
    profileSelection.forEach(function (p) {
      ctx.beginPath(); ctx.arc(profilePlot.x(p), profilePlot.y(p), 4, 0, Math.PI * 2); ctx.fill();
    });
  }
  profileCanvas.addEventListener('click', function (e) {
    if (!profileData || !profilePlot) return;
    var rect = profileCanvas.getBoundingClientRect(), x = e.clientX - rect.left, y = e.clientY - rect.top;
    var best = null, bestSq = 24 * 24;
    profileData.points.forEach(function (p) {
      var dx = profilePlot.x(p) - x, dy = profilePlot.y(p) - y, sq = dx * dx + dy * dy;
      if (sq <= bestSq) { best = p; bestSq = sq; }
    });
    if (!best) return;
    if (profileSelection.length === 2) profileSelection = [];
    profileSelection.push(best);
    if (profileSelection.length === 1) {
      profileMeasure.textContent = '点1: 距離 s=' + best.s.toFixed(3) + ' m / 標高 = ' + best.h.toFixed(3) + ' m';
    } else {
      var result = GenbaProfile.profileBetween(profileSelection[0], best);
      profileMeasure.textContent = 'ライン沿い距離 = ' + result.dAlong.toFixed(3) + ' m / 高低差 = ' +
        (result.dHeight < 0 ? '' : '+') + result.dHeight.toFixed(3) + ' m / 斜距離 = ' + result.slope.toFixed(3) + ' m';
    }
    drawProfile();
  });
  window.addEventListener('resize', drawProfile);
  if (typeof ResizeObserver !== 'undefined') new ResizeObserver(drawProfile).observe(profileCanvas);
  drawProfile();

  var annotations = [], currentDatasetKey = 'data', noteSequence = 0;
  var notesRestored = false, notesWritable = true;
  var noting = false, noteEditingId = null, noteSelected = null, noteTargetMarker = null;
  var noteHint = '注釈モード：点をクリックで選択';
  var noteGroup = new THREE.Group();
  scene.add(noteGroup);
  var btnNote = document.getElementById('btnNote');
  var noteName = document.getElementById('noteName');
  var noteMemo = document.getElementById('noteMemo');
  var noteTarget = document.getElementById('noteTarget');
  var noteList = document.getElementById('noteList');
  var noteCancel = document.getElementById('btnNoteCancelEdit');
  var noteImport = document.getElementById('noteImport');
  function setNoteMode(on) {
    noting = on;
    pointerStart = null;
    if (on) {
      measuring = false;
      btnMeasure.classList.remove('active');
      btnMeasure.setAttribute('aria-pressed', 'false');
      updateMeasureCurrent();
      setProfileLineMode(false);
    }
    btnNote.classList.toggle('active', on);
    btnNote.setAttribute('aria-pressed', String(on));
    container.classList.toggle('measuring', on || measuring || profileSelecting);
    hint.textContent = on ? noteHint : (measuring ? measureHint : (profileSelecting ? profileHint : normalHint));
  }
  btnNote.setAttribute('aria-pressed', 'false');
  btnNote.addEventListener('click', function () {
    setNoteMode(!noting);
    setStatus(noting ? noteHint : '表示中：' + fmtNum(pointCount) + ' 点');
  });
  function nextNoteName() {
    var number = 1;
    while (annotations.some(function (item) { return item.name === 'N' + number; })) number++;
    return 'N' + number;
  }
  function noteMarker(viewer) {
    var marker = new THREE.Mesh(new THREE.SphereGeometry(Math.max(dataDiag * 0.004, 0.3), 16, 12),
      new THREE.MeshBasicMaterial({ color: 0xffcc00 }));
    marker.position.fromArray(viewer);
    noteGroup.add(marker);
    return marker;
  }
  function removeNoteMarker(marker) {
    noteGroup.remove(marker);
    marker.geometry.dispose();
    marker.material.dispose();
  }
  function showNoteTarget() {
    if (noteTargetMarker) removeNoteMarker(noteTargetMarker);
    noteTargetMarker = noteSelected ? noteMarker(noteSelected.viewer) : null;
    noteTarget.textContent = noteSelected ? '対象点: ' + formatCoordinate(noteSelected.original) : '対象点: 未選択';
  }
  function resetNoteForm() {
    noteEditingId = null;
    noteSelected = null;
    noteName.value = '';
    noteMemo.value = '';
    noteCancel.classList.add('hidden');
    showNoteTarget();
  }
  noteCancel.addEventListener('click', resetNoteForm);
  function selectNotePoint(point) {
    noteSelected = { viewer: point.slice(), original: GenbaMeasure.toOriginal(point, meta.center_offset) };
    if (!noteEditingId && !noteName.value.trim()) noteName.value = nextNoteName();
    showNoteTarget();
    setStatus('注釈の対象点を選択しました');
  }
  function renderNotes() {
    noteGroup.children.slice().forEach(removeNoteMarker);
    noteTargetMarker = null;
    noteList.textContent = '';
    annotations.forEach(function (annotation) {
      noteMarker(annotation.viewer);
      var item = document.createElement('li');
      [annotation.name, formatCoordinate(annotation.original), annotation.memo, annotation.created].forEach(function (text, index) {
        var row = document.createElement('div');
        row.textContent = text;
        if (index === 2) row.className = 'note-memo';
        item.appendChild(row);
      });
      var edit = document.createElement('button');
      edit.type = 'button'; edit.className = 'btn'; edit.textContent = '編集';
      edit.addEventListener('click', function () {
        noteEditingId = annotation.id;
        noteSelected = { viewer: annotation.viewer.slice(), original: annotation.original };
        noteName.value = annotation.name;
        noteMemo.value = annotation.memo;
        noteCancel.classList.remove('hidden');
        showNoteTarget();
      });
      var del = document.createElement('button');
      del.type = 'button'; del.className = 'btn'; del.textContent = '削除';
      del.addEventListener('click', function () {
        annotations = annotations.filter(function (entry) { return entry.id !== annotation.id; });
        if (noteEditingId === annotation.id) resetNoteForm();
        renderNotes();
        saveNotes();
      });
      item.appendChild(edit); item.appendChild(del); noteList.appendChild(item);
    });
    showNoteTarget();
  }
  function originalToViewer(original) {
    var center = meta.center_offset;
    return [original.planeY - center[0], original.up - center[2], center[1] - original.planeX];
  }
  function rebaseNotes(items) {
    return items.map(function (item) { item.viewer = originalToViewer(item.original); return item; });
  }
  function noteNotice(message, centerChanged) {
    var messages = message ? [message] : [];
    if (centerChanged) messages.push('読み込んだ注釈の中心座標が現在の点群と異なります。元座標で配置しました');
    var bbox = meta && meta.bbox_original;
    if (bbox && Array.isArray(bbox.min) && Array.isArray(bbox.max)) {
      var outside = annotations.filter(function (item) {
        return [item.original.planeY, item.original.planeX, item.original.up].some(function (value, axis) {
          var margin = (bbox.max[axis] - bbox.min[axis]) * 0.5;
          return value < bbox.min[axis] - margin || value > bbox.max[axis] + margin;
        });
      }).length;
      if (outside) messages.push('注釈 ' + outside + ' 件が現在の点群の範囲外にあります');
    }
    return messages.join(' / ');
  }
  function saveNotes() {
    if (!notesRestored) return false;
    if (!notesWritable) { setStatus('注釈の元データを退避できないため保存を停止しています'); return false; }
    try {
      window.localStorage.setItem(GenbaNotes.storageKey(currentDatasetKey), GenbaNotes.serialize(annotations, meta));
      return true;
    } catch (err) { setStatus('注釈を保存できませんでした'); return false; }
  }
  function restoreNotes() {
    var key = GenbaNotes.storageKey(currentDatasetKey), stored = null;
    try {
      stored = GenbaNotes.readStorage(window.localStorage, key);
      annotations = stored !== null ? rebaseNotes(GenbaNotes.parse(stored)) : [];
      var notice = noteNotice('');
      if (notice) setStatus(notice);
    } catch (err) {
      annotations = [];
      var message = '注釈を復元できませんでした：' + err.message;
      if (stored !== null) {
        try {
          GenbaNotes.backUpInvalidStorage(window.localStorage, key, stored);
          message += ' (元データを退避しました)';
        } catch (backupError) {
          notesWritable = false;
          message += ' (元データを退避できないため保存を停止しています)';
        }
      } else notesWritable = false;
      setStatus(message);
    }
    notesRestored = true;
    renderNotes();
  }
  function replaceNotes(items) {
    if (!notesRestored) return false;
    var validated = rebaseNotes(GenbaNotes.parse(GenbaNotes.serialize(items)));
    annotations = validated;
    resetNoteForm();
    renderNotes();
    var saved = saveNotes(), notice = noteNotice('');
    if (saved && notice) setStatus(notice);
    return saved;
  }
  window.GenbaNoteStore = {
    list: function () { return annotations.slice(); },
    add: function (annotation) { if (notesRestored) return replaceNotes(annotations.concat([annotation])); },
    replaceAll: replaceNotes,
    clear: function () { if (notesRestored) return replaceNotes([]); }
  };
  document.getElementById('btnNoteSave').addEventListener('click', function () {
    if (!notesRestored) return;
    if (!noteSelected) { setStatus('注釈の対象点を選択してください'); return; }
    var existing = annotations.find(function (item) { return item.id === noteEditingId; });
    var now = new Date().toISOString();
    var id = existing ? existing.id : now + '-' + (++noteSequence);
    while (!existing && annotations.some(function (item) { return item.id === id; })) id = now + '-' + (++noteSequence);
    var annotation = GenbaNotes.createAnnotation({ id: id, name: noteName.value.trim() || nextNoteName(),
      viewer: noteSelected.viewer, original: noteSelected.original, memo: noteMemo.value,
      created: existing ? existing.created : now, updated: now });
    if (existing) annotations = annotations.map(function (item) { return item.id === existing.id ? annotation : item; });
    else annotations.push(annotation);
    resetNoteForm();
    renderNotes();
    if (saveNotes()) setStatus('注釈を保存しました');
  });
  document.getElementById('btnNoteExport').addEventListener('click', function () {
    var url = URL.createObjectURL(new Blob([GenbaNotes.serialize(annotations, meta)], { type: 'application/json' }));
    var link = document.createElement('a');
    link.href = url; link.download = 'annotations-' + currentDatasetKey + '.json';
    document.body.appendChild(link); link.click(); link.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 0);
  });
  noteImport.addEventListener('change', function () {
    var file = noteImport.files[0], version = datasetVersion;
    if (!file) return;
    file.text().then(function (text) {
      var validated = GenbaNotes.parse(text);
      if (version !== datasetVersion || !notesRestored) return;
      var context = JSON.parse(text).dataset;
      var changed = context && !sameCenter(context.center_offset, meta.center_offset, 0);
      if (replaceNotes(validated)) setStatus(noteNotice('注釈を読み込みました', changed));
    }).catch(function (err) {
      if (version === datasetVersion) setStatus('注釈の読み込みエラー：' + err.message);
    }).finally(function () { noteImport.value = ''; });
  });

  var defaultTarget = new THREE.Vector3(0, 0, 0), defaultCamPos = new THREE.Vector3(60, 50, 60);

  function resetView() {
    camera.position.copy(defaultCamPos);
    controls.target.copy(defaultTarget);
    controls.update();
  }
  document.getElementById('btnReset').addEventListener('click', resetView);

  var sizeSlider = document.getElementById('pointSize');
  var sizeVal = document.getElementById('pointSizeVal');
  sizeSlider.addEventListener('input', function () {
    sizeVal.textContent = sizeSlider.value;
    if (pointsObj) pointsObj.material.size = parseFloat(sizeSlider.value);
  });

  var btnRgb = document.getElementById('btnRgb');
  var btnHeight = document.getElementById('btnHeight');
  function setColorMode(mode) {
    if (!pointsObj) return;
    pointsObj.geometry.setAttribute('color',
      mode === 'height' ? heightColors : rgbColors);
    pointsObj.geometry.attributes.color.needsUpdate = true;
    btnRgb.classList.toggle('active', mode === 'rgb');
    btnHeight.classList.toggle('active', mode === 'height');
  }
  btnRgb.addEventListener('click', function () { setColorMode('rgb'); });
  btnHeight.addEventListener('click', function () { setColorMode('height'); });

  var trajGroup = new THREE.Group();
  scene.add(trajGroup);
  document.getElementById('chkTraj').addEventListener('change', function (e) {
    trajGroup.visible = e.target.checked;
  });

  var photoGroup = new THREE.Group();
  scene.add(photoGroup);
  var photoBase = 'data/';
  var trajectoryNote = '', photoSummaryText = '写真なし';
  function updatePhotoSummary() {
    photoSummary.textContent = photoSummaryText + (trajectoryNote ? ' / ' + trajectoryNote : '');
  }
  function photoUrl(base, url) {
    return base + url.split('/').map(function (part) { return encodeURIComponent(part); }).join('/');
  }
  var photoSummary = document.getElementById('photoSummary');
  var photoList = document.getElementById('photoList');
  var photoModal = document.getElementById('photoModal');
  var photoModalImg = document.getElementById('photoModalImg');
  var photoPreviousFocus = null;
  function openPhoto(photo, base) {
    photoPreviousFocus = document.activeElement;
    if (photo.url) photoModalImg.src = photoUrl(base, photo.url);
    else photoModalImg.removeAttribute('src');
    document.getElementById('photoModalName').textContent = photo.file;
    document.getElementById('photoModalMeta').textContent =
      '撮影時刻: ' + (photo.time || '—') + ' / 緯度: ' + (photo.lat == null ? '—' : photo.lat) +
      ' / 経度: ' + (photo.lon == null ? '—' : photo.lon) +
      ' / 標高: ' + (photo.alt == null ? '—' : photo.alt + ' m');
    photoModal.classList.remove('hidden');
    document.getElementById('photoModalClose').focus();
  }
  function closePhoto() {
    photoModal.classList.add('hidden');
    photoModalImg.removeAttribute('src');
    if (photoPreviousFocus) photoPreviousFocus.focus();
    photoPreviousFocus = null;
  }
  document.getElementById('photoModalClose').addEventListener('click', closePhoto);
  document.getElementById('photoModalBackdrop').addEventListener('click', closePhoto);
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && !photoModal.classList.contains('hidden')) closePhoto();
  });
  function clearPhotos() {
    photoGroup.children.slice().forEach(function (pin) {
      photoGroup.remove(pin);
      pin.geometry.dispose();
      pin.material.dispose();
    });
    photoList.textContent = '';
    photoSummaryText = '写真なし';
    updatePhotoSummary();
    closePhoto();
  }
  function loadPhotos(base, version) {
    clearPhotos();
    photoBase = base;
    return fetch(base + 'photos.json').then(function (r) {
      if (version !== datasetVersion) throw new Error('stale dataset');
      if (!r.ok) throw new Error('none');
      return r.json();
    }).then(function (data) {
      if (version !== datasetVersion) throw new Error('stale dataset');
      var photos = data.photos || [];
      if (!photos.length) return;
      var positioned = 0;
      photos.forEach(function (photo) {
        if (photo.positioned && photo.p) {
          var pin = new THREE.Mesh(
            new THREE.SphereGeometry(Math.max(dataDiag * 0.006, 0.4), 16, 12),
            new THREE.MeshBasicMaterial({ color: 0xaf52de }));
          pin.position.fromArray(photo.p);
          pin.userData.photo = photo;
          photoGroup.add(pin);
          positioned++;
        } else if (photo.url) {
          var button = document.createElement('button');
          button.type = 'button';
          button.title = photo.file;
          var image = document.createElement('img');
          image.src = photoUrl(base, photo.url);
          image.alt = photo.file;
          image.loading = 'lazy';
          button.appendChild(image);
          button.addEventListener('click', function () { openPhoto(photo, base); });
          photoList.appendChild(button);
        }
      });
      photoSummaryText = 'ピン表示 ' + positioned + ' 件／位置なし ' + (photos.length - positioned) + ' 件';
      updatePhotoSummary();
    }).catch(function () { if (version === datasetVersion) clearPhotos(); });
  }

  function loadTrajectory(base, version) {
    fetch(base + 'trajectory.json').then(function (r) {
      if (version !== datasetVersion) throw new Error('stale dataset');
      if (!r.ok) throw new Error('none');
      return r.json();
    }).then(function (tj) {
      if (version !== datasetVersion) throw new Error('stale dataset');
      trajectoryNote = tj.note || '';
      updatePhotoSummary();
      var pts = tj.points || [];
      if (!Array.isArray(pts) || !pts.every(function (point) { return point && Array.isArray(point.p) &&
          point.p.length === 3 && point.p.every(function (value) { return typeof value === 'number' && Number.isFinite(value); }); })) {
        throw new Error('invalid trajectory');
      }
      document.getElementById('infoTraj').textContent =
        fmtNum(tj.count != null ? tj.count : pts.length) + ' 点（' + (tj.source_file || '') + '）';
      if (!pts.length) return;
      var linePos = new Float32Array(pts.length * 3);
      pts.forEach(function (p, i) {
        linePos[i * 3] = p.p[0]; linePos[i * 3 + 1] = p.p[1]; linePos[i * 3 + 2] = p.p[2];
      });
      if (!linePos.every(function (value) { return Number.isFinite(value); })) throw new Error('invalid trajectory');
      var lineGeo = new THREE.BufferGeometry();
      lineGeo.setAttribute('position', new THREE.BufferAttribute(linePos, 3));
      var line = new THREE.Line(lineGeo, new THREE.LineBasicMaterial({ color: 0xff9500 }));
      trajGroup.add(line);
      var markerGeo = new THREE.BufferGeometry();
      markerGeo.setAttribute('position', new THREE.BufferAttribute(linePos.slice(), 3));
      var markers = new THREE.Points(markerGeo, new THREE.PointsMaterial({
        color: 0xff3b30, size: 2.6, sizeAttenuation: true
      }));
      trajGroup.add(markers);
      // start / end markers
      [0, pts.length - 1].forEach(function (idx, k) {
        var s = new THREE.Mesh(
          new THREE.SphereGeometry(0.9, 16, 12),
          new THREE.MeshBasicMaterial({ color: k === 0 ? 0x34c759 : 0x0a84ff }));
        s.position.set(pts[idx].p[0], pts[idx].p[1], pts[idx].p[2]);
        trajGroup.add(s);
      });
      trajectoryPoints = pts.map(function (point) { return point.p.slice(); });
      var centersMatch = sameCenter(tj.center_offset_used, meta.center_offset, 0.01);
      updateTrajectoryAlignment(centersMatch && (!tj.geo_origin || meta.output_points === 0));
    }).catch(function () {
      if (version !== datasetVersion) return;
      trajectoryPoints = [];
      updateTrajectoryAlignment(false);
      trajGroup.children.slice().forEach(function (obj) {
        trajGroup.remove(obj); obj.geometry.dispose(); obj.material.dispose();
      });
      document.getElementById('infoTraj').textContent = 'なし';
    });
  }

  var meshGroup = new THREE.Group();
  scene.add(meshGroup);
  var chkMesh = document.getElementById('chkMesh');
  var infoMesh = document.getElementById('infoMesh');
  meshGroup.visible = chkMesh.checked;
  chkMesh.addEventListener('change', function () { meshGroup.visible = chkMesh.checked; });
  function clearMesh() {
    meshGroup.children.slice().forEach(function (mesh) {
      meshGroup.remove(mesh);
      mesh.geometry.dispose();
      mesh.material.dispose();
    });
  }
  function loadMesh(base, version) {
    var meshMeta;
    return fetch(base + 'mesh.json').then(function (r) {
      if (version !== datasetVersion) throw new Error('stale dataset');
      var contentType = (r.headers.get('Content-Type') || '').split(';')[0].trim().toLowerCase();
      if (!r.ok || !(contentType === 'application/json' || contentType.endsWith('+json'))) throw new Error('none');
      return r.json().catch(function () { throw new Error('none'); });
    }).then(function (data) {
      if (version !== datasetVersion) throw new Error('stale dataset');
      meshMeta = data;
      var warnings = data.warning_count ? ' (警告 ' + fmtNum(data.warning_count) + ' 件)' : '';
      if (data.triangle_count === 0) {
        infoMesh.textContent = '表示できる面がありません' + warnings;
        return null;
      }
      if (data.aligned !== true) {
        infoMesh.textContent = (data.coord_note || '位置合わせできないため重ね表示しません') + warnings;
        return null;
      }
      return fetch(base + 'mesh.bin').then(function (r) {
        if (version !== datasetVersion) throw new Error('stale dataset');
        if (!r.ok) throw new Error('mesh.bin が読めません');
        return r.arrayBuffer();
      });
    }).then(function (buf) {
      if (version !== datasetVersion || buf === null) return;
      if (!Number.isInteger(meshMeta.triangle_count) || meshMeta.triangle_count < 0 ||
          buf.byteLength !== meshMeta.triangle_count * 36) throw new Error('mesh.bin のサイズが不正です');
      var geometry = new THREE.BufferGeometry();
      geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(buf), 3));
      var material = new THREE.MeshBasicMaterial({ color: 0x0a84ff, transparent: true,
        opacity: 0.35, side: THREE.DoubleSide, depthWrite: false });
      meshGroup.add(new THREE.Mesh(geometry, material));
      infoMesh.textContent = meshMeta.source_file + ' (三角形 ' + fmtNum(meshMeta.triangle_count) + ')' +
        (meshMeta.warning_count ? ' (警告 ' + fmtNum(meshMeta.warning_count) + ' 件)' : '');
    }).catch(function (err) {
      if (version !== datasetVersion) return;
      clearMesh();
      infoMesh.textContent = err.message === 'none' ? 'なし' : '読み込みエラー：' + err.message;
    });
  }

  function loadPoints(base, version) {
    return fetch(base + 'meta.json').then(function (r) {
      if (version !== datasetVersion) throw new Error('stale dataset');
      if (!r.ok) throw new Error('meta.json が読めません');
      return r.json();
    }).then(function (m) {
      if (version !== datasetVersion) throw new Error('stale dataset');
      meta = m;
      document.getElementById('infoSource').textContent = m.source_file || '—';
      document.getElementById('infoFormat').textContent = m.source_format || '—';
      document.getElementById('infoInput').textContent = fmtNum(m.input_points || 0);
      document.getElementById('infoOutput').textContent = fmtNum(m.output_points || 0) +
        (m.stride > 1 ? '（1/' + m.stride + ' に間引き）' : '');
      document.getElementById('infoRgb').textContent = m.has_rgb ? 'あり' :
        'なし（高さ色で代替表示）';
      document.getElementById('infoSize').textContent = fmtSize(m.size_m);
      setStatus('点群を読み込み中…');
      return fetch(base + 'points.bin');
    }).then(function (r) {
      if (version !== datasetVersion) throw new Error('stale dataset');
      if (!r.ok) throw new Error('points.bin が読めません');
      return r.arrayBuffer();
    }).then(function (buf) {
      if (version !== datasetVersion) throw new Error('stale dataset');
      var count = meta.output_points;
      var expected = count * 16;
      if (buf.byteLength < expected) {
        throw new Error('points.bin が不足しています (' + buf.byteLength + ' / ' + expected + ')');
      }
      var f32 = new Float32Array(buf, 0, count * 4);
      var u8 = new Uint8Array(buf);
      var positions = new Float32Array(count * 3);
      var rgbArr = new Float32Array(count * 3);
      rgbColors = new THREE.BufferAttribute(rgbArr, 3);
      var minY = Infinity, maxY = -Infinity;
      for (var i = 0; i < count; i++) {
        var y = f32[i * 4 + 1];
        positions[i * 3] = f32[i * 4];
        positions[i * 3 + 1] = y;
        positions[i * 3 + 2] = f32[i * 4 + 2];
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
        rgbArr[i * 3] = u8[i * 16 + 12] / 255;
        rgbArr[i * 3 + 1] = u8[i * 16 + 13] / 255;
        rgbArr[i * 3 + 2] = u8[i * 16 + 14] / 255;
      }
      var heightArr = new Float32Array(count * 3);
      heightColors = new THREE.BufferAttribute(heightArr, 3);
      var span = Math.max(maxY - minY, 1e-9);
      for (var j = 0; j < count; j++) {
        var c = heightRGB((positions[j * 3 + 1] - minY) / span);
        heightArr[j * 3] = c[0];
        heightArr[j * 3 + 1] = c[1];
        heightArr[j * 3 + 2] = c[2];
      }
      var geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
      geo.setAttribute('color', rgbColors);
      var mat = new THREE.PointsMaterial({
        size: parseFloat(sizeSlider.value), vertexColors: true, sizeAttenuation: true
      });
      if (pointsObj) {
        scene.remove(pointsObj);
        pointsObj.geometry.dispose();
        pointsObj.material.dispose();
      }
      pointPositions = positions;
      pointCount = count;
      pointsObj = new THREE.Points(geo, mat);
      scene.add(pointsObj);
      setColorMode(meta.has_rgb ? 'rgb' : 'height');

      var size = meta.size_m || [100, 100, 20];
      var diag = Math.sqrt(size[0] * size[0] + size[1] * size[1] + size[2] * size[2]);
      dataDiag = diag;
      defaultCamPos.set(diag * 0.55, diag * 0.45, diag * 0.55);
      defaultTarget.set(0, 0, 0);
      grid.scale.setScalar(Math.max(diag / 200, 0.01));
      camera.far = Math.max(diag * 20, 1000);
      camera.near = Math.max(diag / 1000, 0.05);
      camera.updateProjectionMatrix();
      resetView();
      setStatus(measuring ? measureHint : '表示中：' + fmtNum(count) + ' 点');
      restoreNotes();
      loadTrajectory(base, version);
      loadPhotos(base, version);
      loadMesh(base, version);
    }).catch(function (err) {
      if (version !== datasetVersion) return;
      setStatus('読み込みエラー：' + err.message);
    });
  }
  function loadDataset(base, datasetKey) {
    var version = ++datasetVersion;
    notesRestored = false;
    notesWritable = true;
    currentDatasetKey = datasetKey || 'data';
    setNoteMode(false);
    annotations = [];
    resetNoteForm();
    renderNotes();
    trajectoryNote = '';
    clearMeasurements();
    clearPhotos();
    clearProfile();
    clearMesh();
    trajGroup.children.slice().forEach(function (obj) {
      trajGroup.remove(obj);
      obj.geometry.dispose();
      obj.material.dispose();
    });
    if (pointsObj) {
      scene.remove(pointsObj);
      pointsObj.geometry.dispose();
      pointsObj.material.dispose();
      pointsObj = null;
    }
    pointPositions = null;
    pointCount = 0;
    rgbColors = heightColors = meta = null;
    dataDiag = 0;
    ['infoSource', 'infoFormat', 'infoInput', 'infoOutput', 'infoRgb', 'infoSize', 'infoTraj', 'infoMesh'].forEach(function (id) {
      document.getElementById(id).textContent = '—';
    });
    setStatus('読み込み中…');
    loadPoints(base, version);
  }

  var serverMode = false, uploading = false;
  var serverUi = document.getElementById('serverUi');
  var datasetSelect = document.getElementById('datasetSelect');
  var fileInput = document.getElementById('fileInput');
  var uploadStatus = document.getElementById('uploadStatus');
  var viewerCard = document.querySelector('.viewer-card');
  function fetchDatasets() {
    return fetch('api/datasets', { cache: 'no-store' }).then(function (r) {
      if (!r.ok) throw new Error('データセット一覧が読めません');
      return r.json();
    }).then(function (datasets) {
      if (!Array.isArray(datasets)) throw new Error('データセット一覧の形式が不正です');
      return datasets;
    });
  }
  function selectDataset(datasets, preferred) {
    datasetSelect.textContent = '';
    datasets.forEach(function (dataset) {
      var option = document.createElement('option');
      option.value = dataset.id;
      option.textContent = dataset.label || dataset.source_file || dataset.id;
      datasetSelect.appendChild(option);
    });
    if (!datasets.length) {
      setStatus('データセットがありません。データを追加してください');
      return;
    }
    var selected = datasets.find(function (d) { return d.id === preferred; }) ||
      datasets.find(function (d) { return d.id === 'default'; }) || datasets[0];
    datasetSelect.value = selected.id;
    loadDataset('datasets/' + encodeURIComponent(selected.id) + '/', selected.id);
  }
  datasetSelect.addEventListener('change', function () {
    loadDataset('datasets/' + encodeURIComponent(datasetSelect.value) + '/', datasetSelect.value);
  });
  fetch('api/config').then(function (response) {
    return response.ok ? response.json() : null;
  }).then(function (config) {
    if (config && config.standalone === false && config.e57 === true) fileInput.accept += ',.e57';
  }).catch(function () {});

  async function openE57(form) {
    var response = await fetch('/api/convert', { method: 'POST', body: form });
    var result = await response.json();
    if (!response.ok || !result.ok) throw new Error(result.error || 'E57 の変換に失敗しました');
    var endpoint = '/api/jobs/' + encodeURIComponent(result.job);
    while (result.state === 'running') {
      uploadStatus.textContent = result.stage === 'e57' ? 'E57 変換' : '変換中…';
      await new Promise(function (resolve) { setTimeout(resolve, 1000); });
      response = await fetch(endpoint, { cache: 'no-store' });
      if (!response.ok) throw new Error('変換の進捗を取得できません');
      result = await response.json();
    }
    if (result.state !== 'done') throw new Error(result.error || 'E57 の変換に失敗しました');
    var url = new URL('/v2.html', location.href);
    url.searchParams.set('copc', result.dataset.copc_url);
    location.assign(url);
  }

  function uploadFiles(files) {
    if (!serverMode || uploading || !files.length) return;
    var form = new FormData();
    Array.prototype.forEach.call(files, function (file) { form.append('files', file); });
    uploading = true;
    fileInput.disabled = true;
    uploadStatus.textContent = '変換中… (大きな LAS は数十秒かかります)';
    var isE57 = Array.prototype.some.call(files, function (file) { return /\.e57$/i.test(file.name); });
    var pending = isE57 ? openE57(form) : fetch('api/upload', { method: 'POST', body: form }).then(function (r) {
      return r.json().then(function (result) {
        if (!r.ok || !result.ok) throw new Error(result.error || 'アップロードに失敗しました');
        return result;
      });
    }).then(function (result) {
      return fetchDatasets().then(function (datasets) {
        selectDataset(datasets, result.id);
        uploadStatus.textContent = '追加しました' + (result.warnings.length ? '：' + result.warnings.join(' / ') : '');
      });
    });
    pending.catch(function (err) {
      uploadStatus.textContent = err.message;
    }).finally(function () {
      uploading = false;
      fileInput.disabled = false;
      fileInput.value = '';
    });
  }
  fileInput.addEventListener('change', function () { uploadFiles(fileInput.files); });
  viewerCard.addEventListener('dragover', function (e) {
    if (!serverMode) return;
    e.preventDefault();
    viewerCard.classList.add('dragover');
  });
  viewerCard.addEventListener('dragleave', function (e) {
    if (!viewerCard.contains(e.relatedTarget)) viewerCard.classList.remove('dragover');
  });
  viewerCard.addEventListener('drop', function (e) {
    if (!serverMode) return;
    e.preventDefault();
    viewerCard.classList.remove('dragover');
    uploadFiles(e.dataTransfer.files);
  });
  fetchDatasets().then(function (datasets) {
    serverMode = true;
    serverUi.classList.remove('hidden');
    selectDataset(datasets, new URLSearchParams(window.location.search).get('dataset'));
  }).catch(function () {
    serverMode = false;
    serverUi.classList.add('hidden');
    loadDataset('data/');
  });
})();
