'use strict';
const fs = require('fs'), path = require('path');
const root = path.join(__dirname, '..');
const rd = (f) => fs.readFileSync(path.join(root, f), 'utf8');
let fails = 0;
const ok = (c, m) => { if (!c) { fails++; console.log('FAIL: ' + m); } else console.log('ok: ' + m); };
const D = require(path.join(root, 'scan-decide.js'));

// nhãn «AI chưa kiểm» hiện ra, nhưng quy tắc vẫn quyết định (không bị chặn)
const dec = { quyetDinh: 'GAN_XE_CO', diem: 75, nhan: ['AI_CHUA_XU_LY'], lyDo: [], bangChung: [], ungVien: [], idXe: null };
const html = D.decisionHtml({ id: 'i1', bienSoRaw: '92K5-8979', scanData: {} }, dec, {});
ok(/AI chưa kiểm/.test(html), 'khối quyết định hiện chip «AI chưa kiểm»');
ok(D.levelOf(dec) === 'xem', 'AI chưa kiểm không làm quy tắc mất quyết định (vẫn «Nên xem lại»)');

const sr = rd('scan-review.js'), rc = rd('scan-recheck.js');
ok(!/localStorage\.getItem\(DEC_CFG_KEY\)/.test(sr) && !/importMemory\(localStorage/.test(sr), 'cấu hình/bộ nhớ không còn đọc trực tiếp từ localStorage');
ok(/ScanDecideStore\.saveMemory\(decMem\(\)\)/.test(sr) && /ScanDecideStore\.saveCfg\(c\)/.test(sr), 'bộ nhớ nhầm lẫn và cấu hình ghi vào kho ScanDecideStore');
ok(/St\.migrate\('mem', localStorage, \[DEC_MEM_KEY\]\)/.test(sr) && /St\.migrate\('cfg', localStorage, \[DEC_CFG_KEY\]\)/.test(sr), 'tự chuyển dữ liệu cũ từ localStorage sang kho');
ok(/combineAi\(dec, null\)/.test(sr) && /aiDownIds\(\)/.test(sr), 'phiếu AI chưa kiểm được gắn nhãn qua combineAi(dec, null)');
ok(/clearAiDown\(it\.id\)/.test(rc), 'AI trả lời được thì gỡ nhãn AI chưa kiểm');
ok(/await mutateThenMaybeApply\(it, 'Ghi phiếu lạ \(chờ «Cập nhật»\)'/.test(sr), 'Chấp nhận / Ghi phiếu lạ đi qua mutateThenMaybeApply (theo Xác nhận nhanh)');

const m = sr.match(/async function decAutoApply[\s\S]*?\n  \}\n/);
ok(!!m, 'có hàm decAutoApply');
const body = m ? m[0] : '';
ok(/quickApply: !!prefs\.quick/.test(body) && /!settings\.quickApply \|\| !settings\.autoApplyOn/.test(body), 'tự áp dụng cần bật CẢ Xác nhận nhanh và tuỳ chọn riêng');
ok(/mayAutoApply\(dec, settings, c\)/.test(body) && /dec\.quyetDinh !== 'XE_MOI'/.test(body), 'chỉ mức Chắc chắn và chỉ ca ghi phiếu lạ mới');
ok(/x\.decReview = 'tu_dong'/.test(body) && !/da_duyet/.test(body), 'ca tự áp dụng không bị tính là người dùng duyệt (không làm lệch độ chính xác thực tế)');
ok(/decLog\(x, '', 'tu_dong'/.test(body) && /applyViews\(views, 'Đang áp dụng', undefined, before\)/.test(body), 'có nhật ký và truyền before để hoàn tác cả lô');
ok(/decAutoApply\(DEC\.scan\.list\)/.test(sr), 'tự áp dụng chỉ chạy sau khi người dùng bấm Rà soát phiếu lạ');

console.log(fails ? 'FAIL' : 'PASS');
process.exit(fails ? 1 : 0);
