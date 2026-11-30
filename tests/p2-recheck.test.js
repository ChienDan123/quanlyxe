/*AI2:P2-T*/ // Kiểm tra P2 (so sánh có tham chiếu Sheet). Chạy: node tests/p2-recheck.test.js
const fs = require('fs'), path = require('path'), vm = require('vm');
const src = fs.readFileSync(path.join(__dirname, '..', 'scan-recheck.js'), 'utf8');
let pass = 0, fail = 0;
const ok = (c, m) => { if (c) { pass++; console.log('  PASS ' + m); } else { fail++; console.log('  FAIL ' + m); } };

// 1) Đủ mã AI2:P2-1 … P2-8 (+ P2-1-END) và P3-1
for (let i = 1; i <= 8; i++) ok(src.includes('AI2:P2-' + i + '*/'), 'có dấu AI2:P2-' + i);
ok(src.includes('AI2:P2-1-END*/'), 'có dấu AI2:P2-1-END');
ok(src.includes('AI2:P3-1*/'), 'có dấu AI2:P3-1 (nhật ký thay đổi AI)');

// 2) Nối dây: aiApplyCertain gọi AiCmp.decide trước khi chọn mode; prompt có tham chiếu Sheet
ok(/AiCmp\.decide\(f\.key, iv,/.test(src), 'aiApplyCertain gọi AiCmp.decide');
ok(/_dec\.mode === 'uncertain'/.test(src) && /_dec\.mode === 'sheet'/.test(src), 'aiApplyCertain xử lý sheet/uncertain/edit');
ok(/AiCmp\.PROMPT_SHEET/.test(src) && /AiCmp\.PROMPT_HAND/.test(src), 'prompt gửi kèm quy tắc tham chiếu Sheet + chữ viết tay');
ok(/closerTo/.test(src) && /unsureChars/.test(src), 'schema có closerTo/unsureChars');

// 3) HÀNH VI — chạy thật khối AI2:P2-1
const a = src.indexOf('/*AI2:P2-1*/'), b = src.indexOf('/*AI2:P2-1-END*/');
ok(a > 0 && b > a, 'tìm thấy khối so sánh');
const win = {};
vm.runInNewContext(src.slice(a, b), { window: win, console });
const X = win.ScanAiCmp; ok(!!X, 'xuất window.ScanAiCmp');
const D = (k, i, s) => X.decide(k, i, s);

// Ca lỗi thật
let r = D('chuXe', 'Phạm Văn Nhơn (chết)', 'PHAN VĂN NHƠN');
ok(r.mode === 'sheet' && r.level === 'near', 'CA THẬT: Sheet PHAN VĂN NHƠN vs ảnh «Phạm Văn Nhơn (chết)» → giữ Sheet (gần đúng)');
ok(r.deadImg === true, 'CA THẬT: nhận cờ chết từ ảnh');
r = D('chuXe', 'Phan Văn Nhơn (chết)', 'PHAN VĂN NHƠN - 1973');
ok(r.mode === 'sheet' && r.level === 'equal', 'bỏ hậu tố năm sinh « - 1973» → khớp');
r = D('chuXe', 'PHAN VAN NHON', 'Phan Văn Nhơn');
ok(r.mode === 'sheet', 'khác dấu → khớp');
r = D('chuXe', 'Trần Thị Lan', 'NGUYỄN VĂN AN');
ok(r.mode === 'uncertain', 'tên khác hẳn → nghi vấn, không tự ghi');
r = D('chuXe', 'Lê Văn Cường', '');
ok(r.mode === 'edit' && r.value === 'Lê Văn Cường', 'Sheet trống → ghi từ ảnh');
r = D('chuXe', 'Lê Văn Cường (chết)', '');
ok(r.mode === 'edit' && r.value === 'Lê Văn Cường' && r.deadImg, '«(chết)» không nằm trong tên ghi vào Sheet');
ok(D('chuXe', 'Nguyễn Văn Hưng', 'NGUYỄN THỊ HOA').mode === 'uncertain', 'khác tên đệm + tên → nghi vấn');

// CCCD
r = D('cccd', '079123456789', '79123456789');
ok(r.mode === 'sheet' && r.level === 'same', 'CCCD: Sheet 11 số vs ảnh 12 số chỉ khác số 0 đầu → cùng số, giữ');
r = D('cccd', '07912345', '079123456789');
ok(r.mode === 'skip', 'CCCD: ảnh thiếu số → bỏ qua');
r = D('cccd', '205123456', '079123456789');
ok(r.mode === 'sheet' && r.level === 'keep', 'CCCD: không hạ cấp 12 số xuống 9 số');
r = D('cccd', '079123456789', '205123456');
ok(r.mode === 'edit' && r.level === 'upgrade', 'CCCD: 9 số 205 → 12 số được nâng cấp');
r = D('cccd', '206123456', '');
ok(r.mode === 'edit' && r.value === '206123456', 'CCCD: Sheet trống + CMND 205/206 → ghi');
r = D('cccd', '079123456789', '079987654321');
ok(r.mode === 'uncertain', 'CCCD: hai số 12 khác nhau → nghi vấn');
r = D('cccd', '079123456789', '0102030405');
ok(r.mode === 'uncertain', 'CCCD: Sheet là MST 10 số → không đè, nghi vấn');
ok(D('cccd', '12345678901', '').mode === 'skip', 'CCCD: 11 số từ ảnh, Sheet trống → bỏ qua (thiếu số)');

// SĐT
r = X.phoneParse('0.97.7.08\n0.5.06');
ok(r.nums.length === 1 && r.nums[0] === '0977080506', 'SĐT viết tay có dấu chấm + xuống dòng → 0977080506');
r = X.phoneParse('0977080506 0918301398');
ok(r.nums.length === 2, 'SĐT: 2 số trong 1 ô');
ok(D('soDienThoai', '0.97.7.08 0.5.06', '0977080506').mode === 'sheet', 'SĐT đã có trên Sheet → giữ');
r = D('soDienThoai', '0918301398', '0977080506');
ok(r.mode === 'edit' && r.value === '0918301398', 'SĐT số mới → thêm (chỉ 1 số mới)');
ok(D('soDienThoai', '0.97.7.0', '0977080506').mode === 'skip', 'SĐT thiếu số → bỏ qua');
ok(D('soDienThoai', '0977080505', '0977080506').mode === 'sheet', 'SĐT lệch 1 chữ số → coi đọc nhầm, giữ Sheet');
ok(D('soDienThoai', '0911111111, 0922222222', '0977080506').mode === 'uncertain', 'SĐT nhiều số mới → nghi vấn');

// Biển số / số khung / chữ chung / ghi chú
ok(D('bienSo', '92K3 8532', '92K3-8532').mode === 'sheet', 'Biển: khác dấu cách/gạch → khớp');
ok(D('bienSo', '92K3-8S32', '92K3-8532').mode === 'sheet', 'Biển: lệch 1 ký tự dễ nhầm → giữ Sheet');
ok(D('bienSo', '92K3-8333', '92K3-8532').mode === 'uncertain', 'Biển: khác → nghi vấn');
ok(D('diaChi', 'P. Hòa Khánh, Q. Liên Chiểu', 'Phường Hòa Khánh Quận Liên Chiểu').mode === 'sheet', 'Địa chỉ viết tắt → khớp');
ok(D('diaChi', 'Quận Liên Chiểu Phường Hòa Khánh', 'P.Hòa Khánh Q.Liên Chiểu').mode === 'sheet', 'Địa chỉ đảo thứ tự + viết tắt dính → khớp');
ok(D('ghiChu', 'abc', 'Ghi chú của người dùng').mode === 'sheet', 'Ghi chú: không tự sửa');
ok(D('soKhung', 'RLHJC5206NY123456', 'RLHJC5206NY123455').mode === 'sheet', 'Số khung lệch ≤2 → giữ Sheet');
ok(D('loaiXe', 'xe may', 'Xe máy Honda').mode === null || D('loaiXe', 'xe may', 'Xe máy Honda').mode === 'sheet', 'chữ chung không gây lỗi');

// Ngưỡng ở 1 nơi
ok(/const AI_CMP_CFG = \{/.test(src) && (src.match(/const AI_CMP_CFG/g) || []).length === 1, 'ngưỡng AI_CMP_CFG chỉ khai báo 1 nơi');

console.log('\nTỔNG: ' + pass + ' PASS, ' + fail + ' FAIL');
process.exit(fail ? 1 : 0);
