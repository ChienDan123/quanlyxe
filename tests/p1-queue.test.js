/*AI2:P1-T*/ // Kiểm tra P1 (xoá/ưu tiên file hàng đợi quét). Chạy: node tests/p1-queue.test.js
const fs = require('fs'), path = require('path'), vm = require('vm');
const cands = [process.env.SCAN_JS, path.join(__dirname, '..', 'scan.js'), path.join(__dirname, '..', 'js', 'scan.js')].filter(Boolean);
const file = cands.find(f => fs.existsSync(f));
if (!file) { console.log('FAIL: không thấy scan.js'); process.exit(1); }
const src = fs.readFileSync(file, 'utf8');
let fails = 0;
const ok = (c, m) => { if (!c) { fails++; console.log('  ✘ ' + m); } else console.log('  ✔ ' + m); };

// 1) Đủ mã AI2:P1-1 … P1-14
for (let i = 1; i <= 14; i++) ok(src.includes('AI2:P1-' + i + '*/'), 'có dấu AI2:P1-' + i);

// 2) Có nút/nhãn bắt buộc + hàm xoá/ưu tiên
['🗑 Xoá file này', '⬆ Ưu tiên chạy trước', '⬇ Hạ ưu tiên'].forEach(t => ok(src.includes(t), 'có nhãn «' + t + '»'));
['removeEntries', 'setPriority', 'entryScanIds', 'askRemoveMode', 'bindQueueManage', 'reorderQueueRows'].forEach(f => ok(new RegExp('function ' + f + '\\b').test(src), 'có hàm ' + f));

// 3) Lưu bền ưu tiên + xoá đủ bản ghi
ok(/priority: Number\(e\.priority\) \|\| 0 \/\*AI2:P1-1\*\//.test(src), 'saveEntryMeta ghi priority');
ok(/priority: Number\(m\.priority\) \|\| 0 \/\*AI2:P1-2\*\//.test(src), 'restoreQueue đọc priority (mục cũ thiếu trường → 0)');
ok(/await deleteEntryRecords\(e\); e\.dbId = null;/.test(src), 'xoá file gốc + meta trong IndexedDB');
ok(/mode === 'scans'/.test(src) && /removeScan/.test(src) && /purgeScanLocal/.test(src), 'lựa chọn (b) dùng removeScan/purgeScanLocal');
ok(/r\.source === 'batch' && r\.fileName === e\.name/.test(src), 'chỉ xoá phiếu do chính file này quét');
ok(/j\._ctrl\.abort\('user'\)/.test(src) && /job\.entry && job\.entry\.removed/.test(src), 'huỷ an toàn tờ đang chạy, không tạm dừng hàng đợi');
ok(!/ST_ITEMS|saveRow|updateSingleRowFields/.test(src.slice(src.indexOf('async function removeEntries'), src.indexOf('async function setPriority'))), 'xoá file không đụng dữ liệu xe/Sheet');

// 4) HÀNH VI chọn file theo ưu tiên (chạy thật khối AI2:P1-6)
const a = src.indexOf('/*AI2:P1-6*/'), b = src.indexOf('async function runQueueInner');
ok(a > 0 && b > a, 'tìm được khối ưu tiên');
if (!(a > 0 && b > a)) { console.log('FAIL (' + fails + ' lỗi)'); process.exit(1); }
const Q = { entries: [], finished: new Set() };
const ctx = vm.createContext({ Q });
vm.runInContext(src.slice(a, b) + '\nthis.api={entryPrio,entryRunnable,pickNextEntry,higherPriorityWaiting};', ctx);
const A = ctx.api, mk = (n, p, st, extra) => Object.assign({ name: n, priority: p, status: st || 'wait', jobs: null }, extra);
const e1 = mk('a', 0), e2 = mk('b', 0), e3 = mk('c', 0);
Q.entries = [e1, e2, e3];
ok(A.pickNextEntry() === e1, 'cùng ưu tiên → theo thứ tự thêm');
e3.priority = 1; ok(A.pickNextEntry() === e3, 'ưu tiên cao chạy trước');
e1.priority = -1; Q.finished.add(e3); ok(A.pickNextEntry() === e2, 'file hạ ưu tiên xuống cuối');
Q.finished.add(e2); ok(A.pickNextEntry() === e1, 'còn lại file hạ ưu tiên');
Q.finished.clear(); e1.priority = 0; e3.priority = 0;
ok(A.higherPriorityWaiting(e1) === false, 'không ai cao hơn → không nhường');
e2.priority = 5; ok(A.higherPriorityWaiting(e1) === true, 'có file cao hơn → worker ngừng lấy tờ mới');
e2.removed = true; ok(A.higherPriorityWaiting(e1) === false, 'file đã xoá không còn chen ngang');
e2.removed = false; e2.status = 'done'; ok(A.pickNextEntry() !== e2, 'entry done bị bỏ qua');
const e4 = mk('d', 9, 'partial', { jobs: null }); Q.entries.push(e4); ok(A.pickNextEntry() !== e4, 'partial chưa mở (chỉ còn tờ lỗi) bị bỏ qua');
const e5 = mk('e', 0, 'error'); Q.entries.push(e5); ok(A.pickNextEntry() !== e5, 'entry lỗi bị bỏ qua (không lặp vô hạn)');
ok(A.entryPrio({}) === 0 && A.entryPrio({ priority: 'x' }) === 0, 'hàng đợi cũ không có priority → 0');

// 5) Vòng chạy không còn duyệt cố định theo thứ tự thêm
ok(!/for \(const entry of Q\.entries\)/.test(src.slice(b, b + 6000)), 'runQueueInner không còn for-of cố định');

console.log(fails ? 'FAIL (' + fails + ' lỗi)' : 'PASS');
process.exit(fails ? 1 : 0);
