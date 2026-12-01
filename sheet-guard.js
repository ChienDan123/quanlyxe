/* sheet-guard.js — so giá trị trên Google Sheet THẬT với giá trị cũ app đã lưu, TRƯỚC khi ghi đè.
   Hàm thuần: không đụng DOM, không gọi mạng (test được bằng node). Cấu hình đọc từ window.QLX_CONFIG.sheetGuard. */
(function (root) {
  'use strict';
  const DEFAULT_CONFIG = { enabled: true, cacheMs: 15000, maxShown: 12 };
  function cfg(over) {
    const user = (root && root.QLX_CONFIG && root.QLX_CONFIG.sheetGuard) || {};
    return Object.assign({}, DEFAULT_CONFIG, user, over || {});
  }
  const s = (v) => (v == null ? '' : String(v)).replace(/\s+/g, ' ').trim();
  const same = (a, b) => s(a).toLowerCase() === s(b).toLowerCase();
  const has = (o, k) => Object.prototype.hasOwnProperty.call(o || {}, k);

  // Gộp giá trị CŨ: mỗi cột giữ giá trị cũ NHẤT đã thấy (sửa liên tiếp nhiều lần vẫn so với giá trị gốc trên Sheet)
  function mergeExpect(cur, oldByHeader) {
    const out = Object.assign({}, cur || {});
    Object.keys(oldByHeader || {}).forEach((h) => { if (!has(out, h)) out[h] = s(oldByHeader[h]); });
    return out;
  }

  function locateRow(headers, rows, matchHeader, matchValue) {
    const ci = (headers || []).indexOf(matchHeader);
    if (ci < 0) return -1;
    const want = s(matchValue);
    for (let i = 0; i < (rows || []).length; i++) if (s((rows[i] || [])[ci]) === want) return i;
    return -1;
  }

  // sheet = kết quả action=read { ok, headers, rows }
  // status: skip (không cần kiểm) | noData (không đọc được -> không chặn) | noRow (để Apps Script báo lỗi) | ok | conflict
  function checkJob(job, sheet, over) {
    const c = cfg(over);
    if (!c.enabled || !job || job.forceOverwrite) return { status: 'skip', conflicts: [] };
    const exp = job.expect || {};
    const heads = Object.keys(exp).filter((h) => has(job.updates, h));
    if (!heads.length) return { status: 'skip', conflicts: [] };
    if (!sheet || sheet.ok === false || !Array.isArray(sheet.headers) || !Array.isArray(sheet.rows)) return { status: 'noData', conflicts: [] };
    const at = locateRow(sheet.headers, sheet.rows, job.matchHeader, job.matchValue);
    if (at < 0) return { status: 'noRow', conflicts: [] };
    const conflicts = [];
    heads.forEach((h) => {
      const ci = sheet.headers.indexOf(h);
      if (ci < 0) return;
      const actual = sheet.rows[at][ci];
      if (same(actual, exp[h])) return;               // vẫn là giá trị app đã biết
      if (same(actual, job.updates[h])) return;       // Sheet đã đúng giá trị sắp ghi
      conflicts.push({ header: h, expected: s(exp[h]), actual: s(actual), wanted: s(job.updates[h]) });
    });
    return { status: conflicts.length ? 'conflict' : 'ok', conflicts };
  }

  // Các cột cần so (có giá trị cũ đã biết VÀ sắp được ghi): gửi cho action «readRow» để chỉ đọc đúng những cột này
  function columnsOf(job) {
    return Object.keys((job && job.expect) || {}).filter((h) => has(job.updates, h));
  }
  // So với kết quả action «readRow» (values = { 'tên cột': giá trị hiện tại trên Sheet }). Cột Sheet không có thì bỏ qua.
  function checkRow(job, values, over) {
    const c = cfg(over);
    if (!c.enabled || !job || job.forceOverwrite) return { status: 'skip', conflicts: [] };
    const heads = columnsOf(job);
    if (!heads.length) return { status: 'skip', conflicts: [] };
    if (!values || typeof values !== 'object') return { status: 'noData', conflicts: [] };
    const conflicts = [];
    heads.forEach((h) => {
      if (!has(values, h)) return;
      const actual = values[h];
      if (same(actual, job.expect[h]) || same(actual, job.updates[h])) return;
      conflicts.push({ header: h, expected: s(job.expect[h]), actual: s(actual), wanted: s(job.updates[h]) });
    });
    return { status: conflicts.length ? 'conflict' : 'ok', conflicts };
  }

  function describe(conflicts, over) {
    const max = cfg(over).maxShown;
    const lines = (conflicts || []).slice(0, max).map((x) =>
      `«${x.header}»: Sheet đang là «${x.actual}», app tưởng là «${x.expected}», sắp ghi «${x.wanted}»`);
    if ((conflicts || []).length > max) lines.push('… và ' + (conflicts.length - max) + ' cột khác');
    return 'Google Sheet đã bị đổi từ nơi khác nên chưa ghi đè: ' + lines.join('; ');
  }

  const api = { DEFAULT_CONFIG, cfg, mergeExpect, locateRow, checkJob, columnsOf, checkRow, describe };
  root.SheetGuard = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof self !== 'undefined' ? self : globalThis);
