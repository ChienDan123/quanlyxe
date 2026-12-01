'use strict';
const fs = require('fs'), path = require('path');
const root = path.join(__dirname, '..');
const rd = (f) => fs.readFileSync(path.join(root, f), 'utf8');
let fails = 0;
const ok = (c, m) => { if (!c) { fails++; console.log('FAIL: ' + m); } else console.log('ok: ' + m); };
const D = require(path.join(root, 'scan-decide.js'));
const St = require(path.join(root, 'scan-decide-store.js'));

(async () => {
  const mem = new Map();
  const be = { get: async (k) => (mem.has(k) ? JSON.parse(mem.get(k)) : null), set: async (k, v) => { mem.set(k, JSON.stringify(v)); return true; } };

  // kho: thiết lập mặc định + lưu bền qua "tải lại" (store mới, cùng backend)
  const s1 = St.makeStore(be);
  const def = await s1.loadSettings();
  ok(def.quickApply === false && def.autoApplyOn === false, 'thiết lập mặc định: Xác nhận nhanh TẮT, tự áp dụng TẮT');
  await s1.saveSettings({ autoApplyOn: true, autoApplyMin: 92 });
  const s2 = St.makeStore(be);
  const st2 = await s2.loadSettings();
  ok(st2.autoApplyOn === true && st2.autoApplyMin === 92 && st2.quickApply === false, 'thiết lập còn sau khi tải lại, giữ mặc định các trường khác');

  // kho: bộ nhớ nhầm lẫn lưu bền và làm giảm chi phí cặp đã học
  const m = D.newMemory(); D.learn(m, { field: 'bienSo', kind: 'sub', from: '9', to: '8' });
  await s1.saveMemory(m);
  const m2 = await St.makeStore(be).loadMemory();
  ok(Object.keys(m2.n).length === 1 && D.costOf(m2, 'bienSo', '9', '8', 0.3) < 0.3, 'bộ nhớ nhầm lẫn lưu bền, chi phí 8↔9 giảm');
  await s1.clearMemory();
  ok(Object.keys((await St.makeStore(be).loadMemory()).n).length === 0, 'xoá bộ nhớ nhầm lẫn');

  // chuyển từ localStorage cũ, chỉ khi kho mới còn trống
  const be2 = { get: async () => null, set: async () => true };
  const s3 = St.makeStore(be2);
  const ls = { getItem: (k) => (k === 'khoaCu' ? JSON.stringify(m) : null) };
  ok((await s3.migrate('mem', ls, ['khongCo', 'khoaCu'])) === true && Object.keys((await s3.loadMemory()).n).length === 1, 'chuyển bộ nhớ từ localStorage cũ sang kho mới');
  ok((await s3.migrate('mem', ls, ['khoaCu'])) === false, 'không chuyển lại khi kho mới đã có dữ liệu');

  // an toàn khi ghi: cần BẬT Xác nhận nhanh + tùy chọn riêng, và chỉ mức Chắc chắn
  const A = { quyetDinh: 'GAN_XE_CO', diem: 92, nhan: ['BIEN_LECH_1KT'], bangChung: [] };
  const X = { quyetDinh: 'GAN_XE_CO', diem: 80, nhan: ['BIEN_LECH_1KT'], bangChung: [] };
  ok(!D.mayAutoApply(A, { quickApply: false, autoApplyOn: true, autoApplyMin: 90 }), 'chưa bật Xác nhận nhanh → không tự ghi');
  ok(!D.mayAutoApply(A, { quickApply: true }), 'bật Xác nhận nhanh nhưng tùy chọn riêng TẮT → không tự ghi');
  ok(D.mayAutoApply(A, { quickApply: true, autoApplyOn: true, autoApplyMin: 90 }), 'bật cả hai và đạt ngưỡng → được tự áp dụng');
  ok(!D.mayAutoApply(A, { quickApply: true, autoApplyOn: true, autoApplyMin: 95 }), 'dưới ngưỡng X → không tự ghi');
  ok(!D.mayAutoApply(X, { quickApply: true, autoApplyOn: true, autoApplyMin: 50 }), 'mức Nên xem lại → không bao giờ tự ghi');

  // hàng đợi AI: hỏng hẳn → «AI chưa kiểm», không ném lỗi
  const q = D.newAiQueue(async () => { throw new Error('quota'); }, { AI_BASE_MS: 1 }, () => Promise.resolve());
  ok((await q.run('p1', {})) === null && q.status.p1.state === 'ai_chua_kiem', 'AI hết quota → «AI chưa kiểm», quy tắc vẫn chạy');
  St.markAiDown('p1'); ok(St.aiDownIds().indexOf('p1') >= 0, 'ghi nhận phiếu AI chưa kiểm');

  // nối vào mã nguồn
  const av = rd('scan-review-av.js'), rc = rd('scan-recheck.js'), ix = rd('index.html');
  ok(/function injectOrphanOwnerMatches\(cardEl\) \{\s*if \(window\.ScanDecide && window\.ScanMatch\)/.test(av), 'khối vàng TRÙNG tên chủ bị tắt khi đã có khối quyết định hợp nhất');
  ok(/e\.aiUnavailable = true/.test(rc) && /markAiDown\(it\.id\)/.test(rc), 'aiCompareItem gắn cờ AI chưa kiểm khi quá tải/hết quota');
  ok(ix.indexOf('scan-decide-store.js') > ix.indexOf('scan-decide.js') && ix.indexOf('scan-decide.js') > 0, 'index.html nạp scan-decide-store.js sau scan-decide.js');

  console.log(fails ? 'FAIL' : 'PASS');
  process.exit(fails ? 1 : 0);
})();
