/* scan-decide.js: lop quyet dinh cho man «So sanh phieu scan ↔ Google Sheet». Ham thuan: khong DOM, khong mang. */
(function (root) {
  'use strict';
  const CFG = {
    UI_T_CHAC: 90, UI_T_XEM: 70,          // >=90 Chac chan · 70-89 Nen xem lai · con lai/xung dot/nhieu ung vien: Thu cong
    MIN_SHOW: 25, MAX_SHOW: 5,            // ung vien hien thi: toi da 5, an diem thap
    AUTO_APPLY_ON: false, AUTO_APPLY_MIN: 95,   // «Tu ap dung khi do tin cay >= X»: mac dinh TAT
    LEARN_DECAY: 0.85, LEARN_MIN_COST: 0.1,     // moi lan nguoi dung xac nhan: chi phi *= 0.85, khong thap hon 0.1
    ACC_MIN_SAMPLE: 30, ACC_WARN_RATE: 0.95,
    BATCH_SIZE: 40, AI_MAX_TRY: 4, AI_BASE_MS: 3000
  };
  const LV = { chac: 'Chắc chắn', xem: 'Nên xem lại', thu_cong: 'Thủ công' };
  const BLOCK = ['XUNG_DOT', 'NHIEU_UNG_VIEN', 'BAT_DONG'];
  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const cfgOf = (c) => Object.assign({}, CFG, c || {});   // gop mac dinh luc doc: cau hinh cu van chay

  /* Muc tin cay theo nguong UI (cau hinh duoc). Xung dot / nhieu ung vien / bat dong → luon Thu cong. */
  function levelOf(dec, cfg) {
    cfg = cfgOf(cfg);
    if (!dec || dec.quyetDinh === 'KHONG_QUYET_DINH') return 'thu_cong';
    if ((dec.nhan || []).some((n) => BLOCK.indexOf(n) >= 0)) return 'thu_cong';
    const d = Number(dec.diem) || 0;
    const weak = (dec.bangChung || []).filter((e) => e.ketQua === 'KHOP').length <= 1 && (dec.nhan || []).indexOf('BIEN_LECH_1KT') < 0 && dec.quyetDinh === 'GAN_XE_CO' && d < 95;
    if (d >= cfg.UI_T_CHAC && !weak) return 'chac';
    if (d >= cfg.UI_T_XEM) return 'xem';
    return 'thu_cong';
  }
  const levelLabel = (k) => LV[k] || LV.thu_cong;

  /* Phieu → thong tin doi chieu. KHONG dung gia tri dien tu Sheet (datasetFill) lam khoa tim kiem (vong tron). */
  function ticketFromItem(it) {
    it = it || {}; const sd = it.scanData || {}, fill = it.datasetFill || {};
    const own = (k) => (fill[k] ? '' : (sd[k] || ''));
    return { id: it.id || '', bienSo: it.bienSoRaw || it.bienSo || '', soKhung: own('soKhung'), soMay: own('soMay'), cccd: sd.cccd || sd.partyCccd || '',
      chuXe: sd.tenDKX || sd.chuXe || sd.chuPhieu || '', nguoiSuDung: sd.nguoiDung || sd.partyTen || '', nguoiMua: sd.partyTen || '' };
  }
  function rowFromSheet(r, val) {
    val = val || ((row, k) => row && row[k]);
    return { id: r._rowId || r.id || r.bienSo, bienSo: val(r, 'bienSo') || '', soKhung: val(r, 'soKhung') || '', soMay: val(r, 'soMay') || '', cccd: val(r, 'cccd') || '',
      chuXe: val(r, 'chuXe') || '', nguoiSuDung: val(r, 'nguoiSuDungTen') || '' };
  }
  /* 3 trang thai: phieu khong ghi bien / doc khong chac / doc duoc */
  function plateReadStatus(it) {
    it = it || {}; const raw = String(it.bienSoRaw || '').trim(), sd = it.scanData || {};
    if (!raw && !it.bienSo) return 'khong_ghi';
    if (it.plateEdited) return 'doc_duoc';
    const flags = (it.layoutFlags || []).join(' ').toLowerCase();
    if (/bien|plate/.test(flags) && /(khong_chac|unsure|uncertain|mo|blur)/.test(flags)) return 'doc_khong_chac';
    if (typeof sd.conf === 'number' && sd.conf < 0.6) return 'doc_khong_chac';
    return 'doc_duoc';
  }
  const PLATE_STATUS_LABEL = { khong_ghi: 'Phiếu không ghi biển', doc_khong_chac: 'Biển đọc không chắc', doc_duoc: 'Biển đọc được' };

  /* To do dung ky tu lech: tra ve HTML da escape */
  function diffHtml(a, b, side) {
    const x = String(a == null ? '' : a), y = String(b == null ? '' : b), ux = x.toUpperCase().replace(/[^A-Z0-9]/g, ''), uy = y.toUpperCase().replace(/[^A-Z0-9]/g, '');
    const src = side === 'sheet' ? y : x;
    if (!x || !y || ux.length !== uy.length) return esc(src);
    let k = 0, out = '';
    for (const ch of src) {
      if (/[A-Za-z0-9]/.test(ch)) { out += (ux[k] !== uy[k]) ? '<mark class="rv-diff">' + esc(ch) + '</mark>' : esc(ch); k++; } else out += esc(ch);
    }
    return out;
  }
  /* Ung vien: toi da 5, co diem, giam dan, an diem thap */
  function topCandidates(dec, cfg) {
    cfg = cfgOf(cfg);
    return ((dec && dec.ungVien) || []).filter((u) => u.diem >= cfg.MIN_SHOW).sort((p, q) => q.diem - p.diem).slice(0, cfg.MAX_SHOW);
  }
  const ACTION_LABEL = { GAN_XE_CO: 'Gán vào xe có sẵn', XE_MOI: 'Ghi phiếu lạ mới (AL–AP)', KHONG_QUYET_DINH: 'Không quyết định được', TRUNG_PHIEU: 'Nghi trùng phiếu lạ khác' };

  /* MOT khoi quyet dinh duy nhat (thay 2 khoi mau thuan) */
  function decisionHtml(it, dec, opts) {
    opts = opts || {}; const cfg = cfgOf(opts.cfg), lv = levelOf(dec, cfg), ps = plateReadStatus(it), id = esc(it.id);
    const cands = topCandidates(dec, cfg), chips = (dec.lyDo || []).concat((dec.nhan || []).filter((n) => BLOCK.indexOf(n) >= 0 || n === 'KHONG_GHI_BIEN' || n === 'AI_CHUA_XU_LY').map((n) => ({ AI_CHUA_XU_LY: 'AI chưa kiểm — đang dùng quy tắc', XUNG_DOT: '⚠ Xung đột định danh', NHIEU_UNG_VIEN: '⚠ Nhiều ứng viên sát nhau', BAT_DONG: '⚠ AI bất đồng với quy tắc', KHONG_GHI_BIEN: 'Phiếu không ghi biển' }[n])));
    const bc = (dec.bangChung || []).filter((e) => e.phieu || e.sheet);
    const rows = bc.map((e) => '<tr class="rv-cmp-' + String(e.ketQua).toLowerCase() + '"><td>' + esc({ so_khung: 'Số khung', so_may: 'Số máy', cccd: 'CCCD', ten_chu: 'Chủ xe', nguoi_su_dung: 'Người sử dụng', bien_so: 'Biển số' }[e.loai] || e.loai) +
      '</td><td>' + (e.loai === 'bien_so' || e.loai === 'so_khung' || e.loai === 'so_may' ? diffHtml(e.phieu, e.sheet, 'phieu') : esc(e.phieu)) + '</td><td>' + (e.loai === 'bien_so' || e.loai === 'so_khung' || e.loai === 'so_may' ? diffHtml(e.phieu, e.sheet, 'sheet') : esc(e.sheet)) + '</td><td>' + esc(e.ketQua) + '</td></tr>').join('');
    const btn = (act, label, extra) => '<button type="button" class="btn btn-secondary btn-sm" data-act="' + act + '" data-id="' + id + '"' + (extra || '') + '>' + label + '</button>';
    const top = dec.idXe ? (cands.find((u) => u.id === dec.idXe) || {}) : {};
    const acts = [];
    if (dec.quyetDinh === 'GAN_XE_CO' && top.bienSo) acts.push(btn('dec-accept', '✅ Chấp nhận quyết định', ' data-plate="' + esc(top.bienSo) + '"'));
    if (dec.quyetDinh === 'XE_MOI') acts.push(btn('dec-accept', '✅ Chấp nhận: ghi phiếu lạ', ' data-new="1"'));
    acts.push(btn('dec-orphan', '🆕 Ghi phiếu lạ'), btn('dec-skip', '⏭ Bỏ qua'));
    return '<div class="rv-decision rv-lv-' + lv + '" data-id="' + id + '">' +
      '<div class="rv-dec-head"><span class="rv-conf" title="Độ tin cậy 0–100">' + Math.round(dec.diem) + '%</span> <b>' + levelLabel(lv) + '</b> · ' + esc(ACTION_LABEL[dec.quyetDinh] || '') + (top.bienSo ? ' <b>' + esc(top.bienSo) + '</b>' : '') +
      ' <span class="hint">· ' + esc(PLATE_STATUS_LABEL[ps]) + '</span></div>' +
      '<div class="rv-dec-chips">' + chips.map((c) => '<span class="rv-chip">' + esc(c) + '</span>').join(' ') + '</div>' +
      (rows ? '<table class="rv-cmp"><tr><th></th><th>📷 Phiếu</th><th>📋 Sheet</th><th></th></tr>' + rows + '</table>' : '') +
      (cands.length ? '<div class="rv-dec-cands"><span class="hint">Ứng viên khác (điểm cao → thấp):</span> ' + cands.map((u) => '<button type="button" class="btn btn-secondary btn-sm" data-act="dec-pick" data-id="' + id + '" data-plate="' + esc(u.bienSo) + '" title="' + esc((u.chip || []).join(', ')) + '">' + esc(u.bienSo) + (u.chuXe ? ' · ' + esc(u.chuXe) : '') + ' <b>' + u.diem + '</b></button>').join(' ') + '</div>' : '') +
      '<div class="rv-dec-fix"><label>Biển <input class="rv-edit" data-act="dec-fix-plate" data-id="' + id + '" value="' + esc(it.bienSoRaw || '') + '"></label> <label>Số khung <input class="rv-edit" data-act="dec-fix-khung" data-id="' + id + '" value="' + esc((it.scanData || {}).soKhung || '') + '"></label> <label>Số máy <input class="rv-edit" data-act="dec-fix-may" data-id="' + id + '" value="' + esc((it.scanData || {}).soMay || '') + '"></label> ' + btn('dec-refit', '🔁 Sửa số rồi khớp lại') + '</div>' +
      '<div class="rv-dec-acts">' + acts.join(' ') + '</div></div>';
  }

  /* ---------- bo nho nham lan (hoc tu nguoi dung) ---------- */
  // Khoa tong quat theo (truong, kieu lech): bienSo|sub|8>9 · tenChu|dau|a>ă · soKhung|ins|X · bienSo|swap|89 ...
  function newMemory() { return { v: 1, n: {}, by: {}, ver: 0 }; }
  const memKey = (field, kind, from, to) => field + '|' + kind + '|' + (kind === 'sub' ? [from, to].sort().join('>') : (from || '') + (to || ''));
  function learn(mem, rec) {
    const k = memKey(rec.field, rec.kind, rec.from, rec.to);
    mem.n[k] = (mem.n[k] || 0) + 1; mem.ver = (mem.ver || 0) + 1;
    if (rec.by) { mem.by[rec.by] = mem.by[rec.by] || {}; mem.by[rec.by][k] = (mem.by[rec.by][k] || 0) + 1; }
    return k;
  }
  // Tu 1 lan sua bien: tim cac ky tu khac nhau → danh sach ban ghi hoc
  function recordsFromEdit(field, before, after) {
    const a = String(before || '').toUpperCase().replace(/[^A-Z0-9]/g, ''), b = String(after || '').toUpperCase().replace(/[^A-Z0-9]/g, ''), out = [];
    if (a === b) return out;
    if (a.length === b.length) {
      const d = []; for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) d.push(i);
      if (d.length === 2 && d[1] === d[0] + 1 && a[d[0]] === b[d[1]] && a[d[1]] === b[d[0]]) return [{ field, kind: 'swap', from: a[d[0]], to: a[d[1]] }];
      d.forEach((i) => out.push({ field, kind: 'sub', from: a[i], to: b[i] }));
    } else if (a.length === b.length + 1) { for (let i = 0; i < a.length; i++) if (a.slice(0, i) + a.slice(i + 1) === b) { out.push({ field, kind: 'ins', from: a[i], to: '' }); break; } }
    else if (b.length === a.length + 1) { for (let i = 0; i < b.length; i++) if (b.slice(0, i) + b.slice(i + 1) === a) { out.push({ field, kind: 'ins', from: '', to: b[i] }); break; } }
    return out;
  }
  function costOf(mem, field, from, to, base, cfg, by) {
    cfg = cfgOf(cfg); const k = memKey(field, 'sub', from, to);
    const n = (by && mem.by[by] && mem.by[by][k]) || mem.n[k] || 0;
    return n ? Math.max(cfg.LEARN_MIN_COST, base * Math.pow(cfg.LEARN_DECAY, n)) : base;
  }
  const hookFor = (mem, cfg, by) => (x, y, base) => costOf(mem, 'bienSo', x, y, base, cfg, by);
  const exportMemory = (mem) => JSON.stringify(mem);
  function importMemory(txt) { try { const m = JSON.parse(txt); return (m && m.n) ? Object.assign(newMemory(), m) : newMemory(); } catch (e) { return newMemory(); } }
  const clearMemory = () => newMemory();

  /* ---------- «Ap dung cho N phieu tuong tu» (xem truoc, bo chon, hoan tac ca lo) ---------- */
  // pending: [{id, ticket, dec}]; rec: {kind:'sub', from, to, idXe?, soKhung?, soMay?}
  function similarTickets(pending, rec, selfId) {
    const out = [];
    (pending || []).forEach((p) => {
      if (p.id === selfId || !p.dec || (p.dec.nhan || []).indexOf('XUNG_DOT') >= 0) return;   // phieu xung dot KHONG dua vao ap dung hang loat
      const why = [];
      const d = (p.dec.bangChung || []).find((e) => e.loai === 'bien_so');
      if (rec.kind === 'sub' && d && d.chiTiet && d.chiTiet.length === 1 && [d.chiTiet[0].phieu, d.chiTiet[0].sheet].sort().join() === [rec.from, rec.to].sort().join()) why.push('Cùng cặp nhầm ' + rec.from + '↔' + rec.to);
      if (rec.idXe && p.dec.ungVien && p.dec.ungVien[0] && p.dec.ungVien[0].id === rec.idXe) why.push('Cùng ứng viên');
      if (rec.soKhung && p.ticket && p.ticket.soKhung && p.ticket.soKhung === rec.soKhung) why.push('Cùng số khung');
      if (rec.soMay && p.ticket && p.ticket.soMay && p.ticket.soMay === rec.soMay) why.push('Cùng số máy');
      if (why.length) out.push({ id: p.id, why, checked: true });
    });
    return out;
  }
  // lo ap dung: luu truoc/sau de hoan tac ca lo bang 1 buoc «Quay lai buoc truoc»
  function makeBatch(label, entries) { return { label, at: Date.now(), changes: entries.map((e) => ({ id: e.id, before: e.before, after: e.after })) }; }
  const undoBatch = (b) => b.changes.map((c) => ({ id: c.id, restore: c.before }));

  /* ---------- loc / sap xep / dem ---------- */
  function rec(entry, cfg) {
    const dec = entry.dec || {}, lv = levelOf(dec, cfg), n = dec.nhan || [], ma = dec.lyDoMa || '';
    const reasons = [];
    if (n.indexOf('XUNG_DOT') >= 0) reasons.push('xung_dot'); if (n.indexOf('NHIEU_UNG_VIEN') >= 0) reasons.push('nhieu_ung_vien');
    if (entry.plateStatus === 'khong_ghi') reasons.push('khong_ghi_bien'); if (n.indexOf('BIEN_LECH_1KT') >= 0 || (dec.lyDo || []).some((x) => /lệch/.test(x))) reasons.push('lech_ky_tu');
    if ((dec.bangChung || []).some((e) => (e.loai === 'so_khung' || e.loai === 'so_may') && e.ketQua === 'KHOP')) reasons.push('trung_khung_may');
    if (ma === 'BAT_DONG') reasons.push('bat_dong');
    return { lv, reasons };
  }
  function passes(entry, f, cfg) {
    f = f || {}; const d = entry.dec || {}, r = rec(entry, cfg), t = entry.ticket || {};
    if (f.minDiem != null && d.diem < f.minDiem) return false; if (f.maxDiem != null && d.diem > f.maxDiem) return false;
    if (f.loai && f.loai !== 'all' && d.quyetDinh !== f.loai) return false;
    if (f.muc && f.muc !== 'all' && r.lv !== f.muc) return false;
    if (f.ly && f.ly !== 'all' && r.reasons.indexOf(f.ly) < 0) return false;
    if (f.nguon && f.nguon !== 'all' && (entry.nguon || 'quy_tac') !== f.nguon) return false;
    if (f.trangThai && f.trangThai !== 'all' && (entry.trangThai || 'chua_xem') !== f.trangThai) return false;
    if (f.coBien === true && !t.bienSo) return false; if (f.coBien === false && t.bienSo) return false;
    const hasKM = !!(t.soKhung || t.soMay);
    if (f.coKhungMay === true && !hasKM) return false; if (f.coKhungMay === false && hasKM) return false;
    return true;
  }
  const filterEntries = (list, f, cfg) => list.filter((e) => passes(e, f, cfg));
  const sortByConf = (list, dir) => list.slice().sort((a, b) => ((a.dec.diem || 0) - (b.dec.diem || 0)) * (dir === 'desc' ? -1 : 1));
  // dem so luong canh moi lua chon loc (de hien «Thu cong (123)»)
  function countOptions(list, key, values, f, cfg) {
    const out = {}; values.forEach((v) => { out[v] = list.filter((e) => passes(e, Object.assign({}, f, { [key]: v }), cfg)).length; }); return out;
  }
  const FILTER_KEY = 'scanDecideFilter.v1';
  const saveFilter = (store, f) => { try { store.setItem(FILTER_KEY, JSON.stringify(f || {})); } catch (e) { /* bo qua */ } };
  const loadFilter = (store) => { try { return JSON.parse(store.getItem(FILTER_KEY)) || {}; } catch (e) { return {}; } };
  function stepIndex(list, curId, dir) { if (!list.length) return -1; const i = list.findIndex((e) => e.id === curId); return i < 0 ? 0 : (i + (dir < 0 ? -1 : 1) + list.length) % list.length; }

  /* ---------- do chinh xac thuc te ---------- */
  // records: [{diem, dung}] — dung = nguoi dung duyet/giu nguyen quyet dinh (true) hay phai sua (false)
  function accuracyBands(records, cfg) {
    cfg = cfgOf(cfg);
    const bands = [{ k: '>=90', test: (d) => d >= cfg.UI_T_CHAC }, { k: '70-89', test: (d) => d >= cfg.UI_T_XEM && d < cfg.UI_T_CHAC }, { k: '<70', test: (d) => d < cfg.UI_T_XEM }];
    const rows = bands.map((b) => { const m = (records || []).filter((r) => b.test(r.diem)), ok = m.filter((r) => r.dung).length; return { band: b.k, n: m.length, dung: ok, ty_le: m.length >= cfg.ACC_MIN_SAMPLE ? ok / m.length : null, du_mau: m.length >= cfg.ACC_MIN_SAMPLE }; });
    const top = rows[0], goiY = (top.du_mau && top.ty_le < cfg.ACC_WARN_RATE) ? 'Khoảng ≥' + cfg.UI_T_CHAC + ' chỉ đúng ' + Math.round(top.ty_le * 100) + '% — nên nâng ngưỡng «Chắc chắn».' : '';
    return { rows, goiY };
  }
  const accuracyText = (r) => r.du_mau ? Math.round(r.ty_le * 1000) / 10 + '% (' + r.dung + '/' + r.n + ')' : 'chưa đủ mẫu (n=' + r.n + ')';

  /* ---------- cache theo (ma phieu + phien ban du lieu Sheet + phien ban bo nho nham) ---------- */
  const cacheKey = (ticketId, sheetVer, memVer) => ticketId + '#' + sheetVer + '#' + memVer;
  /* ---------- ra soat nen theo lo: tien do, tam dung/dung, tom tat ---------- */
  function newScan(list) { return { list, i: 0, paused: false, stopped: false, done: false, sum: { rat_chac: 0, chac: 0, xem: 0, thu_cong: 0, xung_dot: 0, loi: 0 } }; }
  async function runScan(st, decideFn, cfg, hooks) {
    cfg = cfgOf(cfg); hooks = hooks || {}; const wait = hooks.wait || ((ms) => new Promise((r) => setTimeout(r, ms)));
    while (st.i < st.list.length && !st.stopped) {
      if (st.paused) { await wait(200); continue; }
      const end = Math.min(st.list.length, st.i + cfg.BATCH_SIZE);
      for (; st.i < end; st.i++) {
        try {
          const e = st.list[st.i], d = hooks.cache && hooks.cache.get ? hooks.cache.get(e) : null, dec = d || decideFn(e);
          if (!d && hooks.cache && hooks.cache.set) hooks.cache.set(e, dec);
          const lv = levelOf(dec, cfg); st.sum[lv === 'chac' && dec.diem >= 95 ? 'rat_chac' : lv]++; if ((dec.nhan || []).indexOf('XUNG_DOT') >= 0) st.sum.xung_dot++;
          if (hooks.onResult) hooks.onResult(e, dec);
        } catch (err) { st.sum.loi++; }
      }
      if (hooks.onProgress) hooks.onProgress(st.i, st.list.length);
      await wait(0);          // nhuong luong chinh: giao dien khong do
    }
    st.done = st.i >= st.list.length; return st;
  }
  /* ---------- hang doi AI: thu lai lui dan, khong chan, phieu van duoc xu ly bang quy tac ---------- */
  function newAiQueue(callFn, cfg, wait) {
    cfg = cfgOf(cfg); wait = wait || ((ms) => new Promise((r) => setTimeout(r, ms)));
    const q = { status: {}, async run(id, payload) {
      for (let k = 1; k <= cfg.AI_MAX_TRY; k++) {
        q.status[id] = { state: 'dang_cho', lan: k, tong: cfg.AI_MAX_TRY };
        try { const r = await callFn(payload); q.status[id] = { state: 'xong' }; return r; }
        catch (e) { if (k === cfg.AI_MAX_TRY) break; const ms = cfg.AI_BASE_MS * Math.pow(2, k - 1); q.status[id] = { state: 'cho_thu_lai', lan: k, tong: cfg.AI_MAX_TRY, saoMs: ms }; await wait(ms); }
      }
      q.status[id] = { state: 'ai_chua_kiem' }; return null;     // null → combineAi gan nhan AI_CHUA_XU_LY
    } };
    return q;
  }
  /* ---------- an toan khi ghi ---------- */
  function mayAutoApply(dec, settings, cfg) {
    cfg = cfgOf(cfg); settings = settings || {};
    if (!settings.quickApply) return false;                                  // «Xac nhan nhanh = ap dung luon» phai BAT
    if (levelOf(dec, cfg) !== 'chac' || dec.diem < 90) return false;       // chi muc «Chac chan»
    if (!settings.autoApplyOn) return false;
    return dec.diem >= (settings.autoApplyMin || cfg.AUTO_APPLY_MIN);
  }
  const logEntry = (it, before, after, nguon) => ({ id: it.id, before, after, nguon: nguon || 'nguoi_dung', at: new Date().toISOString() });

  const api = { CFG, levelOf, levelLabel, ticketFromItem, rowFromSheet, plateReadStatus, PLATE_STATUS_LABEL, diffHtml, topCandidates, decisionHtml,
    newMemory, learn, recordsFromEdit, costOf, hookFor, exportMemory, importMemory, clearMemory, similarTickets, makeBatch, undoBatch,
    passes, filterEntries, sortByConf, countOptions, saveFilter, loadFilter, stepIndex, accuracyBands, accuracyText, cacheKey, newScan, runScan, newAiQueue, mayAutoApply, logEntry };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.ScanDecide = api;
})(typeof self !== 'undefined' ? self : this);
