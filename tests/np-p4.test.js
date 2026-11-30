/*NP:P4-T*/ // Kiểm tra P4 (đánh giá lại cả nhóm theo vai trò + hoàn tác kết quả AI sai). Chạy: node tests/np-p4.test.js
const fs = require('fs'), path = require('path');
const src = fs.readFileSync(path.join(__dirname, '..', 'scan-recheck.js'), 'utf8');
let fail = 0; const ok = (c, m) => { if (!c) { fail++; console.log('FAIL: ' + m); } else console.log('ok: ' + m); };
// 1) nối dây (mã nguồn)
for (let i = 1; i <= 6; i++) if (i !== 4) ok(new RegExp('NP:P4-' + i + '(?![0-9])').test(src), 'có dấu NP:P4-' + i);
ok(src.includes('NP:P4-1-END') && src.includes('NP:P4-2-END'), 'có dấu kết thúc khối P4-1 / P4-2');
ok(/aiRolePassOne\(it, lan\)[\s\S]{0,400}aiRevertPass\(it, cmp, lan\)/.test(src), 'aiApplyCertain chạy vai trò TRƯỚC aiRevertPass');
ok(/getElementById\('btnAuditMulti'\)/.test(src) && /auditMultiPhieu: roleAuditRun/.test(src), 'nút btnAuditMulti được gắn + xuất auditMultiPhieu');
ok((src.match(/function planRole/g) || []).length === 1 && (src.match(/function decideRole/g) || []).length === 0, 'chỉ 1 hàm planRole, KHÔNG định nghĩa lại decideRole ở scan-recheck.js');
const rvSrc = path.join(__dirname, '..', 'scan-review.js');
if (fs.existsSync(rvSrc)) { const rv = fs.readFileSync(rvSrc, 'utf8'); ok(/window\.ScanRole = \{[^}]*decideRole[^}]*effRole/.test(rv) && /window\.ScanRole = \{[^}]*ROLE\b/.test(rv), 'scan-review.js xuất ScanRole có decideRole/effRole/ROLE'); }
if (fs.existsSync(rvSrc)) ok(/ScanRecheck\.auditPlates\(touched/.test(fs.readFileSync(rvSrc, 'utf8')), 'createItemsForScan báo biển mới cho auditPlates');
// 2) chạy thật scan-recheck.js với R + ScanRole giả lập
const plain = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/gi, 'd').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const AI_TAG_RE = /(?:\s*[|·]\s*)?AI kiểm lần \d+: (?:xác định đúng|đọc gần đúng, giữ Sheet|còn nghi vấn)(?: \(\d{1,2}\/\d{1,2}\/\d{4}\))?(?: hoàn tác kết quả lần \d+ \(\d{1,2}\/\d{1,2}\/\d{4}\) mục [^|]*)?/g;
const stripAiTag = (s) => String(s == null ? '' : s).replace(AI_TAG_RE, '').replace(/^\s*[|·]\s*/, '').trim();
const ROLE = { OLD: 'chu_cu', BUYER: 'nguoi_mua', CUR: 'chu_hien_tai', UNK: 'chua_ro' };
const row = { _rowId: 5, chuXe: '', cccd: '', soDienThoai: '', trangThaiXe: '', ghiChu: '', nguoiSuDungTen: '', nguoiSuDungDiaChi: '', nguoiSuDungCccd: '', nguoiSuDungSdt: '' };
const db = {}, recs = [];
const kindOf = (it) => { const c = (it.scanData || {}).code; return /ban/.test(c) ? 'sold' : (c === 'con_su_dung' ? 'active' : ''); };
const decideRole = (it, rw) => {
  const decl = plain((it.scanData || {}).chuPhieu), own = plain(rw && rw.chuXe), k = kindOf(it);
  if (!decl || !own || !k) return { role: ROLE.UNK, why: 'thiếu', conf: 0 };
  if (decl === own) return { role: k === 'sold' ? ROLE.OLD : ROLE.CUR, why: 'tên khớp', conf: 95 };
  return k === 'active' ? { role: ROLE.BUYER, why: 'tên khác + đang dùng', conf: 85 } : { role: ROLE.UNK, why: 'mâu thuẫn', conf: 0 };
};
const effRole = (it) => (it.roleBy === 'user' && it.role) ? it.role : decideRole(it, row).role;
const PARTY = { nguoiSuDungTen: 'partyTen', nguoiSuDungDiaChi: 'partyDiaChi', nguoiSuDungCccd: 'partyCccd', nguoiSuDungSdt: 'partySdt' };
const mkView = (it) => {
  const keys = ['chuXe', 'cccd', 'soDienThoai', 'trangThaiXe'].concat(effRole(it) === ROLE.BUYER ? Object.keys(PARTY) : []);
  return { it, row, found: true, fields: keys.map((k) => ({ spec: { key: k, label: k }, dsVal: row[k] || '', scanVal: PARTY[k] ? ((it.scanData || {})[PARTY[k]] || '') : '' })) };
};
const R = {
  computeView: mkView,
  applyFoundItem: async (v, onlyKeys, opts) => {
    for (const k of onlyKeys) {
      if (v.it.decisions[k] === 'sheetfix') row[k] = v.it.sheetEdits[k];
      else if (v.it.decisions[k] === 'apply') { const f = v.fields.find((x) => x.spec.key === k); row[k] = (v.it.edits && v.it.edits[k]) || (f ? f.scanVal : ''); }
    }
    let n = stripAiTag(row.ghiChu); if (opts && opts.noteRewrite) n = opts.noteRewrite(n);
    row.ghiChu = n + (n ? ' | ' : '') + opts.aiTag; return { writes: onlyKeys.length };
  },
  saveItem: async (it) => { db[it.id] = JSON.parse(JSON.stringify(it)); },
  normItem: (it) => { it.recheck = it.recheck || {}; it.recheck.uncertain = it.recheck.uncertain || {}; it.recheck.locked = it.recheck.locked || {}; it.decisions = it.decisions || {}; it.source = it.source || {}; it.edits = it.edits || {}; it.sheetEdits = it.sheetEdits || {}; it.fieldChecked = it.fieldChecked || {}; return it; },
  goToItem() {}, clone: (o) => JSON.parse(JSON.stringify(o)), record: (l, c) => recs.push({ l, c }),
  rowSnap: (r, ks) => { const o = {}; (ks || Object.keys(r)).forEach((k) => { o[k] = r[k]; }); return o; }, stripAiTag,
};
const win = { ScanApp: { on() {}, emit() {}, isBusy: () => false, db: { ST_ITEMS: 'items', ST_SCANS: 'scans', dbGet: async (s, id) => (db[id] ? JSON.parse(JSON.stringify(db[id])) : null), dbGetAll: async () => Object.values(db).map((x) => JSON.parse(JSON.stringify(x))) } },
  ScanReview: R, ScanRole: { ROLE, decideRole, effRole }, confirm: () => true, updateSingleRowFields: async () => {} };
