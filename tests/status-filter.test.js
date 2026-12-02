'use strict';
// Khoá lỗi: bộ lọc «Trạng thái xe» liệt kê NHÃN NHÓM nên rowValueInSet phải so theo nhóm, không so chuỗi thô.
const fs = require('fs'), path = require('path'), vm = require('vm');
const N = require('../status-norm.js');
const src = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');
let fails = 0;
const ok = (c, m) => { if (!c) { fails++; console.log('LỖI: ' + m); } };
const i = src.indexOf('function rowValueInSet');
ok(i >= 0, 'app.js có rowValueInSet');
let d = 0, j = src.indexOf('{', i), k = j;
for (; k < src.length; k++) { if (src[k] === '{') d++; else if (src[k] === '}') { d--; if (!d) break; } }
const fn = vm.runInNewContext(src.slice(i, k + 1) + ';rowValueInSet', { StatusNorm: N, rowChuyenDeValues: () => [], UNASSIGNED_FILTER_VALUE: '__chua' });
const longA = 'Đang hoạt động (có tích X vào ô tương ứng, màu biển Trắng, loaiXe m.tô, SĐT 0399036498). Khung thông tin từ Y0: 412 đến Y1: 560 trên trang 1.';
ok(fn({ trangThaiXe: 'Còn sử dụng' }, 'trangThaiXe', new Set(['Còn sử dụng'])), 'nhãn chuẩn khớp nhóm của nó');
ok(!fn({ trangThaiXe: 'Mất cắp' }, 'trangThaiXe', new Set(['Còn sử dụng'])), 'khác nhóm thì không khớp');
ok(fn({ trangThaiXe: longA }, 'trangThaiXe', new Set(['Ngoài nhóm chuẩn'])), 'chuỗi dài nhận ra được nằm ở «Ngoài nhóm chuẩn»');
ok(!fn({ trangThaiXe: longA }, 'trangThaiXe', new Set(['Còn sử dụng'])), 'chuỗi dài không lọt vào nhóm chuẩn');
ok(fn({ trangThaiXe: 'abc xyz lạ' }, 'trangThaiXe', new Set(['Cần xem lại'])), 'chuỗi lạ nằm ở «Cần xem lại»');
ok(!fn({ trangThaiXe: '' }, 'trangThaiXe', new Set(['Còn sử dụng'])), 'ô trống không khớp nhóm nào');
ok(fn({ bienSo: '92K5-2319' }, 'bienSo', new Set(['92K5-2319'])), 'cột khác vẫn so giá trị thật');
console.log(fails ? 'FAIL' : 'PASS');
process.exit(fails ? 1 : 0);
