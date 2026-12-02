'use strict';
// Đọc thẳng mã nguồn (không cần trình duyệt) để khoá các chỗ nối dây của tính năng «Trạng thái xe» chuẩn hoá.
const fs = require('fs'), path = require('path');
const N = require('../status-norm.js');
const rd = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
let fails = 0;
const ok = (c, m) => { if (!c) { fails++; console.log('LỖI: ' + m); } };
const scan = rd('scan.js'), rev = rd('scan-review.js'), app = rd('app.js'), idx = rd('index.html'), all = rd('tests/np-all.test.js');
// (g) ô chọn: chỉ nhóm chuẩn, không dựng từ giá trị đã gặp, không tự thêm
ok(/STATUS_OPTIONS = \(typeof StatusNorm !== 'undefined' \? StatusNorm\.standardLabels\(\)/.test(app), '(g) STATUS_OPTIONS lấy từ StatusNorm');
ok(!/CUSTOM_STATUS_KEY \|\| '\[\]'\)\.forEach/.test(app), '(g) không nạp lại biến thể cũ từ localStorage');
ok(/STATUS_OPTIONS\.push\(clean\)/.test(app) && /StatusNorm\.normalizeStatus\(clean\)/.test(app) && app.indexOf('StatusNorm.normalizeStatus(clean)') < app.indexOf('STATUS_OPTIONS.push(clean)'), '(g) addStatusOption không tạo nhóm ngầm khi có StatusNorm');
ok(/list = \(window\.StatusNorm \? window\.StatusNorm\.standardLabels\(\)/.test(rev), '(g) optionsFor dùng nhóm chuẩn');
ok(!/<option value="\$\{ADD_STATUS\}">/.test(rev), '(g) bỏ lựa chọn thêm trạng thái ngầm trong ô chọn');
ok(!/addStatus\(st\)/.test(rev) && !/toWrite\.trangThaiXe = addStatus/.test(rev), '(g) không addStatus khi ghi/so sánh');
ok(/rowValueInSet[\s\S]{0,400}StatusNorm\.groupLabelOf/.test(app) && /collectOptions[\s\S]{0,1500}StatusNorm\.groupLabelOf/.test(app) && /StatusNorm\.groupCount\(state\.rawData/.test(app), '(i) bộ lọc theo nhóm + đếm');
// (4)/(3) nguyên nhân gốc: không trả nguyên văn chữ phiếu làm Trạng thái xe
const base = rev.slice(rev.indexOf('function scanStatusBase'), rev.indexOf('const isUnknownStatus'));
ok(/StatusNorm|SN\.normalizeStatus/.test(base) && /otherLabel/.test(base), '(3) scanStatusBase trả nhãn nhóm / Chưa rõ');
ok(!/if \(goc\) return goc;\s*\/\/ chữ lạ/.test(base), '(3) không còn trả nguyên văn chữ lạ làm giá trị');
ok(/Nội dung AI đọc được \(tham khảo, không ghi lên Sheet\)/.test(rev), '(4) mục gập nội dung AI');
// (h) schema + prompt
const tt = (scan.match(/const TINH_TRANG = \[([^\]]+)\]/) || [])[1] || '';
ok(/tinhTrang: \{ type: S, enum: TINH_TRANG \}/.test(scan), '(h) schema tinhTrang là enum');
ok(/tinhTrangChacChan: \{ type: 'BOOLEAN' \}/.test(scan), '(h) schema có tinhTrangChacChan');
ok(/KHÔNG chép SĐT, CCCD, biển số, màu biển, loại xe, toạ độ/.test(scan) && /KHÔNG chép SĐT\/CCCD\/biển\/màu biển\/loại xe\/toạ độ/.test(scan), '(h) cả 2 prompt cấm siêu dữ liệu/dữ liệu trùng cột trong ghiChu');
ok(/vungY0: \{ type: 'INTEGER' \}/.test(scan) && /checkMark: \{ type: 'BOOLEAN' \}/.test(scan), '(h) siêu dữ liệu (vùng, checkMark) ở trường riêng');
ok(/extractNotes\(\[v\.ghiChu, v\.tinhTrangGhiTrenPhieu, v\.statusRaw\]/.test(scan), '(h) hậu kiểm bằng quy tắc extractNotes');
tt.split(',').map(x => x.trim().replace(/'/g, '')).filter(c => c && c !== 'khac' && c !== 'khong_ro').forEach(c => ok(N.normalizeStatus('', { code: c }).standard, '(h) mã enum «' + c + '» phải thuộc nhóm chuẩn'));
// nối script + đăng ký test
ok(idx.indexOf('status-norm.js') > 0 && idx.indexOf('status-norm.js') < idx.indexOf('app.js?v='), 'index.html nạp status-norm.js trước app.js');
ok(/status-ui\.js/.test(idx), 'index.html nạp status-ui.js');
ok(/'status-norm', 'status-wiring'/.test(all), 'np-all.test.js đăng ký test mới');
console.log(fails ? 'FAIL' : 'PASS');
process.exit(fails ? 1 : 0);
