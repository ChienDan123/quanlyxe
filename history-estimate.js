/* history-estimate.js — Dựng «lịch sử ước lượng» cho thao tác đã xảy ra TRƯỚC khi có nhật ký. Hàm thuần: không DOM, không mạng.
   Chỉ đọc dữ liệu hiện có (cờ done / imgChecked / orphanPushed + dấu thời gian). Không có giá trị TRƯỚC nên KHÔNG hoàn tác được:
   muốn khôi phục thì đối chiếu giá trị trên Google Sheet thật hoặc dùng «Lịch sử phiên bản» / «Show edit history» của Sheet. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.HistoryEstimate = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  var DEFAULT_CONFIG = { maxRecords: 2000, reason: 'ước lượng — không có giá trị TRƯỚC', source: 'UOC_LUONG' };
  var KINDS = [
    { field: 'done', type: 'GAN_PHIEU', ts: ['updatedAt', 'imgCheckedAt'] },
    { field: 'imgChecked', type: 'DA_KIEM_ANH', ts: ['imgCheckedAt', 'updatedAt'] },
    { field: 'orphanPushed', type: 'GHI_PHIEU_LA', ts: ['updatedAt'] }
  ];
  function s(x) { return x == null ? '' : String(x); }
  function tsOf(it, keys) {
    for (var i = 0; i < keys.length; i++) { var v = Number(it[keys[i]]); if (isFinite(v) && v > 0) return v; }
    return 0;
  }
  // items: các mục phiếu hiện có. opts: { store: {records}, PG: PlateGuard, cfg }
  function estimateRecords(items, opts) {
    opts = opts || {};
    var cfg = Object.assign({}, DEFAULT_CONFIG, opts.cfg || {});
    var recs = (opts.store && opts.store.records) || [], real = {}, haveEst = {}, out = [], skipped = 0;
    recs.forEach(function (r) {
      var id = r.extra && r.extra.itemId;
      if (r.estimated) haveEst[r.id] = 1; else if (id) real[id] = 1;
    });
    (items || []).forEach(function (it) {
      if (!it || !it.id) return;
      if (real[it.id]) { skipped++; return; }                       // đã có nhật ký thật cho mục này: không dựng đè
      var ticketPlate = s(it.ticketPlateOrig || it.bienSoRaw), carPlate = s(it.bienSo);
      var mismatch = false;
      if (opts.PG && ticketPlate && carPlate) mismatch = opts.PG.comparePlates(carPlate, ticketPlate).level === 'DIFFERENT';
      KINDS.forEach(function (k) {
        if (!it[k.field]) return;
        var id = 'est|' + it.id + '|' + k.type;
        if (haveEst[id]) { skipped++; return; }
        var ts = tsOf(it, k.ts);
        if (!ts) { skipped++; return; }                              // không có dấu thời gian thì không dựng
        out.push({ id: id, ts: ts, source: cfg.source, actor: '', type: k.type, ticketId: s(it.scanId).slice(0, 8), fileName: s(it.sheetLabel),
          ticketPlate: ticketPlate, fromCar: '', toCar: carPlate, plateMismatch: mismatch, estimated: true, reason: cfg.reason,
          changes: [{ path: it.id + '.' + k.field, before: null, after: true }], extra: { itemId: it.id, sheet: false, estimated: true } });
      });
    });
    out.sort(function (a, b) { return b.ts - a.ts; });
    if (out.length > cfg.maxRecords) out = out.slice(0, cfg.maxRecords);
    out.sort(function (a, b) { return a.ts - b.ts; });
    return { records: out, skipped: skipped };
  }
  return { DEFAULT_CONFIG: DEFAULT_CONFIG, estimateRecords: estimateRecords };
});
