/*NP:P5-T4*/ // Kiểm tra renderPane không dùng rec/token trước khi khai báo + cú pháp scan-review.js. Chạy: node tests/np-p5d.test.js
const fs = require('fs'), path = require('path'), cp = require('child_process');
const file = path.join(__dirname, '..', 'scan-review.js');
const rv = fs.readFileSync(file, 'utf8');
let fail = 0; const ok = (c, m) => { if (c) console.log('  PASS ' + m); else { fail++; console.log('  FAIL ' + m); } };
const a = rv.indexOf('async function renderPane');
const e = rv.indexOf('updateBoxBar();\n  }', a);
ok(a >= 0 && e > a, 'tìm thấy thân renderPane');
const body = rv.slice(a, e);
const iRec = body.indexOf('let rec = await DB.dbGet');
const iTok = body.indexOf('const token = ++p.token');
const iP51 = body.indexOf('/*NP:P5-1*/ if (rec');
ok(iRec > 0 && iTok > 0, 'có khai báo rec và token');
ok(iP51 > iRec && iP51 > iTok, 'đoạn NP:P5-1 nằm SAU khai báo rec và token');
ok(body.split('/*NP:P5-1*/ if (rec').length === 2, 'NP:P5-1 chỉ xuất hiện đúng 1 lần');
ok(/pageCountOf\(rec\) - 2 >/.test(body), 'vẫn giữ điều kiện tải thiếu mặt 3..N');
const r = cp.spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
ok(r.status === 0, 'node --check scan-review.js: ' + (r.stderr || 'OK').split('\n')[0]);
console.log(fail ? 'FAIL' : 'PASS'); process.exit(fail ? 1 : 0);
