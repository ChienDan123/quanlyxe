'use strict';
const N = require('../status-norm.js');
let fails = 0;
const ok = (c, m) => { if (!c) { fails++; console.log('LỖI: ' + m); } };
const A = 'Đang hoạt động (có tích X vào ô tương ứng, màu biển Trắng, loaiXe m.tô, SĐT 0399036498, CCCD 049057006179, không có tên chủ xe ghi tay cụ thể ngoài tên trong DKX in sẵn và tên chủ hộ Nguyễn Thụ ở trên). Phiếu có dòng Tên người mua/người sử dụng xe rỗng). Khung thông tin từ Y0: 412 đến Y1: 560 trên trang 1. Lưu ý vùng coordinates tương đối chuẩn hoá 0-1000: Y0 412, X0 20, Y1 560, X1 971, loaiXe ms.tô (xe mô tô), tinhTrang dang_hoat_dong, page 1, checkMark true. Tình trạng Đang hoạt động, không có tên mua sử dụng xe, CCCD/MST 049057006179, SDT 0399036498.';
const row = { chuXe: 'Nguyễn Văn Ba', sdt: '0399036498', cccd: '049057006179', mauBien: 'Trắng', loaiXe: 'mô tô', bienSo: '92K5-2319' };
// (a) ảnh A
const n = N.normalizeStatus(A, { code: 'dang_hoat_dong', checkMark: true });
ok(n.code === 'dang_hoat_dong' && n.confidence >= 0.9 && !n.ambiguous, '(a) nhóm/tin cậy');
const e = N.extractNotes(A, { row });
ok(/không ghi tên người mua\/sử dụng/.test(e.text) && /Chủ hộ: Nguyễn Thụ/.test(e.text), '(a) ghi chú đúng ý: ' + e.text);
['0399036498', '049057006179', 'coordinates', 'Y0', 'page', 'checkMark', 'tinhTrang', 'Trắng', 'm.tô', 'Đang hoạt động'].forEach(w => ok(e.text.indexOf(w) < 0, '(a) không được chứa «' + w + '»: ' + e.text));
ok(e.text.length <= 120, '(a) độ dài');
// (b) từng nhóm, nhiều cách viết
const cases = { dang_hoat_dong: ['Đang hoạt động', 'dang hoat dong', 'CÒN SỬ DỤNG', 'con sd'], da_ban_chua_sang_ten: ['Đã bán chưa sang tên', 'da ban chua sang ten', 'BÁN CHƯA SANG TÊN'], ban_khong_ro_nguoi_su_dung: ['Đã bán không rõ người sử dụng', 'bán ko rõ NSD', 'Bán khg rõ người mua'], mat_cap: ['Mất cắp', 'bi mat cap', 'MAT CAP'], het_nien_han: ['Hết niên hạn sử dụng', 'het nien han'], hu_hong: ['Hỏng không sử dụng được', 'hu hong', 'HONG'] };
Object.keys(cases).forEach(c => cases[c].forEach(t => ok(N.normalizeStatus(t).code === c, '(b) «' + t + '» -> ' + N.normalizeStatus(t).code + ' phải là ' + c)));
ok(N.normalizeStatus('Không tham gia đào tạo').code === 'chua_ro' && N.normalizeStatus('Không tham gia đào tạo').keepRaw, '(b) lạ -> Chưa rõ + giữ nguyên văn');
// (c) mơ hồ / phủ định
['Hỏng, mất cắp', 'Đã bán và hết niên hạn', 'không hỏng', 'chưa bán', 'Còn sử dụng - đã bán chưa sang tên'].forEach(t => { const r = N.normalizeStatus(t); ok(r.ambiguous && r.confidence < 0.6 && r.code === 'chua_ro', '(c) «' + t + '» phải ambiguous: ' + JSON.stringify(r)); });
ok(N.normalizeStatus('Đang hoạt động', { code: 'mat_cap' }).ambiguous, '(c) mã khác chữ -> ambiguous');
// (d) mergeNotes
const m1 = N.mergeNotes('Xe để ở nhà con', 'Chủ hộ: Nguyễn Thụ; Chữ khó đọc', 120);
ok(m1 === 'Xe để ở nhà con; Chủ hộ: Nguyễn Thụ; Chữ khó đọc', '(d) nối: ' + m1);
ok(N.mergeNotes(m1, 'chủ hộ nguyễn thụ; Chữ khó đọc', 120) === m1, '(d) khử trùng/idempotent');
ok(N.mergeNotes('Ghi tay của tôi', 'Một ý rất dài rất dài rất dài rất dài rất dài rất dài', 30).indexOf('Ghi tay của tôi') === 0 && N.mergeNotes('Ghi tay của tôi', 'Một ý rất dài rất dài rất dài rất dài rất dài rất dài', 30).length <= 30, '(d) giữ ghi chú tay + không vượt max');
// (e) so khác biệt chỉ khi khác nhóm
ok(N.sameStatus('Đang hoạt động (có tích X vào ô tương ứng, màu biển Trắng', 'Còn sử dụng'), '(e) khác chuỗi cùng nhóm = khớp');
ok(!N.sameStatus('Mất cắp', 'Còn sử dụng'), '(e) khác nhóm = khác');
// (f) lô idempotent + hoàn tác
const rows = [{ id: 1, trangThaiXe: A, ghiChu: 'Ghi tay', cccd: '049057006179', sdt: '0399036498', chuXe: 'Nguyễn Văn Ba' }, { id: 2, trangThaiXe: 'Mất cắp', ghiChu: '' }, { id: 3, trangThaiXe: 'Không tham gia đào tạo', ghiChu: '' }, { id: 4, trangThaiXe: 'Hỏng, mất cắp', ghiChu: '' }, { id: 5, trangThaiXe: 'Đang hoạt động', ghiChu: '', locked: true }];
const snap = JSON.stringify(rows);
const plan = N.planBatch(rows);
ok(plan[0].status === 'chac_chan' && plan[1].status === 'khong_doi' && plan[2].status === 'chua_ro' && plan[3].status === 'mau_thuan' && plan[4].status === 'bo_qua', '(f) phân loại ' + plan.map(p => p.status));
const ch = N.applyPlan(plan, 'B1');
ok(JSON.stringify(rows) === snap, '(f) applyPlan không đụng rows');
N.applyChanges(rows, ch, 'do');
ok(rows[0].trangThaiXe === 'Còn sử dụng' && /^Ghi tay; /.test(rows[0].ghiChu), '(f) sau áp: ' + rows[0].trangThaiXe + ' | ' + rows[0].ghiChu);
const after1 = JSON.stringify(rows);
const plan2 = N.planBatch(rows); N.applyChanges(rows, N.applyPlan(plan2, 'B2'), 'do');
ok(JSON.stringify(rows) === after1, '(f) chạy lần 2 không đổi gì (idempotent)');
N.applyChanges(rows, ch, 'undo');
ok(JSON.stringify(rows) === snap, '(f) hoàn tác cả lô');
// (g) danh sách lựa chọn chỉ có nhóm chuẩn
const labs = N.buildOptions('Còn sử dụng').map(o => o.value);
ok(labs.every(l => N.isStandardLabel(l)) && labs.length === N.standardLabels().length, '(g) chỉ nhóm chuẩn');
ok(N.buildOptions('chuỗi lạ dài').filter(o => o.legacy).length === 1 && N.buildOptions('Còn sử dụng').filter(o => o.legacy).length === 0, '(g) «giữ nguyên văn» chỉ khi ngoài nhóm');
// (i) lọc & thống kê
const data = [{ trangThaiXe: 'Còn sử dụng', ghiChu: 'a b c d' }, { trangThaiXe: 'Còn sử dụng' }, { trangThaiXe: 'Mất cắp' }, { trangThaiXe: 'chuỗi lạ ngoài nhóm' }, { trangThaiXe: '' }];
const st = N.statusStats(data);
const cnt = k => st.groups.find(g => g.code === k).count;
ok(st.total === 5 && cnt('dang_hoat_dong') === 2 && cnt('mat_cap') === 1 && cnt('__ngoai') === 1 && cnt('__trong') === 1 && st.withNote === 1 && st.outside === 1, '(i) thống kê');
ok(N.filterByGroup(data, 'dang_hoat_dong').length === 2 && N.filterByGroup(data, '__review').length === 1, '(i) lọc');
ok(/^\ufeff/.test(N.statsToCsv(st)) && /Còn sử dụng",2,40/.test(N.statsToCsv(st)), '(i) CSV');
ok(N.groupLabelOf('Còn sử dụng') === 'Còn sử dụng' && N.groupLabelOf('Đang hoạt động (có tích X vào ô') === 'Ngoài nhóm chuẩn' && N.groupLabelOf('Không tham gia đào tạo') === 'Cần xem lại' && N.groupLabelOf('') === '', '(i) nhãn nhóm cho bộ lọc');
ok(N.groupCount(data, 'Cần xem lại') === 1 && N.groupCount(data, 'Còn sử dụng') === 2, '(i) đếm theo nhãn nhóm');
const ag = N.addGroup(null, { label: 'Đã thanh lý', code: 'thanh_ly', syn: ['thanh ly'] }, [{ trangThaiXe: 'xe thanh ly 2025' }, { trangThaiXe: 'Mất cắp' }]);
ok(ag.affected === 1 && ag.config.groups.length === 14 && N.addGroup(null, { label: 'Mất cắp', code: 'x' }).error, '(8) thêm nhóm có số dòng bị ảnh hưởng, chặn trùng');
// (9) rà cột
const au = N.auditColumns([{ id: 1, chuXe: 'Nguyễn A 0399036498', ghiChu: 'x', soKhung: 'ABC' }], [{ key: 'chuXe', header: 'Chủ xe' }, { key: 'ghiChu' }]);
ok(au.length === 1 && /SĐT\/CCCD/.test(au[0].issues.join()), '(9) rà cột chỉ báo cáo');
console.log(fails ? 'FAIL' : 'PASS');
process.exit(fails ? 1 : 0);
