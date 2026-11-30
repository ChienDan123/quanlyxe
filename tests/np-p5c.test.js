/*NP:P5-T3*/ // Kịch bản (b) chạy trên HÀM THẬT: chủ cũ + người mua cùng 1 biển → vai trò, Chủ xe giữ nguyên, Trạng thái, AH–AK, ghi chú. Chạy: node tests/np-p5c.test.js
const fs = require('fs'), path = require('path');
const rv = fs.readFileSync(path.join(__dirname, '..', 'scan-review.js'), 'utf8');
let fail = 0; const ok = (c, m) => { if (c) console.log('  PASS ' + m); else { fail++; console.log('  FAIL ' + m); } };
const info = (m) => console.log('  INFO ' + m);
const plain = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/gi, 'd').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const lev = (x, y) => { const d = Array.from({ length: x.length + 1 }, (_, i) => [i]); for (let j = 1; j <= y.length; j++) d[0][j] = j; for (let i = 1; i <= x.length; i++) for (let j = 1; j <= y.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (x[i - 1] === y[j - 1] ? 0 : 1)); return d[x.length][y.length]; };
const canon = (raw) => { const t = plain(raw); if (/chua sang ten/.test(t) && !/mua/.test(t)) return 'Đã bán chưa sang tên'; if (/khong ro/.test(t)) return 'Bán không rõ người sử dụng'; if (/(dang|con).*(hoat dong|su dung)/.test(t)) return 'Còn sử dụng'; return ''; };
const one = (re) => (rv.match(re) || [''])[0];

// 1) Lấy HÀM THẬT từ scan-review.js
const a = rv.indexOf('/*NP:P3-1*/'), b = rv.indexOf('/*NP:P3-1-END*/');
ok(a >= 0 && b > a, 'tìm thấy khối vai trò NP:P3-1');
const PF = one(/const PARTY_FIELDS = \[[\s\S]*?\n\s*\];/), POK = one(/const PARTY_OWNER_KEYS = [^\n]*/);
const LINES = ['partyDefaultBase', 'partyDefault', 'ownerMoved', 'partyValue', 'userMode'].map((n) => one(new RegExp('const ' + n + ' = [^\\n]*')));
ok(PF && POK && LINES.every(Boolean), 'tìm thấy PARTY_FIELDS, PARTY_OWNER_KEYS, partyDefaultBase, partyDefault, ownerMoved, partyValue, userMode');
const sa = rv.indexOf('function scanValue'), se = sa >= 0 ? rv.indexOf('\n  }\n', sa) + 4 : -1;
ok(sa >= 0 && se > sa, 'tìm thấy scanValue');
if (fail) { console.log('FAIL'); process.exit(1); }

