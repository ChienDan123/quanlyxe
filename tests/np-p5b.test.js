/*NP:P5-T2*/ // Kiểm tra HÀNH VI tự động (thay các bước làm tay): mặt có xe, thanh chọn mặt, gom nhóm + đếm, mục cũ, ảnh dọn khỏi IndexedDB. Chạy: node tests/np-p5b.test.js
const fs = require('fs'), path = require('path');
const root = path.join(__dirname, '..');
const rv = fs.readFileSync(path.join(root, 'scan-review.js'), 'utf8');
const rcP = path.join(root, 'scan-recheck.js'), rc = fs.existsSync(rcP) ? fs.readFileSync(rcP, 'utf8') : '';
let fail = 0; const ok = (c, m) => { if (c) console.log('  PASS ' + m); else { fail++; console.log('  FAIL ' + m); } };
const slice = (from, to) => { const a = rv.indexOf(from), b = rv.indexOf(to, a + 1); return (a >= 0 && b > a) ? rv.slice(a, b) : ''; };

// (a) Phiếu 9 trang: xe ở mặt 7 → mặt có xe = 7; thanh có đủ 9 nút + «Mặt 1 (chủ xe)»; phiếu ≤ 2 mặt giữ giao diện cũ
{
  const s1 = slice('function pageCountOf', 'function updatePageNav'), s2 = slice('function updatePageNav', '/*NP:P1-3*/');
  ok(s1.includes('function pageOfItem') && s2.length > 0, 'tìm thấy pageCountOf / pageOfItem / updatePageNav');
  const mk = () => {
    const nav = { style: {}, innerHTML: '' }, side = [{ style: {} }, { style: {} }], both = { textContent: 'Cả hai' };
    const doc = { getElementById: (id) => (id === 'rvPageNav' ? nav : null), querySelectorAll: () => side, querySelector: () => both };
    const R = { pane: { navN: 0, curPage: 1, pageOv: new Map(), regions: new Map() } };
    const API = new Function('R', 'document', 'bindPageNav', s1 + '\n' + s2 + '\nreturn { pageCountOf, pageOfItem, updatePageNav };')(R, doc, () => {});
    return { nav, side, both, R, API };
  };
  let x = mk(); x.R.pane.navN = 9;
  ok(x.API.pageOfItem({ id: 'a', pageNo: 7 }, 9) === 7, 'it.pageNo = 7 → mặt có xe là 7');
  ok(x.API.pageOfItem({ id: 'a', pageNo: 15 }, 9) === 9 && x.API.pageOfItem({ id: 'a' }, 9) === 1, 'ngoài phạm vi bị kẹp vào 1..n; không biết → mặt 1');
  x.R.pane.regions.set('a', { page: 5 }); ok(x.API.pageOfItem({ id: 'a', pageNo: 7 }, 9) === 5, 'khung đã lưu ưu tiên hơn it.pageNo');
  x.R.pane.pageOv.set('a', 8); ok(x.API.pageOfItem({ id: 'a', pageNo: 7 }, 9) === 8, 'người dùng ghim mặt thì ưu tiên cao nhất');
  x = mk(); x.R.pane.navN = 9; x.API.updatePageNav({ id: 'b', pageNo: 7 });
  ok(x.R.pane.curPage === 7, 'chọn xe ở mặt 7 → khung nhảy tới mặt 7 (curPage = 7)');
  ok((x.nav.innerHTML.match(/data-pnav="\d+"/g) || []).length === 9 && x.nav.style.display === 'flex', 'thanh có đủ 9 nút «Mặt k»');
  ok(/data-pnav="owner"[^>]*>👤 Mặt 1 \(chủ xe\)/.test(x.nav.innerHTML) && /data-pnav="car"[^>]*>🚗 Trang có xe này \(mặt 7\)/.test(x.nav.innerHTML), 'có nút «Mặt 1 (chủ xe)» và «Trang có xe này (mặt 7)»');
  ok(/data-pnav="prev"/.test(x.nav.innerHTML) && /data-pnav="next"/.test(x.nav.innerHTML), 'có nút mặt trước / mặt sau');
  ok(x.side.every((b) => b.style.display === 'none') && x.both.textContent === 'Tất cả', 'nhiều mặt: ẩn «Mặt 1/Mặt 2», nút «Cả hai» đổi thành «Tất cả»');
  x = mk(); x.R.pane.navN = 2; x.API.updatePageNav({ id: 'c' });
  ok(x.nav.style.display === 'none' && x.nav.innerHTML === '' && x.side.every((b) => b.style.display === '') && x.both.textContent === 'Cả hai', 'phiếu 2 mặt: không có thanh mới, giữ nút cũ');
  x = mk(); x.R.pane.navN = 1; x.API.updatePageNav({ id: 'd' }); ok(x.nav.style.display === 'none', 'phiếu 1 mặt: không có thanh mới');
  const P = x.API.pageCountOf;
  ok(P({ pageCount: 9 }) === 9 && P({ backBlob: {}, extraBlobs: [{}, {}, {}, {}] }) === 6 && P({ backBlob: {} }) === 2 && P({}) === 1 && P(null) === 0, 'pageCountOf: pageCount / suy từ extraBlobs / 2 mặt / 1 mặt / rỗng');
}

