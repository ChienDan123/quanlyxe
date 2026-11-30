/*NP:P5-T6*/ // Kiểm tra: (1) buildScanData tách chủ cũ / người mua (chạy hàm thật, stub phụ thuộc); (2) hoàn tác vai trò tự record theo thứ tự; (3) ghi nhận giới hạn địa chỉ AH–AK. Chạy: node tests/np-p5f.test.js
const fs = require('fs'), path = require('path');
const root = path.join(__dirname, '..');
const rv = fs.readFileSync(path.join(root, 'scan-review.js'), 'utf8');
const rc = fs.readFileSync(path.join(root, 'scan-recheck.js'), 'utf8');
let fail = 0;
const ok = (c, m) => { if (c) console.log('  PASS ' + m); else { fail++; console.log('  FAIL ' + m); } };
const info = (m) => console.log('  INFO ' + m);

// Lấy nguyên khối hàm theo cặp ngoặc nhọn, bắt đầu từ chuỗi chữ ký
function grab(src, sig) {
  const a = src.indexOf(sig); if (a < 0) return '';
  let d = 0;
  for (let k = src.indexOf('{', a); k < src.length; k++) {
    const c = src[k];
    if (c === '{') d++;
    else if (c === '}') { d--; if (d === 0) return src.slice(a, k + 1); }
  }
  return '';
}

// 1) buildScanData: chạy thật với stub
const bsd = grab(rv, 'function buildScanData(ex, v)');
ok(bsd.length > 0, 'tìm thấy buildScanData');
const S = { TINH_TRANG_LABEL: { dang_hoat_dong: 'Đang hoạt động', da_ban_chua_sang_ten: 'Đã bán chưa sang tên', khong_ro: 'Không rõ' } };
const pickStr = (o, keys) => { for (const k of keys) { if (o && o[k] && String(o[k]).trim()) return String(o[k]).trim(); } return ''; };
const C = { flat: (s) => String(s || '').toLowerCase().replace(/\s+/g, '') };
const build = new Function('S', 'NOTEWORTHY', 'pickStr', 'VEH_OWNER_KEYS', 'VEH_USER_KEYS', 'C', bsd + '\nreturn buildScanData;')(S, () => false, pickStr, ['tenDKX'], ['nguoiMuaSuDung'], C);

// (A) phiếu CHỦ CŨ: chủ phiếu = tên trong ĐKX
const A = build({ chuHo: 'Nguyễn Văn A', cccd: '0123456789', sdt: '0900000001' }, { bienSo: '43A112345', tinhTrang: 'da_ban_chua_sang_ten', tenDKX: 'Nguyễn Văn A' });
ok(A.chuXe === 'Nguyễn Văn A' && A.cccd === '0123456789' && A.soDienThoai === '0900000001', 'phiếu chủ cũ: chuXe/CCCD/SĐT là của chủ cũ');
ok(A.partyTen === '' && A.partyCccd === '' && A.partySdt === '', 'phiếu chủ cũ: không có thông tin người sử dụng');
ok(A.tinhTrangCode === 'da_ban_chua_sang_ten', 'phiếu chủ cũ: giữ trạng thái đã bán chưa sang tên');

// (B) phiếu NGƯỜI MUA: chủ phiếu khác tên trong ĐKX
const B = build({ chuHo: 'Trần Văn B', cccd: '0999888777', sdt: '0911111111' }, { bienSo: '43A112345', tinhTrang: 'dang_hoat_dong', tenDKX: 'Nguyễn Văn A', nguoiMuaSuDung: 'Trần Văn B' });
ok(B.chuXe === 'Nguyễn Văn A', 'phiếu người mua: «Chủ xe» KHÔNG bị đè bằng tên người mua');
ok(B.cccd === '' && B.soDienThoai === '', 'phiếu người mua: CCCD/SĐT của người mua không rơi vào cột chủ xe');
ok(B.partyTen === 'Trần Văn B' && B.partyCccd === '0999888777' && B.partySdt === '0911111111', 'phiếu người mua: họ tên/CCCD/SĐT nằm ở nhóm party');

// (C) người mua nhưng dòng xe không ghi tenDKX: chủ xe lấy từ đầu phiếu → phải có cờ để lớp vai trò xử lý
const Cc = build({ chuHo: 'Trần Văn B', cccd: '0999888777', sdt: '0911111111' }, { bienSo: '43A112345', tinhTrang: 'dang_hoat_dong' });
ok(Cc.ownerFromHead === true, 'không có tenDKX → ownerFromHead = true (lớp vai trò dựa vào cờ này)');

// 2) hoàn tác vai trò: đúng thứ tự, tự record, không đụng trường người dùng khoá
const core = grab(rc, 'async function aiRoleAuditItem(');
ok(/if \(collect\) collect\.push\(chg\); else/.test(core), 'aiRoleAuditItem: có collect thì gom, không thì tự record');
const pass = grab(rc, 'async function aiRolePassOne(');
ok(/aiRoleAuditItem\(it, lan, roleMembersOf\(it, all\), collect\)/.test(pass), 'aiRolePassOne chuyển collect xuống aiRoleAuditItem');
const apply = grab(rc, 'async function aiApplyCertain(');
ok(/aiRolePassOne\(it, lan\)/.test(apply) && !/aiRolePassOne\(it, lan, /.test(apply), 'aiApplyCertain không truyền collect → bước vai trò tự record trước khi chụp before');
ok(apply.indexOf('aiRolePassOne(it, lan)') < apply.indexOf('const before = clone(it)'), 'bước vai trò chạy TRƯỚC const before');
const pr = grab(rc, 'function planRole(');
ok(/userTouched\(it, k\)\) return add\('skip'/.test(pr), 'planRole bỏ qua trường người dùng đã khoá/xác nhận');
ok(/status === 'manual'\) return out/.test(pr), 'planRole bỏ qua mục đã kiểm thủ công');

// 3) giới hạn địa chỉ AH–AK (chỉ ghi nhận, không làm FAIL)
const addrManual = /k: 'diaChi'[^\n]*from: null/.test(rv);
const addrInBuild = /partyDiaChi|diaChi/.test(bsd);
if (addrManual && !addrInBuild) info('Địa chỉ người sử dụng: phiếu chưa đọc địa chỉ (diaChi có from: null) → người dùng nhập tay. Muốn tự điền: thêm trường địa chỉ vào prompt + schema Gemini và partyDiaChi vào buildScanData.');
else info('Địa chỉ người sử dụng: đã có đường đọc từ phiếu — hãy kiểm lại partyDefault.');

console.log(fail ? 'FAIL' : 'PASS'); process.exit(fail ? 1 : 0);
