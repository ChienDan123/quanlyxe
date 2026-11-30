/*AI2:P3-T2*/ // Kiểm tra P3 bước 4-6: hoàn tác thật qua đường ghi giả lập + nối dây. Chạy: node tests/p3b-revert-wiring.test.js
const fs = require('fs'), path = require('path');
const root = path.join(__dirname, '..');
const src = fs.readFileSync(path.join(root, 'scan-recheck.js'), 'utf8');
const rv = fs.readFileSync(path.join(root, 'scan-review.js'), 'utf8');
let fail = 0; const ok = (c, m) => { if (!c) { fail++; console.log('FAIL: ' + m); } else console.log('ok: ' + m); };
// 1) nối dây (mã nguồn)
for (const k of ['AI2:P3-4*/', 'AI2:P3-5*/', 'AI2:P3-6*/']) ok(src.includes(k), 'có dấu ' + k);
ok(/aiRevertPass\(it, cmp, lan\)/.test(src), 'aiApplyCertain gọi aiRevertPass');
ok(/reopen\[f\.spec\.key\]/.test(src), 'aiCompareItem mở lại trường AI đã đổi');
ok(/auditOldAi: revertAuditRun/.test(src), 'xuất auditOldAi');
// 2) hằng số cờ chết khớp scan-review.js (một nơi định nghĩa)
const sfx = /const DEAD_SUFFIX = '([^']*)'/.exec(rv), lsx = /DEAD_SUFFIX_L = '([^']*)'/.exec(src);
ok(sfx && lsx && sfx[1] === lsx[1], 'DEAD_SUFFIX hai file trùng nhau');
ok(/const DEAD_RE = .*\(\?:đã\\s\+\)\?chết/.test(rv), 'DEAD_RE ở scan-review.js nhận cả «(chết)» và «(Đã chết)»');
// 3) chạy thật scan-recheck.js với R giả lập (mô phỏng sheetfix → applyFoundItem + noteRewrite đúng như scan-review.js)
const AI_TAG_RE = new Function('return ' + /const AI_TAG_RE = (\/.*\/g);/.exec(rv)[1])();
const stripAiTag = (s) => String(s == null ? '' : s).replace(AI_TAG_RE, '').replace(/^\s*[|·]\s*/, '').trim();
const row = { _rowId: 7, chuXe: 'Phạm Văn Nhơn (chết)', ghiChu: '📷Phiếu 27/11: Chủ xe | ⏪Trước cập nhật từ phiếu 27/11: Chủ xe=PHAN VĂN NHƠN | AI kiểm lần 1: xác định đúng (27/11/2026)', cccd: '' };
const db = {}; const recs = [];
const R = {
  computeView: (it) => ({ it, row, found: true, fields: ['chuXe', 'cccd', 'soDienThoai'].map((k) => ({ spec: { key: k, label: k }, dsVal: row[k] || '', scanVal: '' })) }),
  applyFoundItem: async (v, onlyKeys, opts) => {
    for (const k of onlyKeys) if (v.it.decisions[k] === 'sheetfix' && v.it.sheetEdits[k] !== row[k]) row[k] = v.it.sheetEdits[k];
    let n = stripAiTag(row.ghiChu); if (opts && opts.noteRewrite) n = opts.noteRewrite(n);
    row.ghiChu = n + (n ? ' | ' : '') + opts.aiTag; return { writes: onlyKeys.length };
  },
  saveItem: async (it) => { db[it.id] = JSON.parse(JSON.stringify(it)); },
  normItem: (it) => { it.recheck = it.recheck || {}; it.recheck.uncertain = it.recheck.uncertain || {}; it.recheck.locked = it.recheck.locked || {}; return it; },
  goToItem() {}, clone: (o) => JSON.parse(JSON.stringify(o)), record: (l, c) => recs.push({ l, c }),
  rowSnap: (r) => JSON.parse(JSON.stringify(r)), stripAiTag,
};
const win = { ScanApp: { on() {}, emit() {}, isBusy: () => false, db: { ST_ITEMS: 'items', ST_SCANS: 'scans', dbGet: async (s, id) => db[id] || null, dbGetAll: async () => Object.values(db) } }, ScanReview: R, confirm: () => true, updateSingleRowFields: async () => {} };
const el = () => ({ style: {}, classList: { add() {}, remove() {}, contains: () => false }, appendChild() {}, addEventListener() {}, setAttribute() {}, querySelector: () => null, querySelectorAll: () => [] });
const doc = { readyState: 'complete', getElementById: () => null, addEventListener() {}, createElement: el, head: el(), body: el(), documentElement: el(), querySelector: () => null, querySelectorAll: () => [] };
win.document = doc; win.addEventListener = () => {}; win.MutationObserver = function () { this.observe = () => {}; this.disconnect = () => {}; };
new Function('window', 'document', 'navigator', 'setTimeout', 'setInterval', 'console', 'MutationObserver', src)(win, doc, { onLine: true }, (fn, ms) => { if ((ms || 0) < 1000) fn(); return 0; }, () => 0, { log() {}, warn() {}, error() {} }, win.MutationObserver);
const SR = win.ScanRecheck, today = new Date(), p2 = (n) => String(n).padStart(2, '0'), dmy = p2(today.getDate()) + '/' + p2(today.getMonth() + 1), full = dmy + '/' + today.getFullYear();
(async () => {
  // Ca lỗi thật: dữ liệu cũ KHÔNG có nhật ký (suy từ ghi chú), AI đã khoá trường
  const it = { id: 'a', scanId: 's', bienSo: '92K38532', bienSoRaw: '92K3-8532', result: row.ghiChu, recheck: { lan: 1, locked: { chuXe: { by: 'ai', lan: 1 } }, uncertain: {} }, decisions: {}, source: {}, edits: {}, sheetEdits: {}, fieldChecked: {} };
  db.a = it;
  const cmp = { fields: [{ key: 'chuXe', imageValue: 'Phan Văn Nhơn', imageValue2: 'Phan Văn Nhơn', confidence: 100, dead: true }], truongKhongRo: [] };
  const r = await SR.aiRevertPass(it, cmp, 2);
  ok(r.reverted === 1 && r.handled.includes('chuXe'), 'lần 2 hoàn tác 1 trường');
  ok(row.chuXe === 'PHAN VĂN NHƠN (Đã chết)', 'Sheet về «PHAN VĂN NHƠN (Đã chết)»: ' + row.chuXe);
  const want = '📷Phiếu ' + dmy + ': Chủ xe chết | AI kiểm lần 2: xác định đúng (' + full + ') hoàn tác kết quả lần 1 (27/11/2026) mục Chủ xe';
  ok(row.ghiChu === want, 'ghi chú đúng mẫu: ' + row.ghiChu);
  ok(!/Trước cập nhật/.test(row.ghiChu), 'đoạn ⏪ của lần bị hoàn tác không còn');
  ok(recs.length === 1 && recs[0].c[0].rowBefore.chuXe === 'Phạm Văn Nhơn (chết)', 'có record để hoàn tác (rowBefore giữ giá trị cũ)');
  ok(it.recheck.changes.some((c) => c.field === 'chuXe' && c.reverted), 'nhật ký đánh dấu đã hoàn tác');
  // Chạy lại lần nữa không làm gì thêm (idempotent)
  const r2 = await SR.aiRevertPass(it, cmp, 3);
  ok(r2.reverted === 0 && row.chuXe === 'PHAN VĂN NHƠN (Đã chết)', 'chạy lại không hoàn tác lần nữa');
  // Trường người dùng đã khoá: không đụng
  row.chuXe = 'Phạm Văn Nhơn (chết)';
  const it2 = { id: 'b', scanId: 's', bienSo: 'X', recheck: { lan: 1, locked: { chuXe: { by: 'user' } }, uncertain: {}, changes: [{ field: 'chuXe', from: 'PHAN VĂN NHƠN', to: 'Phạm Văn Nhơn (chết)', n: 1, at: 1, by: 'ai' }] }, decisions: {}, source: {}, edits: {}, sheetEdits: {}, fieldChecked: {} };
  db.b = it2; const r3 = await SR.aiRevertPass(it2, cmp, 2);
  ok(r3.reverted === 0 && row.chuXe === 'Phạm Văn Nhơn (chết)', 'khoá người dùng: không hoàn tác');
  // Nút «Rà lại»: thử khô rồi chạy
  const dry = await SR.auditOldAi({ dry: true });
  ok(dry.items === 0, 'thử khô khi không còn mục nào cần rà (mục khoá người dùng bị bỏ)');
  const it3 = { id: 'c', scanId: 's', bienSo: 'Y', recheck: { lan: 1, locked: { chuXe: { by: 'ai' } }, uncertain: {}, changes: [{ field: 'chuXe', from: 'PHAN VĂN NHƠN', to: 'Phạm Văn Nhơn', n: 1, at: 1, by: 'ai' }] }, decisions: {}, source: {}, edits: {}, sheetEdits: {}, fieldChecked: {} };
  row.chuXe = 'Phạm Văn Nhơn'; row.ghiChu = 'ghi chú của người dùng'; db.c = it3; recs.length = 0;
  const d2 = await SR.auditOldAi({ dry: true });
  ok(d2.revertItems === 1 && d2.doubtItems === 0, 'thử khô: 1 mục hoàn tác, 0 nghi vấn');
  const run = await SR.auditOldAi({ confirm: false });
  ok(run.reverted === 1 && row.chuXe === 'PHAN VĂN NHƠN' && recs.length === 1, 'chạy: hoàn tác + 1 bước lịch sử chung');
  ok(row.ghiChu.startsWith('ghi chú của người dùng | AI kiểm lần 2'), 'ghi chú người dùng được giữ: ' + row.ghiChu);
  // Khác hẳn → nghi vấn, không tự ghi
  const it4 = { id: 'd', scanId: 's', bienSo: 'Z', recheck: { lan: 1, locked: { chuXe: { by: 'ai' } }, uncertain: {}, changes: [{ field: 'chuXe', from: 'NGUYỄN THỊ LAN', to: 'TRẦN VĂN BÌNH', n: 1, at: 1, by: 'ai' }] }, decisions: {}, source: {}, edits: {}, sheetEdits: {}, fieldChecked: {} };
  row.chuXe = 'TRẦN VĂN BÌNH'; db.d = it4; const r4 = await SR.aiRevertPass(it4, null, 2);
  ok(r4.doubt === 1 && row.chuXe === 'TRẦN VĂN BÌNH' && it4.recheck.uncertain.chuXe, 'khác hẳn → nghi vấn, không ghi Sheet');
  console.log(fail ? 'FAIL' : 'PASS'); process.exit(fail ? 1 : 0);
})().catch((e) => { console.log('FAIL: lỗi chạy ' + (e && e.stack || e)); process.exit(1); });
