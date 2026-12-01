/* scan-history-ui.js — «Lịch sử thao tác»: panel nổi trong giao diện (không mở cửa sổ riêng). Cần action-log.js + scan-review.js. */
(function () {
  'use strict';
  const AL = window.ActionLog;
  if (!AL) return;
  const LS = 'qlx_alog_filter', ROW_H = 44;
  const q = (s) => document.querySelector(s);
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const SRC_COLOR = { NGUOI_DUNG: '#2563eb', AI_KIEM: '#7c3aed', QUY_TAC_TU_DONG: '#d97706', DONG_BO: '#0d9488', HANG_LOAT: '#db2777' };
  const SYNC_LABEL = { LOCAL: 'chỉ cục bộ', PENDING: 'đang chờ đồng bộ', WRITTEN: 'đã ghi Sheet', CANCELLED: 'đã huỷ' };
  const pad = (n) => (n < 10 ? '0' : '') + n;
  const fmt = (ts) => { const d = new Date(ts); return pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds()); };
  const DEF = { range: '', hideAI: false, type: '', plate: '', ticketQuery: '', syncState: '', onlyMine: false, onlyWritten: false, onlyBulk: false, plateMismatch: false, text: '' };
  let F = Object.assign({}, DEF), flat = [], sel = null, isOpen = false, wide = false, lastN = -1, scanList = null;
  const expanded = new Set();
  try { Object.assign(F, JSON.parse(localStorage.getItem(LS) || '{}')); } catch (_) {}
  const H = () => (window.ScanReview && window.ScanReview.history) || null;
  const store = () => (H() ? H().log() : null);
  const saveF = () => { try { localStorage.setItem(LS, JSON.stringify(F)); } catch (_) {} };
  const histId = (r) => r.batchId || r.id;
  const keyOf = (g) => (g.kind === 'batch' ? 'b' + g.batchId : g.rec.id);
  const modalOpen = () => { const m = q('#scanReviewModal'); return !!m && !m.classList.contains('hidden'); };

  function build() {
    if (q('#alPanel')) return;
    const p = document.createElement('div');
    p.id = 'alPanel';
    p.style.cssText = 'position:fixed;right:12px;bottom:12px;width:460px;max-width:96vw;height:62vh;min-width:320px;z-index:100000;background:#fff;color:#0f172a;border:1px solid #cbd5e1;border-radius:10px;box-shadow:0 8px 30px rgba(0,0,0,.25);display:none;flex-direction:column;font-size:12.5px;resize:both;overflow:hidden';
    const types = Object.keys(AL.TYPE_LABEL).map((k) => '<option value="' + k + '">' + esc(AL.TYPE_LABEL[k]) + '</option>').join('');
    p.innerHTML =
      '<div style="display:flex;align-items:center;gap:6px;padding:6px 8px;border-bottom:1px solid #e2e8f0;background:#f8fafc"><b style="flex:1">🕘 Lịch sử thao tác</b>' +
      '<button type="button" id="alWide" class="btn btn-ghost btn-sm" title="Thu/phóng">⤢</button>' +
      '<button type="button" id="alExp" class="btn btn-ghost btn-sm" title="Xuất JSON">⭳</button>' +
      '<button type="button" id="alImp" class="btn btn-ghost btn-sm" title="Nhập JSON">⭱</button>' +
      '<button type="button" id="alClose" class="btn btn-ghost btn-sm" title="Đóng (Esc)">✕</button></div>' +
      '<div style="padding:6px 8px;border-bottom:1px solid #e2e8f0;display:flex;flex-wrap:wrap;gap:4px 8px;align-items:center">' +
      '<select id="alRange"><option value="">Mọi lúc</option><option value="30m">30 phút qua</option><option value="1h">1 giờ qua</option><option value="today">Hôm nay</option></select>' +
      '<select id="alType"><option value="">Mọi thao tác</option>' + types + '</select>' +
      '<select id="alSync"><option value="">Mọi trạng thái đồng bộ</option><option value="LOCAL">Chỉ cục bộ</option><option value="PENDING">Đang chờ</option><option value="WRITTEN">Đã ghi Sheet</option></select>' +
      '<input id="alPlate" placeholder="Biển số xe" style="width:100px"><input id="alTicket" placeholder="Mã phiếu / tên file" style="width:130px"><input id="alText" placeholder="Tìm…" style="width:100px">' +
      '<label><input type="checkbox" id="alHideAI"> Ẩn AI kiểm <span id="alcAI"></span></label>' +
      '<label><input type="checkbox" id="alMine"> Chỉ của tôi <span id="alcMine"></span></label>' +
      '<label><input type="checkbox" id="alWritten"> Đã ghi lên Sheet <span id="alcWritten"></span></label>' +
      '<label><input type="checkbox" id="alBulk"> Chỉ hàng loạt <span id="alcBulk"></span></label>' +
      '<label><input type="checkbox" id="alMis"> Biển phiếu ≠ biển xe <span id="alcMis"></span></label>' +
      '<button type="button" id="alScan" class="btn btn-secondary btn-sm">Quét biển phiếu ≠ biển xe</button>' +
      '<button type="button" id="alEst" class="btn btn-secondary btn-sm" title="Dựng lịch sử ước lượng cho thao tác đã làm trước khi có nhật ký (chỉ đọc dữ liệu có sẵn, không hoàn tác được)">Dựng lịch sử ước lượng</button>' +
      '<span id="alCounts" class="hint"></span></div>' +
      '<div id="alList" style="flex:1;overflow:auto;position:relative"></div>' +
      '<div id="alDetail" style="max-height:42%;overflow:auto;border-top:1px solid #cbd5e1;padding:6px 8px;background:#f8fafc"></div>' +
      '<input type="file" id="alFile" accept="application/json" style="display:none">';
    document.body.appendChild(p);
    setInputs();
    p.addEventListener('input', onFilter); p.addEventListener('change', onFilter);
    q('#alClose').addEventListener('click', close);
    q('#alWide').addEventListener('click', () => { wide = !wide; p.style.width = wide ? '860px' : '460px'; p.style.height = wide ? '80vh' : '62vh'; renderList(); });
    q('#alExp').addEventListener('click', () => {
      const st = store(); if (!st) return;
      const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([AL.exportJSON(st)], { type: 'application/json' })); a.download = 'lich-su-thao-tac.json'; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
    });
    q('#alImp').addEventListener('click', () => q('#alFile').click());
    q('#alFile').addEventListener('change', (e) => {
      const f = e.target.files && e.target.files[0], st = store(); if (!f || !st) return;
      f.text().then((t) => { try { const r = AL.importJSON(st, t); H().save(); alert('Đã nhập ' + r.added + ' bản ghi (bỏ qua ' + r.skipped + ' trùng).'); refresh(); } catch (err) { alert('Không nhập được: ' + (err.message || err)); } });
      e.target.value = '';
    });
    q('#alScan').addEventListener('click', () => { scanList = window.ScanReview.plateMismatchScan(); sel = null; renderDetail(); });
    q('#alEst').addEventListener('click', () => {
      const h = H(); if (!h || !h.estimate) return;
      const r = h.estimate();
      alert('Đã dựng ' + r.added + ' bản ghi ước lượng (bỏ qua ' + r.skipped + ' mục đã có nhật ký thật hoặc thiếu dấu thời gian).\nCác bản ghi này KHÔNG có giá trị TRƯỚC nên không hoàn tác được; muốn khôi phục hãy dùng «Lịch sử phiên bản» / «Show edit history» của Google Sheet.');
      refresh();
    });
    q('#alList').addEventListener('scroll', renderList, { passive: true });
    q('#alList').addEventListener('click', (e) => {
      const r = e.target.closest('.alrow'); if (!r) return;
      const g = flat[Number(r.dataset.i)]; if (!g) return;
      sel = g; scanList = null;
      if (g.kind === 'batch') { if (expanded.has(g.batchId)) expanded.delete(g.batchId); else expanded.add(g.batchId); refresh(); } else { renderList(); renderDetail(); }
    });
    q('#alDetail').addEventListener('click', onDetail);
  }
  function setInputs() {
    const set = (id, v) => { const el = q(id); if (el) { if (el.type === 'checkbox') el.checked = !!v; else el.value = v || ''; } };
    set('#alRange', F.range); set('#alType', F.type); set('#alSync', F.syncState); set('#alPlate', F.plate); set('#alTicket', F.ticketQuery); set('#alText', F.text);
    set('#alHideAI', F.hideAI); set('#alMine', F.onlyMine); set('#alWritten', F.onlyWritten); set('#alBulk', F.onlyBulk); set('#alMis', F.plateMismatch);
  }
  function onFilter(e) {
    if (!e.target.id || e.target.id === 'alFile') return;
    F = { range: q('#alRange').value, type: q('#alType').value, syncState: q('#alSync').value, plate: q('#alPlate').value, ticketQuery: q('#alTicket').value, text: q('#alText').value,
      hideAI: q('#alHideAI').checked, onlyMine: q('#alMine').checked, onlyWritten: q('#alWritten').checked, onlyBulk: q('#alBulk').checked, plateMismatch: q('#alMis').checked };
    saveF(); refresh();
  }
  function rowHtml(g, i) {
    const r = g.kind === 'batch' ? g.items[0] : g.rec, child = g.kind === 'child';
    const bad = g.kind === 'batch' ? g.items.some((x) => x.plateMismatch) : g.rec.plateMismatch;
    const on = sel && keyOf(sel) === keyOf(g);
    const badge = '<span style="background:' + (SRC_COLOR[r.source] || '#64748b') + ';color:#fff;border-radius:8px;padding:0 6px;font-size:11px">' + esc(AL.SRC_LABEL[r.source] || r.source) + '</span>';
    const main = g.kind === 'batch' ? ((expanded.has(g.batchId) ? '▾' : '▸') + ' Hàng loạt ' + g.items.length + ' phiếu · ' + (AL.TYPE_LABEL[r.type] || r.type))
      : ((AL.TYPE_LABEL[r.type] || r.type) + ' · ' + (r.ticketId || '') + ' · ' + (r.ticketPlate || ''));
    const cars = g.kind === 'batch' ? '' : ((r.fromCar || r.toCar) ? esc(r.fromCar || '—') + ' → ' + esc(r.toCar || '—') : '');
    const sy = SYNC_LABEL[(r.sync && r.sync.state) || 'LOCAL'] || '';
    return '<div class="alrow" data-i="' + i + '" style="height:' + ROW_H + 'px;box-sizing:border-box;overflow:hidden;padding:3px 8px' + (child ? ' 3px 24px' : '') + ';border-bottom:1px solid #e2e8f0;cursor:pointer;' +
      (bad ? 'background:#fee2e2;' : (on ? 'background:#e0f2fe;' : '')) + '"><div>' + fmt(r.ts) + ' ' + badge + ' ' + esc(main + (r.estimated ? ' · (ước lượng)' : '')) + '</div>' +
      '<div style="color:#475569;font-size:11.5px">' + cars + (cars ? ' · ' : '') + esc(sy) + ' · ' + (g.kind === 'batch' ? '' : (r.changes.length + ' trường')) + (bad ? ' · ⚠ biển phiếu ≠ biển xe' : '') + '</div></div>';
  }
  function renderList() {
    const box = q('#alList'); if (!box) return;
    const w = AL.windowRows(flat.length, box.scrollTop, ROW_H, box.clientHeight || 300, 6);
    let h = '<div style="height:' + w.padTop + 'px"></div>';
    for (let i = w.start; i < w.end; i++) h += rowHtml(flat[i], i);
    box.innerHTML = h + '<div style="height:' + w.padBottom + 'px"></div>';
  }
  const cell = (v) => { const s = typeof v === 'string' ? v : JSON.stringify(v); return esc(String(s == null ? '' : s).slice(0, 140)); };
  function recDetail(r) {
    const hid = histId(r), can = H() && H().has(hid);
    const dis = can ? '' : ' disabled title="Chỉ hoàn tác được các thao tác của phiên hiện tại. Với mục cũ: dùng Lịch sử phiên bản / Show edit history của Google Sheet."';
    return '<div><b>' + esc(AL.TYPE_LABEL[r.type] || r.type) + '</b> · ' + fmt(r.ts) + ' · ' + esc(r.actor || '—') + ' · ' + esc(AL.SRC_LABEL[r.source] || r.source) + '<br>Phiếu ' + esc(r.ticketId) + ' · biển trên phiếu «' + esc(r.ticketPlate) + '» · xe ' + esc(r.fromCar || '—') + ' → ' + esc(r.toCar || '—') +
      (r.plateMismatch ? ' <b style="color:#dc2626">⚠ biển phiếu ≠ biển xe</b>' : '') + (r.extra && r.extra.sheet ? ' · có ghi Sheet' : '') + (r.estimated ? '<br><b style="color:#b45309">Ước lượng — không có giá trị TRƯỚC, không hoàn tác được.</b> Hãy đối chiếu giá trị trên Google Sheet thật hoặc dùng «Lịch sử phiên bản» / «Show edit history» của ô đó.' : '') + '</div>' +
      '<table style="border-collapse:collapse;width:100%;margin:6px 0"><tr><th style="text-align:left">Trường</th><th style="text-align:left">TRƯỚC</th><th style="text-align:left">SAU</th></tr>' +
      r.changes.slice(0, 40).map((c) => '<tr><td style="border-top:1px solid #e2e8f0">' + esc(String(c.path).split('.').slice(1).join('.') || c.path) + '</td><td style="border-top:1px solid #e2e8f0">' + cell(c.before) + '</td><td style="border-top:1px solid #e2e8f0">' + cell(c.after) + '</td></tr>').join('') + '</table>' +
      '<button type="button" class="btn btn-secondary btn-sm" data-a="jump" data-id="' + esc(r.extra && r.extra.itemId) + '">Nhảy tới phiếu</button> ' +
      '<button type="button" class="btn btn-secondary btn-sm" data-a="undo" data-h="' + esc(hid) + '"' + dis + '>Hoàn tác mục này</button> ' +
      '<button type="button" class="btn btn-secondary btn-sm" data-a="restore" data-h="' + esc(hid) + '"' + dis + '>Quay lại trạng thái trước mục này</button> ' +
      '<button type="button" class="btn btn-secondary btn-sm" data-a="amend" data-h="' + esc(hid) + '"' + dis + '>Sửa lại thành…</button>' +
            (r.estimated ? ' <button type="button" class="btn btn-secondary btn-sm" data-a="peek" data-rid="' + esc(r.id) + '" title="Đọc lại đúng dòng trên Google Sheet để đối chiếu (chỉ đọc, không ghi)">Xem giá trị Sheet thật</button><div id="alPeek" class="hint" style="margin-top:6px"></div>' : '');
  }
  function renderDetail() {
    const d = q('#alDetail'); if (!d) return;
    if (scanList) {
      d.innerHTML = '<b>Phiếu có biển trên phiếu ≠ biển xe đã gán: ' + scanList.length + '</b> (chỉ đọc, không tự sửa)' +
        scanList.slice(0, 200).map((x) => '<div style="margin-top:3px">' + esc(x.message) + ' · phiếu ' + esc(x.scanId) + ' <button type="button" class="btn btn-secondary btn-sm" data-a="jump" data-id="' + esc(x.id) + '">Nhảy tới</button></div>').join('');
      return;
    }
    if (!sel) { d.innerHTML = '<span class="hint">Bấm vào một dòng để xem chi tiết TRƯỚC/SAU.</span>'; return; }
    if (sel.kind === 'batch') d.innerHTML = '<b>Hàng loạt ' + sel.items.length + ' phiếu</b> <button type="button" class="btn btn-secondary btn-sm" data-a="undo" data-h="' + esc(sel.batchId) + '"' + ((H() && H().has(sel.batchId)) ? '' : ' disabled') + '>Hoàn tác cả lô</button><br><span class="hint">Bấm lại dòng để gập/mở; bấm từng phiếu bên dưới để xem chi tiết.</span>';
    else d.innerHTML = recDetail(sel.rec);
  }
  function onDetail(e) {
    const b = e.target.closest('button[data-a]'); if (!b || b.disabled) return;
    const a = b.dataset.a, RV = window.ScanReview;
    if (a === 'jump') { if (b.dataset.id) RV.goToItem(b.dataset.id, true); }
    else if (a === 'undo') H().undoById(b.dataset.h).then(refresh);
    else if (a === 'restore') H().restoreTo(b.dataset.h).then(refresh);
    else if (a === 'amend') H().amend(b.dataset.h);
    else if (a === 'peek') {
      const st = store(), rec = st && AL.find(st, b.dataset.rid), box = q('#alPeek');
      if (!rec || !box || !window.SheetPeek) return;
      box.textContent = 'Đang đọc Google Sheet…';
      window.SheetPeek.run(rec, typeof gasWriteRequest === 'function' ? gasWriteRequest : null).then((r) => { box.innerHTML = window.SheetPeek.html(r, esc); });
    }
  }
  function refresh() {
    const st = store(); if (!st || !isOpen) return;
    const crit = Object.assign({}, F, { types: F.type ? [F.type] : [], me: H().me() });
    flat = [];
    AL.groupRows(AL.filterRecords(st.records, crit)).forEach((g) => { flat.push(g); if (g.kind === 'batch' && expanded.has(g.batchId)) g.items.forEach((x) => flat.push({ kind: 'child', rec: x, ts: x.ts })); });
    lastN = st.records.length;
    const fc = AL.facetCounts(st.records, crit);
    q('#alCounts').textContent = 'Hiện ' + flat.length + ' / ' + fc.total;
    q('#alcAI').textContent = '(' + fc.ai + ')'; q('#alcMine').textContent = '(' + fc.mine + ')'; q('#alcWritten').textContent = '(' + fc.written + ')'; q('#alcBulk').textContent = '(' + fc.bulk + ')'; q('#alcMis').textContent = '(' + fc.mismatch + ')';
    renderList(); renderDetail();
  }
  function open() { build(); isOpen = true; q('#alPanel').style.display = 'flex'; refresh(); }
  function close() { isOpen = false; const p = q('#alPanel'); if (p) p.style.display = 'none'; }
  function toggle() { if (isOpen) close(); else open(); }
  function openMine() { F = Object.assign({}, DEF, { onlyMine: true, range: '30m' }); saveF(); build(); setInputs(); open(); }

  document.addEventListener('keydown', (e) => {
    if (isOpen && e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); close(); return; }
    if (!modalOpen()) return;
    if (e.altKey && !e.ctrlKey && (e.key === 'h' || e.key === 'H')) { e.preventDefault(); toggle(); return; }
    if (!(e.ctrlKey || e.metaKey)) return;
    const k = String(e.key).toLowerCase(); if (k !== 'z' && k !== 'y') return;
    const t = e.target; if (t && (/^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName) || t.isContentEditable)) return;
    e.preventDefault();
    const b = q((k === 'z' && !e.shiftKey) ? '#rvUndo' : '#rvRedo'); if (b && !b.disabled) b.click();
  }, true);
  setInterval(() => { const st = store(); if (isOpen && st && st.records.length !== lastN) refresh(); }, 1500);
  window.ScanHistoryUI = { toggle, open, close, openMine, refresh };
})();