// (b) Gom nhóm: 1 xe nhiều phiếu = 1 mục; trạng thái nhóm tính 1 lần; tổng 3 trạng thái = số nhóm
{
  const gk = (rv.match(/const groupKeyOf = [^\n]*/) || [''])[0], src = slice('function buildGroups', 'function groupBarHtml');
  ok(gk.length > 0 && src.includes('function groupStatus') && src.includes('function groupPasses'), 'tìm thấy groupKeyOf / buildGroups / groupStatus / groupPasses');
  const R = { groupSel: new Map(), groups: null, filter: 'all' };
  const AI_RANK = ['nghi_van', 'loi', 'chua_kiem_lai', 'da_ghi', 'dung', 'khoa_thu_cong'];
  const G = new Function('R', 'aiClass', 'isPendingItem', '_byCreated', 'AI_RANK', 'passesFilter', 'GROUP_EVERY_FILTERS',
    gk + '\n' + src + '\nreturn { groupKeyOf, buildGroups, groupStatus, groupPasses };')(R, (it) => it.ai || 'chua_kiem_lai', (it) => !it.done || it.dirty, (a, b) => a.createdAt - b.createdAt, AI_RANK, () => true, ['dead']);
  const V = (id, bs, extra) => ({ it: Object.assign({ id, bienSo: bs, createdAt: Number(id.replace(/\D/g, '')) || 0, done: true }, extra || {}) });
  const views = [V('s1', 'X'), V('s2', 'X', { done: false }), V('s3', 'Y', { ai: 'nghi_van' }), V('s4', 'Z'), V('s5', 'X', { dupOf: 's1' })];
  const gs = G.buildGroups(views);
  ok(gs.length === 4, 'phiếu cùng biển gộp 1 nhóm; phiếu trùng (dupOf) giữ riêng: ' + gs.length + ' nhóm / 5 phiếu');
  const gx = gs.find((g) => g.key === 'X');
  ok(gx.views.length === 2 && gx.rep.it.id === 's2' && gx.shown.it.id === 's2', 'nhóm X có 2 phiếu, phiếu cần xử lý (s2) là phiếu đang hiển thị');
  R.groupSel.set('X', 's1'); ok(G.buildGroups(views).find((g) => g.key === 'X').shown.it.id === 's1', 'chọn phiếu 1 của nhóm → thẻ hiển thị đúng phiếu đó');
  const st = { pending: 0, doubt: 0, applied: 0 }; G.buildGroups(views).forEach((g) => { st[G.groupStatus(g)]++; });
  ok(st.doubt === 1 && st.pending === 1 && st.applied === 2 && st.pending + st.doubt + st.applied === gs.length, 'thống kê theo nhóm khớp tổng: ' + JSON.stringify(st));
  ok(G.buildGroups(views).filter((g) => G.groupPasses(g)).length === 4, 'groupPasses dùng được với bộ lọc (không lỗi)');
}

// (c) Mục cũ thiếu trường vẫn mở được (normItem bù mặc định, không đụng dữ liệu người dùng)
{
  const a = rv.indexOf('function normItem'), e = rv.indexOf('return it;', a);
  ok(a >= 0 && e > a, 'tìm thấy normItem');
  const normItem = new Function(rv.slice(a, e) + 'return it;\n}\nreturn normItem;')();
  const old = normItem({ id: 'o', scanId: 's', bienSo: 'X' });
  ok(old.role === '' && old.roleBy === '' && old.roleWhy === '' && old.roleConf === 0 && old.partyMoved === null && old.recheck.uncertain && old.decisions && old.edits, 'mục cũ thiếu role/party/recheck được bù mặc định');
  ok(normItem({ role: 'chu_cu' }).roleBy === 'ai' && normItem({ role: 'chu_cu', roleBy: 'user' }).roleBy === 'user', 'mục có role: roleBy mặc định ai, vai trò người dùng chọn giữ nguyên');
  const e1 = normItem({ edits: { chuXe: 'A' }, fieldChecked: { cccd: true } });
  ok(e1.edits.chuXe === 'A' && e1.fieldChecked.cccd === true, 'không đụng chỉnh sửa tay / tick đã kiểm');
}

// (d) Ảnh đã dọn khỏi IndexedDB: mọi nơi nạp ảnh nhiều mặt đều tải lại đủ mặt 3..N
ok((rv.match(/pageCountOf\(rec\) - 2 > \(rec\.extraBlobs \|\| \[\]\)\.filter/g) || []).length >= 2, 'renderPane và showViewerIdx đều tải lại khi thiếu mặt 3..N');
ok(/NP:P5-3/.test(rc) && /Number\(rec\.pageCount\) \|\| 0\) - 2 >/.test(rc), 'aiCompareItem (scan-recheck.js) tải đủ mặt 3..N trước khi gửi Gemini');
ok(rc.indexOf('ensureBlobs', rc.indexOf('async function aiCompareItem')) > 0, 'aiCompareItem gọi ScanSync.ensureBlobs');

// (e) Chân trang: «(N xe)» đếm theo nhóm, không đếm theo phiếu
ok(!/\(\$\{xeApply\} xe\)/.test(rv) && /NP:P5-4/.test(rv), 'renderFooter: số xe tính theo nhóm biển (NP:P5-4)');
console.log(fail ? 'FAIL' : 'PASS'); process.exit(fail ? 1 : 0);
