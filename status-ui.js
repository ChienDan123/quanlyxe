/* status-ui.js — Giao diện «Chuẩn hoá trạng thái xe», «Thống kê trạng thái», «Thêm nhóm trạng thái». Cần status-norm.js + app.js (state, toast, enqueueRowSyncBulk...). */
(function () {
  'use strict';
  var SN = window.StatusNorm; if (!SN) return;
  var LOG_KEY = 'vehicleStatusBatchLogV1', MAP_KEY = 'vehicleStatusMapV1', CFG_KEY = 'vehicleStatusCfgV1';
  var cfg = (function () { try { return SN.mergeConfig(JSON.parse(localStorage.getItem(CFG_KEY) || 'null')); } catch (e) { return SN.mergeConfig(); } })();
  function jget(k, d) { try { return JSON.parse(localStorage.getItem(k) || 'null') || d; } catch (e) { return d; } }
  function jset(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* bỏ qua */ } }
  function esc(x) { return String(x == null ? '' : x).replace(/[&<>"]/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]; }); }
  function rowsForPlan() {   // dòng gọn: chỉ trường cần cho chuẩn hoá; id = _rowId
    return state.rawData.map(function (r) { return { id: r._rowId, trangThaiXe: r.trangThaiXe || '', ghiChu: r.ghiChu || '', chuXe: r.chuXe, cccd: r.cccd, sdt: r.soDienThoai, bienSo: r.bienSo, loaiXe: r.loaiXe, soKhung: r.soKhung, soMay: r.soMay, locked: String(r.kiemPhieu || '').trim() === 'Đã kiểm' }; });
  }
  function overlay(html) {
    var o = document.createElement('div');
    o.style.cssText = 'position:fixed;inset:0;z-index:99999;background:rgba(0,0,0,.45);display:flex;align-items:center;justify-content:center';
    o.innerHTML = '<div style="background:#fff;color:#111;max-width:980px;width:94vw;max-height:88vh;overflow:auto;border-radius:10px;padding:16px;font:14px system-ui">' + html + '<div style="text-align:right;margin-top:10px"><button data-x>Đóng</button></div></div>';
    o.addEventListener('click', function (e) { if (e.target === o || e.target.hasAttribute('data-x')) o.remove(); });
    document.body.appendChild(o); return o;
  }
  var running = null;
  function normalizeFlow() {
    var rows = rowsForPlan(), mapping = jget(MAP_KEY, {}), rep = SN.reportDistinct(rows, cfg, mapping);
    var opts = SN.standardLabels(cfg, false).map(function (l, i) { return '<option value="' + esc(cfg.groups[i].code) + '">' + esc(l) + '</option>'; }).join('');
    var tr = rep.map(function (e) {
      return '<tr><td style="max-width:320px;word-break:break-word">' + esc(e.raw || '(trống)') + '</td><td>' + e.count + '</td><td>' + esc(e.label) + '</td><td>' + Math.round(e.confidence * 100) + '%' + (e.ambiguous ? ' ⚠' : '') + '</td><td>' + esc(e.notes) + '</td><td><select data-raw="' + esc(SN.plain(e.raw)) + '"><option value="">— giữ đề xuất —</option>' + opts + '</select></td></tr>';
    }).join('');
    var o = overlay('<h3>Chuẩn hoá trạng thái xe</h3><p>Bước 1 (chỉ đọc): ' + rep.length + ' giá trị khác nhau / ' + rows.length + ' dòng. Gán lại nhóm cho 1 giá trị gốc sẽ áp cho mọi dòng cùng giá trị và được nhớ.</p><table border="1" cellpadding="4" style="border-collapse:collapse;width:100%"><tr><th>Giá trị gốc</th><th>Số dòng</th><th>Nhóm đề xuất</th><th>Tin cậy</th><th>Ghi chú rút ra</th><th>Gán lại</th></tr>' + tr + '</table><p><button data-prev>Bước 2: xem trước TRƯỚC/SAU</button></p><div data-out></div>');
    o.addEventListener('change', function (e) { var s = e.target; if (s.tagName === 'SELECT' && s.dataset.raw !== undefined) { var m = jget(MAP_KEY, {}); if (s.value) m[s.dataset.raw] = s.value; else delete m[s.dataset.raw]; jset(MAP_KEY, m); } });
    o.querySelector('[data-prev]').onclick = function () { preview(o); };
  }
  function preview(o) {
    var plan = SN.planBatch(rowsForPlan(), cfg, jget(MAP_KEY, {})), by = {};
    plan.forEach(function (p) { (by[p.status] = by[p.status] || []).push(p); });
    var sel = ['chac_chan', 'xem_lai', 'chua_ro', 'mau_thuan', 'bo_qua', 'khong_doi'].map(function (k) { return '<option value="' + k + '">' + k + ' (' + (by[k] || []).length + ')</option>'; }).join('');
    var out = o.querySelector('[data-out]');
    out.innerHTML = '<p>Lọc: <select data-f>' + sel + '</select> <button data-apply>Bước 3: áp dụng các dòng «chắc chắn» (≥ ' + cfg.autoApplyMin + ')</button> <button data-pause>Tạm dừng</button> <button data-stop>Dừng</button> <progress data-bar value="0" max="1" style="width:200px"></progress></p><div data-list></div>';
    function show() { var k = out.querySelector('[data-f]').value; out.querySelector('[data-list]').innerHTML = '<table border="1" cellpadding="3" style="border-collapse:collapse;width:100%"><tr><th>Dòng</th><th>TRƯỚC</th><th>SAU</th></tr>' + (by[k] || []).slice(0, 200).map(function (p) { return '<tr><td>' + esc(p.id) + '</td><td>' + esc(p.before.trangThaiXe) + '<br><i>' + esc(p.before.ghiChu) + '</i></td><td>' + esc(p.after.trangThaiXe) + '<br><i>' + esc(p.after.ghiChu) + '</i></td></tr>'; }).join('') + '</table>'; }
    out.querySelector('[data-f]').onchange = show; show();
    out.querySelector('[data-pause]').onclick = function () { if (running) running.paused = !running.paused; };
    out.querySelector('[data-stop]').onclick = function () { if (running) running.stopped = true; };
    out.querySelector('[data-apply]').onclick = function () { applyBatch(plan, out.querySelector('[data-bar]')); };
  }
  function applyBatch(plan, bar) {
    var batchId = 'tt' + Date.now().toString(36), changes = SN.applyPlan(plan, batchId);
    if (!changes.length) { toast('Không có dòng «chắc chắn» nào cần đổi.'); return; }
    if (!window.confirm('Áp dụng ' + changes.length + ' thay đổi (Trạng thái + Ghi chú) cho các dòng chắc chắn? Có thể hoàn tác cả lô.')) return;
    var byId = {}; state.rawData.forEach(function (r) { byId[r._rowId] = r; });
    var ids = []; var seen = {}; changes.forEach(function (c) { if (!seen[c.id]) { seen[c.id] = 1; ids.push(c.id); } });
    var log = jget(LOG_KEY, []); log.push({ batchId: batchId, ts: Date.now(), changes: changes }); jset(LOG_KEY, log.slice(-20));   // sao lưu giá trị gốc
    running = { paused: false, stopped: false }; var pos = 0, CH = 50;
    (function step() {
      if (running.stopped) { toast('Đã dừng ở ' + pos + '/' + ids.length + ' dòng (đã áp thì vẫn hoàn tác được theo lô).'); running = null; return; }
      if (running.paused) { setTimeout(step, 300); return; }
      var items = [];
      ids.slice(pos, pos + CH).forEach(function (id) {
        var r = byId[id]; if (!r) return; var up = {};
        changes.forEach(function (c) { if (c.id === id) { r[c.path] = c.after; up[c.path === 'trangThaiXe' ? 'Trạng thái xe' : 'Ghi Chú'] = c.after; } });
        items.push({ row: r, updates: up });
      });
      try { enqueueRowSyncBulk(items); } catch (e) { /* chỉ lưu cục bộ */ }
      pos += CH; bar.max = ids.length; bar.value = Math.min(pos, ids.length);
      if (pos < ids.length) setTimeout(step, 60);
      else { persistRawDataToCache(); try { renderTable(); } catch (e) { /* bỏ qua */ } toast('Đã chuẩn hoá ' + ids.length + ' dòng · lô ' + batchId); running = null; }
    })();
  }
  function undoLast() {
    var log = jget(LOG_KEY, []), b = log[log.length - 1]; if (!b) { toast('Không có lô nào để hoàn tác.'); return; }
    if (!window.confirm('Hoàn tác lô ' + b.batchId + ' (' + b.changes.length + ' thay đổi)?')) return;
    var byId = {}; state.rawData.forEach(function (r) { byId[r._rowId] = r; });
    var items = [], per = {};
    b.changes.forEach(function (c) { var r = byId[c.id]; if (!r) return; r[c.path] = c.before; (per[c.id] = per[c.id] || { row: r, updates: {} }).updates[c.path === 'trangThaiXe' ? 'Trạng thái xe' : 'Ghi Chú'] = c.before; });
    Object.keys(per).forEach(function (k) { items.push(per[k]); });
    try { enqueueRowSyncBulk(items); } catch (e) { /* bỏ qua */ }
    log.pop(); jset(LOG_KEY, log); persistRawDataToCache(); try { renderTable(); } catch (e) { /* bỏ qua */ } toast('Đã hoàn tác lô ' + b.batchId);
  }
  function download(name, text, mime) { var a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([text], { type: mime || 'text/csv;charset=utf-8' })); a.download = name; a.click(); }
  function statsPanel() {
    var st = SN.statusStats(state.rawData.map(function (r) { return { trangThaiXe: r.trangThaiXe, ghiChu: r.ghiChu }; }), cfg);
    var conflict = 0, byPlate = {};
    state.rawData.forEach(function (r) { var k = r.bienSo; if (!k) return; (byPlate[k] = byPlate[k] || {})[SN.groupLabelOf(r.trangThaiXe, cfg)] = 1; });
    Object.keys(byPlate).forEach(function (k) { if (Object.keys(byPlate[k]).length > 1) conflict++; });
    var o = overlay('<h3>Thống kê trạng thái</h3><table border="1" cellpadding="4" style="border-collapse:collapse"><tr><th>Nhóm</th><th>Số xe</th><th>Tỷ lệ</th></tr>' + st.groups.filter(function (g) { return g.count; }).map(function (g) { return '<tr><td>' + esc(g.label) + '</td><td>' + g.count + '</td><td>' + g.pct + '%</td></tr>'; }).join('') + '</table><p>Xe có ghi chú: ' + st.withNote + ' · Ngoài nhóm chuẩn: ' + st.outside + ' · Biển trùng nhưng trạng thái mâu thuẫn: ' + conflict + '</p><p><button data-csv>Xuất CSV</button></p>');
    o.querySelector('[data-csv]').onclick = function () { download('thong-ke-trang-thai.csv', SN.statsToCsv(st)); };
  }
  function addGroupFlow() {
    var label = window.prompt('Nhãn nhóm mới (≤ 25 ký tự):'); if (!label) return;
    var code = window.prompt('Mã nhóm (chữ thường, gạch dưới):', SN.plain(label).replace(/ /g, '_')); if (!code) return;
    var syn = (window.prompt('Từ đồng nghĩa, cách nhau bằng dấu phẩy:', label) || '').split(',');
    var r = SN.addGroup(cfg, { label: label, code: code, syn: syn }, state.rawData);
    if (r.error) { toast(r.error, true); return; }
    if (!window.confirm('Thêm nhóm «' + label + '»? Số dòng hiện có sẽ khớp nhóm này: ' + r.affected)) return;
    cfg = SN.mergeConfig(r.config); jset(CFG_KEY, { groups: cfg.groups }); toast('Đã thêm nhóm «' + label + '». Tải lại trang để danh sách chọn cập nhật.');
  }
  function audit() {
    var cols = FIELD_MAP.filter(function (f) { return f.key !== 'ghiChu'; }).map(function (f) { return { key: f.key, header: f.header }; });
    var res = SN.auditColumns(state.rawData, cols, cfg);
    var csv = '\ufeffDòng,Cột,Vấn đề,Giá trị\r\n' + res.map(function (x) { return [x.row, x.header, x.issues.join(' + '), '"' + x.value.replace(/"/g, '""') + '"'].join(','); }).join('\r\n');
    var o = overlay('<h3>Rà các cột khác (chỉ báo cáo, không tự sửa)</h3><p>' + res.length + ' mục nghi vấn.</p><p><button data-csv>Xuất danh sách CSV</button></p>');
    o.querySelector('[data-csv]').onclick = function () { download('ra-soat-cot.csv', csv); };
  }
  function mount() {
    if (document.getElementById('statusToolsDock')) return;
    var d = document.createElement('div'); d.id = 'statusToolsDock';
    d.style.cssText = 'position:fixed;left:8px;bottom:8px;z-index:9000;display:flex;gap:6px;flex-wrap:wrap;max-width:60vw';
    [['Chuẩn hoá trạng thái xe', normalizeFlow], ['Hoàn tác lô gần nhất', undoLast], ['Thống kê trạng thái', statsPanel], ['Thêm nhóm trạng thái', addGroupFlow], ['Rà cột khác', audit]].forEach(function (b) {
      var x = document.createElement('button'); x.type = 'button'; x.textContent = b[0]; x.style.cssText = 'font-size:12px;padding:4px 8px'; x.onclick = b[1]; d.appendChild(x);
    });
    document.body.appendChild(d);
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount); else mount();
  window.StatusUI = { normalizeFlow: normalizeFlow, undoLast: undoLast, statsPanel: statsPanel, addGroupFlow: addGroupFlow, audit: audit };
})();
