// Annotation records and validation, independent of DOM, THREE and storage.
(function () {
  'use strict';
  function fail(message) { throw new Error(message); }
  function finite(n) { return typeof n === 'number' && Number.isFinite(n); }
  function iso(value) {
    return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(value) && Number.isFinite(Date.parse(value));
  }
  function validate(annotation) {
    if (!annotation || typeof annotation !== 'object' || Array.isArray(annotation)) fail('注釈の形式が不正です');
    if (typeof annotation.id !== 'string' || !annotation.id) fail('注釈IDがありません');
    if (typeof annotation.name !== 'string' || typeof annotation.memo !== 'string') fail('点名・メモは文字列で指定してください');
    if (!Array.isArray(annotation.viewer) || annotation.viewer.length !== 3 || ![0, 1, 2].every(function (index) { return finite(annotation.viewer[index]); })) fail('ビューア座標が不正です');
    var original = annotation.original;
    if (!original || !finite(original.planeX) || !finite(original.planeY) || !finite(original.up)) fail('元座標が不正です');
    if (!iso(annotation.created) || !iso(annotation.updated)) fail('注釈の日時が不正です');
    return { id: annotation.id, name: annotation.name, viewer: annotation.viewer.slice(),
      original: { planeX: original.planeX, planeY: original.planeY, up: original.up },
      memo: annotation.memo, created: annotation.created, updated: annotation.updated };
  }
  // Callers supply the ID and creation time so construction is deterministic.
  function createAnnotation(fields) {
    if (!fields || typeof fields !== 'object') fail('注釈の項目がありません');
    return validate({ id: fields.id, name: fields.name, viewer: fields.viewer, original: fields.original,
      memo: fields.memo == null ? '' : fields.memo, created: fields.created,
      updated: fields.updated == null ? fields.created : fields.updated });
  }
  function validateAll(annotations) {
    if (!Array.isArray(annotations)) fail('注釈一覧が不正です');
    var ids = Object.create(null);
    return Array.from(annotations, function (annotation) {
      var item = validate(annotation);
      if (ids[item.id]) fail('注釈IDが重複しています');
      ids[item.id] = true;
      return item;
    });
  }
  function serialize(annotations, context) {
    var data = { version: 1, exported: new Date().toISOString(), annotations: validateAll(annotations) };
    if (context) data.dataset = { source_file: context.source_file, center_offset: context.center_offset };
    return JSON.stringify(data, null, 2);
  }
  function parse(jsonText) {
    var data = JSON.parse(jsonText);
    if (!data || data.version !== 1) fail('未対応の注釈バージョンです');
    if (!iso(data.exported)) fail('書き出し日時が不正です');
    return validateAll(data.annotations);
  }
  function storageKey(datasetKey) { return 'genba.annotations.' + datasetKey; }
  function legacyStorageKey(key) { return 'lrtk.' + key.slice('genba.'.length); }
  function backUpInvalidStorage(storage, key, value) {
    var legacy = legacyStorageKey(key);
    storage.setItem(key + '.broken-' + new Date().toISOString(), value);
    if (storage.getItem(legacy) === value) storage.removeItem(legacy);
    if (storage.getItem(key) === value) storage.removeItem(key);
  }
  function readStorage(storage, key) {
    var value = storage.getItem(key);
    if (value !== null) return value;
    value = storage.getItem(legacyStorageKey(key));
    if (value !== null) {
      try { storage.setItem(key, value); } catch (_) { /* The old value remains readable. */ }
    }
    return value;
  }
  var api = { createAnnotation: createAnnotation, serialize: serialize, parse: parse, storageKey: storageKey, readStorage: readStorage, backUpInvalidStorage: backUpInvalidStorage };
  if (typeof window !== 'undefined') window.GenbaNotes = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
