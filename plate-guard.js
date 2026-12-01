/* plate-guard.js — So biển trên phiếu với biển xe, hạ độ tin cậy, quét phiếu lệch biển. Hàm thuần. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PlateGuard = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var DEFAULT_CONFIG = { farDistance: 3, minReadConf: 0.6, mismatchCap: 0.4, mismatchCapWithId: 0.6, reviewBelow: 0.65, sureFrom: 0.85 };
  function mergeConfig(c) {
    var o = {}, k;
    for (k in DEFAULT_CONFIG) o[k] = DEFAULT_CONFIG[k];
    if (c) for (k in c) if (c[k] !== undefined && k in DEFAULT_CONFIG) o[k] = c[k];
    return o;
  }
  function normalizePlate(x) { return (x == null ? '' : String(x)).toUpperCase().replace(/[^0-9A-Z]/g, ''); }
  function lev(a, b) {
    var m = a.length, n = b.length, i, j, prev = [], cur;
    for (j = 0; j <= n; j++) prev[j] = j;
    for (i = 1; i <= m; i++) {
      cur = [i];
      for (j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = cur;
    }
    return prev[n];
  }

  // level: MATCH | NEAR (lệch nhẹ, nhiều khả năng đọc nhầm) | DIFFERENT (khác tỉnh/series hoặc lệch lớn) | UNKNOWN
  function comparePlates(carPlate, ticketPlate, opts) {
    var cfg = mergeConfig(opts), a = normalizePlate(ticketPlate), b = normalizePlate(carPlate);
    var base = { a: a, b: b, distance: null, message: '' };
    if (a.length < 5 || !/\d/.test(a) || b.length < 5) { base.level = 'UNKNOWN'; return base; }
    if (opts && opts.conf != null && opts.conf < cfg.minReadConf) { base.level = 'UNKNOWN'; return base; }
    if (a === b) { base.level = 'MATCH'; base.distance = 0; return base; }
    var d = lev(a, b);
    var different = a.slice(0, 2) !== b.slice(0, 2) || a.slice(2, 4) !== b.slice(2, 4) || d >= cfg.farDistance;
    base.distance = d;
    base.level = different ? 'DIFFERENT' : 'NEAR';
    base.message = 'Biển trên phiếu: ' + ticketPlate + ' ≠ biển xe: ' + carPlate;
    return base;
  }

  // Trước khi áp dụng / gán / ghi phiếu lạ. Trùng tên chủ không đủ để bỏ qua.
  function guardApply(ticket, targetCarPlate, opts) {
    var cmp = comparePlates(targetCarPlate, ticket && ticket.plate, { conf: ticket && ticket.plateConf, farDistance: opts && opts.farDistance, minReadConf: opts && opts.minReadConf });
    var need = cmp.level === 'DIFFERENT';
    return { needConfirm: need, twoStep: need, defaultButton: need ? 'HUY' : null, level: cmp.level, message: need ? cmp.message : '', cmp: cmp };
  }

  function norm(x) { return (x == null ? '' : String(x)).toLowerCase().replace(/\s+/g, ' ').trim(); }
  // Ứng viên xe đích, xếp theo điểm. cars: [{plate, vin, engine, owner}]
  function suggestCars(ticket, cars) {
    var out = [];
    (cars || []).forEach(function (c) {
      var sc = 0, why = [], cmp = comparePlates(c.plate, ticket.plate, { conf: ticket.plateConf });
      if (cmp.level === 'MATCH') { sc += 100; why.push('Trùng biển'); } else if (cmp.level === 'NEAR') { sc += 60; why.push('Biển gần giống'); }
      if (ticket.vin && c.vin && norm(ticket.vin) === norm(c.vin)) { sc += 80; why.push('Trùng số khung'); }
      if (ticket.engine && c.engine && norm(ticket.engine) === norm(c.engine)) { sc += 80; why.push('Trùng số máy'); }
      if (ticket.owner && c.owner && norm(ticket.owner) === norm(c.owner)) { sc += 10; why.push('Trùng tên chủ'); }
      if (sc > 0) out.push({ car: c, plate: c.plate, score: sc, reasons: why });
    });
    return out.sort(function (x, y) { return y.score - x.score; });
  }

  // Độ tin cậy: biển phiếu ≠ biển xe thì bị hạ mạnh và tối đa mức "Nên xem lại".
  function scoreConfidence(base, sig, cfgIn) {
    var c = mergeConfig(cfgIn), score = base, reasons = [], capped = false;
    if (sig && sig.plateLevel === 'DIFFERENT') {
      var cap = (sig.vinMatch || sig.engineMatch) ? c.mismatchCapWithId : c.mismatchCap;
      if (score > cap) { score = cap; capped = true; }
      reasons.push('Biển trên phiếu khác biển xe' + (sig.ownerMatch ? ' (chỉ trùng tên chủ)' : ''));
    }
    var level = score >= c.sureFrom ? 'Chắc chắn' : score >= c.reviewBelow ? 'Khá chắc' : 'Nên xem lại';
    if (capped) level = 'Nên xem lại';
    return { score: Math.round(score * 100) / 100, level: level, reasons: reasons, capped: capped };
  }

  // Chỉ đọc và đề xuất: liệt kê phiếu có biển ≠ biển xe đã gán. tickets: [{id, fileName, plate, plateConf, carPlate}]
  function scanMismatches(tickets, opts) {
    var out = [];
    (tickets || []).forEach(function (t) {
      var cmp = comparePlates(t.carPlate, t.plate, { conf: t.plateConf, farDistance: opts && opts.farDistance, minReadConf: opts && opts.minReadConf });
      if (cmp.level === 'DIFFERENT') out.push({ id: t.id, fileName: t.fileName, plate: t.plate, carPlate: t.carPlate, message: cmp.message });
    });
    return out;
  }

  return { DEFAULT_CONFIG: DEFAULT_CONFIG, normalizePlate: normalizePlate, comparePlates: comparePlates, guardApply: guardApply,
    suggestCars: suggestCars, scoreConfidence: scoreConfidence, scanMismatches: scanMismatches };
});
