/*AI2:P3-T*/ // Kiểm tra P3 (hoàn tác quyết định AI). Chạy: node tests/p3-revert.test.js
const fs = require('fs'), path = require('path');
const src = fs.readFileSync(path.join(__dirname, '..', 'scan-recheck.js'), 'utf8');
let fail = 0; const ok = (c, m) => { if (!c) { fail++; console.log('FAIL: ' + m); } else console.log('ok: ' + m); };
for (const k of ['AI2:P3-2*/', 'AI2:P3-2-END*/']) ok(src.includes(k), 'có dấu ' + k);
const a = src.indexOf('/*AI2:P2-1*/'), b = src.indexOf('/*AI2:P3-2-END*/');
const win = {}; new Function('window', src.slice(a, b) + '\nwindow.__R = AiRevert; window.__C = AiCmp;')(win);
const R = win.__R;
const cur = { chuXe: 'Phạm Văn Nhơn (chết)' };
// 1) ca lỗi thật có nhật ký
let it = { recheck: { changes: [{ field: 'chuXe', from: 'PHAN VĂN NHƠN', to: 'Phạm Văn Nhơn (chết)', n: 1, at: new Date(2026, 10, 27, 12).getTime(), by: 'ai' }], locked: { chuXe: { by: 'ai' } } } };
let p = R.plan(it, (k) => cur[k]);
ok(p.length === 1 && p[0].action === 'revert' && p[0].from === 'PHAN VĂN NHƠN' && p[0].dead === true, 'Phạm→Phan: hoàn tác về Sheet cũ + cờ chết');
// 2) dữ liệu cũ chưa có nhật ký: suy từ ghi chú
it = { result: '📷Phiếu 27/11: Chủ xe | ⏪Trước cập nhật từ phiếu 27/11: Chủ xe=PHAN VĂN NHƠN | AI kiểm lần 1: xác định đúng (27/11/2026)', recheck: { locked: { chuXe: { by: 'ai' } } } };
const lg = R.parseLegacyChanges(it.result);
ok(lg.length === 1 && lg[0].field === 'chuXe' && lg[0].from === 'PHAN VĂN NHƠN' && lg[0].n === 1, 'suy nhật ký từ ghi chú cũ');
p = R.plan(it, (k) => cur[k]);
ok(p.length === 1 && p[0].action === 'revert', 'ghi chú cũ → hoàn tác');
// 3) trường người dùng đã khoá
it.recheck.locked.chuXe = { by: 'user' };
ok(R.plan(it, (k) => cur[k])[0].action === 'skip', 'khoá người dùng → không đụng');
// 4) khác hẳn → nghi vấn
it = { recheck: { changes: [{ field: 'chuXe', from: 'NGUYỄN THỊ LAN', to: 'TRẦN VĂN BÌNH', n: 1, at: 1, by: 'ai' }] } };
ok(R.plan(it, () => 'TRẦN VĂN BÌNH')[0].action === 'doubt', 'khác hẳn → nghi vấn');
// 5) đã bị sửa tay sau lần AI
ok(R.plan(it, () => 'GIÁ TRỊ NGƯỜI DÙNG GÕ')[0].action === 'skip', 'giá trị đã bị sửa sau → không đụng');
// 6) không bao giờ hạ cấp CCCD (12 số → 9 số kém)
it = { recheck: { changes: [{ field: 'cccd', from: '048073001234', to: '123456789', n: 1, at: 1, by: 'ai' }] } };
ok(R.plan(it, () => '123456789')[0].action === 'revert', 'CCCD bị hạ cấp → hoàn tác');
// 7) có lần đọc mới: ảnh gần giá trị cũ
it = { recheck: { changes: [{ field: 'chuXe', from: 'PHAN VĂN NHƠN', to: 'Phạm Văn Nhơn (chết)', n: 1, at: 1, by: 'ai' }] } };
p = R.plan(it, (k) => cur[k], { img: { chuXe: 'Phan Văn Nhơn' } });
ok(p[0].action === 'revert', 'lần n: ảnh gần giá trị cũ → hoàn tác');
// 8) thử khô
const d = R.dryRun([it, { id: 'x', recheck: {} }], (i, k) => cur[k]);
ok(d.revert === 1 && d.doubt === 0, 'thử khô: 1 hoàn tác, 0 nghi vấn');
// 9) dấu ghi chú đúng mẫu
const t = R.revertTag(2, [{ field: 'chuXe', n: 1, at: new Date(2026, 10, 27, 12).getTime() }], new Date(2026, 10, 30).getTime());
ok(t === 'AI kiểm lần 2: xác định đúng (30/11/2026) hoàn tác kết quả lần 1 (27/11/2026) mục Chủ xe', 'dấu ghi chú: ' + t);
// 10) AI_TAG_RE mới gỡ sạch dấu hoàn tác (idempotent)
const RE = /(?:\s*[|·]\s*)?AI kiểm lần \d+: (?:xác định đúng|còn nghi vấn|đọc gần đúng, giữ Sheet)(?: \(\d{1,2}\/\d{1,2}\/\d{4}\))?(?: hoàn tác kết quả lần \d+ \(\d{1,2}\/\d{1,2}\/\d{4}\) mục [^|·]*)?/g;
const n1 = '📷Phiếu 30/11: Chủ xe chết | ' + t;
ok(n1.replace(RE, '').trim() === '📷Phiếu 30/11: Chủ xe chết', 'AI_TAG_RE gỡ sạch dấu hoàn tác');
ok('A | AI kiểm lần 1: đọc gần đúng, giữ Sheet (27/11/2026)'.replace(RE, '').trim() === 'A', 'AI_TAG_RE gỡ dấu «giữ Sheet»');
console.log(fail ? 'FAIL' : 'PASS'); process.exit(fail ? 1 : 0);
