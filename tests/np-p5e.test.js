/*NP:P5-T5*/ // Kiểm tra groupStatus (hành vi thật), đếm theo nhóm, thứ tự vai trò → hoàn tác trong aiApplyCertain. Chạy: node tests/np-p5e.test.js
const fs = require('fs'), path = require('path');
const root = path.join(__dirname, '..');
const rv = fs.readFileSync(path.join(root, 'scan-review.js'), 'utf8');
const rc = fs.readFileSync(path.join(root, 'scan-recheck.js'), 'utf8');
let fail = 0; const ok = (c, m) => { if (c) console.log('  PASS ' + m); else { fail++; console.log('  FAIL ' + m); } };

// 1) groupStatus: một định nghĩa duy nhất + hành vi thật
ok(rv.split('function groupStatus').length === 2, 'groupStatus chỉ định nghĩa 1 lần');
const a = rv.indexOf('function groupStatus'), b = rv.indexOf('\n    }\n', a);
ok(a > 0 && b > a, 'tìm thấy thân groupStatus');
const src = rv.slice(a, b + 7);
const gs = new Function('aiClass', 'isPendingItem', src + '\nreturn groupStatus;')((it) => it.cls, (it) => !!it.pending);
const g = (...its) => ({ views: its.map((it) => ({ it })) });
ok(gs(g({ cls: 'dung' }, { cls: 'nghi_van' })) === 'doubt', 'có 1 phiếu nghi vấn → nhóm = doubt');
ok(gs(g({ cls: 'dung', pending: true }, { cls: 'dung' })) === 'pending', 'có phiếu chờ áp dụng → pending');
ok(gs(g({ cls: 'dung' }, { cls: 'da_ghi' })) === 'applied', 'tất cả xong → applied');
ok(gs(g({ cls: 'nghi_van', pending: true }, { cls: 'dung', pending: true })) === 'doubt', 'nghi vấn ưu tiên hơn chờ áp dụng');

// 2) đếm theo nhóm, không theo phiếu
ok(/new Set\(todo\.map\(v => groupKeyOf\(v\.it\)\)\)\.size/.test(rv), 'renderFooter đếm «Chờ áp dụng» theo groupKeyOf');
ok(/gs\.forEach\(g => \{ st\[groupStatus\(g\)\]\+\+; \}\)/.test(rv), 'renderStats dùng groupStatus để đếm');

// 3) aiApplyCertain: vai trò chạy TRƯỚC hoàn tác gần đúng, cả hai TRƯỚC khi chụp before
const ia = rc.indexOf('async function aiApplyCertain');
const sub = ia >= 0 ? rc.slice(ia) : '';
const i1 = sub.indexOf('aiRolePassOne(it, lan)'), i2 = sub.indexOf('aiRevertPass(it, cmp, lan)'), i3 = sub.indexOf('const before = clone(it)');
ok(i1 > 0 && i2 > i1, 'aiRolePassOne chạy trước aiRevertPass');
ok(i3 > i2, 'before = clone(it) lấy sau hai bước hoàn tác (hai bước tự record phần của mình)');

// 4) aiApplyRevert tự record khi không có collect
const ir = rc.indexOf('async function aiApplyRevert');
const body = ir >= 0 ? rc.slice(ir, ir + 4000) : '';
ok(/if \(collect\) collect\.push\(chg\); else \{ try \{ if \(typeof record === 'function'\) record\(/.test(body), 'aiApplyRevert: có collect thì gom, không thì tự record');
ok(/\.filter\(p => p\.action === 'revert'\)/.test(body), 'aiApplyRevert chỉ xử lý plan action=revert');

console.log(fail ? 'FAIL' : 'PASS'); process.exit(fail ? 1 : 0);
