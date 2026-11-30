/*NP:P1-T*/ // Kiểm tra P1 (xem nhiều mặt). Chạy: node tests/np-p1.test.js
const fs = require('fs'), path = require('path');
const root = path.join(__dirname, '..');
const rv = fs.readFileSync(path.join(root, 'scan-review.js'), 'utf8');
const ix = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
let fail = 0; const ok = (c, m) => { if (c) console.log('  PASS ' + m); else { fail++; console.log('  FAIL ' + m); } };
for (let i = 1; i <= 8; i++) ok(new RegExp('NP:P1-' + i + '(?![0-9])').test(rv + ix), 'có dấu NP:P1-' + i);
['pageCountOf', 'pageOfItem', 'updatePageNav', 'goPage', 'bindPageNav', 'viewerPageNav', 'markNavCur'].forEach(f => ok(new RegExp('function ' + f + '\\b').test(rv), 'có hàm ' + f));
ok(/id="rvPageNav"/.test(ix), 'index.html có #rvPageNav');
ok(/data-pane="side1"/.test(ix) && /data-pane="both"/.test(ix), 'giữ nguyên các nút data-pane cũ (phiếu 1–2 mặt)');
ok(/p\.navN = pageCountOf\(rec\); updatePageNav\(it\);/.test(rv), 'renderPane dựng thanh sau khi nạp ảnh');
ok(/markBoxes\(\); updatePageNav\(it\);/.test(rv), 'đổi xe cùng tờ vẫn cập nhật mặt có xe');
ok(/viewerPageNav\(rec, items\);/.test(rv), 'showViewerIdx gọi viewerPageNav');
ok(/n <= 2\) \{ nav\.style\.display = 'none'/.test(rv) && /!multi \|\| !it\) \{ nav\.style\.display = 'none'/.test(rv), 'phiếu ≤ 2 mặt: ẩn thanh mới');
// HÀNH VI pageCountOf (chạy thật)
const a = rv.indexOf('function pageCountOf'), b = rv.indexOf('function pageOfItem');
ok(a > 0 && b > a, 'tìm thấy pageCountOf');
const pc = new Function(rv.slice(a, b) + '\nreturn pageCountOf;')();
ok(pc({ pageCount: 9 }) === 9, 'pageCount 9 → 9 mặt');
ok(pc({ backBlob: {}, extraBlobs: [{}, {}, {}, {}] }) === 6, 'chưa có pageCount, 4 extraBlobs → 6 mặt');
ok(pc({ backBlob: {} }) === 2 && pc({}) === 1 && pc(null) === 0, 'phiếu 2 mặt / 1 mặt / rỗng');
ok(pc({ pageCount: 1, backBlob: {} }) === 2, 'pageCount thấp hơn ảnh thật → lấy số lớn hơn');
console.log(fail ? 'FAIL' : 'PASS'); process.exit(fail ? 1 : 0);
