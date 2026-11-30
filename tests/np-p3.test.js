/*NP:P3-T*/ // Kiểm tra P3 (vai trò từng phiếu). Chạy: node tests/np-p3.test.js
const fs = require('fs'), path = require('path');
const rv = fs.readFileSync(path.join(__dirname, '..', 'scan-review.js'), 'utf8');
let fail = 0; const ok = (c, m) => { if (c) console.log('  PASS ' + m); else { fail++; console.log('  FAIL ' + m); } };
for (let i = 1; i <= 8; i++) ok(new RegExp('NP:P3-' + i + '(?![0-9])').test(rv), 'có dấu NP:P3-' + i);
ok(rv.includes('NP:P3-1-END'), 'có dấu NP:P3-1-END');
// nối dây (mã nguồn)
ok(/const ownerMoved = \(it, key\) => !!it && PARTY_OWNER_KEYS\.includes\(key\) && .*roleMovesOwner\(it\)\)/.test(rv), 'ownerMoved nhận vai trò người mua');
ok(/effRole\(it\) === ROLE\.BUYER \/\*NP:P3-3\*\/\)/.test(rv), 'userMode bật 4 dòng AH–AK cho vai trò người mua');
ok(/const partyDefaultBase/.test(rv) && /const partyDefault = \(it, f\) =>/.test(rv), 'partyDefault có fallback người kê khai');
ok(/function scanStatus\(it\) \{ \/\*NP:P3-5\*\/ const _s = scanStatusBase\(it\)/.test(rv), 'scanStatus đi qua roleAdjustStatus');
ok(/syncRole\(it\);\s*\/\*NP:P3-4\*\//.test(rv), 'computeView gọi syncRole');
ok(/it\.roleBy = it\.role \?/.test(rv), 'normItem bù mặc định (mục cũ vẫn mở được)');
ok(/roleNoteText\(it\); if \(rn && wrote\.length\)/.test(rv), 'applyFoundItem nối ghi chú vai trò');
ok(/roleSelectHtml\(m\)/.test(rv) && /act === 'role-set'/.test(rv), 'có menu vai trò + xử lý đổi');
ok((rv.match(/function decideRole/g) || []).length === 1, 'chỉ 1 hàm decideRole');
// HÀNH VI: chạy thật khối vai trò
const a = rv.indexOf('/*NP:P3-1*/'), b = rv.indexOf('/*NP:P3-1-END*/');
ok(a > 0 && b > a, 'tìm thấy khối vai trò');
const plain = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/gi, 'd').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
let ROW = { chuXe: 'NGUYỄN VĂN A', cccd: '' }, MEM = [];
const lev = (x, y) => { const d = Array.from({ length: x.length + 1 }, (_, i) => [i]); for (let j = 1; j <= y.length; j++) d[0][j] = j; for (let i = 1; i <= x.length; i++) for (let j = 1; j <= y.length; j++) d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (x[i - 1] === y[j - 1] ? 0 : 1)); return d[x.length][y.length]; };
const canon = (raw) => { const t = plain(raw); if (/chua sang ten/.test(t)) return 'Đã bán chưa sang tên'; if (/khong ro/.test(t)) return 'Bán không rõ người sử dụng'; if (/(dang|con).*(hoat dong|su dung)/.test(t)) return 'Còn sử dụng'; return ''; };
const win = {};
new Function('C', 'stripDead', 'canonicalStatus', '_normStatusText', 'dsIndex', 'isFuzzyNameMatch', 'levenshtein', 'cccdSameLZ', 'stripNameSuffix', 'PARTY_FIELDS', 'partyValue', 'groupMembers', 'escapeHtml', 'window',
  rv.slice(a, b))({}, (s) => String(s || '').replace(/\s*\(\s*(?:đã\s+)?chết\s*\)\s*$/i, '').trim(), canon, plain, () => ({ get: () => (ROW ? [ROW] : []) }), () => false, lev, (x, y) => !!x && x === y,
  (s) => String(s || '').replace(/\s*[-–—]?\s*\d{4}\s*$/, '').trim(), [{ k: 'ten' }], (x) => x.partyName || '', () => MEM, (s) => String(s).replace(/[&<>"]/g, ''), win);
const X = win.ScanRole; ok(!!X, 'xuất window.ScanRole');
const mk = (id, name, code, extra) => Object.assign({ id, scanId: id, bienSo: 'X', createdAt: new Date(2026, 10, 25).getTime(), scanData: { chuPhieu: name, chuXe: name, tinhTrangCode: code }, partyEdits: {} }, extra || {});
const R = (it, row) => X.decideRole(it, row === undefined ? ROW : row).role;
ok(R(mk('a', 'Nguyễn Văn A', 'ban_chua_sang_ten')) === 'chu_cu', 'tên khớp Sheet + «đã bán chưa sang tên» → CHỦ CŨ');
ok(R(mk('b', 'Trần Văn B', 'con_su_dung')) === 'nguoi_mua', 'tên khác + «còn sử dụng» → NGƯỜI MUA');
ok(R(mk('c', 'Nguyễn Văn A', 'dang_hoat_dong')) === 'chu_hien_tai', 'tên khớp + «đang hoạt động» → CHỦ HIỆN TẠI');
ok(R(mk('d', 'NGUYEN VAN A', 'ban_khong_ro')) === 'chu_cu', 'khác dấu vẫn khớp tên → CHỦ CŨ');
ok(R(mk('e', 'Nguyễn Văn A - 1973', 'ban_chua_sang_ten')) === 'chu_cu', 'bỏ hậu tố năm sinh');
ROW = { chuXe: 'NGUYỄN VĂN A (Đã chết)', cccd: '' }; ok(R(mk('f', 'Nguyễn Văn A', 'ban_chua_sang_ten')) === 'chu_cu', 'chủ xe trên Sheet có cờ chết vẫn so được'); ROW = { chuXe: 'NGUYỄN VĂN A', cccd: '' };
ok(R(mk('g', '', 'ban_chua_sang_ten')) === 'chua_ro', 'tên trống → Chưa rõ (không tự điền)');
ok(R(mk('h', 'Nguyễn Văn A', 'mua_chua_sang_ten')) === 'chua_ro', 'chủ xe khai «mua chưa sang tên» → mâu thuẫn → Chưa rõ');
ok(R(mk('i', 'Trần Văn B', 'ban_chua_sang_ten')) === 'chua_ro', 'người khác khai «đã bán» → mâu thuẫn → Chưa rõ');
ok(R(mk('j', 'Trần Văn B', '', { scanData: { chuPhieu: 'Trần Văn B', chuXe: 'Trần Văn B', statusRaw: 'Mua chưa sang tên' } })) === 'nguoi_mua', 'chữ «Mua chưa sang tên» + tên khác → NGƯỜI MUA');
ok(R(mk('k', 'Nguyễn Văn A', 'ban_chua_sang_ten'), null) === 'chua_ro', 'xe chưa có trên Sheet → Chưa rõ');
ok(R(mk('l', 'Trần Văn B', 'ban_chua_sang_ten', { scanData: { chuPhieu: 'Trần Văn B', cccd: '079111', tinhTrangCode: 'ban_chua_sang_ten' } }), { chuXe: 'NGUYỄN VĂN A', cccd: '079111' }) === 'chu_cu', 'ưu tiên CCCD trùng');
// vai trò người dùng chọn bị khoá
const locked = mk('m', 'Trần Văn B', 'con_su_dung', { role: 'chu_cu', roleBy: 'user' });
ok(X.effRole(locked) === 'chu_cu', 'vai trò người dùng chọn → AI không đổi lại');
// trạng thái theo vai trò + nhóm
const oldIt = mk('o1', 'Nguyễn Văn A', 'ban_khong_ro'), buyIt = mk('o2', 'Trần Văn B', 'con_su_dung', { createdAt: new Date(2026, 10, 26).getTime(), partyName: 'Trần Văn B' });
MEM = [oldIt, buyIt];
ok(X.effRole(oldIt) === 'chu_cu' && X.effRole(buyIt) === 'nguoi_mua', 'nhóm 2 phiếu: A = chủ cũ, B = người mua');
ok(X.roleAdjustStatus(oldIt, 'Bán không rõ người sử dụng') === 'Đã bán chưa sang tên', 'có phiếu người mua → KHÔNG dùng «Bán không rõ người sử dụng»');
ok(X.roleAdjustStatus(buyIt, 'Còn sử dụng') === '', 'phiếu người mua không ghi đè Trạng thái xe');
ok(X.roleAdjustStatus(oldIt, 'Đã bán chưa sang tên') === 'Đã bán chưa sang tên', 'chủ cũ giữ trạng thái đã bán');
MEM = [oldIt]; ok(X.roleAdjustStatus(oldIt, 'Bán không rõ người sử dụng') === 'Bán không rõ người sử dụng', 'không có người mua → giữ nguyên');
MEM = [oldIt, buyIt];
const note = X.roleNoteText(buyIt);
ok(/phiếu 25\/11 \(Nguyễn Văn A\): chủ cũ/.test(note) && /phiếu 26\/11 \(Trần Văn B\): đang sử dụng theo phiếu/.test(note), 'ghi chú nêu đủ 2 phiếu, ngày, người khai');
MEM = [oldIt]; ok(X.roleNoteText(oldIt) === '', 'chủ cũ 1 phiếu: không thêm ghi chú');
const n1 = X.withRoleNote('abc', 'T1'); ok(n1 === 'abc | T1' && X.withRoleNote(n1, 'T1') === n1, 'withRoleNote không nhân đôi');
ok(X.withRoleNote('abc | 👥Vai trò phiếu: cũ | x', 'MOI') === 'abc | MOI | x'.replace('MOI | x', 'MOI | x'), 'withRoleNote thay đoạn cũ, giữ phần sau');
const sel = X.roleSelectHtml(oldIt);
ok(/data-act="role-set"/.test(sel) && ['chu_cu', 'nguoi_mua', 'chu_hien_tai', 'chua_ro'].every(k => sel.includes('value="' + k + '"')), 'menu vai trò đủ 4 giá trị');
console.log(fail ? 'FAIL' : 'PASS'); process.exit(fail ? 1 : 0);
