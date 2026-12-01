'use strict';
const fs = require('fs'), path = require('path');
const root = path.join(__dirname, '..');
const rd = (f) => fs.readFileSync(path.join(root, f), 'utf8');
let fails = 0;
const ok = (c, m) => { if (!c) { fails++; console.log('FAIL: ' + m); } else console.log('ok: ' + m); };
const M = require(path.join(root, 'scan-match.js'));
const D = require(path.join(root, 'scan-decide.js'));

// logic gộp quy tắc + ý kiến AI cũ (thuần)
const rule = { quyetDinh: 'GAN_XE_CO', idXe: 'r1', diem: 92, nhan: [], ungVien: [{ id: 'r1' }], lyDo: [], bangChung: [] };
const bad = M.combineAi(rule, { quyet_dinh: 'XE_MOI', id_xe: null, do_tin_cay: 90 });
ok(bad.nhan.indexOf('BAT_DONG') >= 0 && bad.quyetDinh === 'KHONG_QUYET_DINH' && bad.idXe == null && bad.diem <= 55, 'AI nói phiếu lạ mới mà quy tắc nói gán xe → BAT_DONG, không quyết định, không tự đổi');
ok(D.levelOf(bad) === 'thu_cong', 'ca mâu thuẫn rơi vào mức Thủ công');
const same = M.combineAi(rule, { quyet_dinh: 'GAN_XE_CO', id_xe: 'r1', do_tin_cay: 80 });
ok(same.nhan.indexOf('BAT_DONG') < 0 && same.diem === 80, 'AI đồng ý: độ tin cậy = min(quy tắc, AI), AI không tự nâng');
ok(D.passes({ dec: bad, ticket: {}, plateStatus: 'doc_duoc' }, { ly: 'bat_dong' }, {}), 'bộ lọc «AI bất đồng» bắt được ca mâu thuẫn');
ok(!D.passes({ dec: same, ticket: {}, plateStatus: 'doc_duoc' }, { ly: 'bat_dong' }, {}), 'ca đồng thuận không lọt vào «AI bất đồng»');

// nối vào mã nguồn
const sr = rd('scan-review.js'), rc = rd('scan-recheck.js');
const m = sr.match(/async function decReaudit[\s\S]*?\n  \}\n/);
ok(!!m, 'có hàm decReaudit');
const body = m ? m[0] : '';
ok(!/applyPlateQuiet|applyViews|orphanDecision|\.bienSo\s*=|bienSoRaw\s*=|updateSingleRowFields/.test(body), 'decReaudit không đổi biển, không ghi Sheet, không đổi quyết định ghi phiếu lạ');
ok(/da_duyet/.test(body) && /da_sua/.test(body) && /bo_qua/.test(body), 'bỏ qua mục người dùng đã duyệt/sửa/bỏ qua');
ok(/it\.decReview = 'chua_xem'/.test(body) && /decLog\(it/.test(body), 'ca mâu thuẫn vào hàng chờ «Chưa xem» và có nhật ký');
ok(/window\.ScanReviewDec = \{ reaudit: decReaudit/.test(sr), 'decReaudit được xuất cho scan-recheck.js');
ok(/decEntry\(v\.it, decideFull\(v\.it\)\)/.test(sr) && /if \(it\.decAiChecked\) \{ try \{ return decideFull\(it\)/.test(sr), 'bộ lọc và khối quyết định dùng quyết định đã gộp ý kiến AI');
ok(!/localStorage\.getItem\(DEC_CFG_KEY\)/.test(sr) && /function decCfg\(\) \{ if \(!DEC\.cfg\) DEC\.cfg = \{\}; return DEC\.cfg; \}/.test(sr), 'decCfg đã sửa gọn, không còn đọc localStorage');
ok((rc.match(/_reauditAiDecisions\(summary\)/g) || []).length >= 2, 'nút Rà lại các quyết định AI cũ gọi gắn lại độ tin cậy ở cả hai nhánh');
ok(/Date\.now\(\) - DEC\.at > 30 \* 60 \* 1000/.test(sr), 'cảnh báo dữ liệu Sheet cũ trước khi rà soát phiếu lạ');

console.log(fails ? 'FAIL' : 'PASS');
process.exit(fails ? 1 : 0);
