/*NP:P5-T*/ // Kiểm tra TỔNG P1–P5 (đối chiếu dấu NP, chạy lại 4 test thành phần, nối dây liên file, hành vi withRoleNote). Chạy: node tests/np-p5.test.js
const fs = require('fs'), path = require('path'), cp = require('child_process');
const root = path.join(__dirname, '..');
const rd = (f) => { const p = path.join(root, f); return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : ''; };
let fail = 0; const ok = (c, m) => { if (c) console.log('  PASS ' + m); else { fail++; console.log('  FAIL ' + m); } };
const info = (m) => console.log('  INFO ' + m);
const FILES = ['scan-review.js', 'scan-recheck.js', 'scan-recheck-ui.js', 'scan-review-ai.js', 'scan-sync.js', 'scan-compare.js', 'scan-rotate.js', 'scan.js', 'app.js', 'index.html'];
const S = {}; FILES.forEach((f) => { S[f] = rd(f); });
const all = FILES.map((f) => S[f]).join('\n'), rv = S['scan-review.js'], rc = S['scan-recheck.js'], ix = S['index.html'];
ok(rv.length > 0 && rc.length > 0 && ix.length > 0, 'đọc được scan-review.js, scan-recheck.js, index.html (chạy từ thư mục tests/ của dự án)');

// 1) Đối chiếu đủ dấu NP:P1-… đến NP:P4-… (P4-4 được bỏ có chủ đích từ test P4; P4-8 chưa thấy trong sổ vá)
const need = { P1: [1, 2, 3, 4, 5, 6, 7, 8], P2: [1, 2, 3, 4, 5, 6, 7], P3: [1, 2, 3, 4, 5, 6, 7, 8, 9], P4: [1, 2, 3, 5, 6, 7, 9] };
Object.keys(need).forEach((p) => need[p].forEach((i) => ok(new RegExp('NP:' + p + '-' + i + '(?![0-9A-Za-z])').test(all), 'có dấu NP:' + p + '-' + i)));
[4, 8].forEach((i) => info('NP:P4-' + i + (new RegExp('NP:P4-' + i + '(?![0-9A-Za-z-])').test(all) ? ' có' : ' không có (không bắt buộc)')));
['NP:P2-1-END', 'NP:P3-1-END', 'NP:P4-1-END', 'NP:P4-2-END'].forEach((m) => ok(all.includes(m), 'có dấu kết thúc ' + m));
ok(/NP:P5-1(?![0-9])/.test(rv), 'có dấu NP:P5-1 (ensureBlobs đủ mặt)');

// 2) Chạy lại 4 test thành phần
['np-p1.test.js', 'np-p2.test.js', 'np-p3.test.js', 'np-p4.test.js'].forEach((t) => {
  const p = path.join(__dirname, t);
  if (!fs.existsSync(p)) return ok(false, 'thiếu tests/' + t);
  const r = cp.spawnSync(process.execPath, [p], { encoding: 'utf8' });
  ok(r.status === 0, 'test thành phần ' + t + ' PASS');
  if (r.status !== 0) console.log(String(r.stdout || '').split('\n').filter((l) => /FAIL/.test(l)).slice(0, 8).join('\n'));
});

// 3) Một định nghĩa duy nhất cho các hàm quyết định dùng chung (Q3)
const count = (s, re) => (s.match(re) || []).length;
ok(count(rv, /function decideRole\b/g) === 1 && count(rc, /function decideRole\b/g) === 0, 'decideRole: 1 định nghĩa (scan-review.js), không có ở scan-recheck.js');
ok(count(rv, /function groupStatus\b/g) === 1 && count(rv, /function groupPasses\b/g) === 1 && count(rv, /function passesFilter\b/g) === 1, 'groupStatus / groupPasses / passesFilter: mỗi hàm 1 định nghĩa');
ok(count(rc, /function planRole\b/g) === 1, 'planRole: 1 định nghĩa');
ok(count(rv, /function scanStatus\b/g) === 1, 'scanStatus: 1 định nghĩa');

