/* scan-match.js: so khop + quyet dinh phieu la bang luat. Ham thuan: khong AI, khong mang, khong DOM. */
(function (root) {
  'use strict';
  const CFG = {
    RULE_VERSION: 1,
    T_RAT_CHAC: 95, T_CHAC: 80, T_CAN_XEM: 60,      // 4 muc tin cay (diem)
    NEAR_COST: 1.2, COST_CONFUSABLE: 0.4, COST_SWAP: 0.6,
    TIE_GAP: 10, MAX_CAND: 5,
    GAN_R1: 97, GAN_R1_KHAC_CHU: 88, GAN_R2: 90, GAN_R3: 88, GAN_R4: 76,
    XE_MOI_FULL_ID: 96, XE_MOI_ONE_ID: 86, XE_MOI_NO_ID: 78, XE_MOI_R8: 88,
    AI_CAP_UNDECIDED: 79,
    GAN_R3A: 91, GAN_R3A_CCCD: 94, XE_MOI_NO_PLATE_CAP: 78
  };
  const CONF = { O: '0', Q: '0', D: '0', I: '1', L: '1', S: '5', B: '8', Z: '2', G: '6' };

  /* ---------- so khung / so may ---------- */
  function normId(s) {
    let t = String(s == null ? '' : s).toUpperCase().replace(/[\s.\-_\/]/g, '').replace(/[*#]/g, '?');
    t = t.replace(/[^A-Z0-9?]/g, '');
    return t.replace(/[OQDILSBZG]/g, (c) => CONF[c]);
  }
  function lev(a, b) {
    const m = a.length, n = b.length, d = [];
    for (let i = 0; i <= m; i++) { d.push([i]); }
    for (let j = 1; j <= n; j++) d[0][j] = j;
    for (let i = 1; i <= m; i++) for (let j = 1; j <= n; j++)
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    return d[m][n];
  }
  function isCompleteId(s) { const k = normId(s); return k.length >= 8 && k.indexOf('?') < 0; }
  // 'MATCH' | 'DIFF' | 'UNKNOWN'. Ky tu '?' (khong doc ro) KHONG tinh la sai.
  function compareId(a, b) {
    const x = normId(a), y = normId(b);
    if (!x || !y) return 'UNKNOWN';
    if (x.indexOf('?') >= 0 || y.indexOf('?') >= 0) {
      if (x.length !== y.length) return 'UNKNOWN';
      let known = 0, bad = 0;
      for (let i = 0; i < x.length; i++) { if (x[i] === '?' || y[i] === '?') continue; known++; if (x[i] !== y[i]) bad++; }
      return (known >= 6 && bad === 0) ? 'MATCH' : 'UNKNOWN';
    }
    if (x === y) return 'MATCH';
    const mn = Math.min(x.length, y.length);
    if (mn >= 8 && x.slice(-6) === y.slice(-6)) return 'MATCH';
    const d = lev(x, y);
    if (d <= 1 && mn >= 8) return 'MATCH';
    if (d >= 3) return 'DIFF';
    return 'UNKNOWN';
  }

  /* ---------- CCCD / CMND: so chinh xac tung chu so, cho phep '?' ---------- */
  function normCccd(s) {
    let t = String(s == null ? '' : s).replace(/[*#]/g, '?').replace(/[^0-9?]/g, '');
    if (t.length === 11) t = '0' + t;                 // CCCD bi mat so 0 dau
    return t;
  }
  function compareCccd(a, b) {
    const x = normCccd(a), y = normCccd(b);
    if (!x || !y || x.length !== y.length) return 'UNKNOWN';
    let known = 0, bad = 0;
    for (let i = 0; i < x.length; i++) { if (x[i] === '?' || y[i] === '?') continue; known++; if (x[i] !== y[i]) bad++; }
    if (bad > 0) return 'DIFF';
    return known >= 9 ? 'MATCH' : 'UNKNOWN';
  }

  /* ---------- ten ---------- */
  function stripVi(s) { return String(s == null ? '' : s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D'); }
  function nameTokens(s) {
    let t = stripVi(s).toUpperCase();
    t = t.replace(/\(\s*(DA\s+)?CHET\s*\)/g, ' ').replace(/\s*[-–]\s*\d{4}\s*$/, ' ').replace(/[^A-Z\s]/g, ' ');
    return t.split(/\s+/).filter(Boolean);
  }
  const RANK = { exact: 4, norm: 3, near: 2, diff: 1, unknown: 0 };
  // level: exact (giong het) | norm (khop sau chuan hoa / dao thu tu) | near (gan giong, co ti le) | diff | unknown
  function compareName(a, b) {
    const ta = nameTokens(a), tb = nameTokens(b);
    if (!ta.length || !tb.length) return { level: 'unknown', ratio: 0 };
    const rawA = String(a).trim().replace(/\s+/g, ' ').toUpperCase(), rawB = String(b).trim().replace(/\s+/g, ' ').toUpperCase();
    if (rawA === rawB) return { level: 'exact', ratio: 1 };
    const ja = ta.join(' '), jb = tb.join(' ');
    if (ja === jb || ta.slice().sort().join(' ') === tb.slice().sort().join(' ')) return { level: 'norm', ratio: 1 };
    const sb = new Set(tb); let n = 0; ta.forEach((w) => { if (sb.has(w)) n++; });
    const ratio = n / Math.max(ta.length, tb.length);
    if (ta[ta.length - 1] === tb[tb.length - 1] && ratio >= 0.66) return { level: 'near', ratio };
    const lr = 1 - lev(ja, jb) / Math.max(ja.length, jb.length);
    if (lr >= 0.85) return { level: 'near', ratio: lr };
    return { level: 'diff', ratio };
  }
  function bestName(t, row) {
    const A = [t.chuXe, t.nguoiSuDung, t.nguoiMua].filter((x) => nameTokens(x).length);
    const B = [row.chuXe, row.nguoiSuDung].filter((x) => nameTokens(x).length);
    let best = { level: 'unknown', rank: 0, ratio: 0, a: '', b: '' };
    A.forEach((a) => B.forEach((b) => {
      const r = compareName(a, b), rk = RANK[r.level];
      if (rk > best.rank || (rk === best.rank && r.ratio > best.ratio)) best = { level: r.level, rank: rk, ratio: r.ratio, a, b };
    }));
    return best;
  }

  /* ---------- bien so ---------- */
  function normPlate(s) { return String(s == null ? '' : s).toUpperCase().replace(/[^A-Z0-9]/g, ''); }
  function parsePlate(s) {
    const n = normPlate(s), m = /^(\d{2})([A-Z]{1,2}\d?)(\d{4,5})$/.exec(n);
    return m ? { norm: n, province: m[1], series: m[2], num: m[3], valid: true } : { norm: n, valid: false };
  }
  const SUBS = {};
  ['89', '83', '06', '17', '56', '27', '49', '0O', '0D', '0Q', '1I', '8B', '5S', '2Z', '6G'].forEach((p) => { SUBS[p[0] + p[1]] = 1; SUBS[p[1] + p[0]] = 1; });
  let costHook = null;   // (x, y) => so | undefined: bo nho nham lan cua nguoi dung ha chi phi cap ky tu da hoc
  function setCostHook(fn) { costHook = typeof fn === 'function' ? fn : null; }
  function subCost(x, y) {
    if (x === y) return 0;
    const base = SUBS[x + y] ? CFG.COST_CONFUSABLE : 1;
    if (!costHook) return base;
    const h = costHook(x, y, base);
    return (typeof h === 'number' && h >= 0 && h < base) ? h : base;
  }
  // Khoang cach soan thao co trong so: nham khi doc tay 0.4, hoan vi ke nhau 0.6, con lai 1
  function plateCost(a, b) {
    a = normPlate(a); b = normPlate(b);
    const m = a.length, n = b.length, d = [];
    for (let i = 0; i <= m; i++) { d.push([i]); }
    for (let j = 1; j <= n; j++) d[0][j] = j;
    for (let i = 1; i <= m; i++) for (let j = 1; j <= n; j++) {
      let v = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + subCost(a[i - 1], b[j - 1]));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1] && a[i - 1] !== b[j - 1]) v = Math.min(v, d[i - 2][j - 2] + CFG.COST_SWAP);
      d[i][j] = v;
    }
    return Math.round(d[m][n] * 1000) / 1000;
  }
  function plateNear(a, b) {
    const x = normPlate(a), y = normPlate(b);
    if (x.length < 6 || y.length < 6 || x === y || x.slice(0, 2) !== y.slice(0, 2)) return false;
    return plateCost(x, y) <= CFG.NEAR_COST + 1e-9;
  }
  // Chi tiet cac ky tu lech (cung do dai): [{pos, phieu, sheet, nham}] — nham = thuoc cap nham do doc tay/OCR
  function plateDiffs(a, b) {
    const x = normPlate(a), y = normPlate(b), out = [];
    if (x.length !== y.length) return out;
    for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) out.push({ pos: i, phieu: x[i], sheet: y[i], nham: !!SUBS[x[i] + y[i]] || subCost(x[i], y[i]) < 1 });
    return out;
  }
  function pairLabel(x, y) { return [x, y].sort().join('↔'); }
  function diffPositions(a, b) {
    const x = String(a || ''), y = String(b || ''), out = [];
    for (let i = 0; i < Math.max(x.length, y.length); i++) if (x[i] !== y[i]) out.push(i);
    return out;
  }

  /* ---------- chi muc ---------- */
  function add(m, k, i) { if (!k) return; let a = m.get(k); if (!a) { a = []; m.set(k, a); } a.push(i); }
  function delKeys(k) { const o = []; for (let i = 0; i < k.length; i++) o.push(k.slice(0, i) + k.slice(i + 1)); return o; }
  function swapKeys(k) { const o = []; for (let i = 0; i < k.length - 1; i++) if (k[i] !== k[i + 1]) o.push(k.slice(0, i) + k[i + 1] + k[i] + k.slice(i + 2)); return o; }
  function newIdMap() { return { eq: new Map(), del: new Map(), tail: new Map() }; }
  function idAdd(m, raw, i) {
    const k = normId(raw); if (!k || k.indexOf('?') >= 0) return;
    add(m.eq, k, i);
    if (k.length >= 8) { delKeys(k).forEach((d) => add(m.del, d, i)); add(m.tail, k.slice(-6), i); }
  }
  function grab(map, key, S) { const a = map.get(key); if (a) for (let i = 0; i < a.length; i++) S.add(a[i]); }
  function idLookup(m, raw, S) {
    const q = normId(raw); if (!q) return;
    if (q.indexOf('?') < 0) { grab(m.eq, q, S); grab(m.del, q, S); delKeys(q).forEach((d) => { grab(m.eq, d, S); grab(m.del, d, S); }); }
    if (q.length >= 8) { const tl = q.slice(-6); if (tl.indexOf('?') < 0) grab(m.tail, tl, S); }
  }
  // rows: [{id, bienSo, soKhung, soMay, cccd, chuXe, nguoiSuDung}] (da gop ca du lieu treo). opts: {asOf, pending}
  function buildIndex(rows, opts) {
    opts = opts || {};
    const idx = { rows: rows || [], asOf: opts.asOf || null, pending: opts.pending || 0, builtAt: Date.now(),
      chassis: newIdMap(), engine: newIdMap(), cccd: new Map(), nameKey: new Map(), last: new Map(), plate: { eq: new Map(), del: new Map() } };
    idx.rows.forEach((r, i) => {
      idAdd(idx.chassis, r.soKhung, i); idAdd(idx.engine, r.soMay, i);
      const c = normCccd(r.cccd); if (c.length >= 9 && c.indexOf('?') < 0) add(idx.cccd, c, i);
      [r.chuXe, r.nguoiSuDung].forEach((n) => { const tk = nameTokens(n); if (!tk.length) return; add(idx.nameKey, tk.slice().sort().join(' '), i); add(idx.last, tk[tk.length - 1], i); });
      const p = normPlate(r.bienSo);
      if (p.length >= 6) { add(idx.plate.eq, p, i); delKeys(p).forEach((d) => add(idx.plate.del, d, i)); }
    });
    return idx;
  }
  function candidateIdx(t, idx) {
    const S = new Set();
    idLookup(idx.chassis, t.soKhung, S); idLookup(idx.engine, t.soMay, S);
    const c = normCccd(t.cccd); if (c.length >= 9 && c.indexOf('?') < 0) grab(idx.cccd, c, S);
    [t.chuXe, t.nguoiSuDung].forEach((n) => {
      const tk = nameTokens(n); if (!tk.length) return;
      grab(idx.nameKey, tk.slice().sort().join(' '), S); grab(idx.last, tk[tk.length - 1], S);
    });
    const q = normPlate(t.bienSo);
    if (q.length >= 6) {
      grab(idx.plate.eq, q, S); grab(idx.plate.del, q, S);
      delKeys(q).forEach((d) => { grab(idx.plate.eq, d, S); grab(idx.plate.del, d, S); });
      swapKeys(q).forEach((s) => grab(idx.plate.eq, s, S));
    }
    return S;
  }

  /* ---------- doi chieu 1 xe ung vien ---------- */
  const KQ = { MATCH: 'KHOP', DIFF: 'KHAC', UNKNOWN: 'THIEU' };
  function evalCand(t, row) {
    const K = compareId(t.soKhung, row.soKhung), M = compareId(t.soMay, row.soMay), C = compareCccd(t.cccd, row.cccd);
    const nm = bestName(t, row);
    const pt = parsePlate(t.bienSo), pr = parsePlate(row.bienSo);
    const same = !!pt.norm && pt.norm === pr.norm;
    const cost = (pt.norm && pr.norm) ? plateCost(pt.norm, pr.norm) : 99;
    const near = !same && plateNear(pt.norm, pr.norm);
    const chips = [];
    let s = 0;
    if (K === 'MATCH') { s += 45; chips.push('Khớp số khung'); } else if (K === 'DIFF') { s -= 40; chips.push('Số khung khác'); }
    if (M === 'MATCH') { s += 35; chips.push('Khớp số máy'); } else if (M === 'DIFF') { s -= 30; chips.push('Số máy khác'); }
    if (C === 'MATCH') { s += 30; chips.push('Khớp CCCD'); } else if (C === 'DIFF') { s -= 30; chips.push('CCCD khác'); }
    if (nm.rank >= 3) { s += 20; chips.push('Tên khớp'); } else if (nm.rank === 2) { s += 10; chips.push('Tên gần giống'); }
    const pd = (pt.norm && pr.norm && !same) ? plateDiffs(pt.norm, pr.norm) : [];
    const oneConf = !!near && pd.length === 1 && pd[0].nham;
    if (same) { s += 15; chips.push('Biển trùng'); }
    else if (near) { s += oneConf ? 25 : 10; chips.push(oneConf ? 'Biển lệch 1 ký tự (' + pairLabel(pd[0].phieu, pd[0].sheet) + ')' : 'Biển lệch nhẹ (' + cost + ')'); }
    const ev = [
      { loai: 'so_khung', ketQua: KQ[K], phieu: t.soKhung || '', sheet: row.soKhung || '', trongSo: 45 },
      { loai: 'so_may', ketQua: KQ[M], phieu: t.soMay || '', sheet: row.soMay || '', trongSo: 35 },
      { loai: 'cccd', ketQua: KQ[C], phieu: t.cccd || '', sheet: row.cccd || '', trongSo: 30 },
      { loai: 'ten_chu', ketQua: nm.rank >= 3 ? 'KHOP' : (nm.rank === 2 ? 'GAN' : (nm.rank === 1 ? 'KHAC' : 'THIEU')), phieu: nm.a || t.chuXe || '', sheet: nm.b || row.chuXe || '', trongSo: 20 },
      { loai: 'nguoi_su_dung', ketQua: nameTokens(t.nguoiSuDung).length && nameTokens(row.nguoiSuDung).length ? (RANK[compareName(t.nguoiSuDung, row.nguoiSuDung).level] >= 3 ? 'KHOP' : 'KHAC') : 'THIEU', phieu: t.nguoiSuDung || '', sheet: row.nguoiSuDung || '', trongSo: 10 },
      { loai: 'bien_so', ketQua: !pt.norm ? 'THIEU' : (same ? 'KHOP' : (near ? 'GAN' : 'KHAC')), phieu: t.bienSo || '', sheet: row.bienSo || '', trongSo: 15,
        lech: (pt.norm && pr.norm && pt.norm.length === pr.norm.length) ? diffPositions(pt.norm, pr.norm) : [], chiTiet: pd }
    ];
    return { row, K, M, C, nameRank: nm.rank, nameLevel: nm.level, same, near, oneConf, plateDiffs: pd, plateOk: same || near, cost,
      score: Math.max(0, Math.min(100, s)), chips, bangChung: ev,
      hasEvidence: K === 'MATCH' || M === 'MATCH' || C === 'MATCH' || nm.rank >= 2 || same || near };
  }

  function mucOf(d) { return d >= CFG.T_RAT_CHAC ? 'rat_chac' : (d >= CFG.T_CHAC ? 'chac' : (d >= CFG.T_CAN_XEM ? 'can_xem' : 'khong_chac')); }

  function decide(t, idx, ctx) {
    ctx = ctx || {};
    t = Object.assign({ id: '', bienSo: '', soKhung: '', soMay: '', cccd: '', chuXe: '', nguoiSuDung: '' }, t);
    const pt = parsePlate(t.bienSo);
    const evs = [];
    candidateIdx(t, idx).forEach((i) => { const e = evalCand(t, idx.rows[i]); if (e.hasEvidence) evs.push(e); });
    evs.sort((a, b) => b.score - a.score);
    const ungVien = evs.slice(0, CFG.MAX_CAND).map((e) => ({ id: e.row.id, bienSo: e.row.bienSo, chuXe: e.row.chuXe, diem: e.score, chip: e.chips }));

    function out(quyetDinh, diem, lyDoMa, lyDo, e, nhan) {
      let qd = quyetDinh, ma = lyDoMa || '';
      if (qd !== 'KHONG_QUYET_DINH' && diem < CFG.T_CAN_XEM) { qd = 'KHONG_QUYET_DINH'; ma = 'THIEU_DU_LIEU'; }
      return { quyetDinh: qd, diem, mucTin: mucOf(diem), lyDoMa: ma, lyDo: (lyDo || []).slice(0, 3),
        idXe: (qd === 'GAN_XE_CO' && e) ? e.row.id : null, bangChung: e ? e.bangChung : [], ungVien,
        nhan: nhan || [], phienBanQuyTac: CFG.RULE_VERSION };
    }
    const gan = [], conflicts = [], dropped = [], resid = [];
    evs.forEach((e) => {
      const km = e.K === 'MATCH', mm = e.M === 'MATCH', kd = e.K === 'DIFF', md = e.M === 'DIFF';
      if ((km && md) || (mm && kd)) { conflicts.push({ e, why: 'Số khung và số máy mâu thuẫn nhau khi đối chiếu xe ' + e.row.bienSo }); return; }
      if (kd || md) {
        if (e.same) conflicts.push({ e, why: 'Cùng biển ' + e.row.bienSo + ' nhưng ' + (kd ? 'số khung' : 'số máy') + ' trên phiếu khác Sheet' });
        else if (e.C === 'MATCH' && e.nameRank >= 2) conflicts.push({ e, why: 'Số khung/số máy khác nhưng CCCD và tên khớp xe ' + e.row.bienSo });
        else dropped.push(e);
        return;
      }
      if (km && mm) {
        const nhan = [];
        let sc = CFG.GAN_R1;
        if (e.nameRank === 1) { sc = CFG.GAN_R1_KHAC_CHU; nhan.push('KHAC_CHU'); }
        if (!e.same) nhan.push('BIEN_KHAC');
        gan.push({ e, score: sc, nhan, ly: ['Khớp cả số khung và số máy với xe ' + e.row.bienSo].concat(nhan.indexOf('KHAC_CHU') >= 0 ? ['Tên chủ khác (có thể đổi chủ)'] : []) });
        return;
      }
      if (km || mm) { gan.push({ e, score: CFG.GAN_R2, nhan: [], ly: ['Khớp ' + (km ? 'số khung' : 'số máy') + ', ' + (km ? 'số máy' : 'số khung') + ' chưa rõ'] }); return; }
      if (e.C === 'DIFF') { conflicts.push({ e, why: 'CCCD khác xe ' + e.row.bienSo }); return; }
      if (e.nameRank >= 3 && e.oneConf) {
        const d1 = e.plateDiffs[0];
        gan.push({ e, score: e.C === 'MATCH' ? CFG.GAN_R3A_CCCD : CFG.GAN_R3A, nhan: ['BIEN_LECH_1KT'], ly: ['Biển lệch 1 ký tự (' + pairLabel(d1.phieu, d1.sheet) + ')', 'Trùng tên chủ'].concat(e.C === 'MATCH' ? ['Khớp CCCD'] : []) });
        return;
      }
      if (e.C === 'MATCH' && e.nameRank >= 3 && e.plateOk) { gan.push({ e, score: CFG.GAN_R3, nhan: [], ly: ['CCCD khớp, tên khớp, biển lệch nhẹ'] }); return; }
      if (e.C === 'MATCH' && e.plateOk) { gan.push({ e, score: CFG.GAN_R4, nhan: ['TEN_KHAC'], ly: ['CCCD khớp, biển gần giống, tên khác'] }); return; }
      if (e.nameRank >= 2 && e.plateOk) { gan.push({ e, score: CFG.GAN_R4, nhan: [], ly: ['Tên khớp, biển gần giống, chưa có số khung/số máy để xác nhận'] }); return; }
      if (e.nameRank >= 2 || e.C === 'MATCH') { resid.push({ e, kind: 'R8' }); return; }
      if (e.plateOk) { resid.push({ e, kind: 'R5' }); return; }
    });

    if (gan.length) {
      gan.sort((a, b) => b.score - a.score || b.e.score - a.e.score);
      const cx = conflicts.find((c) => c.e.same && c.e.row.id !== gan[0].e.row.id);
      if (cx) return out('KHONG_QUYET_DINH', 45, 'XUNG_DOT', ['Biển khớp xe ' + cx.e.row.bienSo + ' nhưng số khung/số máy khớp xe ' + gan[0].e.row.bienSo], gan[0].e, ['XUNG_DOT']);
      if (gan.length > 1 && gan[0].score - gan[1].score < CFG.TIE_GAP) {
        return out('KHONG_QUYET_DINH', Math.min(55, gan[0].score - 30), 'NHIEU_UNG_VIEN',
          ['Có ' + gan.length + ' xe điểm ngang nhau: ' + gan.slice(0, 3).map((g) => g.e.row.bienSo).join(', ')], gan[0].e, ['NHIEU_UNG_VIEN']);
      }
      const top = gan[0], rid = top.e.row.id, taken = ctx.taken && ctx.taken[rid];
      if (taken && taken.ticketId !== t.id && compareId(taken.soKhung, t.soKhung) === 'DIFF')
        return out('KHONG_QUYET_DINH', 45, 'XUNG_DOT', ['Xe ' + top.e.row.bienSo + ' đã gắn với phiếu khác có số khung khác'], top.e, ['XUNG_DOT']);
      if (ctx.siblingTaken && ctx.siblingTaken.has && ctx.siblingTaken.has(rid))
        return out('KHONG_QUYET_DINH', 45, 'XUNG_DOT', ['Xe khác cùng phiếu đã gán vào xe ' + top.e.row.bienSo], top.e, ['XUNG_DOT']);
      return out('GAN_XE_CO', top.score, '', top.ly, top.e, top.nhan);
    }
    if (conflicts.length) return out('KHONG_QUYET_DINH', 45, 'XUNG_DOT', [conflicts[0].why], conflicts[0].e, ['XUNG_DOT']);
    const r8 = resid.filter((r) => r.kind === 'R8');
    if (r8.length) {
      const cars = r8.map((r) => r.e.row.bienSo).join(', ');
      return out('KHONG_QUYET_DINH', 50, 'CHU_DA_CO_XE_KHAC', ['Chủ/CCCD khớp nhưng biển khác xa. Chủ đang có xe: ' + cars, 'Thiếu số khung/số máy để phân biệt'], r8[0].e, ['CHU_DA_CO_XE_KHAC']);
    }
    if (resid.length) return out('KHONG_QUYET_DINH', 45, 'THIEU_DU_LIEU', ['Chỉ có biển gần giống, tên khác, không có khung/máy/CCCD khớp'], resid[0].e, ['CHI_KHOP_BIEN']);

    // Trung phieu la khac
    const dup = (ctx.strangers || []).filter((s) => s && s.id !== t.id && ((pt.norm && normPlate(s.bienSo) === pt.norm) || compareId(t.soKhung, s.soKhung) === 'MATCH' || compareId(t.soMay, s.soMay) === 'MATCH'));
    if (dup.length) {
      const byId = dup.some((s) => compareId(t.soKhung, s.soKhung) === 'MATCH' || compareId(t.soMay, s.soMay) === 'MATCH');
      const r = out('TRUNG_PHIEU', byId ? 95 : 85, '', ['Trùng phiếu lạ khác: ' + dup.slice(0, 3).map((s) => s.bienSo || s.id).join(', '), 'Chỉ gợi ý gộp, không tự xoá'], null, ['NGHI_TRUNG']);
      r.trungVoi = dup.map((s) => s.id);
      return r;
    }
    const hasName = nameTokens(t.chuXe).length || nameTokens(t.nguoiSuDung).length;
    const khongBien = !pt.norm;   // phieu khong ghi bien: KHONG dung bien AI doan lam khoa, da tim theo khung/may/ten o tren
    if (!hasName || (!pt.valid && !khongBien)) return out('KHONG_QUYET_DINH', 40, 'THIEU_DU_LIEU', [!hasName ? 'Thiếu tên chủ' : 'Biển số không đúng cấu trúc'], null, []);
    const fk = isCompleteId(t.soKhung), fm = isCompleteId(t.soMay);
    let d = (fk && fm) ? CFG.XE_MOI_FULL_ID : ((fk || fm) ? CFG.XE_MOI_ONE_ID : CFG.XE_MOI_NO_ID);
    const ly = [(fk && fm) ? 'Số khung và số máy đầy đủ, không có trong danh sách' : ((fk || fm) ? 'Một số định danh đầy đủ, không có trong danh sách' : 'Không có bằng chứng trùng xe nào trong danh sách; phiếu thiếu số khung/số máy')];
    if (dropped.some((e) => e.nameRank >= 2)) { d = Math.max(d, CFG.XE_MOI_R8); ly.push('Trùng tên chủ với xe khác nhưng số khung/số máy khác → xe mới'); }
    if (khongBien) { d = Math.min(d, CFG.XE_MOI_NO_PLATE_CAP); ly.push('Phiếu không ghi biển — đã tìm theo số khung/số máy/tên chủ, không thấy xe nào'); }
    return out('XE_MOI', d, '', ly, dropped[0] || null, khongBien ? ['KHONG_GHI_BIEN'] : []);
  }

  /* ---------- ket hop AI: AI khong bao gio tu nang do chac ---------- */
  // ai: {quyet_dinh, id_xe, do_tin_cay} hoac null
  function combineAi(rule, ai) {
    const r = Object.assign({}, rule, { nhan: (rule.nhan || []).slice() });
    if (!ai || !ai.quyet_dinh) { r.nhan.push('AI_CHUA_XU_LY'); return r; }
    const aiScore = Math.max(0, Math.min(100, Number(ai.do_tin_cay) || 0));
    if (rule.quyetDinh === 'KHONG_QUYET_DINH') {
      const ok = ai.quyet_dinh === 'GAN_XE_CO' && (rule.ungVien || []).some((u) => u.id === ai.id_xe);
      if (!ok) { r.nhan.push('AI_CHUA_XU_LY'); return r; }
      r.quyetDinh = 'GAN_XE_CO'; r.idXe = ai.id_xe; r.diem = Math.min(aiScore, CFG.AI_CAP_UNDECIDED); r.mucTin = mucOf(r.diem); r.lyDoMa = '';
      r.nhan.push('AI_QUYET_DINH'); return r;
    }
    const same = ai.quyet_dinh === rule.quyetDinh && (rule.quyetDinh !== 'GAN_XE_CO' || ai.id_xe === rule.idXe);
    if (!same) { r.quyetDinh = 'KHONG_QUYET_DINH'; r.lyDoMa = 'BAT_DONG'; r.diem = Math.min(rule.diem, 55); r.mucTin = mucOf(r.diem); r.idXe = null; r.nhan.push('BAT_DONG'); return r; }
    r.diem = Math.min(rule.diem, aiScore); r.mucTin = mucOf(r.diem);
    return r;
  }

  function hashOf(str) { let h = 2166136261; const s = String(str); for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return (h >>> 0).toString(16); }

  const api = { CFG, normId, compareId, isCompleteId, normCccd, compareCccd, nameTokens, compareName, bestName,
    normPlate, parsePlate, plateCost, plateNear, plateDiffs, pairLabel, setCostHook, diffPositions, buildIndex, decide, combineAi, mucOf, hashOf };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.ScanMatch = api;
})(typeof self !== 'undefined' ? self : this);
