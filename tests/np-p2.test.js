/*NP:P2-T*/ // Kiểm tra P2 (gom nhóm theo biển số). Chạy: node tests/np-p2.test.js
const fs = require('fs'), path = require('path');
const rv = fs.readFileSync(path.join(__dirname, '..', 'scan-review.js'), 'utf8');
let fail = 0; const ok = (c, m) => { if (c) console.log('  PASS ' + m); else { fail++; console.log('  FAIL ' + m); } };
for (let i = 1; i <= 7; i++) ok(new RegExp('NP:P2-' + i + '(?![0-9])').test(rv), 'có dấu NP:P2-' + i);
ok(rv.includes('NP:P2-1-END'), 'có dấu NP:P2-1-END');
// nối dây (mã nguồn)
ok(/function passesFilter\(v, only\)/.test(rv) && /only === 'ai'\) return true/.test(rv) && /only !== 'main' && avMode/.test(rv), 'passesFilter có chế độ ai/main, vẫn một định nghĩa');
ok((rv.match(/function passesFilter/g) || []).length === 1, 'chỉ 1 định nghĩa passesFilter');
ok((rv.match(/function groupStatus/g) || []).length === 1 && (rv.match(/function groupPasses/g) || []).length === 1, 'chỉ 1 hàm groupStatus và 1 hàm groupPasses');
ok(/groups\.filter\(g => groupPasses\(g\)/.test(rv), 'renderReview lọc theo nhóm');
ok(/groupBarHtml\(it\)\}<div class="rv-quick">/.test(rv), 'cardHtml chèn biểu ngữ nhóm');
ok(/act === 'grp-pick'/.test(rv) && /data-act="grp-pick"/.test(rv), 'có nút grp-pick và xử lý click');
ok(/gs\.length\}<\/b> xe trên phiếu/.test(rv) && /cnt\.img\}\/\$\{gs\.length\}/.test(rv), 'thống kê đếm theo nhóm');
ok(/renderAvFilterOptions\(gs\.map/.test(rv), 'số đếm ô lọc AI theo nhóm');
ok(/R\.groupSel\.set\(gk, id\)/.test(rv), 'goToItem chọn đúng phiếu trong nhóm');
// HÀNH VI: chạy thật khối helper
const a = rv.indexOf('/*NP:P2-1*/'), b = rv.indexOf('/*NP:P2-1-END*/');
ok(a > 0 && b > a, 'tìm thấy khối helper');
const R = { items: [], groupSel: new Map(), filter: 'all' }, win = {};
let only = null;
const passesFilter = (v, o) => { only = o; return !v.it.hide; };
const aiClass = (it) => it.ai || 'chua_kiem_lai';
const escapeHtml = (s) => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
new Function('R', 'window', 'aiClass', 'passesFilter', 'escapeHtml', rv.slice(a, b))(R, win, aiClass, passesFilter, escapeHtml);
const G = win.ScanGroup; ok(!!G, 'xuất window.ScanGroup');
const mk = (id, plate, scan, t, extra) => Object.assign({ id, bienSo: plate, scanId: scan, createdAt: t, scanData: { tinhTrangGoc: 'Đã bán chưa sang tên' }, sheetLabel: 'file-' + scan + '.pdf' }, extra || {});
const A = mk('s1|92K38532', '92K38532', 's1', 100), B = mk('s2|92K38532', '92K38532', 's2', 200, { scanData: { tinhTrangGoc: 'Đang hoạt động' } });
const C = mk('s1|92A00001', '92A00001', 's1', 100), D = mk('s1|92K38532~stt3', '92K38532', 's1', 150, { dupOf: 1 }), E = mk('s3|#stt-4', '', 's3', 300);
R.items = [A, B, C, D, E];
const V = (it) => ({ it });
let gs = G.buildGroups(R.items.map(V));
ok(gs.length === 4, '5 mục → 4 nhóm (A+B gộp; dupOf và mục không biển giữ riêng): ' + gs.length);
const g = gs.find(x => x.key === '92K38532');
ok(g && g.views.length === 2 && g.views[0].it.id === A.id && g.views[1].it.id === B.id, 'nhóm biển X có 2 phiếu theo thứ tự quét');
ok(g.shown.it.id === A.id, 'mặc định hiển thị phiếu cần xử lý đầu tiên');
R.groupSel.set('92K38532', B.id); gs = G.buildGroups(R.items.map(V));
ok(gs.find(x => x.key === '92K38532').shown.it.id === B.id, 'chọn phiếu 2 → thẻ hiển thị phiếu 2');
ok(G.groupKeyOf(D) === D.id && G.groupKeyOf(E) === E.id && G.groupKeyOf(A) === '92K38532', 'groupKeyOf');
// trạng thái nhóm
A.done = true; B.done = true; ok(G.groupStatus(g) === 'applied', 'cả 2 phiếu đã áp dụng → applied');
B.done = false; ok(G.groupStatus(g) === 'pending', '1 phiếu chờ → pending');
B.ai = 'nghi_van'; ok(G.groupStatus(g) === 'doubt', '1 phiếu nghi vấn → doubt');
gs = G.buildGroups(R.items.map(V)); ok(gs.find(x => x.key === '92K38532').leadAi.it.id === B.id, 'leadAi = phiếu nghi vấn (khẩn nhất)');
// bộ lọc theo nhóm
B.hide = false; A.hide = true; R.filter = 'pending';
gs = G.buildGroups(R.items.map(V)); ok(G.groupPasses(gs.find(x => x.key === '92K38532')) === true, 'bộ lọc thường: 1 phiếu qua là nhóm qua');
R.filter = 'applied'; ok(G.groupPasses(gs.find(x => x.key === '92K38532')) === false, 'bộ lọc «đã áp dụng»: đòi mọi phiếu thoả');
// biểu ngữ
const html = G.groupBarHtml(A);
ok(/Xe có 2 phiếu thu thập khác nhau/.test(html) && (html.match(/data-act="grp-pick"/g) || []).length === 2, 'biểu ngữ + 2 nút phiếu');
ok(/data-pick="s2\|92K38532"/.test(html) && /file-s2\.pdf/.test(html), 'nút ghi tên file và trỏ đúng mục phiếu 2');
ok(G.groupBarHtml(C) === '' && G.groupBarHtml(D) === '', 'xe 1 phiếu / mục dupOf: không hiện biểu ngữ (như trước)');
console.log(fail ? 'FAIL' : 'PASS'); process.exit(fail ? 1 : 0);
