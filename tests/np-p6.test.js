/*NP:P6-T*/ // Kiểm tra chuỗi địa chỉ AH–AK: schema → prompt → toExtracted → flattenDocVehicles → buildScanData → partyDefault (chạy hàm thật, stub phụ thuộc). Chạy: node tests/np-p6.test.js
const fs = require('fs'), path = require('path');
const root = path.join(__dirname, '..');
const rv = fs.readFileSync(path.join(root, 'scan-review.js'), 'utf8');
const sc = fs.readFileSync(path.join(root, 'scan.js'), 'utf8');
let fail = 0;
const ok = (c, m) => { if (c) console.log('  PASS ' + m); else { fail++; console.log('  FAIL ' + m); } };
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

// 1) schema + prompt
const sch = grab(sc, 'const SCAN_SCHEMA = {');
ok(sch.length > 0, 'tìm thấy SCAN_SCHEMA');
ok(/diaChi: \{ type: S \}/.test(sch), 'SCAN_SCHEMA có diaChi');
ok(!/required: \[[^\]]*diaChi/.test(sch), 'diaChi KHÔNG bắt buộc (phiếu không có địa chỉ vẫn hợp lệ)');
ok(/5b\. diaChi:/.test(sc), 'prompt buildPrompt có quy tắc 5b diaChi');

// 2) toExtracted
const te = grab(sc, 'function toExtracted(j)');
ok(te.length > 0, 'tìm thấy toExtracted');
const toExt = new Function('normalizeBienSo', 'normalizeCccd', '_looksLikeBanKhongRoTextScan', te + '\nreturn toExtracted;')(
  (s) => String(s || '').toUpperCase().replace(/[\s.\-_]/g, ''), (s) => String(s || '').replace(/\D/g, ''), () => false);
const base = { loaiPhieu: 'phieu_thu_thap', danhSachXe: [{ bienSo: '43A1-123.45', tinhTrang: 'dang_hoat_dong', vungY0: 1, vungX0: 1, vungY1: 9, vungX1: 9 }], chuHo: 'Trần Văn B', cccd: '0999888777', sdt: '0911111111', ghiChuTay: '', backHasContent: false };
const ex = toExt(Object.assign({ diaChi: '  12 Lê Lợi, Đà Nẵng ' }, base));
ok(ex.docs[0].owner.address === '12 Lê Lợi, Đà Nẵng', 'toExtracted: docs[0].owner.address có địa chỉ (đã trim)');
ok(ex.diaChi === '12 Lê Lợi, Đà Nẵng', 'toExtracted: extracted.diaChi (đường legacy)');
const ex0 = toExt(base);
ok(ex0.docs[0].owner.address === '' && ex0.diaChi === '', 'phiếu không có địa chỉ → chuỗi rỗng như cũ');

// 3) flattenDocVehicles
const fl = new Function(grab(rv, 'function flattenDocVehicles(ex)') + '\nreturn flattenDocVehicles;')();
const flat = fl(ex);
ok(flat.length === 1 && flat[0].ctx.diaChi === '12 Lê Lợi, Đà Nẵng', 'flattenDocVehicles (docs): ctx.diaChi');
ok(fl({ chuHo: 'X', diaChi: 'a', vehicles: [{ bienSo: '43A1' }] })[0].ctx.diaChi === 'a', 'flattenDocVehicles (legacy): ctx.diaChi');
ok(fl({ chuHo: 'X', vehicles: [{ bienSo: '43A1' }] })[0].ctx.diaChi === '', 'mục cũ thiếu diaChi → rỗng');

// 4) buildScanData
const S = { TINH_TRANG_LABEL: { dang_hoat_dong: 'Đang hoạt động', da_ban_chua_sang_ten: 'Đã bán chưa sang tên', khong_ro: 'Không rõ' } };
const pickStr = (o, keys) => { for (const k of keys) { if (o && o[k] && String(o[k]).trim()) return String(o[k]).trim(); } return ''; };
const C = { flat: (s) => String(s || '').toLowerCase().replace(/\s+/g, '') };
const build = new Function('S', 'NOTEWORTHY', 'pickStr', 'VEH_OWNER_KEYS', 'VEH_USER_KEYS', 'C', grab(rv, 'function buildScanData(ex, v)') + '\nreturn buildScanData;')(S, () => false, pickStr, ['tenDKX'], ['nguoiMuaSuDung'], C);
const B = build(flat[0].ctx, { bienSo: '43A112345', tinhTrang: 'dang_hoat_dong', tenDKX: 'Nguyễn Văn A', nguoiMuaSuDung: 'Trần Văn B' });
ok(B.partyDiaChi === '12 Lê Lợi, Đà Nẵng' && B.diaChiChuPhieu === '12 Lê Lợi, Đà Nẵng', 'phiếu người mua (tenDKX ≠ chủ phiếu): partyDiaChi = địa chỉ người kê khai');
ok(B.chuXe === 'Nguyễn Văn A', 'chuXe vẫn là chủ cũ');
const A = build(flat[0].ctx, { bienSo: '43A112345', tinhTrang: 'da_ban_chua_sang_ten', tenDKX: 'Trần Văn B' });
ok(A.partyDiaChi === '' && A.diaChiChuPhieu === '12 Lê Lợi, Đà Nẵng', 'phiếu chủ phiếu = chủ xe: partyDiaChi rỗng, giữ diaChiChuPhieu cho lớp vai trò');

// 5) partyDefault (partyDefaultBase + roleBuyerDefault thật)
const pdb = (rv.match(/const partyDefaultBase = [^\n]*/) || [''])[0];
const pdf = (rv.match(/const partyDefault = [^\n]*/) || [''])[0];
const rbd = grab(rv, 'function roleBuyerDefault(it, f)');
ok(pdb && pdf && rbd, 'tìm thấy partyDefaultBase, partyDefault, roleBuyerDefault');
const pd = new Function('effRole', 'ROLE', pdb + '\n' + rbd + '\n' + pdf + '\nreturn partyDefault;')((it) => it.role, { BUYER: 'buyer' });
const F = { k: 'diaChi', suffix: 'DiaChi', label: 'Địa chỉ', from: 'partyDiaChi' };
ok(pd({ role: 'buyer', scanData: { partyDiaChi: 'X' } }, F) === 'X', 'partyDefault lấy partyDiaChi');
ok(pd({ role: 'buyer', scanData: { diaChiChuPhieu: 'Y' } }, F) === 'Y', 'vai trò người mua tự khai: rơi về diaChiChuPhieu');
ok(pd({ role: 'old', scanData: { diaChiChuPhieu: 'Y' } }, F) === '', 'phiếu chủ cũ: KHÔNG điền địa chỉ người sử dụng');
ok(pd({ role: 'buyer', scanData: {} }, F) === '', 'mục cũ thiếu trường: rỗng, không lỗi');
ok(/k: 'diaChi'[^\n]*from: 'partyDiaChi'/.test(rv), 'PARTY_FIELDS.diaChi trỏ partyDiaChi');

console.log(fail ? 'FAIL' : 'PASS'); process.exit(fail ? 1 : 0);
