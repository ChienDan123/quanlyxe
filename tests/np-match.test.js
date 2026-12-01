/* Kiem tra scan-match.js (T1-T9 + R6, R10, trung phieu, hieu nang). Chay: node tests/np-match.test.js */
const fs = require('fs'), path = require('path');
const file = path.join(__dirname, '..', 'scan-match.js');
const M = require(file);
let fail = 0; const ok = (c, m) => { if (c) console.log('  PASS ' + m); else { fail++; console.log('  FAIL ' + m); } };

const DS = [
  { id: 'r1', bienSo: '92K5-8879', chuXe: 'TRƯƠNG HẠO', cccd: '49052007517' },
  { id: 'r2', bienSo: '92K3-2979', chuXe: 'Lê Văn Minh', cccd: '049111111111' },
  { id: 'r3', bienSo: '92K5-6179', chuXe: 'Phạm Thị Hoa', cccd: '049222222222' },
  { id: 'r4', bienSo: '92K5-0978', chuXe: 'Võ Văn Tâm', cccd: '049333333333' }
];
const idx = M.buildIndex(DS, { asOf: 1, pending: 0 });

// T1
let r = M.decide({ id: 't1', bienSo: '92K5-8979', chuXe: 'Trương Hạo', cccd: '49052007517' }, idx);
ok(r.quyetDinh === 'GAN_XE_CO' && r.idXe === 'r1', 'T1: gán vào 92K5-8879');
ok(r.mucTin === 'chac' || r.mucTin === 'rat_chac', 'T1: mức không thấp hơn chắc (' + r.mucTin + ' ' + r.diem + ')');
ok(r.ungVien[0].id === 'r1' && !r.ungVien.some((u) => u.id === 'r2' || u.id === 'r4'), 'T1: ứng viên xếp theo bằng chứng, không lẫn xe không liên quan');
ok(r.bangChung.some((e) => e.loai === 'bien_so' && e.ketQua === 'GAN' && e.lech.length === 1), 'T1: bằng chứng biển lệch đúng 1 ký tự');

// T2
const DS2 = [Object.assign({}, DS[0], { soKhung: 'RLHJC5206NY999999', soMay: 'JC52E9999999' })].concat(DS.slice(1));
r = M.decide({ id: 't2', bienSo: '92K5-8979', chuXe: 'Trương Hạo', cccd: '49052007517', soKhung: 'RLHJC5206NY123456', soMay: 'JC52E1234567' }, M.buildIndex(DS2));
ok(r.quyetDinh !== 'GAN_XE_CO', 'T2: khung khác nhau → không tự gán (' + r.quyetDinh + '/' + r.lyDoMa + ')');
ok(r.quyetDinh === 'XE_MOI' || r.lyDoMa === 'XUNG_DOT', 'T2: XUNG_DOT hoặc XE_MOI');

// T3
const DS3 = [{ id: 'x1', bienSo: '51H-123.45', chuXe: 'Nguyễn Văn Nam', cccd: '079000000001', soKhung: 'ZZZZZZZZZZZZZZZZZ', soMay: 'YYYYYYYYYYYY' }];
r = M.decide({ id: 't3', bienSo: '92L1-224.79', chuXe: 'Huỳnh Quốc Việt', soKhung: 'RLHJC52??NY12345?', soMay: 'JC52E12?4567' }, M.buildIndex(DS3));
ok(r.quyetDinh === 'XE_MOI' && r.mucTin !== 'rat_chac', 'T3: XE_MOI, không rất chắc (' + r.mucTin + ' ' + r.diem + ')');

// T4
const DS4 = [{ id: 'k1', bienSo: '43A-111.11', chuXe: 'TRẦN VĂN B', soKhung: 'RLHJC5206NY123456', soMay: 'JC52E1234567' }];
r = M.decide({ id: 't4', bienSo: '43A-222.22', chuXe: 'Nguyễn Văn A', soKhung: 'RLHJC5206NY123456', soMay: 'JC52E1234567' }, M.buildIndex(DS4));
ok(r.quyetDinh === 'GAN_XE_CO' && r.nhan.includes('KHAC_CHU') && r.nhan.includes('BIEN_KHAC') && r.mucTin === 'chac', 'T4: khung+máy khớp, khác chủ → chắc, KHAC_CHU');