// 4) Nối dây liên file: mọi ScanRole.xxx scan-recheck.js dùng phải có trong window.ScanRole của scan-review.js
const ex = (rv.match(/window\.ScanRole\s*=\s*\{([^}]*)\}/) || [])[1] || '';
ok(ex.length > 0, 'scan-review.js xuất window.ScanRole');
const used = new Set(); let m;
const re1 = /ScanRole\.([A-Za-z_]\w*)/g; while ((m = re1.exec(rc))) used.add(m[1]);
const re2 = /(?:const|let|var)\s*\{([^}]*)\}\s*=\s*(?:window\.)?ScanRole\b/g;
while ((m = re2.exec(rc))) m[1].split(',').forEach((x) => { const k = x.split(':')[0].trim(); if (k) used.add(k); });
used.forEach((k) => ok(new RegExp('\\b' + k + '\\b').test(ex), 'ScanRole.' + k + ' (dùng ở scan-recheck.js) có trong phần xuất của scan-review.js'));
const exp = (rc.match(/window\.ScanRecheck\s*=\s*\{[\s\S]*?\n\s*\};/) || [''])[0];
['auditMultiPhieu', 'auditPlates', 'aiRoleAuditItem', 'aiRolePassOne', 'AiRoleAudit'].forEach((k) => ok(new RegExp('\\b' + k + '\\b').test(exp), 'ScanRecheck xuất ' + k));
ok(/window\.ScanRecheck\s*&&\s*(?:window\.)?ScanRecheck\.auditPlates|window\.ScanRecheck\s*&&\s*ScanRecheck\.auditPlates/.test(rv), 'createItemsForScan chỉ gọi auditPlates khi ScanRecheck đã nạp (không phụ thuộc thứ tự script)');
ok(/finally\s*\{\s*window\._aiAuditRunning\s*=\s*false;\s*\}/.test(rc), 'cờ _aiAuditRunning luôn được hạ trong finally (không kẹt khi lỗi)');
ok(/id="btnAuditMulti"/.test(ix) && /id="rvPageNav"/.test(ix), 'index.html có #btnAuditMulti và #rvPageNav');

// 5) Thẻ <script>: mỗi file chỉ nạp 1 lần; in thứ tự để đối chiếu bằng mắt
const scripts = [...ix.matchAll(/<script[^>]*\ssrc="([^"]+)"/g)].map((x) => x[1].replace(/\?.*$/, ''));
['scan-review.js', 'scan-recheck.js', 'scan-sync.js', 'scan-compare.js'].forEach((f) => ok(scripts.filter((s) => s.endsWith(f)).length === 1, 'index.html nạp ' + f + ' đúng 1 lần'));
info('thứ tự script: ' + scripts.filter((s) => /scan/.test(s)).join(' → '));

// 6) Ảnh đã dọn khỏi IndexedDB (Q4): renderPane phải gọi ensureBlobs cả khi thiếu mặt 3..N
ok(/NP:P5-1/.test(rv) && /pageCountOf\(rec\) - 2/.test(rv), 'renderPane tải lại ảnh online khi thiếu mặt 3..N (NP:P5-1)');

// 7) HÀNH VI withRoleNote: không nuốt dấu «AI kiểm lần n» đứng sau bằng « · », chạy lại không nhân đôi
const a = rv.indexOf('function withRoleNote'), b = rv.indexOf('function roleSelectHtml');
ok(a > 0 && b > a, 'tìm thấy withRoleNote');
if (a > 0 && b > a) {
  const W = new Function(rv.slice(a, b) + '\nreturn withRoleNote;')();
  const T = '👥Vai trò phiếu: phiếu 25/11 (A): chủ cũ; phiếu 26/11 (B): đang sử dụng';
  const x1 = W('ghi chú | 👥Vai trò phiếu: cũ · AI kiểm lần 2: xác định đúng (01/12/2026)', T);
  ok(x1.includes('AI kiểm lần 2: xác định đúng') && x1.includes('phiếu 26/11 (B)') && !/cũ ·/.test(x1), 'thay đoạn vai trò cũ, GIỮ dấu AI đứng sau bằng « · »: ' + x1);
  const x2 = W('abc | 👥Vai trò phiếu: cũ | AI kiểm lần 2: xác định đúng (01/12/2026)', T);
  ok(x2 === 'abc | ' + T + ' | AI kiểm lần 2: xác định đúng (01/12/2026)', 'đoạn sau « | » được giữ nguyên: ' + x2);
  ok(W(x2, T) === x2, 'chạy lại không nhân đôi');
}
console.log(fail ? 'FAIL' : 'PASS'); process.exit(fail ? 1 : 0);
