/* status-norm.js — Chuẩn hoá «Trạng thái xe» + rút gọn Ghi chú. Hàm thuần: không DOM, không mạng, không AI. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.StatusNorm = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  var OTHER_CODE = 'chua_ro';
  var DEFAULT_CONFIG = {
    maxNoteLen: 120, autoApplyMin: 0.9, reviewMin: 0.6, keepFreeClauseMax: 40, otherLabel: 'Chưa rõ / Khác',
    groups: [
      { code: 'dang_hoat_dong', label: 'Còn sử dụng', color: '#16a34a', syn: ['dang hoat dong', 'con su dung', 'con dang su dung', 'dang su dung', 'hoat dong', 'con sd'] },
      { code: 'da_ban_chua_sang_ten', label: 'Đã bán chưa sang tên', color: '#d97706', syn: ['ban chua sang ten', 'mua chua sang ten', 'ban biet nguoi mua'] },
      { code: 'ban_khong_ro_nguoi_su_dung', label: 'Bán không rõ người sử dụng', color: '#ea580c', syn: ['ban khong ro nguoi su dung', 'ban khong ro nguoi mua', 'khong ro nguoi su dung', 'khong ro nguoi mua'] },
      { code: 'mat_cap', label: 'Mất cắp', color: '#dc2626', syn: ['mat cap', 'bi mat cap', 'bi mat'] },
      { code: 'het_nien_han', label: 'Hết niên hạn', color: '#7c3aed', syn: ['het nien han su dung', 'het nien han', 'qua nien han'] },
      { code: 'hu_hong', label: 'Hỏng, đang quản lý', color: '#64748b', syn: ['hong khong su dung duoc', 'hong dang quan ly', 'hu hong', 'hong'] },
      { code: 'ban_phe_lieu', label: 'Đã bán phế liệu', color: '#475569', syn: ['ban phe lieu', 'phe lieu'] },
      { code: 'lien_he', label: 'Đã liên hệ', color: '#0284c7', kind: 'quy_trinh', syn: ['da lien he'] },
      { code: 'xac_minh', label: 'Đã xác minh', color: '#0d9488', kind: 'quy_trinh', syn: ['da xac minh'] },
      { code: 'chua_lien_he', label: 'Chưa liên hệ được', color: '#b45309', kind: 'quy_trinh', syn: ['chua lien he duoc'] },
      { code: 'can_xac_minh', label: 'Cần xác minh thêm', color: '#be185d', kind: 'quy_trinh', syn: ['can xac minh them', 'can xac minh'] },
      { code: 'thu_hoi', label: 'Đã thực hiện thu hồi', color: '#4338ca', kind: 'quy_trinh', syn: ['thuc hien thu hoi', 'da thu hoi'] },
      { code: 'sang_ten', label: 'Đã hoàn thành sang tên', color: '#15803d', kind: 'quy_trinh', syn: ['hoan thanh sang ten'] }
    ],
    codeAlias: { mua_chua_sang_ten: 'da_ban_chua_sang_ten', ban_da_biet_nguoi_mua: 'da_ban_chua_sang_ten', con_su_dung: 'dang_hoat_dong', ban_chua_sang_ten: 'da_ban_chua_sang_ten', ban_khong_ro: 'ban_khong_ro_nguoi_su_dung', mat: 'mat_cap', hu_hong_: 'hu_hong' },
    metaWords: ['y0', 'y1', 'x0', 'x1', 'coordinates', 'chuan hoa', '0 1000', 'checkmark', 'tinhtrang', 'tinh trang ma', 'vung ', 'khung thong tin', 'co tich x', 'tich x vao', 'loaixe', 'json', 'page ', 'trang '],
    colWords: ['cccd', 'mst', 'sdt', 'so dien thoai', 'mau bien', 'bien so', 'so khung', 'so may', 'loai xe']
  };
  function mergeConfig(c) {
    var o = {}, k; for (k in DEFAULT_CONFIG) o[k] = DEFAULT_CONFIG[k];
    if (c) for (k in c) if (c[k] !== undefined) o[k] = c[k];
    return o;
  }
  function s(x) { return x == null ? '' : String(x); }
  function plain(x) {
    var f = s(x);
    try { f = f.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\u0111/g, 'd').replace(/\u0110/g, 'D'); } catch (e) { /* giữ nguyên */ }
    f = f.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    return f.replace(/\b(k0|kg|khg|ko|xo|kh0)\s+(ro|r0)\b/g, 'khong ro').replace(/\bnsd\b/g, 'nguoi su dung').replace(/\s+/g, ' ');
  }
  function groupOf(cfg, code) {
    var c = cfg.codeAlias[code] || code;
    for (var i = 0; i < cfg.groups.length; i++) if (cfg.groups[i].code === c) return cfg.groups[i];
    return null;
  }
  function other(cfg) { return { code: OTHER_CODE, label: cfg.otherLabel, color: '#9ca3af' }; }
  function standardLabels(config, withOther) {
    var cfg = mergeConfig(config), l = cfg.groups.map(function (g) { return g.label; });
    if (withOther !== false) l.push(cfg.otherLabel);
    return l;
  }
  function isStandardLabel(v, config) {
    var cfg = mergeConfig(config), p = plain(v); if (!p) return false;
    return standardLabels(cfg, true).some(function (l) { return plain(l) === p; });
  }
  // Phần đầu: bỏ từ dấu «(» (kể cả ngoặc không đóng) và sau « - », « – », « — », «:», «;».
  function headOf(raw) {
    var t = s(raw).replace(/\s+/g, ' ').trim(), i = t.indexOf('(');
    if (i >= 0) t = t.slice(0, i);
    t = t.split(/\s[-–—]\s|[:;\n]/)[0];
    return t.trim();
  }
  function findMatches(cfg, text) {
    var hits = [], used = [], padded = ' ' + text + ' ';
    var syns = [];
    cfg.groups.forEach(function (g) { g.syn.concat([plain(g.label)]).forEach(function (p) { syns.push({ g: g, p: plain(p) }); }); });
    syns.sort(function (a, b) { return b.p.length - a.p.length; });
    syns.forEach(function (e) {
      var from = 0, idx;
      while (e.p && (idx = padded.indexOf(' ' + e.p + ' ', from)) >= 0) {
        var a = idx + 1, b = a + e.p.length, clash = used.some(function (u) { return a < u[1] && b > u[0]; });
        if (!clash) { used.push([a, b]); hits.push({ g: e.g, p: e.p, a: a }); }
        from = idx + 1;
      }
    });
    return hits;
  }
  var NEG = /(?:^| )(khong|ko|k0|kg|chua|chang)( bi| da)? (hong|hu hong|ban|mat cap|mat|het nien han|phe lieu)(?: |$)/;
  // normalizeStatus(raw, {code, checkMark}) -> {code, label, confidence, matched, ambiguous, reason, standard}
  function normalizeStatus(raw, opts, config) {
    var cfg = mergeConfig(config), o = opts || {}, r = s(raw).trim();
    var cg = o.code ? groupOf(cfg, s(o.code)) : null;
    var head = plain(headOf(r)), hits = head ? findMatches(cfg, head) : [];
    var set = {}, list = [];
    hits.forEach(function (h) { if (!set[h.g.code]) { set[h.g.code] = h.g; list.push(h.g); } });
    var neg = head && NEG.test(head);
    var cgHead = cg && list.length === 1 && list[0].code === cg.code;
    if (!cgHead && list.length === 1) {
      var full = findMatches(cfg, bodyText(cfg, r)), fs = {}, fl = [];
      full.forEach(function (h) { if (!fs[h.g.code]) { fs[h.g.code] = 1; fl.push(h.g); } });
      if (fl.length > 1) list = fl;
      else {
        var rest = (' ' + head + ' ').replace(new RegExp(' ' + hits[0].p + ' ', 'g'), ' ');
        if (/ (ban|mat|het nien han|phe lieu|hu hong) /.test(rest)) { list = list.concat([{ code: '_khac', label: 'nội dung khác' }]); }
      }
    }
    function out(g, conf, amb, why, matched) {
      return { code: g.code, label: g.label || cfg.otherLabel, color: g.color || '#9ca3af', confidence: Math.round(conf * 100) / 100, matched: matched || [], ambiguous: !!amb, reason: why, standard: g.code !== OTHER_CODE };
    }
    if (list.length > 1) return out(other(cfg), 0.4, true, 'nhắc nhiều nhóm: ' + list.map(function (g) { return g.label; }).join(' / '), list.map(function (g) { return g.code; }));
    if (neg) return out(other(cfg), 0.4, true, 'có từ phủ định — không đoán', list.map(function (g) { return g.code; }));
    var tg = list[0] || null;
    if (cg && tg) {
      if (cg.code === tg.code) return out(cg, o.checkMark === true ? 0.99 : 0.98, false, 'mã và chữ trên phiếu khớp', [cg.code]);
      return out(cg, 0.6, true, 'mã «' + cg.label + '» khác chữ «' + tg.label + '» — ưu tiên mã, cần xem lại', [cg.code, tg.code]);
    }
    if (cg) return out(cg, o.checkMark === false ? 0.8 : 0.9, false, 'theo mã nhóm' + (r ? ' (chữ phiếu không nhận ra)' : ''), [cg.code]);
    if (tg) {
      var exact = hits.length === 1 && plain(headOf(r)) === hits[0].p;
      return out(tg, exact ? 0.95 : 0.85, false, exact ? 'chữ trên phiếu khớp đúng' : 'có cụm trạng thái trong câu dài', [tg.code]);
    }
    var res = out(other(cfg), r ? 0.3 : 0, false, r ? 'không nhận ra — giữ nguyên văn để duyệt' : 'rỗng', []);
    res.keepRaw = !!r; return res;
  }
  function sameStatus(a, b, config) {
    var x = normalizeStatus(a, null, config), y = normalizeStatus(b, null, config);
    if (!s(a).trim() && !s(b).trim()) return true;
    if (x.standard && y.standard) return x.code === y.code;
    return plain(a) === plain(b);
  }
  /* ---------------- Ghi chú ---------------- */
  var NAME = '([A-ZÀ-Ỵ][\\p{L}]+(?:\\s+[A-ZÀ-Ỵ][\\p{L}]+){0,3})';
  var NOTE_RULES = [
    { id: 'no_buyer', test: function (p) { return /khong (co|ghi) ten (nguoi )?(mua|su dung)/.test(p) || /ten nguoi mua( nguoi su dung)?( xe)? (rong|trong)/.test(p) || /dong ten nguoi mua[^.;]{0,30}(rong|trong)/.test(p); }, build: function () { return 'Phiếu không ghi tên người mua/sử dụng'; } },
    { id: 'owner', rx: new RegExp('ch(?:ủ|u) h(?:ộ|o)\\s+' + NAME, 'u'), build: function (m) { return 'Chủ hộ: ' + m[1]; }, skipIf: 'chuXe' },
    { id: 'sold_to', rx: new RegExp('(?:đã bán|da ban) cho\\s+' + NAME, 'u'), build: function (m) { return 'Đã bán cho ' + m[1] + ' (chưa sang tên)'; }, skipIf: 'nguoiMua' },
    { id: 'unreadable', test: function (p) { return /(chu kho doc|kho doc|chu mo|mo kho nhin)/.test(p); }, build: function () { return 'Chữ khó đọc'; } },
    { id: 'signed', test: function (p) { return /ky cam ket/.test(p); }, build: function () { return 'Đã ký cam kết'; } },
    { id: 'expired', test: function (p) { return /het nien han/.test(p) && /\d{1,2}[ \/-]\d{1,2}[ \/-]\d{4}|\b(19|20)\d{2}\b/.test(p); }, build: function (m, p) { var d = p.match(/\d{1,2} \d{1,2} \d{4}|\b(?:19|20)\d{2}\b/); return d ? 'Hết niên hạn từ ' + d[0].replace(/ /g, '/') : ''; } },
    { id: 'broken', rx: /(?:hỏng|hong|hư hỏng)\s*(?:do|vì|vi|:)\s*([^.;(),]{3,40})/iu, build: function (m) { return 'Hỏng: ' + m[1].trim(); } },
    { id: 'stolen', test: function (p) { return /mat cap/.test(p) && /\d{1,2} \d{1,2} \d{4}|trinh bao|cong an/.test(p); }, build: function (m, p) { var d = p.match(/\d{1,2} \d{1,2} \d{4}/); return 'Mất cắp: ' + (d ? 'trình báo ' + d[0].replace(/ /g, '/') : 'đã trình báo'); } }
  ];
  function isMetaClause(cfg, p) {
    return cfg.metaWords.some(function (w) { return (' ' + p + ' ').indexOf(' ' + w.trim() + ' ') >= 0 || p.indexOf(w.trim()) === 0; });
  }
  function bodyText(cfg, raw) {
    return s(raw).replace(/\r/g, '').split(/[.;\n]|,\s+/).map(plain).filter(function (p) { return p && !isMetaClause(cfg, p); }).join(' , ');
  }
  function clauses(raw) { return s(raw).replace(/\r/g, '').split(/[.;\n]|,\s+/).map(function (x) { return x.trim(); }).filter(Boolean); }
  function rowVals(row) {
    var r = row || {}, v = [];
    ['sdt', 'soDienThoai', 'cccd', 'bienSo', 'soKhung', 'soMay', 'mauBien', 'loaiXe', 'chuXe', 'nguoiMua', 'nguoiSuDungTen'].forEach(function (k) { var p = plain(r[k]); if (p.length >= 3) v.push(p); });
    return v;
  }
  function dedupe(list) {
    var seen = [], out = [];
    list.forEach(function (t) {
      var p = plain(t); if (!p) return;
      if (seen.some(function (q) { return q === p || (p.length >= 6 && q.indexOf(p) >= 0) || (q.length >= 6 && p.indexOf(q) >= 0); })) return;
      seen.push(p); out.push(t);
    });
    return out;
  }
  function stripSensitive(t) { return s(t).replace(/\d[\d .-]{7,}\d/g, '').replace(/\s+/g, ' ').trim(); }
  // extractNotes(raw, {row, statusLabel}) -> {text, parts, removed[], truncated[]}
  function extractNotes(raw, ctx, config) {
    var cfg = mergeConfig(config), c = ctx || {}, row = c.row || {}, text = s(raw);
    var parts = [], removed = [], vals = rowVals(row), all = plain(text);
    NOTE_RULES.forEach(function (r) {
      var m = null, note = '';
      if (r.rx) { m = text.match(r.rx); if (m) note = r.build(m, all); }
      else if (r.test(all)) { m = [all]; note = r.build(m, all); }
      if (!note) return;
      if (r.skipIf && plain(row[r.skipIf]) && plain(note).indexOf(plain(row[r.skipIf])) >= 0) { removed.push({ reason: 'trùng cột ' + r.skipIf, text: note }); return; }
      parts.push(note);
    });
    clauses(text).forEach(function (cl) {
      var p = plain(cl);
      if (!p) return;
      if (isMetaClause(cfg, p)) { removed.push({ reason: 'siêu dữ liệu', text: cl }); return; }
      if (/\d{9,}/.test(p.replace(/ /g, '')) || cfg.colWords.some(function (w) { return p.indexOf(w) >= 0; })) { removed.push({ reason: 'dữ liệu đã có ở cột khác / nhạy cảm', text: cl }); return; }
      if (vals.some(function (v) { return p.indexOf(v) >= 0; })) { removed.push({ reason: 'trùng cột khác', text: cl }); return; }
      if (findMatches(cfg, p).length && p.split(' ').length <= 8) { removed.push({ reason: 'lặp nhãn trạng thái', text: cl }); return; }
      if (/ten (nguoi )?(mua|su dung)|ch(u|ủ) ho|mau bien|loai xe|ten chu xe/.test(p)) { removed.push({ reason: 'đã tách thành ý riêng / cột khác', text: cl }); return; }
      if (cl.length <= cfg.keepFreeClauseMax && cl.length >= 8 && p.split(' ').length >= 2 && !/[()]/.test(cl)) parts.push(stripSensitive(cl));
      else removed.push({ reason: 'câu dài tự do', text: cl });
    });
    parts = dedupe(parts.map(stripSensitive));
    var joined = parts.join('; '), truncated = [];
    while (joined.length > cfg.maxNoteLen && parts.length > 1) { truncated.push(parts.pop()); joined = parts.join('; '); }
    if (joined.length > cfg.maxNoteLen) { truncated.push(joined.slice(cfg.maxNoteLen)); joined = joined.slice(0, cfg.maxNoteLen).replace(/[;\s]+\S*$/, ''); }
    return { text: joined, parts: parts, removed: removed, truncated: truncated };
  }
  function splitParts(t) { return s(t).split(/\s*;\s*/).map(function (x) { return x.trim(); }).filter(Boolean); }
  // mergeNotes(hienCo, moi, max) -> chuỗi. Không xoá/sửa ghi chú cũ; chỉ nối ý chưa có; không vượt max (nếu cũ đã dài hơn max thì không nối thêm).
  function mergeNotes(existing, incoming, max, config) {
    var cfg = mergeConfig(config), lim = max || cfg.maxNoteLen, base = splitParts(existing), res = base.slice();
    splitParts(incoming).forEach(function (n) {
      var p = plain(n); if (!p) return;
      var dup = res.some(function (q) { var x = plain(q); return x === p || (p.length >= 6 && x.indexOf(p) >= 0) || (x.length >= 6 && p.indexOf(x) >= 0); });
      if (dup) return;
      var cand = res.concat([n]).join('; ');
      if (cand.length <= lim) res.push(n);
    });
    return res.join('; ');
  }
  /* ---------------- Lô (hàm thuần: lập kế hoạch / áp dụng / hoàn tác) ---------------- */
  function rawKey(v) { return plain(v); }
  function reportDistinct(rows, config, mapping) {
    var cfg = mergeConfig(config), map = {}, out = [];
    (rows || []).forEach(function (r) {
      var raw = s(r.trangThaiXe).trim(), k = rawKey(raw);
      if (!map[k]) { map[k] = { raw: raw, count: 0 }; out.push(map[k]); }
      map[k].count++;
    });
    out.forEach(function (e) {
      var ov = mapping && mapping[rawKey(e.raw)], n = normalizeStatus(e.raw, null, cfg), g = ov ? groupOf(cfg, ov) : null;
      e.code = g ? g.code : n.code; e.label = g ? g.label : n.label; e.confidence = g ? 1 : n.confidence; e.ambiguous = g ? false : n.ambiguous;
      e.notes = extractNotes(e.raw, { row: {} }, cfg).text; e.removed = extractNotes(e.raw, { row: {} }, cfg).removed;
    });
    return out.sort(function (a, b) { return b.count - a.count; });
  }
  // planBatch -> [{id, status:'chac_chan'|'xem_lai'|'chua_ro'|'mau_thuan'|'khong_doi'|'bo_qua', before, after, norm, notes}]
  function planBatch(rows, config, mapping, isLocked) {
    var cfg = mergeConfig(config);
    return (rows || []).map(function (r, i) {
      var raw = s(r.trangThaiXe).trim(), ov = mapping && mapping[rawKey(raw)], g = ov ? groupOf(cfg, ov) : null;
      var n = g ? { code: g.code, label: g.label, confidence: 1, ambiguous: false, standard: true } : normalizeStatus(raw, null, cfg);
      var nt = extractNotes(raw, { row: r }, cfg), before = { trangThaiXe: s(r.trangThaiXe), ghiChu: s(r.ghiChu) };
      var rec = { id: r.id != null ? r.id : i, before: before, after: { trangThaiXe: before.trangThaiXe, ghiChu: before.ghiChu }, norm: n, notes: nt.text, removed: nt.removed };
      if ((isLocked && isLocked(r)) || r.locked) { rec.status = 'bo_qua'; return rec; }
      if (!raw) { rec.status = 'khong_doi'; return rec; }
      if (isStandardLabel(raw, cfg) && !nt.text) { rec.status = 'khong_doi'; return rec; }
      var isStd = isStandardLabel(raw, cfg);
      if (n.ambiguous) rec.status = 'mau_thuan';
      else if (!n.standard) rec.status = 'chua_ro';
      else rec.status = n.confidence >= cfg.autoApplyMin ? 'chac_chan' : 'xem_lai';
      if (n.standard) rec.after.trangThaiXe = n.label;
      var addNote = isStd ? '' : nt.text;
      if (rec.status === 'chua_ro' || rec.status === 'mau_thuan') addNote = '';
      rec.after.ghiChu = mergeNotes(before.ghiChu, addNote, cfg.maxNoteLen, cfg);
      if ((rec.status === 'chac_chan' || rec.status === 'xem_lai') && rec.after.trangThaiXe === before.trangThaiXe && rec.after.ghiChu === before.ghiChu) rec.status = 'khong_doi';
      return rec;
    });
  }
  // applyPlan: chỉ dòng 'chac_chan' (hoặc id trong extraIds do người dùng duyệt) -> trả danh sách thay đổi có batchId; không đụng rows.
  function applyPlan(plan, batchId, extraIds) {
    var ex = {}; (extraIds || []).forEach(function (i) { ex[i] = 1; });
    var changes = [];
    plan.forEach(function (p) {
      if (p.status !== 'chac_chan' && !(ex[p.id] && p.status !== 'bo_qua' && p.status !== 'khong_doi')) return;
      ['trangThaiXe', 'ghiChu'].forEach(function (k) { if (p.before[k] !== p.after[k]) changes.push({ id: p.id, path: k, before: p.before[k], after: p.after[k], batchId: batchId }); });
    });
    return changes;
  }
  function applyChanges(rows, changes, dir) {
    var byId = {}; (rows || []).forEach(function (r, i) { byId[r.id != null ? r.id : i] = r; });
    changes.forEach(function (c) { var r = byId[c.id]; if (r) r[c.path] = dir === 'undo' ? c.before : c.after; });
    return rows;
  }
  /* ---------------- Lọc / thống kê / rà cột ---------------- */
  function groupKeyOf(value, config) {
    var cfg = mergeConfig(config), p = plain(value);
    if (!p) return '__trong';
    var n = normalizeStatus(value, null, cfg);
    if (isStandardLabel(value, cfg) && n.standard) return n.code;
    if (isStandardLabel(value, cfg)) return OTHER_CODE;
    return '__ngoai';
  }
  function filterByGroup(rows, key, config) {
    return (rows || []).filter(function (r) {
      var k = groupKeyOf(r.trangThaiXe, config);
      if (key === '__review') return k === '__ngoai' || k === OTHER_CODE;
      return k === key;
    });
  }
  function statusStats(rows, config) {
    var cfg = mergeConfig(config), total = (rows || []).length, by = {}, withNote = 0, outside = 0;
    cfg.groups.forEach(function (g) { by[g.code] = { code: g.code, label: g.label, count: 0 }; });
    by[OTHER_CODE] = { code: OTHER_CODE, label: cfg.otherLabel, count: 0 }; by.__ngoai = { code: '__ngoai', label: 'Ngoài nhóm chuẩn', count: 0 }; by.__trong = { code: '__trong', label: '(Trống)', count: 0 };
    (rows || []).forEach(function (r) {
      var k = groupKeyOf(r.trangThaiXe, cfg); by[k].count++;
      if (k === '__ngoai') outside++;
      if (s(r.ghiChu).trim()) withNote++;
    });
    var list = Object.keys(by).map(function (k) { by[k].pct = total ? Math.round(by[k].count * 1000 / total) / 10 : 0; return by[k]; });
    return { total: total, groups: list, withNote: withNote, outside: outside };
  }
  function statsToCsv(st) {
    var q = function (x) { return '"' + s(x).replace(/"/g, '""') + '"'; };
    var l = ['Nhóm,Số xe,Tỷ lệ %'];
    st.groups.forEach(function (g) { l.push([q(g.label), g.count, g.pct].join(',')); });
    l.push(q('Có ghi chú') + ',' + st.withNote + ','); l.push(q('Ngoài nhóm chuẩn') + ',' + st.outside + ',');
    return '\ufeff' + l.join('\r\n');
  }
  // auditColumns(rows, cols) -> báo cáo (KHÔNG sửa): giá trị dài, siêu dữ liệu, SĐT/CCCD sai cột, trùng giữa các cột
  function auditColumns(rows, cols, config) {
    var cfg = mergeConfig(config), out = [], long = 80;
    (rows || []).forEach(function (r, i) {
      var seen = {};
      (cols || []).forEach(function (c) {
        var v = s(r[c.key]).trim(); if (!v) return; var p = plain(v), issues = [];
        if (v.length > long && c.key !== 'ghiChu') issues.push('dài bất thường');
        if (/\b(y0|y1|x0|x1|coordinates|checkmark|tinhtrang)\b/i.test(v) || /chuẩn hoá 0-1000/i.test(v)) issues.push('có siêu dữ liệu kỹ thuật');
        if (!/cccd|sdt|dienthoai|mst/i.test(c.key) && /\d[\d .-]{8,}\d/.test(v) && !/bienso|khung|may|ngay/i.test(c.key)) issues.push('có SĐT/CCCD trong cột không đúng');
        if (p.length >= 8 && seen[p]) issues.push('trùng với cột ' + seen[p]); else if (p.length >= 8) seen[p] = c.header || c.key;
        if (issues.length) out.push({ row: r.id != null ? r.id : i, col: c.key, header: c.header || c.key, value: v.slice(0, 120), issues: issues });
      });
    });
    return out;
  }
  // Nhãn nhóm dùng cho bộ lọc: nhóm chuẩn | «Ngoài nhóm chuẩn» (nhận ra được, chưa chuẩn hoá) | «Cần xem lại» (mơ hồ/không nhận ra).
  var LBL_OUT = 'Ngoài nhóm chuẩn', LBL_REVIEW = 'Cần xem lại';
  function groupLabelOf(value, config) {
    var cfg = mergeConfig(config), v = s(value).trim(); if (!v) return '';
    if (isStandardLabel(v, cfg)) { var g = groupOf(cfg, normalizeStatus(v, null, cfg).code); return g ? g.label : cfg.otherLabel; }
    var n = normalizeStatus(v, null, cfg);
    return (n.standard && !n.ambiguous) ? LBL_OUT : LBL_REVIEW;
  }
  function groupCount(rows, label, config) {
    var c = 0; (rows || []).forEach(function (r) { if (groupLabelOf(r.trangThaiXe, config) === label) c++; }); return c;
  }
  // Thêm nhóm do người dùng khai báo (xác nhận ở UI): trả {config, affected} — affected = số dòng hiện có khớp cụm từ đồng nghĩa.
  function addGroup(config, def, rows) {
    var cfg = mergeConfig(config), label = s(def.label).trim(), code = s(def.code).trim().toLowerCase().replace(/[^a-z0-9_]+/g, '_');
    if (!label || !code) return { error: 'Thiếu nhãn hoặc mã' };
    if (label.length > 25) return { error: 'Nhãn tối đa 25 ký tự' };
    if (cfg.groups.some(function (g) { return g.code === code || plain(g.label) === plain(label); })) return { error: 'Nhóm đã tồn tại' };
    var syn = (def.syn || []).map(plain).filter(Boolean); if (!syn.length) syn = [plain(label)];
    var next = mergeConfig({ groups: cfg.groups.concat([{ code: code, label: label, color: def.color || '#0ea5e9', kind: 'tuy_chinh', syn: syn }]) });
    var affected = (rows || []).filter(function (r) { return findMatches(next, plain(headOf(r.trangThaiXe))).some(function (h) { return h.g.code === code; }); }).length;
    return { config: { groups: next.groups }, affected: affected };
  }
  // buildOptions: ô chọn chỉ gồm nhóm chuẩn; «giữ nguyên văn cũ» chỉ khi giá trị hiện tại KHÔNG thuộc nhóm nào.
  function buildOptions(current, config) {
    var cfg = mergeConfig(config), list = cfg.groups.map(function (g) { return { value: g.label, label: g.label, color: g.color }; });
    list.push({ value: cfg.otherLabel, label: cfg.otherLabel, color: '#9ca3af' });
    var cur = s(current).trim();
    if (cur && !isStandardLabel(cur, cfg)) list.push({ value: cur, label: 'Giữ nguyên văn cũ (chưa chuẩn hoá)', legacy: true });
    return list;
  }
  return { OTHER_CODE: OTHER_CODE, DEFAULT_CONFIG: DEFAULT_CONFIG, mergeConfig: mergeConfig, plain: plain, headOf: headOf, normalizeStatus: normalizeStatus, sameStatus: sameStatus, standardLabels: standardLabels, isStandardLabel: isStandardLabel, extractNotes: extractNotes, mergeNotes: mergeNotes, reportDistinct: reportDistinct, planBatch: planBatch, applyPlan: applyPlan, applyChanges: applyChanges, groupKeyOf: groupKeyOf, filterByGroup: filterByGroup, statusStats: statusStats, statsToCsv: statsToCsv, auditColumns: auditColumns, buildOptions: buildOptions, groupLabelOf: groupLabelOf, groupCount: groupCount, addGroup: addGroup };
});
