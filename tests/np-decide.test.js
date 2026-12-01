// node tests/np-decide.test.js  → in PASS hoac FAIL
const path = require('path'); const M = require(path.join(__dirname, '..', 'scan-match.js')); const D = require(path.join(__dirname, '..', 'scan-decide.js'));
let fails = 0; const ok = (c, m) => { if (!c) { fails++; console.log('  ✗ ' + m); } else console.log('  ✓ ' + m); };
const rows = [
  { id: 'r1', bienSo: '92K5-8879', chuXe: 'TRƯƠNG HẠO', soKhung: 'RLHPC1234ABC11111', soMay: 'PC12E1234567', cccd: '049052007517' },
  { id: 'r2', bienSo: '92K3-2979', chuXe: 'NGUYỄN TUẤN VŨ' }, { id: 'r3', bienSo: '92K5-6179', chuXe: 'CAO LƯỢNG' }, { id: 'r4', bienSo: '92K5-0978', chuXe: 'NGUYỄN NGỌC DŨNG' },
  { id: 'r5', bienSo: '92L1-225.72', chuXe: 'AN BÌNH' }, { id: 'r6', bienSo: '92L1-226.89', chuXe: 'CÚC DUNG' }, { id: 'r7', bienSo: '92L1-247.79', chuXe: 'EM GIA' },
  { id: 'r8', bienSo: '92B1-12345', chuXe: 'LÊ VĂN TÁM', soKhung: 'RLHJC9876XYZ55555', soMay: 'JC52E7654321' }];