// T5
const same = (a, b) => ['exact', 'norm'].includes(M.compareName(a, b).level);
ok(same('TRƯƠNG HẠO', 'Trương Hạo') && same('TRƯƠNG HẠO', 'TRUONG HAO') && same('HAO TRUONG', 'Trương Hạo'), 'T5: chuẩn hoá tên + đảo thứ tự');
ok(M.compareName('Trương Hạo', 'Trương Văn Hạo').level === 'near', 'T5: thiếu tên đệm → gần giống');
ok(M.compareName('Lê Văn An', 'Phạm Thị Hoa').level === 'diff', 'T5: tên khác hẳn');

// T6
ok(M.compareId('RLHJC5206NY12345?', 'RLHJC5206NY123456') !== 'DIFF', 'T6: ? không tính là KHÁC');
ok(M.compareId('RLHJC5206NY12345?', 'RLHJC5206NY123456') === 'MATCH', 'T6: ? + còn lại khớp → KHỚP');
ok(M.compareId('ABCD1234XYZ9?', 'ABCD1234XYZ88') !== 'DIFF', 'T6: ? + 1 ký tự lệch → không KHÁC');
ok(M.compareId('RLHJC5206NY123456', 'RLHJC5206NY999999') === 'DIFF', 'khung đầy đủ lệch ≥3 → KHÁC');
ok(M.compareId('RLHJC5206NY123456', 'RLHJC52O6NY123456') === 'MATCH', 'O/0 gộp khi đọc tay');
ok(M.compareId('', 'RLHJC5206NY123456') === 'UNKNOWN', 'thiếu dữ liệu → CHƯA RÕ');
ok(M.compareCccd('4905200751?', '049052007517') !== 'DIFF' && M.compareCccd('049052007517', '049052007518') === 'DIFF', 'CCCD: ? được phép, lệch số → KHÁC');

// T7
ok(M.plateCost('92K5-8979', '92K5-8879') < 1 && M.plateNear('92K5-8979', '92K5-8879'), 'T7: 8↔9 chi phí < 1, gần giống');
ok(!M.plateNear('92K5-8979', '92K5-8123'), 'T7: lệch 3 vị trí → không gần giống');
ok(M.plateCost('92K5-8979', '92K5-8997') === 0.6, 'hoán vị kề nhau 0.6');
ok(!M.plateNear('92K5-8979', '51K5-8979'), 'khác tỉnh → không gần giống');
const pp = M.parsePlate('92L1-224.79');
ok(pp.valid && pp.province === '92' && pp.series === 'L1' && pp.num === '22479', 'parsePlate 92L1-224.79');

// T8: khong "rat chac" neu khong co khung/may/CCCD khop (tru XE_MOI)
const DS8 = DS4.concat(DS);
const idx8 = M.buildIndex(DS8);
const variants = [
  { bienSo: '92K5-8979', chuXe: 'Trương Hạo' }, { bienSo: '92K5-8979', chuXe: 'Ai Đó' }, { bienSo: '43A-111.11', chuXe: 'Trần Văn B' },
  { bienSo: '92K5-8979', cccd: '49052007517' }, { bienSo: '92K3-2979', chuXe: 'Lê Văn Minh' }, { bienSo: '99X9-9999', chuXe: 'Người Lạ' }
];
let bad = 0;
variants.forEach((v) => {
  const x = M.decide(v, idx8);
  const hasId = x.bangChung.some((e) => ['so_khung', 'so_may', 'cccd'].includes(e.loai) && e.ketQua === 'KHOP');
  if (x.mucTin === 'rat_chac' && x.quyetDinh !== 'XE_MOI' && x.quyetDinh !== 'TRUNG_PHIEU' && !hasId) bad++;
});
ok(bad === 0, 'T8: không có phiếu tự "rất chắc" khi thiếu khung/máy/CCCD khớp');
const only = M.decide({ bienSo: '92K3-2979', chuXe: 'Ai Khác' }, idx8);
ok(only.quyetDinh === 'KHONG_QUYET_DINH', 'chỉ biển giống, tên khác → không quyết định (R5)');

