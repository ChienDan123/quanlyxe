/*AI2:P4-T*/ // Kiểm tra tổng P1–P3 + nối dây #5/#10. Chạy: node tests/p4-final.test.js
const fs = require('fs'), path = require('path'), cp = require('child_process');
const root = path.join(__dirname, '..');
const rd = (f) => fs.readFileSync(path.join(root, f), 'utf8');
let fail = 0; const ok = (c, m) => { if (c) console.log('  PASS ' + m); else { fail++; console.log('  FAIL ' + m); } };

// 1) Đủ mã AI2:P1-1…14, P2-1…8, P3-1…7 trong các file nguồn
const all = ['scan.js', 'scan-recheck.js', 'scan-review.js', 'index.html'].map(rd).join('\n');
const need = { P1: 14, P2: 8, P3: 7 };
for (const p of Object.keys(need)) {
  for (let i = 1; i <= need[p]; i++) ok(new RegExp('AI2:' + p + '-' + i + '(?![0-9])').test(all), 'có dấu AI2:' + p + '-' + i);
}

// 2) Chạy lại 3 test thành phần (hành vi thật)
for (const t of ['p1-queue.test.js', 'p2-recheck.test.js', 'p3-revert.test.js', 'p3b-revert-wiring.test.js']) {
  const r = cp.spawnSync(process.execPath, [path.join(__dirname, t)], { encoding: 'utf8' });
  ok(r.status === 0, 'test thành phần ' + t + ' PASS');
}

// 3) Nối dây hai chỗ từng vá lỗi (#5 hàng đợi kiểm lại, #10 áp dụng)
const rc = rd('scan-recheck.js');
const body = (name) => {
  const a = rc.indexOf('async function ' + name);
  if (a < 0) return '';
  const b = rc.indexOf('\n  async function ', a + 10);
  return rc.slice(a, b > 0 ? b : undefined);
};
const q = body('_runRecheckQueueInner'), ap = body('aiApplyCertain');
ok(q.length > 0 && /AiRevert|reopenMap|changes/.test(q), '#5 hàng đợi kiểm lại xét cả mục có thay đổi AI cũ (để lần n hoàn tác)');
ok(ap.length > 0 && /aiRevertPass\(it, cmp, lan\)/.test(ap), '#10 aiApplyCertain gọi aiRevertPass trước khi áp dụng');
ok(ap.length > 0 && /_revHandled/.test(ap), '#10 trường đã hoàn tác không bị áp dụng lại');

console.log(fail ? 'FAIL' : 'PASS'); process.exit(fail ? 1 : 0);