const idx = M.buildIndex(rows);
console.log('1) chuẩn hoá biển số');
['92K5-8879', '92K58879', '92K5-887.9', ' 92k5 8879 '].forEach((s) => ok(M.parsePlate(s).norm === '92K58879' && M.parsePlate(s).province === '92' && M.parsePlate(s).series === 'K5' && M.parsePlate(s).num === '8879', 'dạng «' + s + '»'));
ok(M.parsePlate('92L1-224.79').norm === M.parsePlate('92L1-22479').norm && M.parsePlate('92L1-22479').num === '22479', '92L1-224.79 = 92L1-22479, dãy 5 số');
console.log('2) khoảng cách có trọng số');
ok(M.plateCost('92K58979', '92K58879') < M.plateCost('92K58979', '92K58179'), '8↔9 rẻ hơn thay ký tự lạ');
ok(M.plateCost('92K5-88.79', '92K58879') === 0, 'dấu chấm/gạch không bị phạt');
const dd = M.plateDiffs('92K58979', '92K58879'); ok(dd.length === 1 && dd[0].pos === 5 && dd[0].nham, 'chi tiết lệch: vị trí + thuộc cặp nhầm');
console.log('3) ca A–D');
const A = M.decide({ id: 't1', bienSo: '92K5-8979', chuXe: 'Trương Hạo' }, idx);
ok(A.quyetDinh === 'GAN_XE_CO' && A.idXe === 'r1' && A.diem >= 90, 'A: gán 92K5-8879, tin cậy ' + A.diem);
ok(A.lyDo.indexOf('Biển lệch 1 ký tự (8↔9)') >= 0 && A.lyDo.indexOf('Trùng tên chủ') >= 0, 'A: lý do hiện đúng nhãn');
ok(D.levelOf(A) === 'chac', 'A: mức Chắc chắn');
const B = M.decide({ id: 't2', bienSo: '', soKhung: 'RLHPC1234ABC11111', soMay: 'PC12E1234567' }, idx); ok(B.quyetDinh === 'GAN_XE_CO' && B.idXe === 'r1', 'B: phiếu không ghi biển → gán theo khung/máy');
const C = M.decide({ id: 't3', bienSo: '', chuXe: 'Huỳnh Quốc Việt', soKhung: 'RLHXX9999ZZZ00001', soMay: 'KK52E7654399' }, idx);
ok(C.quyetDinh === 'XE_MOI' && C.nhan.indexOf('KHONG_GHI_BIEN') >= 0, 'C: ghi phiếu lạ mới, đánh dấu không ghi biển'); ok(!C.ungVien.some((u) => /92L1-22[56]/.test(u.bienSo)), 'C: không đề xuất biển điểm thấp'); ok(C.diem <= 78 && D.levelOf(C) !== 'chac', 'C: không bao giờ Chắc chắn khi thiếu biển');
const Dd = M.decide({ id: 't4', bienSo: '92K5-8879', chuXe: 'Trương Hạo', soKhung: 'RLHZZ9999ZZZ99999' }, idx); ok(Dd.quyetDinh === 'KHONG_QUYET_DINH' && Dd.nhan.indexOf('XUNG_DOT') >= 0, 'D: cùng biển khác số khung → xung đột');
const X = M.decide({ id: 't5', bienSo: '92K5-8879', chuXe: 'Trương Hạo', soKhung: 'RLHJC9876XYZ55555' }, idx); ok(X.quyetDinh === 'KHONG_QUYET_DINH' && X.nhan.indexOf('XUNG_DOT') >= 0, 'khung khớp xe này, biển khớp xe khác → xung đột');
console.log('4) quy tắc chặn / khớp đuôi');
const idx2 = M.buildIndex([{ id: 'a', bienSo: '92K5-1111', chuXe: 'AAA BBB' }, { id: 'b', bienSo: '92K5-1114', chuXe: 'AAA BBB' }]);
ok(M.decide({ id: 'x', bienSo: '92K5-1113', chuXe: 'AAA BBB' }, idx2).quyetDinh === 'KHONG_QUYET_DINH', 'ứng viên sát nhau → không quyết định');
const T = M.decide({ id: 'x', bienSo: '', soKhung: '????????ABC11111' }, idx); ok(T.quyetDinh !== 'XE_MOI' || T.diem < 90, 'khung bị che không thành «Chắc chắn» xe mới');
ok(M.compareId('RLHPC1234ABC11111', '??HPC1234ABC11111') === 'MATCH', 'so khung có ký tự ? không tính là sai');
console.log('5) xếp hạng ứng viên + lọc điểm thấp');
ok(D.topCandidates(A).every((u, i, a) => !i || a[i - 1].diem >= u.diem) && D.topCandidates(A).length <= 5, 'ứng viên giảm dần, ≤5');
ok(D.topCandidates({ ungVien: [{ id: 'z', bienSo: 'X', diem: 10 }, { id: 'y', bienSo: 'Y', diem: 60 }] }).length === 1, 'ẩn ứng viên điểm thấp');
console.log('6) giao diện: 1 khối + tô đúng ký tự lệch');
ok(D.diffHtml('92K5-8979', '92K5-8879', 'phieu') === '92K5-8<mark class="rv-diff">9</mark>79', 'tô ký tự thứ tư của dãy số'); ok(D.diffHtml('92K5-8979', '92K5-8879', 'sheet') === '92K5-8<mark class="rv-diff">8</mark>79', 'phía Sheet tô đúng ký tự');
const html = D.decisionHtml({ id: 'i1', bienSoRaw: '92K5-8979', scanData: {} }, A); ok((html.match(/class="rv-decision/g) || []).length === 1 && /Chắc chắn/.test(html) && /dec-accept/.test(html) && /dec-refit/.test(html) && !/Biển gần giống/.test(html), 'đúng 1 khối quyết định, có nút chấp nhận / sửa rồi khớp lại');
ok(D.plateReadStatus({ bienSoRaw: '', bienSo: '' }) === 'khong_ghi' && D.plateReadStatus({ bienSoRaw: '92L1-224.79', scanData: { conf: 0.3 } }) === 'doc_khong_chac' && D.plateReadStatus({ bienSoRaw: '92K5-8879', scanData: {} }) === 'doc_duoc', '3 trạng thái đọc biển');
ok(D.ticketFromItem({ scanData: { soKhung: 'ABC', soMay: 'M1' }, datasetFill: { soKhung: true } }).soKhung === '' && D.ticketFromItem({ scanData: { soKhung: 'ABC' } }).soKhung === 'ABC', 'không dùng số khung điền từ Sheet làm khoá tìm');
console.log('7) bộ nhớ nhầm lẫn');
const mem = D.newMemory(); const recs = D.recordsFromEdit('bienSo', '92K5-8979', '92K5-8879'); ok(recs.length === 1 && recs[0].from === '9' && recs[0].to === '8', 'ghi nhận 9→8');
const before = M.plateCost('92K5-8970', '92K5-8870'); recs.forEach((r) => D.learn(mem, r)); recs.forEach((r) => D.learn(mem, r));
M.setCostHook(D.hookFor(mem)); const after = M.plateCost('92K5-8970', '92K5-8870'); M.setCostHook(null); ok(after < before && after >= D.CFG.LEARN_MIN_COST, 'cặp đã học giảm chi phí (có sàn): ' + before + ' → ' + after);
ok(D.recordsFromEdit('bienSo', '92K58897', '92K58879')[0].kind === 'swap' && D.recordsFromEdit('soKhung', 'ABCD', 'ABD')[0].kind === 'ins', 'tổng quát: đổi chỗ, thiếu/dư ký tự');
ok(D.importMemory(D.exportMemory(mem)).n['bienSo|sub|8>9'] === 2 && Object.keys(D.clearMemory().n).length === 0, 'xuất/xoá bộ nhớ');
console.log('8) áp dụng cho phiếu tương tự');
const pend = [{ id: 'p1', ticket: {}, dec: A }, { id: 'p2', ticket: {}, dec: Dd }]; const sim = D.similarTickets(pend, { kind: 'sub', from: '9', to: '8', idXe: 'r1' }, 'self'); ok(sim.length === 1 && sim[0].id === 'p1' && sim[0].checked, 'gợi ý đúng phiếu, bỏ phiếu xung đột, chưa tự áp dụng');
const b = D.makeBatch('lô', [{ id: 'p1', before: { a: 1 }, after: { a: 2 } }]); ok(D.undoBatch(b)[0].restore.a === 1, 'hoàn tác cả lô');
console.log('9) lọc / đếm / sắp xếp');
const list = [{ id: 'a', dec: A, ticket: { bienSo: 'x', soKhung: 'k' } }, { id: 'b', dec: Dd, ticket: {} }, { id: 'c', dec: C, ticket: { chuXe: 'v' } }];
ok(D.filterEntries(list, { minDiem: 90 }).length === 1 && D.filterEntries(list, { muc: 'thu_cong' }).length === 1 && D.filterEntries(list, { ly: 'xung_dot' }).length === 1 && D.filterEntries(list, { coBien: false }).length === 2 && D.filterEntries(list, { coKhungMay: true }).length === 1, 'lọc theo độ tin cậy, mức, lý do, có biển, có khung/máy');
ok(D.sortByConf(list)[0].id === 'b', 'sắp tăng dần theo độ tin cậy'); ok(D.countOptions(list, 'muc', ['chac', 'thu_cong'], {}).thu_cong === 1, 'đếm cạnh mỗi lựa chọn'); ok(D.stepIndex(list, 'a', 1) === 1 && D.stepIndex(list, 'a', -1) === 2, 'phím tắt qua lại vòng');
const store = {}; D.saveFilter({ setItem: (k, v) => { store[k] = v; } }, { muc: 'xem' }); ok(D.loadFilter({ getItem: (k) => store[k] }).muc === 'xem', 'nhớ lựa chọn lọc');
console.log('10) độ chính xác thực tế');
const recsAcc = []; for (let i = 0; i < 40; i++) recsAcc.push({ diem: 95, dung: i < 30 }); for (let i = 0; i < 5; i++) recsAcc.push({ diem: 75, dung: true });
const acc = D.accuracyBands(recsAcc); ok(acc.rows[0].du_mau && acc.rows[1].ty_le === null && D.accuracyText(acc.rows[1]).indexOf('chưa đủ mẫu') === 0 && /nâng ngưỡng/.test(acc.goiY), 'đủ mẫu mới tính, dưới 30 ghi «chưa đủ mẫu», gợi ý nâng ngưỡng');
console.log('11) rà nền + hàng đợi AI + an toàn');
(async () => {
  const st = D.newScan(Array.from({ length: 100 }, (_, i) => ({ id: 'e' + i }))); let prog = 0; const calls = { n: 0 };
  await D.runScan(st, () => { calls.n++; return A; }, { BATCH_SIZE: 30 }, { wait: () => Promise.resolve(), onProgress: () => prog++, cache: { m: new Map(), get(e) { return this.m.get(e.id); }, set(e, d) { this.m.set(e.id, d); } } });
  ok(st.done && st.sum.chac + st.sum.rat_chac === 100 && prog === 4, 'chạy theo lô, có tiến độ, tóm tắt cuối');
  let n = 0; const q = D.newAiQueue(async () => { if (++n < 3) throw new Error('quota'); return { ok: 1 }; }, { AI_BASE_MS: 1 }, () => Promise.resolve()); ok((await q.run('t', {})).ok === 1 && q.status.t.state === 'xong', 'AI quá tải: thử lại lùi dần rồi thành công');
  const q2 = D.newAiQueue(async () => { throw new Error('x'); }, { AI_BASE_MS: 1 }, () => Promise.resolve()); ok((await q2.run('t', {})) === null && q2.status.t.state === 'ai_chua_kiem', 'AI hỏng hẳn → «AI chưa kiểm», quy tắc vẫn chạy');
  ok(M.combineAi(A, null).quyetDinh === 'GAN_XE_CO' && M.combineAi(A, null).nhan.indexOf('AI_CHUA_XU_LY') >= 0, 'quy tắc vẫn quyết định khi không có AI');
  ok(!D.mayAutoApply(A, { quickApply: false }) && !D.mayAutoApply(A, { quickApply: true }) && D.mayAutoApply(A, { quickApply: true, autoApplyOn: true, autoApplyMin: 90 }) && !D.mayAutoApply(A, { quickApply: true, autoApplyOn: true, autoApplyMin: 95 }) && !D.mayAutoApply(Dd, { quickApply: true }), 'không tự ghi khi chưa bật; chỉ mức Chắc chắn');
  console.log(fails ? 'FAIL' : 'PASS'); process.exit(fails ? 1 : 0);
})();
