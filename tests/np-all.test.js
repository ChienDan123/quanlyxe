'use strict';
const path = require('path');
const cp = require('child_process');
const files = ['np-match', 'np-decide', 'np-wire', 'np-wire2', 'np-audit', 'p3-revert'];
let fails = 0;
for (const f of files) {
  const r = cp.spawnSync(process.execPath, [path.join(__dirname, f + '.test.js')], { encoding: 'utf8' });
  const out = String(r.stdout || '').trim().split(/\r?\n/);
  const last = out[out.length - 1] || '';
  const pass = r.status === 0 && /PASS\s*$/.test(last);
  if (!pass) { fails++; console.log('FAIL: ' + f + ' (exit ' + r.status + ', dòng cuối: ' + last + ')'); }
  else console.log('ok: ' + f);
}
console.log(fails ? 'FAIL' : 'PASS');
process.exit(fails ? 1 : 0);