// T9
const src = fs.readFileSync(file, 'utf8');
ok(!/fetch\(|XMLHttpRequest|document\./.test(src), 'T9: không có fetch( / XMLHttpRequest / document.');

// R6: hai xe cung chu, khong phan biet duoc
const DS6 = [{ id: 'a', bienSo: '92K5-8879', chuXe: 'TRƯƠNG HẠO', cccd: '49052007517' }, { id: 'b', bienSo: '92K5-8978', chuXe: 'TRƯƠNG HẠO', cccd: '49052007517' }];
r = M.decide({ bienSo: '92K5-8979', chuXe: 'Trương Hạo', cccd: '49052007517' }, M.buildIndex(DS6));
ok(r.quyetDinh === 'KHONG_QUYET_DINH' && r.lyDoMa === 'NHIEU_UNG_VIEN', 'R6: nhiều ứng viên ngang điểm');

// R10: xe DS da gan voi phieu khac co khung khac
r = M.decide({ id: 'n', bienSo: '92K5-8979', chuXe: 'Trương Hạo', cccd: '49052007517', soKhung: 'RLHJC5206NY222222' }, idx,
  { taken: { r1: { ticketId: 'other', soKhung: 'RLHJC5206NY111111' } } });
ok(r.quyetDinh === 'KHONG_QUYET_DINH' && r.lyDoMa === 'XUNG_DOT', 'R10: không gán thêm vào xe đã gắn phiếu khác (khung khác)');
r = M.decide({ id: 'n2', bienSo: '92K5-8979', chuXe: 'Trương Hạo', cccd: '49052007517' }, idx, { siblingTaken: new Set(['r1']) });
ok(r.lyDoMa === 'XUNG_DOT', 'R10: 2 xe cùng phiếu không gán vào 1 xe DS');

// R9: trung phieu la
r = M.decide({ id: 'p1', bienSo: '51H-123.45', chuXe: 'Ai Đó' }, M.buildIndex([]), { strangers: [{ id: 'p2', bienSo: '51H12345' }] });
ok(r.quyetDinh === 'TRUNG_PHIEU' && r.trungVoi[0] === 'p2', 'R9: trùng biển với phiếu lạ khác → TRUNG_PHIEU');

// combineAi
const base = M.decide({ id: 't1', bienSo: '92K5-8979', chuXe: 'Trương Hạo', cccd: '49052007517' }, idx);
ok(M.combineAi(base, { quyet_dinh: 'GAN_XE_CO', id_xe: 'r1', do_tin_cay: 99 }).diem === base.diem, 'AI không nâng điểm vượt trần luật');
ok(M.combineAi(base, { quyet_dinh: 'XE_MOI', do_tin_cay: 90 }).lyDoMa === 'BAT_DONG', 'AI và luật bất đồng → BAT_DONG');
ok(M.combineAi(base, null).nhan.includes('AI_CHUA_XU_LY') && M.combineAi(base, null).quyetDinh === 'GAN_XE_CO', 'AI chưa xử lý: giữ kết luận của luật');
const und = M.decide({ bienSo: '92K5-8979', chuXe: 'Trương Hạo', cccd: '49052007517' }, M.buildIndex(DS6));
const cu = M.combineAi(und, { quyet_dinh: 'GAN_XE_CO', id_xe: 'a', do_tin_cay: 99 });
ok(cu.quyetDinh === 'GAN_XE_CO' && cu.mucTin === 'can_xem', 'AI chọn trong ứng viên: tối đa mức cần xem');

// Hieu nang: 3000 xe, 150 phieu
const big = []; for (let i = 0; i < 3000; i++) big.push({ id: 'b' + i, bienSo: '92K' + (i % 9 + 1) + '-' + String(1000 + i).slice(-4), chuXe: 'Chủ ' + String.fromCharCode(65 + i % 26) + ' Số ' + i, soKhung: 'RLHJC5206NY' + String(100000 + i), cccd: '0490' + String(10000000 + i) });
const t0 = Date.now(); const bi = M.buildIndex(big);
for (let i = 0; i < 150; i++) M.decide({ id: 'q' + i, bienSo: '92K1-' + String(1000 + i * 7).slice(-4), chuXe: 'Người ' + i }, bi);
ok(Date.now() - t0 < 4000, 'hiệu năng: chỉ mục 3000 xe + 150 phiếu < 4s (' + (Date.now() - t0) + 'ms)');

console.log(fail ? 'FAIL' : 'PASS'); process.exit(fail ? 1 : 0);
