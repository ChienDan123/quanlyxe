/* sheet-peek.js — Xem giá trị THẬT trên Google Sheet cho bản ghi «ước lượng» (không có giá trị TRƯỚC). Lõi thuần: không DOM, không gọi mạng trực tiếp (nhận hàm gửi từ ngoài). */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.SheetPeek = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  var DEFAULT_CONFIG = {
    matchHeader: 'Biển số',
    orphanMatchHeader: 'Phiếu lạ - Biển số',
    fields: {
      done: ['Phiếu scan', 'Kiểm phiếu', 'Kết quả đối chiếu phiếu'],
      imgChecked: ['Kiểm phiếu'],
      orphanPushed: ['Phiếu lạ - Biển số', 'Phiếu lạ - Họ tên', 'Phiếu lạ - CCCD', 'Phiếu lạ - Địa chỉ', 'Phiếu lạ - Số điện thoại']
    }
  };
  function mergeConfig(c) {
    var o = {}, k;
    for (k in DEFAULT_CONFIG) o[k] = DEFAULT_CONFIG[k];
    if (c) for (k in c) if (c[k] !== undefined) o[k] = c[k];
    o.fields = Object.assign({}, DEFAULT_CONFIG.fields, (c && c.fields) || {});
    return o;
  }
  function s(x) { return x == null ? '' : String(x); }
  function fieldOf(path) { var p = s(path), i = p.lastIndexOf('.'); return i < 0 ? p : p.slice(i + 1); }
  function fieldsOf(rec) {
    var out = [];
    ((rec && rec.changes) || []).forEach(function (c) { var f = fieldOf(c.path); if (out.indexOf(f) < 0) out.push(f); });
    return out;
  }
  function columnsFor(rec, cfg) {
    cfg = mergeConfig(cfg);
    var cols = [];
    fieldsOf(rec).forEach(function (f) {
      (cfg.fields[f] || []).forEach(function (h) { if (cols.indexOf(h) < 0) cols.push(h); });
    });
    return cols;
  }
  // Yêu cầu cho action «readRow»; null nếu không đủ dữ kiện (không đoán).
  function request(rec, cfg) {
    cfg = mergeConfig(cfg);
    var fs = fieldsOf(rec), orphan = fs.length > 0 && fs.every(function (f) { return f === 'orphanPushed'; });
    var value = s(orphan ? rec.ticketPlate : rec.toCar).trim(), columns = columnsFor(rec, cfg);
    if (!rec || !rec.estimated || !value || !columns.length) return null;
    return { action: 'readRow', matchHeader: orphan ? cfg.orphanMatchHeader : cfg.matchHeader, matchValue: value, columns: columns };
  }
  // send(req) -> Promise<phản hồi Apps Script>. Không có send hoặc lỗi thì trả {ok:false,error} chứ không ném.
  function run(rec, send, cfg) {
    var req = request(rec, cfg);
    if (!req) return Promise.resolve({ ok: false, error: 'Không đủ dữ kiện (thiếu biển xe hoặc cột tương ứng) để tìm dòng trên Sheet.' });
    if (typeof send !== 'function') return Promise.resolve({ ok: false, error: 'Chưa có kết nối ghi Google Sheet (Apps Script).', req: req });
    return Promise.resolve().then(function () { return send(req); }).then(function (r) {
      if (!r || r.ok === false || !r.values || typeof r.values !== 'object')
        return { ok: false, error: s(r && r.error) || 'Apps Script chưa hỗ trợ readRow — hãy dán bản mới rồi Triển khai lại.', req: req };
      return { ok: true, row: r.row, sheet: r.sheet || '', values: r.values, missing: r.missing || [], req: req };
    }, function (e) { return { ok: false, error: 'Không đọc được Sheet: ' + s(e && e.message ? e.message : e), req: req }; });
  }
  function html(r, esc) {
    esc = esc || function (x) { return s(x); };
    if (!r) return '';
    if (!r.ok) return '<span style="color:#b91c1c">' + esc(r.error) + '</span>';
    var rows = Object.keys(r.values).map(function (h) {
      return '<tr><td style="border-top:1px solid #e2e8f0">' + esc(h) + '</td><td style="border-top:1px solid #e2e8f0">' + esc(String(r.values[h]).slice(0, 140)) + '</td></tr>';
    }).concat((r.missing || []).map(function (h) {
      return '<tr><td style="border-top:1px solid #e2e8f0">' + esc(h) + '</td><td style="border-top:1px solid #e2e8f0"><i>cột không có trên Sheet</i></td></tr>';
    }));
    return '<b>Giá trị HIỆN TẠI trên Google Sheet (dòng ' + esc(r.row) + (r.sheet ? ', tab ' + esc(r.sheet) : '') + ')</b> — chỉ để tham chiếu, không phải giá trị TRƯỚC.' +
      '<table style="border-collapse:collapse;width:100%;margin-top:4px"><tr><th style="text-align:left">Cột</th><th style="text-align:left">Hiện là</th></tr>' + rows.join('') + '</table>';
  }
  return { DEFAULT_CONFIG: DEFAULT_CONFIG, mergeConfig: mergeConfig, fieldOf: fieldOf, columnsFor: columnsFor, request: request, run: run, html: html };
});