let ROW = { chuXe: 'NGUYỄN VĂN A', cccd: '079111000111', soDienThoai: '0900000000' }, MEM = [];
const H = {}, win = {}, PFARR = new Function(PF + '\nreturn PARTY_FIELDS;')();
new Function('C', 'stripDead', 'canonicalStatus', '_normStatusText', 'dsIndex', 'isFuzzyNameMatch', 'levenshtein', 'cccdSameLZ', 'stripNameSuffix', 'PARTY_FIELDS', 'partyValue', 'groupMembers', 'escapeHtml', 'window',
  rv.slice(a, b) + '\nwindow.__T = { ROLE: typeof ROLE !== "undefined" ? ROLE : null, effRole: typeof effRole === "function" ? effRole : null, roleMovesOwner: typeof roleMovesOwner === "function" ? roleMovesOwner : null, roleBuyerDefault: typeof roleBuyerDefault === "function" ? roleBuyerDefault : null, roleAdjustStatus: typeof roleAdjustStatus === "function" ? roleAdjustStatus : null, roleNoteText: typeof roleNoteText === "function" ? roleNoteText : null, groupHasBuyer: typeof groupHasBuyer === "function" ? groupHasBuyer : null };')(
  {}, (s) => String(s || '').replace(/\s*\(\s*(?:đã\s+)?chết\s*\)\s*$/i, '').trim(), canon, plain, () => ({ get: () => (ROW ? [ROW] : []) }), () => false, lev, (x, y) => !!x && x === y,
  (s) => String(s || '').replace(/\s*[-–—]?\s*\d{4}\s*$/, '').trim(), PFARR, (x, f) => H.partyValue(x, f), () => MEM, (s) => String(s).replace(/[&<>"]/g, ''), win);
const T = win.__T || {};
['ROLE', 'effRole', 'roleMovesOwner', 'roleBuyerDefault', 'roleAdjustStatus', 'roleNoteText', 'groupHasBuyer'].forEach((k) => ok(!!T[k], 'khối NP:P3-1 có ' + k));
if (fail) { console.log('FAIL'); process.exit(1); }
const P = new Function('ROLE', 'effRole', 'roleBuyerDefault', 'roleMovesOwner', PF + '\n' + POK + '\n' + LINES.join('\n') + '\nreturn { PARTY_FIELDS, partyValue, partyDefault, ownerMoved, userMode };')(T.ROLE, T.effRole, T.roleBuyerDefault, T.roleMovesOwner);
H.partyValue = P.partyValue;
const PBK = {}; P.PARTY_FIELDS.forEach((f) => { PBK['nguoiSuDung' + f.suffix] = { pf: f }; });
let BASE = 'Còn sử dụng';
const scanValue = new Function('PARTY_BY_KEY', 'partyValue', 'isCustomKey', 'customByKey', 'ownerMoved', 'prefs', 'scanStatus', rv.slice(sa, se) + 'return scanValue;')(PBK, P.partyValue, () => false, () => null, P.ownerMoved, { assignee: '' }, (it) => T.roleAdjustStatus(it, BASE));

// 2) Kịch bản (b): phiếu A (chủ cũ) + phiếu B (người mua)
const mk = (id, name, code, sd) => ({ id, scanId: id, bienSo: 'X', createdAt: new Date(2026, 10, id === 'A' ? 25 : 26).getTime(), scanData: Object.assign({ chuPhieu: name, chuXe: name, tinhTrangCode: code }, sd || {}), partyEdits: {}, edits: {} });
const A = mk('A', 'Nguyễn Văn A', 'ban_chua_sang_ten');
const B = mk('B', 'Trần Văn B', 'con_su_dung', { partyTen: 'Trần Văn B', partyCccd: '079111222333', partySdt: '0905123456', cccd: '079111222333', soDienThoai: '0905123456' });
MEM = [A, B];
ok(T.effRole(A) === 'chu_cu' && T.effRole(B) === 'nguoi_mua', 'vai trò: A = chủ cũ, B = người mua/đang sử dụng');
ok(P.userMode(B) === true && P.userMode(A) === false, 'chỉ phiếu người mua bật 4 dòng «Người sử dụng xe» (AH–AK)');
BASE = 'Còn sử dụng';
ok(scanValue(B, 'chuXe') === '' && scanValue(B, 'cccd') === '' && scanValue(B, 'soDienThoai') === '', 'phiếu người mua KHÔNG đưa Chủ xe / CCCD / SĐT đi so với Sheet (không ghi đè chủ cũ)');
ok(scanValue(B, 'trangThaiXe') === '', 'phiếu người mua KHÔNG ghi «Còn sử dụng» đè Trạng thái xe');
ok(scanValue(B, 'nguoiSuDungTen') === 'Trần Văn B' && scanValue(B, 'nguoiSuDungCccd') === '079111222333' && scanValue(B, 'nguoiSuDungSdt') === '0905123456', 'AH–AK (họ tên, CCCD, SĐT) lấy từ phiếu người mua');
ok(scanValue(A, 'chuXe') === 'Nguyễn Văn A' && P.ownerMoved(A, 'chuXe') === false, 'phiếu chủ cũ vẫn xác nhận chủ xe bình thường');
BASE = 'Đã bán chưa sang tên'; ok(scanValue(A, 'trangThaiXe') === 'Đã bán chưa sang tên', 'phiếu chủ cũ: Trạng thái = Đã bán chưa sang tên');
BASE = 'Bán không rõ người sử dụng'; ok(scanValue(A, 'trangThaiXe') === 'Đã bán chưa sang tên', 'có phiếu người mua → KHÔNG dùng «Bán không rõ người sử dụng»');
MEM = [A]; ok(scanValue(A, 'trangThaiXe') === 'Bán không rõ người sử dụng', 'không có phiếu người mua → giữ nguyên «Bán không rõ…»'); MEM = [A, B];
const note = T.roleNoteText(B);
ok(/phiếu 25\/11 \(Nguyễn Văn A\): chủ cũ/.test(note) && /phiếu 26\/11 \(Trần Văn B\): đang sử dụng theo phiếu/.test(note), 'ghi chú nêu đủ 2 phiếu, ngày, người khai: ' + note);
// phiếu người mua cũ (chưa có partyXxx) vẫn lấy được người kê khai
const B2 = mk('B2', 'Trần Văn B', 'con_su_dung', { cccd: '079111222333', soDienThoai: '0905123456' }); MEM = [A, B2];
ok(scanValue(B2, 'nguoiSuDungTen') === 'Trần Văn B' && scanValue(B2, 'nguoiSuDungCccd') === '079111222333' && scanValue(B2, 'nguoiSuDungSdt') === '0905123456', 'mục cũ không có partyXxx: lấy người kê khai làm Người sử dụng');
// người dùng chọn vai trò → khoá, đổi theo lựa chọn
MEM = [A, B]; const Bu = Object.assign({}, B, { role: 'chu_hien_tai', roleBy: 'user' });
ok(T.effRole(Bu) === 'chu_hien_tai' && P.userMode(Bu) === false && scanValue(Bu, 'chuXe') === 'Trần Văn B', 'người dùng đổi B thành «chủ hiện tại» → hệ thống theo lựa chọn, không tự đổi lại');
// ghi chú sửa tay của người dùng được giữ khi ghi vai trò (ghép với withRoleNote thật)
const wa = rv.indexOf('function withRoleNote'), wb = rv.indexOf('function roleSelectHtml');
if (wa > 0 && wb > wa) { const W = new Function(rv.slice(wa, wb) + '\nreturn withRoleNote;')(); const n1 = W('ghi chú của tôi | 📷Phiếu 26/11: CCCD', note); ok(n1.startsWith('ghi chú của tôi | 📷Phiếu 26/11: CCCD | 👥Vai trò phiếu:') && W(n1, note) === n1, 'ghi chú người dùng giữ nguyên, thêm đoạn vai trò, chạy lại không nhân đôi'); }
// Địa chỉ người sử dụng: chỉ báo, không làm hỏng
const dc = scanValue(B, 'nguoiSuDungDiaChi');
if (!dc) info('Địa chỉ AH–AK luôn TRỐNG cho phiếu người mua (PARTY_FIELDS.diaChi có from: null) — cần kiểm buildScanData xem phiếu có đọc địa chỉ không'); else ok(true, 'Địa chỉ người sử dụng lấy từ phiếu: ' + dc);
console.log(fail ? 'FAIL' : 'PASS'); process.exit(fail ? 1 : 0);