const el = () => ({ style: {}, classList: { add() {}, remove() {}, contains: () => false }, appendChild() {}, addEventListener() {}, setAttribute() {}, querySelector: () => null, querySelectorAll: () => [] });
const doc = { readyState: 'complete', getElementById: () => null, addEventListener() {}, createElement: el, head: el(), body: el(), documentElement: el(), querySelector: () => null, querySelectorAll: () => [] };
win.document = doc; win.addEventListener = () => {}; win.MutationObserver = function () { this.observe = () => {}; this.disconnect = () => {}; };
new Function('window', 'document', 'navigator', 'setTimeout', 'setInterval', 'console', 'MutationObserver', src)(win, doc, { onLine: true }, (fn, ms) => { if ((ms || 0) < 1000) fn(); return 0; }, () => 0, { log() {}, warn() {}, error() {} }, win.MutationObserver);
const SR = win.ScanRecheck, today = new Date(), p2 = (n) => String(n).padStart(2, '0'), full = p2(today.getDate()) + '/' + p2(today.getMonth() + 1) + '/' + today.getFullYear();
const AT = new Date(2026, 10, 27, 12).getTime();
const reset = () => { Object.keys(db).forEach((k) => delete db[k]); recs.length = 0; Object.assign(row, { chuXe: '', cccd: '', soDienThoai: '', trangThaiXe: '', ghiChu: '', nguoiSuDungTen: '', nguoiSuDungDiaChi: '', nguoiSuDungCccd: '', nguoiSuDungSdt: '' }); };
const mkItem = (id, scanId, name, code, extra) => Object.assign({ id, scanId, bienSo: '92K38532', bienSoRaw: '92K3-8532', scanData: { chuPhieu: name, code }, recheck: { lan: 1, locked: {}, uncertain: {} }, decisions: {}, source: {}, edits: {}, sheetEdits: {}, fieldChecked: {} }, extra || {});
(async () => {
  // (c) AI từng ghi sai: tên người mua đè «Chủ xe» + «Còn sử dụng» đè «Đã bán chưa sang tên»
  reset();
  Object.assign(row, { chuXe: 'TRẦN VĂN B', trangThaiXe: 'Còn sử dụng', ghiChu: '📷Phiếu 27/11: Chủ xe, Trạng thái | ⏪Trước cập nhật từ phiếu 27/11: Chủ xe=NGUYỄN VĂN A; Trạng thái=Đã bán chưa sang tên | AI kiểm lần 1: xác định đúng (27/11/2026)' });
  const chB = [{ field: 'chuXe', from: 'NGUYỄN VĂN A', to: 'TRẦN VĂN B', n: 1, at: AT, by: 'ai' }, { field: 'trangThaiXe', from: 'Đã bán chưa sang tên', to: 'Còn sử dụng', n: 1, at: AT, by: 'ai' }];
  const B = mkItem('s2|92K38532', 's2', 'Trần Văn B', 'con_su_dung', { scanData: { chuPhieu: 'Trần Văn B', code: 'con_su_dung', partyTen: 'Trần Văn B', partyDiaChi: 'Tổ 3, Nha Trang', partyCccd: '079111222333', partySdt: '0905123456' } });
  B.recheck.locked = { chuXe: { by: 'ai' }, trangThaiXe: { by: 'ai' } }; B.recheck.changes = chB; B.fieldChecked = { chuXe: true, trangThaiXe: true };
  const A = mkItem('s1|92K38532', 's1', 'Nguyễn Văn A', 'ban_chua_sang_ten');
  db[A.id] = A; db[B.id] = B;
  ok(effRole(B) === ROLE.CUR, 'mô phỏng: sau khi AI đè tên người mua, vai trò tính theo Sheet hiện tại bị SAI (chủ hiện tại)');
  const dry = await SR.auditMultiPhieu({ dry: true });
  ok(dry.items === 1 && dry.revertItems === 1 && dry.doubtItems === 0, 'thử khô: 1 xe sẽ sửa, 0 nghi vấn: ' + JSON.stringify(dry));
  ok(row.chuXe === 'TRẦN VĂN B', 'thử khô KHÔNG ghi gì');
  const run = await SR.auditMultiPhieu({ confirm: false });
  ok(run.reverted === 2, 'hoàn tác 2 trường (Chủ xe, Trạng thái): ' + JSON.stringify(run));
  ok(row.chuXe === 'NGUYỄN VĂN A' && row.trangThaiXe === 'Đã bán chưa sang tên', 'Sheet về đúng chủ cũ + đã bán chưa sang tên: ' + row.chuXe + ' / ' + row.trangThaiXe);
  ok(row.nguoiSuDungTen === 'Trần Văn B' && row.nguoiSuDungCccd === '079111222333' && row.nguoiSuDungSdt === '0905123456' && row.nguoiSuDungDiaChi === 'Tổ 3, Nha Trang', 'AH–AK điền từ phiếu người mua');
  const want = 'AI kiểm lần 2: xác định đúng (' + full + ') hoàn tác kết quả lần 1 (27/11/2026) mục Chủ xe, Trạng thái';
  ok(row.ghiChu.indexOf(want) >= 0, 'ghi chú đúng mẫu: ' + row.ghiChu);
  ok(!/Trước cập nhật từ phiếu 27\/11: Chủ xe=/.test(row.ghiChu), 'đoạn ⏪ của lần bị hoàn tác không còn');
  ok(recs.length === 1 && recs[0].c.length === 1, 'MỘT bước lịch sử, MỘT mục cho mỗi xe (stepHistory duyệt theo thứ tự mục): ' + recs.length + '/' + (recs[0] && recs[0].c.length));
  const sheetAfter = JSON.parse(JSON.stringify(row)); recs[0].c.forEach((c) => Object.assign(row, c.rowBefore));
  ok(row.chuXe === 'TRẦN VĂN B' && row.trangThaiXe === 'Còn sử dụng' && row.nguoiSuDungTen === '' && row.nguoiSuDungCccd === '', 'hoàn tác (rowBefore) trả Chủ xe, Trạng thái VÀ 4 ô Người sử dụng về như trước');
  Object.assign(row, sheetAfter);
  ok(db[B.id].recheck.changes.filter((c) => c.reverted).length === 2, 'nhật ký đánh dấu 2 thay đổi đã hoàn tác');
  const dry2 = await SR.auditMultiPhieu({ dry: true }); ok(dry2.items === 0, 'chạy lại: không còn gì cần sửa (idempotent)');
  // (d) người dùng đã khoá / xác nhận → không đụng
  reset(); Object.assign(row, { chuXe: 'TRẦN VĂN B', trangThaiXe: 'Còn sử dụng' });
  const B2 = mkItem('s2|92K38532', 's2', 'Trần Văn B', 'con_su_dung'); B2.recheck.changes = chB.map((c) => Object.assign({}, c)); B2.recheck.locked = { chuXe: { by: 'user' } }; B2.fieldChecked = { trangThaiXe: true };
  db[B2.id] = B2; db['s1|92K38532'] = mkItem('s1|92K38532', 's1', 'Nguyễn Văn A', 'ban_chua_sang_ten');
  const d3 = await SR.auditMultiPhieu({ dry: true }); ok(d3.revertItems === 0, 'khoá người dùng / fieldChecked không có khoá AI → không đụng: ' + JSON.stringify(d3));
  await SR.auditMultiPhieu({ confirm: false }); ok(row.chuXe === 'TRẦN VĂN B' && row.trangThaiXe === 'Còn sử dụng', 'Sheet giữ nguyên khi người dùng đã khoá');
  // vai trò do người dùng chọn: khoá, AI không đổi
  reset(); Object.assign(row, { chuXe: 'TRẦN VĂN B', trangThaiXe: 'Còn sử dụng' });
  const B3 = mkItem('s2|92K38532', 's2', 'Trần Văn B', 'con_su_dung', { role: 'chu_hien_tai', roleBy: 'user' }); B3.recheck.changes = chB.map((c) => Object.assign({}, c)); B3.recheck.locked = { chuXe: { by: 'ai' }, trangThaiXe: { by: 'ai' } };
  db[B3.id] = B3; db['s1|92K38532'] = mkItem('s1|92K38532', 's1', 'Nguyễn Văn A', 'ban_chua_sang_ten');
  const d4 = await SR.auditMultiPhieu({ dry: true }); ok(d4.revertItems === 0, 'vai trò người dùng chọn «chủ hiện tại» → AI không đổi lại: ' + JSON.stringify(d4));
  // tên chỉ khác nhẹ (đọc nhầm) → KHÔNG coi là người mua, để quy tắc gần đúng xử lý
  reset(); Object.assign(row, { chuXe: 'Phạm Văn Nhơn' });
  const B4 = mkItem('s2|92K38532', 's2', 'Phan Văn Nhơn', 'con_su_dung'); B4.recheck.changes = [{ field: 'chuXe', from: 'Phan Văn Nhơn', to: 'Phạm Văn Nhơn', n: 1, at: AT, by: 'ai' }]; B4.recheck.locked = { chuXe: { by: 'ai' } };
  db[B4.id] = B4; db['s1|92K38532'] = mkItem('s1|92K38532', 's1', 'Nguyễn Văn A', 'ban_chua_sang_ten');
  const P = SR.AiRoleAudit.planRole(B4, (k) => row[k] || '', { groupHasBuyer: false });
  ok(P.every((p) => p.action !== 'revert'), 'sửa chính tả nhỏ không bị hoàn tác theo vai trò: ' + JSON.stringify(P.map((p) => p.action)));
  // «Bán không rõ người sử dụng» do AI ghi trong khi nhóm có phiếu người mua → về «Đã bán chưa sang tên»
  reset(); Object.assign(row, { chuXe: 'NGUYỄN VĂN A', trangThaiXe: 'Bán không rõ người sử dụng' });
  const Ao = mkItem('s1|92K38532', 's1', 'Nguyễn Văn A', 'ban_khong_ro'); Ao.recheck.changes = [{ field: 'trangThaiXe', from: '', to: 'Bán không rõ người sử dụng', n: 1, at: AT, by: 'ai' }]; Ao.recheck.locked = { trangThaiXe: { by: 'ai' } };
  const Bb = mkItem('s2|92K38532', 's2', 'Trần Văn B', 'con_su_dung', { scanData: { chuPhieu: 'Trần Văn B', code: 'con_su_dung' } });
  db[Ao.id] = Ao; db[Bb.id] = Bb;
  const r5 = await SR.auditMultiPhieu({ confirm: false });
  ok(r5.reverted === 1 && row.trangThaiXe === 'Đã bán chưa sang tên', 'có phiếu người mua → bỏ «Bán không rõ người sử dụng»: ' + row.trangThaiXe);
  // không có phiếu người mua → giữ nguyên
  reset(); Object.assign(row, { chuXe: 'NGUYỄN VĂN A', trangThaiXe: 'Bán không rõ người sử dụng' });
  const Ao2 = mkItem('s1|92K38532', 's1', 'Nguyễn Văn A', 'ban_khong_ro'); Ao2.recheck.changes = [{ field: 'trangThaiXe', from: '', to: 'Bán không rõ người sử dụng', n: 1, at: AT, by: 'ai' }]; Ao2.recheck.locked = { trangThaiXe: { by: 'ai' } };
  db[Ao2.id] = Ao2; db['s2|92K38532'] = mkItem('s2|92K38532', 's2', 'Nguyễn Văn A', 'ban_khong_ro');
  const d6 = await SR.auditMultiPhieu({ dry: true }); ok(d6.revertItems === 0, 'không có người mua → không sửa: ' + JSON.stringify(d6));
  // khi có thêm phiếu mới: chỉ nhóm biển được báo, chạy im lặng
  reset(); Object.assign(row, { chuXe: 'TRẦN VĂN B', trangThaiXe: 'Còn sử dụng' });
  const Bp = mkItem('s2|92K38532', 's2', 'Trần Văn B', 'con_su_dung'); Bp.recheck.changes = chB.map((c) => Object.assign({}, c)); Bp.recheck.locked = { chuXe: { by: 'ai' }, trangThaiXe: { by: 'ai' } };
  db[Bp.id] = Bp; db['s1|92K38532'] = mkItem('s1|92K38532', 's1', 'Nguyễn Văn A', 'ban_chua_sang_ten');
  const other = await SR.auditMultiPhieu({ confirm: false, plates: new Set(['11A11111']) });
  ok(other.items === 0 && row.chuXe === 'TRẦN VĂN B', 'báo biển khác → không đụng xe này');
  const mine = await SR.auditMultiPhieu({ confirm: false, plates: new Set(['92K38532']) });
  ok(mine.reverted === 2 && row.chuXe === 'NGUYỄN VĂN A', 'báo đúng biển → đánh giá lại cả nhóm');
  ok(typeof SR.auditPlates === 'function', 'xuất auditPlates');
  console.log(fail ? 'FAIL' : 'PASS'); process.exit(fail ? 1 : 0);
})().catch((e) => { console.log('FAIL: lỗi chạy ' + (e && e.stack || e)); process.exit(1); });
