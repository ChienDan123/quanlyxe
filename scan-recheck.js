/* =============================================================================
   scan-recheck.js — AI đối chiếu ảnh phiếu ↔ Google Sheet (Gemini), khoá trường,
   đánh dấu nghi vấn, chạy ngầm ưu tiên thấp, lưu tiến độ.
   Phụ thuộc (đã có, phải là GLOBAL hoặc trên window.S):
     computeView, applyViews, applyFoundItem, saveItem, normItem, goToItem,
     setFocus, renderReview, record, refreshMainTable, clone, toast, DB, ST_SCANS, ST_ITEMS, S, R, $
   Và S.geminiGenerate (phải được export ở return cuối scan.js)
   ============================================================================= */
(function () {
  'use strict';

  /* ---- Shim: lấy dependencies từ các module khác (scan-recheck chạy trong IIFE riêng, không kế thừa scope) ---- */
  const S  = window.ScanApp    || (typeof ScanApp    !== 'undefined' ? ScanApp    : null);
  const R  = window.ScanReview || (typeof ScanReview !== 'undefined' ? ScanReview : null);
  const DB = S && S.db;
  const ST_SCANS = DB && DB.ST_SCANS;
  const ST_ITEMS = DB && DB.ST_ITEMS;
  const computeView       = R && R.computeView;
  const applyFoundItem    = R && R.applyFoundItem;
  const applyViews        = R && R.applyViews;
  const saveItem          = R && R.saveItem;
  const normItem          = R && R.normItem;
  const goToItem          = R && R.goToItem;
  const setFocus          = R && R.setFocus;
  const renderReview      = R && R.renderReview;
  const record            = R && R.record ? (label, changes) => R.record(label, changes, { source: 'AI_KIEM' }) : undefined;   /*AL:P2*/ // mọi bước ghi từ scan-recheck.js là AI kiểm → không nằm trong luồng «Quay lại» mặc định
  const clone             = R && R.clone;
  const markFieldsChecked = R && R.markFieldsChecked;
  // updateSingleRowFields: KHÔNG capture — resolve động để wrapUpdateRow (scan-review-av.js, nạp sau) có tác dụng
  const getUpdateSingleRowFields = () => window.updateSingleRowFields;
  const toast = (m, err) => { try { (window.toast || console.log)(m, !!err); } catch (_) { console.log(m); } };
  const refreshMainTable = () => { try { if (typeof window.renderTable === 'function') window.renderTable(); } catch (_) {} };

  // Nếu thiếu module/hàm — báo rõ rồi thoát, KHÔNG chạy trong tình trạng thiếu
  if (!S || !DB || !ST_ITEMS) { console.error('[scan-recheck] Thiếu ScanApp / DB.'); return; }
  const _missing = [];
  if (!computeView)       _missing.push('computeView');
  if (!applyFoundItem)    _missing.push('applyFoundItem');
  if (!saveItem)          _missing.push('saveItem');
  if (!normItem)          _missing.push('normItem');
  if (!goToItem)          _missing.push('goToItem');
  if (!clone)             _missing.push('clone');
  if (_missing.length) {
    console.error('[scan-recheck] scan-review.js chưa export: ' + _missing.join(', ') + ' — xem khối return cuối scan-review.js (Fix #4 bên dưới).');
    return;
  }

  const THRESH_CONFIDENT = 90;                  // ngưỡng «chắc chắn» cho trường (phiếu thường)
  const PROGRESS_KEY = 'scanRecheckProgress_v1';
  /* #3 — Phiếu lạ (không có bên Sheet để so): quy tắc CHẶT HƠN */
  const ORPHAN_TRUST_MIN = 92;                  // ngưỡng tin cậy các trường khác (chủ xe, CCCD, SĐT, tình trạng)
  const ORPHAN_PLATE_MIN_READS = 2;             // phải đọc nhất quán ≥ 2 lần độc lập
  // Kiểm dạng biển VN (đơn giản): có cả chữ + số, dài 6–10 ký tự sau khi chuẩn hoá
  function _isVnPlate(p) { return !!p && /[A-Z]/.test(p) && /\d/.test(p) && p.length >= 6 && p.length <= 10; }
    /*AI2:P2-1*/ // ====== BỘ SO SÁNH DUY NHẤT CÓ THAM CHIẾU SHEET (tên / CCCD / SĐT / biển / số khung-máy / chữ chung) ======
    // Dùng chung cho kiểm lại AI (aiApplyCertain), hoàn tác lần n (đợt P3) và hiển thị: KHÔNG nơi nào tự định nghĩa «gần đúng» riêng.
    // Muốn nới/siết độ «gần đúng» chỉ sửa AI_CMP_CFG dưới đây.
    const AI_CMP_CFG = {
      NAME_NEAR_MAX_DIST: 2,      // tên: khoảng cách chỉnh sửa (có trọng số) tối đa để coi là GẦN ĐÚNG → giữ Sheet
      NAME_MIN_LEN: 6,            // tên ngắn hơn (sau khi bỏ khoảng trắng) thì không xét «gần đúng»
      CONFUSE_COST: 0.5,          // phí thay 1 cặp ký tự dễ nhầm khi viết tay (n↔m, a↔o, u↔v, 0↔o, 8↔b…)
      PLATE_NEAR_MAX_DIST: 1,     // biển số: lệch tối đa (có trọng số) để coi là cùng biển
      NUMBER_NEAR_MAX_DIST: 2,    // số khung / số máy: lệch tối đa
      NUMBER_MIN_LEN: 6,          // số khung / số máy ngắn hơn thì không xét «gần đúng»
      GENERIC_NEAR_RATIO: 0.12,   // địa chỉ / chữ chung: lệch ≤ 12% độ dài thì coi khớp
    };
    const AiCmp = (function () {
      const C = AI_CMP_CFG;
      const G = (typeof window !== 'undefined') ? window : {};
      const digits = (s) => String(s == null ? '' : s).replace(/\D/g, '');
      const stripVi = (s) => String(s == null ? '' : s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd').replace(/Đ/g, 'D');
      const CONF = new Set(['nm', 'mn', 'ao', 'oa', 'ou', 'uo', 'uv', 'vu', 'il', 'li', 'hb', 'bh', 'ce', 'ec', 'rn', 'nr', 'gq', 'qg',
        '0o', 'o0', '8b', 'b8', '1i', 'i1', '5s', 's5', '2z', 'z2', '6g', 'g6']);
      // Levenshtein có trọng số: cặp ký tự dễ nhầm khi viết tay chỉ tính CONFUSE_COST
      function wlev(a, b) {
        a = String(a || ''); b = String(b || '');
        const m = a.length, n = b.length;
        if (!m) return n; if (!n) return m;
        let prev = new Array(n + 1), cur = new Array(n + 1);
        for (let j = 0; j <= n; j++) prev[j] = j;
        for (let i = 1; i <= m; i++) {
          cur[0] = i;
          for (let j = 1; j <= n; j++) {
            const x = a[i - 1], y = b[j - 1];
            const sub = x === y ? 0 : (CONF.has(x + y) ? C.CONFUSE_COST : 1);
            cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + sub);
          }
          const t = prev; prev = cur; cur = t;
        }
        return prev[n];
      }

      /* ---- TÊN: «(chết)» là CỜ riêng; bỏ hậu tố năm sinh; so không phân biệt dấu/hoa-thường/khoảng trắng ---- */
      const DEAD_G = /(^|[^\p{L}])\(?\s*(?:(?:đã|da)\s+)?ch[eêéèẻẽẹếềểễệ]t(?![\p{L}])\s*\)?/giu;
      const DEAD_T = /(^|[^\p{L}])\(?\s*(?:(?:đã|da)\s+)?ch[eêéèẻẽẹếềểễệ]t(?![\p{L}])\s*\)?/iu;
      function nameParse(raw) {
        let s = String(raw == null ? '' : raw).normalize('NFC');
        const dead = DEAD_T.test(s);
        s = s.replace(DEAD_G, '$1 ');
        if (typeof G.stripNameSuffix === 'function') { try { s = G.stripNameSuffix(s); } catch (_) { /* dùng bản dưới */ } }
        s = s.replace(/\b(?:sn|n[aă]m sinh)\b[\s:.\-]*\d{0,4}.*$/iu, '');
        s = s.replace(/[\s\-–—,;:]*\(?\b\d{4}\)?\s*$/u, '');
        const clean = s.replace(/\s+/g, ' ').replace(/^[\s\-–—,;:()]+|[\s\-–—,;:()]+$/g, '');
        const core = clean.replace(/[^\p{L}\s]/gu, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
        return { clean, core, words: core ? core.split(' ') : [], flat: stripVi(core).replace(/\s+/g, ''), dead };
      }
      function cmpName(img, sheet) {
        const a = nameParse(img), b = nameParse(sheet);
        const out = { kind: 'name', deadImg: a.dead, deadSheet: b.dead, imgClean: a.clean, sheetClean: b.clean, dist: 0 };
        if (!a.core) return Object.assign(out, { level: 'empty' });
        if (!b.core) return Object.assign(out, { level: 'fill' });
        if (a.core === b.core) return Object.assign(out, { level: 'equal' });
        if (a.flat === b.flat) return Object.assign(out, { level: 'accent' });
        const d = wlev(a.flat, b.flat); out.dist = d;
        if (d <= C.NAME_NEAR_MAX_DIST && Math.min(a.flat.length, b.flat.length) >= C.NAME_MIN_LEN && Math.abs(a.words.length - b.words.length) <= 1) return Object.assign(out, { level: 'near' });
        return Object.assign(out, { level: 'diff' });
      }

      /* ---- CCCD/MST: 12 số > 9 số đầu 205/206 > số khác; 11 số = 12 số mất số 0 đầu; thiếu số → bỏ qua; không hạ cấp ---- */
      const tierOf = (v) => {
        if (typeof G.cccdTier === 'function') return G.cccdTier(v);
        const d = digits(v); if (!d) return 0;
        if (d.length === 12 || d.length === 11) return 1;
        if (/^20[56]\d{6}$/.test(d)) return 2;
        return 3;
      };
      const sameLZ = (a, b) => {
        if (typeof G.cccdSameLZ === 'function') return G.cccdSameLZ(a, b);
        const p = (d) => d.length === 11 ? '0' + d : d; return !!a && !!b && p(a) === p(b);
      };
      function cmpCccd(img, sheet) {
        const a = digits(img), b = digits(sheet);
        const out = { kind: 'cccd', imgNum: a, sheetNum: b };
        if (!a) return Object.assign(out, { level: 'empty' });
        if (a.length === 11) return Object.assign(out, (b && sameLZ(a, b)) ? { level: 'same' } : { level: 'skip', why: 'số trên phiếu chỉ có 11 chữ số — thiếu số, bỏ qua' });
        if (a.length !== 12 && a.length !== 9) return Object.assign(out, { level: 'skip', why: 'số trên phiếu có ' + a.length + ' chữ số (thiếu/thừa) — bỏ qua' });
        if (!b) return Object.assign(out, { level: 'fill', value: a });
        if (sameLZ(a, b)) return Object.assign(out, { level: 'same' });
        const ta = tierOf(a), tb = /^\d+$/.test(String(sheet).replace(/[\s.'`]/g, '')) ? tierOf(b) : 0;
        const isMst = b.length === 10 || b.length === 13;
        if (tb > 0 && tb < ta) return Object.assign(out, { level: 'keep', why: 'Sheet có số loại tốt hơn — không hạ cấp' });
        if (tb > 0 && ta < tb && !isMst) return Object.assign(out, { level: 'upgrade', value: a });
        return Object.assign(out, { level: 'diff' });
      }

      /* ---- SĐT: viết tay có dấu chấm/cách/xuống dòng; nhiều số trong 1 ô; thiếu số → bỏ qua; chỉ THÊM, không xoá ---- */
      const okPhone = (d) => /^0\d{9,10}$/.test(d);
      const normPh = (d) => (d.startsWith('84') && d.length >= 11) ? '0' + d.slice(2) : d;
      function splitDigits(d) {
        if (okPhone(d)) return [d];
        for (const n of [10, 11]) {
          if (d.length > n && okPhone(d.slice(0, n))) { const r = splitDigits(d.slice(n)); if (r) return [d.slice(0, n)].concat(r); }
        }
        return null;
      }
      function phoneParse(raw, lenient) {
        const nums = [], bad = [];
        String(raw == null ? '' : raw).split(/[,;|\/]+/).forEach((tok) => {
          const lines = tok.split(/\n+/).map((x) => normPh(digits(x))).filter(Boolean);
          if (!lines.length) return;
          const fix = (d) => (lenient && d.length === 9 && d[0] !== '0') ? '0' + d : d;
          const ln = lines.map(fix);
          if (ln.length > 1 && ln.every(okPhone)) { ln.forEach((n) => nums.push(n)); return; }
          const d = fix(normPh(lines.join('')));
          const parts = splitDigits(d);
          if (parts) parts.forEach((n) => nums.push(n)); else bad.push(d);
        });
        return { nums: nums.filter((n, i) => nums.indexOf(n) === i), bad };
      }
      function cmpPhone(img, sheet) {
        const a = phoneParse(img, false), b = phoneParse(sheet, true);
        const out = { kind: 'phone', imgNums: a.nums, sheetNums: b.nums, imgBad: a.bad };
        if (!a.nums.length) return Object.assign(out, a.bad.length ? { level: 'skip', why: 'số điện thoại thiếu chữ số — bỏ qua' } : { level: 'empty' });
        const fresh = a.nums.filter((n) => !b.nums.includes(n));
        if (!fresh.length) return Object.assign(out, { level: 'same' });
        const nearOne = (n) => b.nums.some((m) => m.length === n.length && wlev(n, m) <= 1);
        if (fresh.every(nearOne)) return Object.assign(out, { level: 'near', why: 'lệch 1 chữ số so với số trên Sheet — coi là đọc nhầm, giữ Sheet' });
        if (fresh.length > 1) return Object.assign(out, { level: 'multi', why: 'phiếu có nhiều số mới — cần người xem' });
        return Object.assign(out, { level: b.nums.length ? 'add' : 'fill', value: fresh[0] });
      }

      /* ---- BIỂN SỐ ---- */
      const plateKey = (s) => String(s == null ? '' : s).toUpperCase().replace(/[^A-Z0-9]/g, '');
      function cmpPlate(img, sheet) {
        const a = plateKey(img), b = plateKey(sheet);
        const out = { kind: 'plate' };
        if (!a) return Object.assign(out, { level: 'empty' });
        if (!b) return Object.assign(out, { level: 'fill' });
        if (a === b) return Object.assign(out, { level: 'equal' });
        if (wlev(a.toLowerCase(), b.toLowerCase()) <= C.PLATE_NEAR_MAX_DIST) return Object.assign(out, { level: 'near' });
        return Object.assign(out, { level: 'diff' });
      }

      /* ---- Số khung / số máy ---- */
      const idKey = (s) => stripVi(s).toUpperCase().replace(/[^A-Z0-9]/g, '');
      function cmpNumberId(img, sheet) {
        const a = idKey(img), b = idKey(sheet);
        const out = { kind: 'number' };
        if (!a) return Object.assign(out, { level: 'empty' });
        if (!b) return Object.assign(out, { level: 'fill' });
        if (a === b) return Object.assign(out, { level: 'equal' });
        if (Math.min(a.length, b.length) >= C.NUMBER_MIN_LEN && wlev(a.toLowerCase(), b.toLowerCase()) <= C.NUMBER_NEAR_MAX_DIST) return Object.assign(out, { level: 'near' });
        return Object.assign(out, { level: 'diff' });
      }

      /* ---- Chữ chung (địa chỉ, loại xe, tình trạng…): viết tắt, thứ tự, thiếu/dư dấu → khớp ---- */
      const ABBR = { 'p.': 'phuong', 'x.': 'xa', 'tp.': 'thanh pho', 'tp': 'thanh pho', 'q.': 'quan', 'h.': 'huyen', 'tt.': 'thi tran', 'tt': 'thi tran', 'kp': 'khu pho', 'kp.': 'khu pho', 't.': 'tinh', 'tdp': 'to dan pho' };
      function genTokens(s) {
        let t = stripVi(s).toLowerCase().replace(/\b(p|x|q|h|t|tt|tp|kp)\.(?=\S)/g, '$1. ').replace(/[,;()]/g, ' ').replace(/\s+/g, ' ').trim();
        const out = [];
        t.split(' ').filter(Boolean).forEach((w) => { const m = ABBR[w]; (m ? m : w.replace(/[.\-_\/]/g, ' ')).split(' ').filter(Boolean).forEach((x) => out.push(x)); });
        return out;
      }
      function cmpText(img, sheet) {
        const ta = genTokens(img), tb = genTokens(sheet);
        const out = { kind: 'text' };
        if (!ta.length) return Object.assign(out, { level: 'empty' });
        if (!tb.length) return Object.assign(out, { level: 'fill' });
        const fa = ta.join(''), fb = tb.join('');
        if (fa === fb || ta.slice().sort().join(' ') === tb.slice().sort().join(' ')) return Object.assign(out, { level: 'equal' });
        const [s, l] = ta.length <= tb.length ? [ta, tb] : [tb, ta];
        if (s.length >= 3 && s.every((w) => l.includes(w))) return Object.assign(out, { level: 'near' });
        const d = wlev(fa, fb);
        if (Math.min(fa.length, fb.length) >= 8 && d / Math.max(fa.length, fb.length) <= C.GENERIC_NEAR_RATIO) return Object.assign(out, { level: 'near' });
        return Object.assign(out, { level: 'diff' });
      }

      function classOf(key) {
        const k = String(key || '');
        if (/bien.?so/i.test(k)) return 'plate';
        if (/cccd|mst|dinh.?danh/i.test(k)) return 'cccd';
        if (/dien.?thoai|sdt|phone|^tel/i.test(k)) return 'phone';
        if (/chu.?xe|chu.?phuong|nguoi.?(su.?dung|mua)|ho.?ten/i.test(k)) return 'name';
        if (/ghi.?chu|ket.?qua/i.test(k)) return 'note';
        if (/so.?khung|so.?may/i.test(k)) return 'number';
        return 'text';
      }

      // Hàm quyết định DUY NHẤT: trả { cls, level, mode, value, why, deadImg }
      //  mode: 'sheet' = GIỮ Sheet · 'edit' = ghi giá trị value · 'uncertain' = nghi vấn · 'skip' = bỏ qua trường · null = để logic cũ quyết
      function decide(key, imgVal, sheetVal) {
        const cls = classOf(key);
        const img = String(imgVal == null ? '' : imgVal).trim(), sh = String(sheetVal == null ? '' : sheetVal).trim();
        const R0 = { cls, level: 'empty', mode: null, value: '', why: '', deadImg: false };
        const fin = (o) => Object.assign({}, R0, o);
        if (cls === 'name') {
          const r = cmpName(img, sh);
          const base = { cls, level: r.level, deadImg: r.deadImg, sheetClean: r.sheetClean, imgClean: r.imgClean, dist: r.dist };
          if (r.level === 'equal' || r.level === 'accent' || r.level === 'near') return fin(Object.assign(base, { mode: 'sheet', why: 'Sheet «' + sh + '» ≈ ảnh «' + img + '» (' + (r.level === 'near' ? 'đọc gần đúng, lệch ' + r.dist : 'khớp') + ') → giữ Sheet' }));
          if (r.level === 'fill') return fin(Object.assign(base, { mode: 'edit', value: r.imgClean, why: 'Sheet trống → lấy từ ảnh' }));
          if (r.level === 'diff') return fin(Object.assign(base, { mode: 'uncertain', why: 'tên trên ảnh «' + r.imgClean + '» khác hẳn Sheet «' + r.sheetClean + '» — cần người xem' }));
          return fin(base);
        }
        if (cls === 'cccd') {
          const r = cmpCccd(img, sh);
          if (r.level === 'skip') return fin({ level: 'skip', mode: 'skip', why: r.why });
          if (r.level === 'same' || r.level === 'keep') return fin({ level: r.level, mode: 'sheet', why: r.why || 'cùng số (lệch số 0 đầu) → giữ Sheet' });
          if (r.level === 'fill' || r.level === 'upgrade') return fin({ level: r.level, mode: 'edit', value: r.value, why: r.level === 'upgrade' ? 'số trên ảnh tốt hơn số Sheet (12 số > 9 số 205/206 > khác)' : 'Sheet trống → lấy từ ảnh' });
          if (r.level === 'diff') return fin({ level: 'diff', mode: 'uncertain', why: 'CCCD/MST trên ảnh «' + r.imgNum + '» khác Sheet «' + r.sheetNum + '» — cần người xem' });
          return fin({ level: r.level });
        }
        if (cls === 'phone') {
          const r = cmpPhone(img, sh);
          if (r.level === 'skip') return fin({ level: 'skip', mode: 'skip', why: r.why });
          if (r.level === 'same' || r.level === 'near') return fin({ level: r.level, mode: 'sheet', why: r.why || 'số đã có trên Sheet → giữ Sheet' });
          if (r.level === 'add' || r.level === 'fill') return fin({ level: r.level, mode: 'edit', value: r.value, why: r.level === 'add' ? 'số mới — THÊM vào cuối, không xoá số cũ' : 'Sheet trống → lấy từ ảnh' });
          if (r.level === 'multi') return fin({ level: 'multi', mode: 'uncertain', why: r.why });
          return fin({ level: r.level });
        }
        if (cls === 'plate') {
          const r = cmpPlate(img, sh);
          if (r.level === 'equal' || r.level === 'near') return fin({ level: r.level, mode: 'sheet', why: 'biển số khớp/gần đúng → giữ Sheet' });
          if (r.level === 'diff') return fin({ level: 'diff', mode: 'uncertain', why: 'biển số trên ảnh «' + img + '» khác Sheet «' + sh + '» — cần người xem' });
          return fin({ level: r.level });
        }
        if (cls === 'note') return sh && img ? fin({ level: 'keep', mode: 'sheet', why: 'không tự sửa Ghi chú của người dùng' }) : fin({ level: img ? 'fill' : 'empty' });
        const r = cls === 'number' ? cmpNumberId(img, sh) : cmpText(img, sh);
        if (r.level === 'equal' || r.level === 'near') return fin({ level: r.level, mode: 'sheet', why: 'chỉ khác cách viết/gần đúng → giữ Sheet' });
        return fin({ level: r.level });
      }

      const PROMPT_HAND =
        'LƯU Ý CHỮ VIẾT TAY: rất dễ nhầm Phan↔Phạm, Nhơn↔Nhon, o↔ơ↔ô, u↔ư, a↔ă↔â, n↔m, dấu hỏi/ngã/nặng; số 0↔6, 1↔7, 4↔9. Với mỗi trường hãy ghi rõ ký tự/từ nào bạn KHÔNG chắc vào unsureChars (VD «chữ thứ 1: Phan hay Phạm»). ' +
        'Chữ «(chết)»/«chết» cạnh tên là CỜ, không phải phần tên: đặt dead=true và KHÔNG đưa chữ đó vào imageValue. ' +
        'Số CCCD / SĐT bị thiếu chữ số, bị che hoặc đọc không trọn: để imageValue rỗng và thêm key vào truongKhongRo, TUYỆT ĐỐI không đoán chữ số. ' +
        'SĐT viết tay có thể có dấu chấm/cách giữa các chữ số, nhiều số trong 1 ô, hoặc bị xuống dòng: ghép lại theo chữ số.';
      const PROMPT_SHEET =
        'THAM CHIẾU GOOGLE SHEET: sheetValue là dữ liệu người dùng đã nhập/kiểm — ƯU TIÊN TIN sheetValue khi nó GẦN ĐÚNG với ảnh (khác dấu, viết tắt, thứ tự thôn/xã/huyện, hậu tố năm sinh « - 1973»). ' +
        'Với mỗi trường: matchesSheet = sheetValue có khớp ảnh không (chấp nhận các khác biệt cách viết nêu trên); closerTo = «sheet» | «image» | «neither» (giá trị NÀO GẦN ẢNH HƠN, so sheetValue với imageValue); reason nêu lý do. ' +
        'Chỉ coi sheetValue sai khi khác hẳn ảnh VÀ ảnh rõ nét.';
      return { cfg: C, wlev, nameParse, cmpName, cmpCccd, cmpPhone, phoneParse, cmpPlate, cmpNumberId, cmpText, classOf, decide, PROMPT_HAND, PROMPT_SHEET };
    })();
    if (typeof window !== 'undefined') window.ScanAiCmp = AiCmp;   // dùng chung: scan-review.js (hiển thị) / hoàn tác (P3)
    /*AI2:P2-1-END*/
    /*AI2:P3-2*/ // ====== HOÀN TÁC QUYẾT ĐỊNH AI CŨ — HÀM THUẦN (không ghi Sheet; việc ghi do aiApplyCertain / nút «Rà lại» gọi đường ghi có sẵn) ======
    // Dùng CHUNG hàm so sánh AiCmp.decide ở trên (không định nghĩa «gần đúng» riêng). Muốn nới/siết chỉ sửa AI_CMP_CFG.
    const AiRevert = (function () {
      const LABEL_KEY = { 'trạng thái': 'trangThaiXe', 'chủ xe': 'chuXe', 'cccd': 'cccd', 'sđt': 'soDienThoai', 'ghi chú': 'ghiChu', 'cam kết': 'tinhTrangCamKet',
        'người sd-tên': 'nguoiSuDungTen', 'người sd-địa chỉ': 'nguoiSuDungDiaChi', 'người sd-cccd': 'nguoiSuDungCccd', 'người sd-sđt': 'nguoiSuDungSdt',
        'người mua-tên': 'nguoiMuaTen', 'người mua-địa chỉ': 'nguoiMuaDiaChi', 'người mua-cccd': 'nguoiMuaCccd', 'người mua-sđt': 'nguoiMuaSdt' };
      const KEY_LABEL = { trangThaiXe: 'Trạng thái', chuXe: 'Chủ xe', cccd: 'CCCD', soDienThoai: 'SĐT', ghiChu: 'Ghi chú', tinhTrangCamKet: 'Cam kết', nguoiSuDungTen: 'Người SD-Tên', nguoiSuDungDiaChi: 'Người SD-Địa chỉ', nguoiSuDungCccd: 'Người SD-CCCD', nguoiSuDungSdt: 'Người SD-SĐT', nguoiMuaTen: 'Người mua-Tên', nguoiMuaDiaChi: 'Người mua-Địa chỉ', nguoiMuaCccd: 'Người mua-CCCD', nguoiMuaSdt: 'Người mua-SĐT' };   // = TAG_LABEL của scan-review.js
      const p2 = (n) => String(n).padStart(2, '0');
      const dmy = (t) => { const d = new Date(t || Date.now()); return p2(d.getDate()) + '/' + p2(d.getMonth() + 1) + '/' + d.getFullYear(); };
      const norm = (s) => String(s == null ? '' : s).trim();

      // Dữ liệu cũ chưa có nhật ký: suy từ Ghi chú «⏪Trước cập nhật từ phiếu dd/mm: Chủ xe=…; CCCD=…» + «AI kiểm lần n»
      function parseLegacyChanges(result) {
        const txt = norm(result), out = [];
        const lm = /AI kiểm lần (\d+): xác định đúng(?: \((\d{1,2})\/(\d{1,2})\/(\d{4})\))?/.exec(txt);
        if (!lm) return out;
        const n = Number(lm[1]), at = lm[4] ? new Date(Number(lm[4]), Number(lm[3]) - 1, Number(lm[2]), 12).getTime() : 0;
        const bm = /⏪\s*Trước cập nhật từ phiếu[^:]*:\s*([^|·]*)/.exec(txt);
        if (!bm) return out;
        bm[1].split(/;\s+/).forEach((seg) => {
          const i = seg.indexOf('='); if (i < 1) return;
          const label = seg.slice(0, i).trim().toLowerCase(), from = seg.slice(i + 1).trim();
          const key = LABEL_KEY[label]; if (!key || !from || /…$/.test(from)) return;      // giá trị cũ bị cắt (…) → không đủ tin để hoàn tác
          out.push({ field: key, from, to: null, n, at, by: 'ai', legacy: true });
        });
        return out;
      }

      // Kế hoạch cho 1 mục. getCur(key) = giá trị Sheet HIỆN TẠI. opts.img = {key: giá trị đọc ảnh lần này} (không bắt buộc, dùng cho lần kiểm n).
      // Trả [{field, from, to, n, action:'revert'|'doubt'|'keep'|'skip', why, dead}]
      function plan(it, getCur, opts) {
        opts = opts || {};
        const rc = (it && it.recheck) || {}, lock = rc.locked || {};
        let ch = Array.isArray(rc.changes) ? rc.changes.filter((c) => c && c.by === 'ai' && !c.reverted && !c.confirmed && !c.doubt) : [];   /*AI2:P3-4*/
        if (!ch.length && !(Array.isArray(rc.changes) && rc.changes.length)) ch = parseLegacyChanges(it && it.result);   /*AI2:P3-4*/ // chỉ suy từ ghi chú khi nhật ký trống hẳn (tránh mở lại mãi)
        const res = [];
        ch.forEach((c) => {
          const cur = norm(getCur(c.field)), from = norm(c.from), to = c.to == null ? cur : norm(c.to);
          const base = { field: c.field, from, to: cur, n: c.n, at: c.at, dead: !!c.dead };
          const L = lock[c.field];
          if ((L && L.by === 'user') || rc.status === 'manual') return res.push(Object.assign(base, { action: 'skip', why: 'người dùng đã xác nhận / khoá — không đụng' }));
          if (!from) return res.push(Object.assign(base, { action: 'skip', why: 'không biết giá trị cũ' }));
          if (c.to != null && AiCmp.decide(c.field, cur, to).level !== 'equal' && norm(cur) !== to) return res.push(Object.assign(base, { action: 'skip', why: 'giá trị đã bị sửa sau lần AI — không đụng' }));
          if (cur === from) return res.push(Object.assign(base, { action: 'skip', why: 'đã là giá trị cũ' }));
          if (opts.img && opts.img[c.field] != null && norm(opts.img[c.field]) !== '') {
            const iv = norm(opts.img[c.field]);
            const dFrom = AiCmp.decide(c.field, iv, from), dCur = AiCmp.decide(c.field, iv, cur);
            const fromOk = dFrom.mode === 'sheet', curOk = dCur.mode === 'sheet';
            const dead = base.dead || !!dFrom.deadImg || !!dCur.deadImg;
            if (fromOk && (!curOk || dFrom.level === 'equal' || dFrom.level === 'accent')) return res.push(Object.assign(base, { dead, action: 'revert', why: 'ảnh gần giá trị cũ hơn (' + dFrom.level + ')' }));
            if (curOk && !fromOk) return res.push(Object.assign(base, { dead, action: 'keep', why: 'giá trị AI đã ghi gần ảnh hơn' }));
            return res.push(Object.assign(base, { dead, action: 'doubt', why: 'chưa rõ giá trị nào đúng — để người dùng xem' }));
          }
          // Không có lần đọc mới: so giá trị AI đã ghi với giá trị cũ trên Sheet bằng đúng quy tắc R1
          const d = AiCmp.decide(c.field, cur, from);
          const dead = base.dead || !!d.deadImg;
          if (d.mode === 'sheet' && d.level !== 'equal') return res.push(Object.assign(base, { dead, action: 'revert', why: 'AI chỉ đổi gần đúng (' + d.level + ') — về Sheet cũ' }));
          if (d.mode === 'sheet') return res.push(Object.assign(base, { dead, action: 'skip', why: 'không khác nhau thực chất' }));
          if (d.mode === 'uncertain') return res.push(Object.assign(base, { dead, action: 'doubt', why: 'khác nhiều — nghi vấn, người dùng quyết' }));
          return res.push(Object.assign(base, { dead, action: 'keep', why: 'thay đổi hợp lệ (' + d.level + ')' }));
        });
        return res;
      }

      // Thử khô cho nhiều mục → { revert: N, doubt: M, items: [...] }
      function dryRun(items, getCurFor, opts) {
        const out = { revert: 0, doubt: 0, items: [] };
        (items || []).forEach((it) => {
          const pl = plan(it, (k) => getCurFor(it, k), opts).filter((p) => p.action === 'revert' || p.action === 'doubt');
          if (!pl.length) return;
          out.revert += pl.filter((p) => p.action === 'revert').length; out.doubt += pl.filter((p) => p.action === 'doubt').length;
          out.items.push({ id: it.id, plan: pl });
        });
        return out;
      }

      // Dấu ghi chú đúng mẫu: «AI kiểm lần n: xác định đúng (dd/mm/yyyy) hoàn tác kết quả lần m (dd/mm/yyyy) mục Chủ xe»
      function revertTag(n, reverted, now) {
        const byN = {};
        reverted.forEach((p) => { (byN[p.n] = byN[p.n] || { at: p.at, labels: [] }).labels.push(KEY_LABEL[p.field] || p.field); });
        return Object.keys(byN).map((m) => 'AI kiểm lần ' + n + ': xác định đúng (' + dmy(now) + ') hoàn tác kết quả lần ' + m + ' (' + dmy(byN[m].at) + ') mục ' + byN[m].labels.join(', ')).join(' | ');
      }
      /*AI2:P3-4*/ // ---- cờ chết: PHẢI trùng DEAD_SUFFIX / DEAD_RE của scan-review.js (test tests/p3b-revert-wiring.test.js kiểm) ----
      const DEAD_SUFFIX_L = ' (Đã chết)';
      const DEAD_RE_L = /\s*\(\s*(?:đã\s+)?chết\s*\)\s*$/i;
      const isDead = (s) => DEAD_RE_L.test(norm(s));
      const deadStrip = (s) => norm(s).replace(DEAD_RE_L, '').trim();
      const deadValue = (base) => { const b = deadStrip(base); return b ? b + DEAD_SUFFIX_L : ''; };
      // Giá trị sẽ ghi lên Sheet khi hoàn tác (chủ xe chết → giữ cờ chết đúng cơ chế sẵn có)
      const finalValue = (p) => (p.dead && p.field === 'chuXe') ? (isDead(p.from) ? norm(p.from) : deadValue(p.from)) : norm(p.from);
      // Các trường AI từng đổi và còn «mở» để lần n xem lại (không tính trường người dùng khoá)
      function reopenMap(it) {
        const rc = (it && it.recheck) || {}, lock = rc.locked || {}, out = {};
        if (rc.status === 'manual') return out;
        let ch = Array.isArray(rc.changes) ? rc.changes.filter((c) => c && c.by === 'ai' && !c.reverted && !c.confirmed && !c.doubt) : [];
        if (!ch.length && !(Array.isArray(rc.changes) && rc.changes.length)) ch = parseLegacyChanges(it && it.result);
        ch.forEach((c) => { const L = lock[c.field]; if ((L && L.by === 'user') || !norm(c.from)) return; out[c.field] = c; });
        return out;
      }
      const reopenKeys = (it) => Object.keys(reopenMap(it));
      // Viết lại Ghi chú: bỏ «⏪Trước cập nhật…<Trường>=…» và nhãn trường trong «📷Phiếu» của lần bị hoàn tác; thêm «📷Phiếu dd/mm: Chủ xe chết» nếu có cờ chết
      function rewriteNote(note, reverted, now, deadKeys) {
        const labs = (reverted || []).map((p) => KEY_LABEL[p.field] || p.field), Z = '\u0000';
        let s = norm(note);
        if (labs.length) {
          s = s.replace(/⏪Trước cập nhật từ phiếu (\d{1,2}\/\d{1,2}): ([^|]*)/g, (m0, dt, body) => {
            const keep = body.split(/;\s+/).map((x) => x.trim()).filter((x) => x && !labs.some((l) => x.startsWith(l + '=')));
            return keep.length ? '⏪Trước cập nhật từ phiếu ' + dt + ': ' + keep.join('; ') + ' ' : Z;
          });
          s = s.replace(/📷Phiếu (\d{1,2}\/\d{1,2}): ([^|]*)/g, (m0, dt, body) => {
            const keep = body.split(',').map((x) => x.trim()).filter((x) => x && !labs.some((l) => x === l || x === l + ' chết'));
            return keep.length ? '📷Phiếu ' + dt + ': ' + keep.join(', ') + ' ' : Z;
          });
          s = s.replace(/\s*\|\s*\u0000|\u0000\s*\|\s*|\u0000/g, '');
        }
        const dk = [];
        (deadKeys || []).concat((reverted || []).filter((p) => p.dead).map((p) => p.field)).forEach((k) => { if (dk.indexOf(k) < 0) dk.push(k); });
        if (dk.length) {
          const d = new Date(now || Date.now()), dt = p2(d.getDate()) + '/' + p2(d.getMonth() + 1), lb = dk.map((k) => (KEY_LABEL[k] || k) + ' chết');
          const re = new RegExp('📷Phiếu ' + dt + ': ([^|]*)');
          const m = s.match(re);
          if (m) { const all = m[1].split(',').map((x) => x.trim()).filter(Boolean); lb.forEach((x) => { if (all.indexOf(x) < 0) all.push(x); }); s = s.replace(re, '📷Phiếu ' + dt + ': ' + all.join(', ') + ' '); }
          else s = (s.trim() ? s.trim() + ' | ' : '') + '📷Phiếu ' + dt + ': ' + lb.join(', ');
        }
        return s.trim();
      }
      return { parseLegacyChanges, plan, dryRun, revertTag, KEY_LABEL, DEAD_SUFFIX: DEAD_SUFFIX_L, isDead, deadStrip, deadValue, finalValue, reopenMap, reopenKeys, rewriteNote };
    })();
    if (typeof window !== 'undefined') window.ScanAiRevert = AiRevert;   // dùng chung: hoàn tác lần n / nút «Rà lại các quyết định AI cũ»
    /*AI2:P3-2-END*/

    /*NP:P4-1*/ // ====== ĐÁNH GIÁ LẠI CẢ NHÓM THEO VAI TRÒ PHIẾU (R4) — HÀM THUẦN. Vai trò do window.ScanRole (scan-review.js) quyết định, KHÔNG định nghĩa lần hai ======
    // Muốn đổi trường «của chủ cũ» / tên trạng thái / nhóm cột «Người sử dụng xe» (AH–AK) thì chỉ sửa ROLE_AUDIT_CFG.
    const ROLE_AUDIT_CFG = {
      OWNER_FIELDS: ['chuXe', 'cccd', 'soDienThoai', 'trangThaiXe'],     // trường của CHỦ CŨ: phiếu người mua KHÔNG được ghi đè
      SOLD_UNKNOWN: 'Bán không rõ người sử dụng',
      SOLD_KNOWN: 'Đã bán chưa sang tên',
      PARTY_RE: /^nguoiSuDung(Ten|DiaChi|Cccd|Sdt)$/,                    // 4 trường nhóm «Người sử dụng xe» (AH–AK)
      PARTY_CMP: { nguoiSuDungTen: 'chuXe', nguoiSuDungDiaChi: 'diaChi', nguoiSuDungCccd: 'cccd', nguoiSuDungSdt: 'soDienThoai' },   // lớp so sánh AiCmp.decide cho từng trường
      AUTO_ON_NEW_SCAN: true,                                            /*NP:P4-9*/ // true: khi quét thêm phiếu cho cùng biển, tự đánh giá lại nhóm (im lặng, có record để hoàn tác); false: chỉ dùng nút
          PROG_KEY: 'aiRoleAuditProgressV1',
    };
    const AiRoleAudit = (function () {
      const C = ROLE_AUDIT_CFG, norm = (s) => String(s == null ? '' : s).trim();
      const SR = () => ((typeof window !== 'undefined' && window.ScanRole) || null);
      // Thay đổi do AI còn «mở» (nhật ký it.recheck.changes; chưa có nhật ký thì suy từ ghi chú — dùng đúng hàm của AiRevert)
      function changesOf(it) {
        const rc = (it && it.recheck) || {};
        let ch = Array.isArray(rc.changes) ? rc.changes.filter((c) => c && c.by === 'ai' && !c.reverted && !c.confirmed && !c.doubt) : [];
        if (!ch.length && !(Array.isArray(rc.changes) && rc.changes.length)) ch = AiRevert.parseLegacyChanges(it && it.result);
        return ch;
      }
      // Người dùng đã khoá / xác nhận tay? (AI tự khoá cùng lúc đánh dấu fieldChecked nên chỉ coi là «người dùng» khi KHÔNG có khoá của AI)
      function userTouched(it, k) {
        const L = (((it && it.recheck) || {}).locked || {})[k];
        if (L && L.by === 'user') return true;
        return !!(it && it.fieldChecked && it.fieldChecked[k] && !(L && L.by === 'ai'));
      }
      // Vai trò của phiếu TÍNH THEO CHỦ XE TRƯỚC KHI AI GHI (nếu AI đã đè tên người mua vào «Chủ xe», so với Sheet hiện tại sẽ ra «chủ hiện tại» — sai)
      function roleBefore(it, getCur, ch) {
        const S0 = SR(); if (!S0 || !it) return { role: '', pre: false };
        if (it.roleBy === 'user' && it.role) return { role: it.role, pre: false };          // người dùng chọn: KHOÁ
        const own = (ch || []).find((c) => c.field === 'chuXe' && norm(c.from));
        if (!own) return { role: S0.effRole(it), pre: false };
        const cc = (ch || []).find((c) => c.field === 'cccd' && norm(c.from));
        const r = S0.decideRole(it, { chuXe: norm(own.from), cccd: cc ? norm(cc.from) : norm(getCur('cccd')) });
        return { role: r.role, pre: true, why: r.why, conf: r.conf };
      }
      // Kế hoạch hoàn tác theo vai trò → [{field, from, to, n, at, dead, action:'revert'|'doubt'|'skip', why}] (cùng dạng AiRevert.plan để đi qua aiApplyRevert)
      function planRole(it, getCur, ctx) {
        const S0 = SR(), out = []; if (!S0 || !it) return out;
        if (((it.recheck) || {}).status === 'manual') return out;
        const ch = changesOf(it); if (!ch.length) return out;
        const rb = roleBefore(it, getCur, ch), ROLE = S0.ROLE;
        ch.forEach((c) => {
          const k = c.field; if (C.OWNER_FIELDS.indexOf(k) < 0) return;
          const cur = norm(getCur(k)), from = norm(c.from), to = c.to == null ? cur : norm(c.to), lb = AiRevert.KEY_LABEL[k] || k;
          const base = { field: k, from, to: cur, n: c.n, at: c.at, dead: !!c.dead, role: rb.role, byRole: true };
          const add = (action, why, extra) => { out.push(Object.assign(base, extra || {}, { action, why })); };
          if (userTouched(it, k)) return add('skip', 'người dùng đã xác nhận / khoá — không đụng');
          if (c.to != null && cur !== to && AiCmp.decide(k, cur, to).level !== 'equal') return add('skip', 'giá trị đã bị sửa sau lần AI — không đụng');
          if (rb.role === ROLE.BUYER) {
            if (!from) return add('doubt', 'phiếu người mua nhưng không biết giá trị cũ của «' + lb + '» — người dùng xem');
            if (k === 'chuXe' && AiCmp.cmpName(from, to).level !== 'diff') return add('skip', 'chỉ khác nhẹ — để quy tắc «gần đúng» xử lý');
            if (cur === from) return add('skip', 'đã là giá trị cũ');
            return add('revert', 'phiếu NGƯỜI MUA/đang sử dụng — không được ghi đè «' + lb + '» của chủ cũ');
          }
          if (k === 'trangThaiXe' && rb.role === ROLE.OLD && ctx && ctx.groupHasBuyer && cur === C.SOLD_UNKNOWN) return add('revert', 'đã có phiếu người mua xác định được người mua — không dùng «' + C.SOLD_UNKNOWN + '»', { from: C.SOLD_KNOWN });
          return add('skip', 'không thuộc lỗi vai trò');
        });
        return out;
      }
      // Điền 4 trường «Người sử dụng xe» (AH–AK) từ phiếu người mua. Chỉ điền ô TRỐNG; ô đã có người khác → nghi vấn, không ghi đè.
      function planFill(it, view) {
        const S0 = SR(), out = [];
        if (!S0 || !it || !view || !view.found || !view.row) return out;
        if (S0.effRole(it) !== S0.ROLE.BUYER || ((it.recheck) || {}).status === 'manual') return out;
        (view.fields || []).forEach((f) => {
          const k = f && f.spec && f.spec.key; if (!k || !C.PARTY_RE.test(k)) return;
          const sv = norm(f.scanVal), dv = norm(f.dsVal); if (!sv) return;
          if (userTouched(it, k)) return out.push({ field: k, value: sv, action: 'skip', why: 'người dùng đã xác nhận / khoá' });
          if (!dv) return out.push({ field: k, value: sv, action: 'fill', why: 'ô trống → lấy từ phiếu người mua' });
          const d = AiCmp.decide(C.PARTY_CMP[k] || 'text', sv, dv);
          if (d.mode === 'sheet' || norm(sv) === norm(dv)) return out.push({ field: k, value: sv, action: 'skip', why: 'đã có, trùng/gần đúng' });
          return out.push({ field: k, value: sv, action: 'doubt', why: 'ô «Người sử dụng» đã có «' + dv + '», phiếu người mua ghi «' + sv + '» — người dùng quyết' });
        });
        return out;
      }
      // Nhóm đã có phiếu người mua xác định được người mua? (vai trò tính theo chủ xe TRƯỚC khi AI ghi)
      function hasBuyer(members, it, getCurOf) {
        const S0 = SR(); if (!S0) return false;
        return (members || []).some((m) => {
          if (!m || m.id === it.id || m.scanId === it.scanId) return false;
          const sd = m.scanData || {}; if (!norm(sd.chuPhieu || sd.chuXe)) return false;
          return roleBefore(m, (k) => getCurOf(m, k), changesOf(m)).role === S0.ROLE.BUYER;
        });
      }
      return { CFG: C, changesOf, userTouched, roleBefore, planRole, planFill, hasBuyer };
    })();
    if (typeof window !== 'undefined') window.ScanAiRoleAudit = AiRoleAudit;
    /*NP:P4-1-END*/

    /* ---------- Schema Gemini: đọc ảnh + đối chiếu từng trường ---------- */
  const AI_CMP_SCHEMA = {
    type: 'OBJECT',
    properties: {
      fields: {
        type: 'ARRAY',
        items: {
          type: 'OBJECT',
          properties: {
            key: { type: 'STRING' },
            imageValue: { type: 'STRING' },      // giá trị đọc được TRÊN ẢNH (lần 1)
            imageValue2: { type: 'STRING' },     // đọc LẠI độc lập (lần 2) — phải khớp imageValue nếu chắc chắn
            matchesScan: { type: 'BOOLEAN' },    // khớp «📷 TỪ PHIẾU SCAN» (máy đọc lần trước)
            matchesSheet: { type: 'BOOLEAN' },   // khớp «📋 GOOGLE SHEET»
            confidence: { type: 'INTEGER' },     // 0..100
            reason: { type: 'STRING' },
            regionHint: { type: 'STRING' },
            closerTo: { type: 'STRING' },        /*AI2:P2-5*/ // 'sheet' | 'image' | 'neither' — giá trị nào GẦN ảnh hơn
            unsureChars: { type: 'STRING' },     /*AI2:P2-5*/ // ký tự/từ không chắc (Phan/Phạm…)
            dead: { type: 'BOOLEAN' },           /*AI2:P2-5*/ // ảnh có chữ «chết» cạnh tên (cờ, không phải phần tên)
          },
          required: ['key', 'imageValue', 'imageValue2', 'matchesScan', 'matchesSheet', 'confidence', 'reason'],
        },
      },
      truongKhongRo: { type: 'ARRAY', items: { type: 'STRING' } },   // key không đọc rõ
      notes: { type: 'STRING' },
    },
    required: ['fields'],
  };

  /* ---------- Helpers ---------- */
  function _blobToB64(blob) {
    return new Promise((res, rej) => {
      const fr = new FileReader();
      fr.onload = () => { const s = String(fr.result || ''); const i = s.indexOf(','); res(i >= 0 ? s.slice(i + 1) : s); };
      fr.onerror = () => rej(fr.error || new Error('FileReader'));
      fr.readAsDataURL(blob);
    });
  }
  const _normStr = (s) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim().toLowerCase();
  const _normKey = (s) => String(s == null ? '' : s).replace(/\s+/g, '').trim();

  function _saveProgress(p) { try { localStorage.setItem(PROGRESS_KEY, JSON.stringify(p)); } catch (_) {} }
  function _loadProgress() { try { return JSON.parse(localStorage.getItem(PROGRESS_KEY) || 'null'); } catch (_) { return null; } }
  function _clearProgress() { try { localStorage.removeItem(PROGRESS_KEY); } catch (_) {} }

  /* ---------- HÀM MỚI: aiCompareItem — lõi so sánh ảnh ↔ Sheet ---------- */
  async function aiCompareItem(it, opts) {
    if (typeof S === 'undefined' || typeof S.geminiGenerate !== 'function') {
      throw new Error('Thiếu S.geminiGenerate — kiểm tra khối return của scan.js');
    }
    // 1) Nạp phiếu (ảnh)
    let rec = await DB.dbGet(ST_SCANS, it.scanId);
    if (rec && window.ScanSync && rec.cloud && (!rec.frontBlob || ((Number(rec.pageCount) || 0) - 2 > (rec.extraBlobs || []).filter((x) => x && x.blob).length))) rec = await ScanSync.ensureBlobs(rec);   /*NP:P5-3*/
    if (!rec || !rec.frontBlob) throw new Error('Không tìm thấy ảnh phiếu trong máy này để kiểm lại.');

    // 2) Dựng parts: ảnh + prompt
    const parts = [];
    parts.push({ inlineData: { mimeType: rec.frontMime || 'image/jpeg', data: await _blobToB64(rec.frontBlob) } });
    if (rec.backBlob) parts.push({ inlineData: { mimeType: rec.backMime || 'image/jpeg', data: await _blobToB64(rec.backBlob) } });
    for (const x of (rec.extraBlobs || [])) {
      if (x && x.blob) parts.push({ inlineData: { mimeType: x.mime || 'image/jpeg', data: await _blobToB64(x.blob) } });
    }

    // 3) Danh sách trường cần so (BỎ trường meta, BỎ trường đã KHÓA)
    const locked = (it.recheck && it.recheck.locked) || {};
    const reopen = AiRevert.reopenMap(it);   /*AI2:P3-4*/
    const v = computeView(it);
    const fields = v.fields
      .filter(f => !f.spec.meta && (!locked[f.spec.key] || reopen[f.spec.key]))   /*AI2:P3-4*/ // trường AI từng đổi: mở lại để lần n xem xét
      .map(f => ({ key: f.spec.key, label: f.spec.label, scanValue: String(f.scanVal == null ? '' : f.scanVal), sheetValue: String(reopen[f.spec.key] ? reopen[f.spec.key].from : (f.dsVal == null ? '' : f.dsVal)) }));   /*AI2:P3-4*/ // gửi giá trị Sheet CŨ (trước khi AI đổi)
    if (!fields.length) return { fields: [], truongKhongRo: [] };

    // #3: phiếu lạ không có bên Sheet để so — đổi prompt cho phù hợp
    const isOrphanPrompt = !v.found;
    const promptText =
      (isOrphanPrompt
        ? 'Bạn là người đối chiếu phiếu giấy với DỮ LIỆU ĐÃ ĐỌC TRƯỚC ĐÓ (phiếu lạ — chưa có trong Google Sheet). Ảnh đính kèm là phiếu thu thập / biên bản / cam kết của xe. '
        : 'Bạn là người đối chiếu phiếu giấy với Google Sheet. Ảnh đính kèm là phiếu thu thập / biên bản / cam kết của xe. ') +
      'Với mỗi trường trong danh sách bên dưới, hãy:\n' +
      ' (1) đọc giá trị TRÊN ẢNH → imageValue (giữ nguyên dấu tiếng Việt, chữ số);\n' +
      ' (2) đọc LẠI MỘT LẦN ĐỘC LẬP → imageValue2 (phải khớp imageValue nếu bạn chắc chắn; nếu không đọc rõ → để trống và thêm key vào truongKhongRo);\n' +
      ' (3) so sánh với scanValue (máy đọc lần trước) → matchesScan (true/false);\n' +
      ' (4) so sánh với sheetValue (Google Sheet hiện tại) → matchesSheet (true/false);\n' +
      ' (5) confidence 0–100 (độ tin cậy của bạn về imageValue);\n' +
      ' (6) reason ngắn; (7) regionHint nếu ảnh có vùng cụ thể.\n' +
      'Lưu ý: điền đủ mọi key trong danh sách; không đọc được thì vẫn trả key đó với imageValue="" và thêm vào truongKhongRo. ' +
      'Trả về JSON đúng schema.\n\n'
      + AiCmp.PROMPT_HAND + '\n\n' + (isOrphanPrompt ? '' : AiCmp.PROMPT_SHEET + '\n\n')   /*AI2:P2-6*/
      + (isOrphanPrompt ? 'LƯU Ý PHIẾU LẠ: sheetValue luôn rỗng (chưa có trong Sheet). Hãy đọc ảnh 2 lần thật cẩn thận (imageValue + imageValue2) cho BIỂN SỐ và các trường quan trọng; nếu 2 lần đọc lệch → để imageValue2 trống và thêm key vào truongKhongRo (coi như nghi vấn).\n\n' : '')
      + 'Danh sách trường:\n' + JSON.stringify(fields, null, 2);

    parts.push({ text: promptText });

    let r;
        try {
          r = await S.geminiGenerate({ parts, schema: AI_CMP_SCHEMA, priority: (opts && opts.priority) || 'low', onStatus: (m) => { if (opts && opts.onStatus) opts.onStatus(m); } });
        try { if (window.ScanDecideStore) window.ScanDecideStore.clearAiDown(it.id); } catch (_) { /* bỏ qua */ }   // AI trả lời được → gỡ nhãn «AI chưa kiểm»
            } catch (e) {   /*NP:P8-1*/
          if (/quota|quá tải|overload|429|503/i.test(String((e && (e.kind || e.code)) || '') + ' ' + String((e && e.message) || ''))) {
            e.aiUnavailable = true;
            try { if (window.ScanDecideStore) window.ScanDecideStore.markAiDown(it.id); } catch (_) { /* bỏ qua */ }
          }
          throw e;
        }
    let data;
    try { data = JSON.parse(r.text); } catch (e) { throw new Error('Gemini trả về JSON không hợp lệ: ' + (r.text || '').slice(0, 120)); }
    return Object.assign({ fields: [], truongKhongRo: [], notes: '', _model: r.model, _ms: r.ms, _keys: fields.map(f => f.key) }, data, { _keys: fields.map(f => f.key) });
  }

  /* ---------- HÀM MỚI: aiApplyCertain — chắc chắn ghi như người dùng, nghi vấn đánh dấu ---------- */
  async function aiApplyCertain(it, cmp, lan) {
    cmp = cmp || {};
    it.recheck = it.recheck || {}; it.recheck.uncertain = it.recheck.uncertain || {}; it.recheck.locked = it.recheck.locked || {};
    it.decisions = it.decisions || {}; it.source = it.source || {}; it.edits = it.edits || {};
    /*AI2:P3-4*/ // LẦN n ≥ 2: xem lại trường AI đã đổi ở lần trước — giá trị cũ gần/đúng hơn thì HOÀN TÁC (không đụng trường người dùng khoá)
    const _revHandled = new Set(), _deadKeys = [];
    try { const _ra = await aiRolePassOne(it, lan); (_ra.handled || []).forEach(k => _revHandled.add(k)); } catch (e) { console.warn('[recheck] đánh giá lại nhóm theo vai trò lỗi:', e); }   /*NP:P4-3*/ // vai trò phiếu quyết định TRƯỚC (hoàn tác ghi sai + điền Người sử dụng xe), rồi mới tới hoàn tác gần đúng
        try { const _rv = await aiRevertPass(it, cmp, lan); (_rv.handled || []).forEach(k => _revHandled.add(k)); } catch (e) { console.warn('[recheck] hoàn tác quyết định lần trước lỗi:', e); }
    const before = clone(it);
    const locked = it.recheck.locked;
    const sent = new Set(cmp._keys || []);
    const khongRo = new Set((cmp.truongKhongRo || []).map(String));
    const SAFE_FREE = {
      chuXe: (s) => (s.length >= 2 && s.length <= 80 && !/\d/.test(s)) ? s : '',
      cccd: (s) => { const d = s.replace(/\D/g, ''); return (d.length === 9 || d.length === 11 || d.length === 12) ? d : ''; },
      soDienThoai: (s) => { const d = s.replace(/\D/g, ''); return (d.length >= 9 && d.length <= 11) ? d : ''; },
    };
    const certain = [], uncertain = [], returned = new Set();
    // Phiếu lạ: quy tắc CHẶT hơn — kiểm biển trước
    const vCheck = computeView(it);
    const isOrphan = !vCheck.found;
    const fv = {}; (vCheck.fields || []).forEach(x => { if (x && x.spec) fv[x.spec.key] = x; });   /*AI2:P2-2*/ // giá trị Sheet (dsVal) / phiếu (scanVal) từng trường
    const nearKept = {}, skippedKeys = {};   /*AI2:P2-2*/
    let orphanPlateIssue = '';
    if (isOrphan) {
      const plateVal = String(it.bienSo || '').trim();
      if (!plateVal) orphanPlateIssue = 'chưa có biển số';
      else if (!_isVnPlate(plateVal)) orphanPlateIssue = 'biển không đúng dạng VN (' + plateVal + ')';
      else {
        // (a) đọc nhất quán ≥ ORPHAN_PLATE_MIN_READS lần độc lập (imageValue + imageValue2) và khớp biển đang lưu
        if (!locked.bienSo) {
          const pf = (cmp.fields || []).find(f => f && f.key === 'bienSo');
          const k1 = pf ? _normKey(pf.imageValue).toUpperCase().replace(/[^A-Z0-9]/g, '') : '';
          const k2 = pf ? _normKey(pf.imageValue2).toUpperCase().replace(/[^A-Z0-9]/g, '') : '';
          const mine = plateVal.toUpperCase().replace(/[^A-Z0-9]/g, '');
          const reads = [k1, k2].filter(Boolean);
          if (!pf) orphanPlateIssue = 'AI không đọc lại biển số';
          else if (reads.length < ORPHAN_PLATE_MIN_READS || k1 !== k2) orphanPlateIssue = 'biển số đọc chưa nhất quán 2 lần (' + (k1 || '?') + ' / ' + (k2 || '?') + ')';
          else if (k1 !== mine) orphanPlateIssue = 'AI đọc biển «' + k1 + '» khác biển đang lưu «' + mine + '»';
          else if ((Number(pf.confidence) || 0) < ORPHAN_TRUST_MIN) orphanPlateIssue = 'độ tin cậy biển số thấp (' + (Number(pf.confidence) || 0) + ')';
        }
        // (b) KHÔNG gần giống (Levenshtein ≤ 2 / 1 ký tự dễ nhầm) biển đã có trong DS
        if (!orphanPlateIssue) {
          const fn = (R && R.findSimilarPlates) || (window.ScanReviewAI && window.ScanReviewAI.findSimilarPlates)
                  || (R && R.findPlateCandidates) || (window.ScanReviewAI && window.ScanReviewAI.findPlateCandidates);
          const cands = typeof fn === 'function' ? fn(plateVal) : [];
          if (cands.length) orphanPlateIssue = 'gần giống biển đã có trong DS: ' + cands.map(c => c.k).slice(0, 3).join(', ');
        }
      }
    }
    // Duyệt từng trường
    for (const f of (cmp.fields || [])) {
      if (!f || !f.key || locked[f.key] || _revHandled.has(f.key) || (sent.size && !sent.has(f.key))) continue;   /*AI2:P3-4*/
      returned.add(f.key);
      const iv = String(f.imageValue || '').trim();
      const twoReads = iv !== '' && _normKey(iv) === _normKey(f.imageValue2);
      const conf = Number(f.confidence) || 0;
      const trust = isOrphan ? ORPHAN_TRUST_MIN : THRESH_CONFIDENT;
      /*AI2:P2-3*/ // QUYẾT ĐỊNH THAM CHIẾU SHEET (hàm so sánh duy nhất AiCmp.decide): gần đúng → giữ Sheet; thiếu số → bỏ qua; mâu thuẫn → nghi vấn
      const _dec = isOrphan ? null : AiCmp.decide(f.key, iv, (fv[f.key] || {}).dsVal);
      f._dead = !!(f.dead || (_dec && _dec.deadImg));   /*AI2:P3-5*/ // «(chết)» là CỜ riêng, không phải phần tên
      if (_dec && _dec.mode === 'skip') { skippedKeys[f.key] = { why: _dec.why, lan, at: Date.now() }; continue; }   // phiếu ghi thiếu số: bỏ qua trường, không ghi, không coi là sai
      let ok = twoReads && conf >= trust && !khongRo.has(f.key), mode = '';
      if (ok) {
        if (isOrphan) {
          // Phiếu lạ: chỉ chấp nhận giá trị đọc từ ảnh (không có Sheet để so)
          if (SAFE_FREE[f.key]) { const clean = SAFE_FREE[f.key](iv); if (clean) { mode = 'edit'; f._clean = clean; } }
          // Trường meta / trường tự do khác: giữ nguyên giá trị đã đọc (không ghi đè vì không có nguồn chuẩn)
          else mode = 'keep';
        } else {
          /*AI2:P2-4*/ // kết quả so sánh với Sheet QUYẾT ĐỊNH trước; chỉ khi hàm so sánh không kết luận (mode null) mới dùng cờ matchesSheet/matchesScan của Gemini như cũ
          if (_dec && _dec.mode === 'sheet') { mode = 'sheet'; if (_dec.level !== 'equal') nearKept[f.key] = { sheet: String((fv[f.key] || {}).dsVal || ''), img: iv, level: _dec.level, why: _dec.why, deadImg: !!(_dec.deadImg || f.dead), lan, at: Date.now() }; }
          else if (_dec && _dec.mode === 'edit') { const clean = SAFE_FREE[f.key] ? SAFE_FREE[f.key](_dec.value) : _dec.value; if (clean) { mode = 'edit'; f._clean = clean; } }
          else if (_dec && _dec.mode === 'uncertain') { ok = false; f.reason = _dec.why; }
          else if (f.matchesSheet) mode = 'sheet';
          else if (f.matchesScan) mode = 'scan';
          else if (SAFE_FREE[f.key]) { const clean = SAFE_FREE[f.key](iv); if (clean) { mode = 'edit'; f._clean = clean; } }
          if (!mode) ok = false;
        }
      }
      // Phiếu lạ: nếu biển có vấn đề (gần giống / sai dạng / trống) → coi NHƯ nghi vấn cho MỌI trường
      if (isOrphan && orphanPlateIssue && f.key === 'bienSo') {
        // Biển là trường đặc biệt — nếu có issue thì đưa vào uncertain
        uncertain.push(Object.assign({}, f, { reason: orphanPlateIssue }));
        continue;
      }
      if (ok) { f._mode = mode; certain.push(f); } else uncertain.push(f);
    }
    // Phiếu lạ + biển có vấn đề → CHẶN toàn bộ (không ghi), đẩy mọi trường sang uncertain
    if (isOrphan && orphanPlateIssue) {
      const seen = new Set(uncertain.map(f => f.key));
      for (const f of (cmp.fields || [])) {
        if (!seen.has(f.key) && !locked[f.key]) {
          uncertain.push(Object.assign({}, f, { reason: 'biển số: ' + orphanPlateIssue }));
          seen.add(f.key);
        }
      }
    }
    sent.forEach(k => { if (!returned.has(k) && !locked[k] && !_revHandled.has(k)) uncertain.push(   /*AI2:P3-4*/{ key: k, imageValue: '', matchesScan: false, matchesSheet: false, confidence: 0, reason: 'AI không trả kết quả cho trường này' }); });

    it.recheck.lan = lan; it.recheck.lastAt = Date.now();
    if (Object.keys(skippedKeys).length) it.recheck.skipped = Object.assign(it.recheck.skipped || {}, skippedKeys);   /*AI2:P2-8*/ // trường phiếu thiếu số: bỏ qua
    if (it.recheck.status === 'error') delete it.recheck.status;
    delete it.recheck.lastError; delete it.recheck.uncertain._error;

    // 1) NGHI VẤN
    for (const f of uncertain) {
      it.recheck.uncertain[f.key] = {
        imageValue: String(f.imageValue || ''), matchesScan: !!f.matchesScan, matchesSheet: !!f.matchesSheet,
        confidence: Number(f.confidence) || 0, reason: String(f.reason || ''), lan, at: Date.now(),
      };
      it.decisions[f.key] = 'later';
    }

    // 2) CHẮC CHẮN
    let wrote = 0, rowId = null, rowBefore = null, rowAfter = null, orphanPushed = 0;
    if (certain.length && !(isOrphan && orphanPlateIssue)) {
      const certainKeys = [];
      for (const f of certain) {
        const k = f.key; certainKeys.push(k);
        /*AI2:P3-1*/ // NHẬT KÝ THAY ĐỔI AI (để lần kiểm n≥2 hoàn tác chính xác): lưu giá trị Sheet TRƯỚC khi AI đổi
        it.recheck.changes = it.recheck.changes || []; it.recheck.kept = it.recheck.kept || {};
        if (f._mode === 'scan' || f._mode === 'edit') {
          const _from = String((fv[k] || {}).dsVal == null ? '' : (fv[k] || {}).dsVal), _to = String(f._mode === 'edit' ? f._clean : ((fv[k] || {}).scanVal == null ? '' : (fv[k] || {}).scanVal));
          if (_from !== _to) it.recheck.changes.push({ field: k, from: _from, to: _to, n: lan, at: Date.now(), by: 'ai', dead: !!f.dead });
        }
        if (nearKept[k]) it.recheck.kept[k] = nearKept[k];   /*AI2:P2-7*/ // «AI kiểm lần n: đọc gần đúng, giữ Sheet» — lưu để hiển thị/hoàn tác
        if (f._mode === 'sheet') { it.source[k] = 'sheet'; it.decisions[k] = 'skip'; }
        else if (f._mode === 'scan') { it.source[k] = 'scan'; it.decisions[k] = 'apply'; }
        else if (f._mode === 'edit') { it.edits[k] = f._clean; it.source[k] = 'scan'; it.decisions[k] = 'apply'; }
        else if (f._mode === 'keep') { /* phiếu lạ: giữ nguyên giá trị đọc — không đổi */ }
        it.recheck.locked[k] = { by: 'ai', at: Date.now(), confidence: Number(f.confidence) || 0, lan };
        delete it.recheck.uncertain[k];
      }
      if (typeof markFieldsChecked === 'function') markFieldsChecked(it, certainKeys);
      else certainKeys.forEach(k => { it.fieldChecked = it.fieldChecked || {}; it.fieldChecked[k] = true; });
      await saveItem(it);

      const d = new Date(), p2 = n => String(n).padStart(2, '0');
      const _nearOnly = Object.keys(nearKept).length > 0 && certain.every(f => f._mode === 'sheet' || f._mode === 'keep') && !_deadKeys.length;   /*AI2:P3-5*/
            const aiTag = `AI kiểm lần ${lan}: ${_nearOnly ? 'đọc gần đúng, giữ Sheet' : 'xác định đúng'} (${p2(d.getDate())}/${p2(d.getMonth() + 1)}/${d.getFullYear()})`;   /*AI2:P3-5*/
      const v2 = computeView(it);
      if (v2.found && v2.row) {
        // Đường cũ: phiếu thường → applyFoundItem
        const ks = v2.fields.map(f => f.spec.key);
        rowId = v2.row._rowId;
        rowBefore = R.rowSnap ? R.rowSnap(v2.row, ks) : null;
        const r = await applyFoundItem(v2, certainKeys, { aiTag, noteRewrite: _deadKeys.length ? ((n) => AiRevert.rewriteNote(n, [], new Date(), _deadKeys)) : undefined });   /*AI2:P3-5*/
        wrote = (r && r.writes) || 0;
        rowAfter = R.rowSnap ? R.rowSnap(v2.row, ks) : null;
      } else if (isOrphan) {
        // #3: phiếu lạ CHẮC CHẮN → đi đúng cơ chế orphan-apply hiện có (applyOrphanItems → pushOrphans → scanOrphanUpsert_)
        it.orphanDecision = 'apply';
        it.orphanPushed = false; it.orphanSheet = it.orphanSheet || false;
        it.orphanExtraMsg = ''; it.pushError = '';
        it.imgChecked = true;
        it.aiTag = aiTag;             // applyOrphanItems đưa dấu này vào «Kết quả đối chiếu phiếu» ngay lần ghi đầu
        const v3 = computeView(it);   // dựng lại sau khi đổi orphanDecision
        const or = await (R.applyOrphanItems ? R.applyOrphanItems([v3]) : Promise.resolve({ failed: 1, error: 'thiếu hàm applyOrphanItems (scan-review.js chưa export)' }));
        if (or && or.pushed) {
          orphanPushed = or.pushed; wrote = or.pushed;
          // thêm tag AI vào Ghi chú — dùng đúng stripAiTag hiện có để không cộng dồn
          try {
            it.aiTag = aiTag;
            if (!String(it.result || '').includes(aiTag)) it.result = (R.stripAiTag ? R.stripAiTag(it.result) : String(it.result || '')) + ' · ' + aiTag;
            await saveItem(it);
            // Ghi tag AI + trạng thái kết quả lên dòng vừa tạo (nếu có rowId)
            const vAfter = computeView(it);
            if (vAfter.found && vAfter.row) {
              const _usf = getUpdateSingleRowFields();
              if (typeof _usf === 'function') await _usf(vAfter.row, {
                kiemPhieu: 'Đã kiểm', ketQuaPhieu: it.result,
              });
            }
          } catch (e) { console.warn('[recheck] không ghi được tag AI cho phiếu lạ:', e); }
        } else if (or && or.failed) {
          // Ghi lỗi → giữ ở nghi vấn
          uncertain.push({ key: '_orphan_push', imageValue: '', matchesScan: false, matchesSheet: false,
            confidence: 0, reason: 'Chưa ghi được phiếu lạ: ' + (or.error || '?') });
          it.recheck.status = 'error'; it.recheck.errLan = lan;
          it.recheck.lastError = { error: 'Chưa ghi được phiếu lạ: ' + (or.error || '?'), lan, at: Date.now() };
          await saveItem(it);
          try { const UI = window.AIRecheckUI; UI && UI.log && UI.log('Lỗi ghi phiếu lạ ' + (it.bienSoRaw || it.id) + ': ' + String(or.error || '?').slice(0, 100)); } catch (_) {}
        }
      }
    } else if (!uncertain.length) {
      await saveItem(it);
      try {
        const _v = computeView(it);
        if (_v.found && _v.row) {
          const _usf = getUpdateSingleRowFields();
          if (typeof _usf === 'function') await _usf(_v.row, {
            kiemPhieu: it.review === 'da_kiem' ? 'Đã kiểm' : 'Chưa kiểm',
            ketQuaPhieu: it.result || '',
          });
        }
      } catch (e) { console.warn('[recheck] không ghi được AV cho mục không có trường thay đổi:', e); }
    }
    if (uncertain.length) await _writeUncertainMeta(it, lan, uncertain);

    try { if (typeof record === 'function') record(`AI kiểm lần ${lan} – ${it.bienSoRaw || 'xe'}${isOrphan ? ' (phiếu lạ)' : ''}`, [{ id: it.id, before, after: clone(it), rowId, rowBefore, rowAfter }]); } catch (_) {}
    return { certain: certain.length, uncertain: uncertain.length, wrote, orphanPushed, orphanPlateIssue };
  }

  /*AI2:P3-6*/ // ====== HOÀN TÁC QUYẾT ĐỊNH AI CŨ: ghi qua ĐÚNG đường có sẵn (sheetfix → applyFoundItem → updateSingleRowFields), có record để hoàn tác ======
  const _curSheet = (view, k) => { const f = ((view && view.fields) || []).find(x => x.spec && x.spec.key === k); return f ? f.dsVal : ''; };
  function _markChange(it, p, flag, lan) {
    it.recheck.changes = it.recheck.changes || [];
    let c = it.recheck.changes.find(x => x && x.field === p.field && x.n === p.n && x.by === 'ai' && !x.reverted && !x.confirmed && !x.doubt);
    if (!c) { c = { field: p.field, from: p.from, to: p.to, n: p.n, at: p.at, by: 'ai', legacy: true }; it.recheck.changes.push(c); }
    c[flag] = { n: lan, at: Date.now() };
    return c;
  }
  async function aiApplyRevert(it, lan, plans, collect) {
    it.recheck = it.recheck || {}; it.recheck.uncertain = it.recheck.uncertain || {}; it.recheck.locked = it.recheck.locked || {};
    it.decisions = it.decisions || {}; it.source = it.source || {}; it.edits = it.edits || {}; it.sheetEdits = it.sheetEdits || {};
    const todo = plans.filter(p => p.action === 'revert'), doubts = plans.filter(p => p.action === 'doubt');
    const out = { reverted: 0, doubt: 0 };
    if (!todo.length && !doubts.length) return out;
    const v0 = computeView(it);
    if (!v0.found || !v0.row) return out;                       // phiếu lạ: không có dòng Sheet để hoàn tác
    const before = clone(it), now = Date.now();
    doubts.forEach(p => {
      _markChange(it, p, 'doubt', lan);
      it.recheck.uncertain[p.field] = { imageValue: String(p.img || ''), matchesScan: false, matchesSheet: false, confidence: 0, reason: 'Rà lại quyết định AI lần ' + p.n + ': ' + p.why + ' (Sheet cũ «' + p.from + '», AI đã ghi «' + p.to + '»)', lan, at: now };
      it.decisions[p.field] = 'later';
      if (it.recheck.locked[p.field] && it.recheck.locked[p.field].by === 'ai') delete it.recheck.locked[p.field];
      out.doubt++;
    });
    const keys = [];
    todo.forEach(p => {
      const val = AiRevert.finalValue(p);
      it.sheetEdits[p.field] = val; it.decisions[p.field] = 'sheetfix'; it.source[p.field] = 'sheet';
      it.edits[p.field] = p.field === 'chuXe' ? AiRevert.deadStrip(val) : val;          // phía «TỪ PHIẾU SCAN» cho khớp
      it.recheck.locked[p.field] = { by: 'ai', at: now, confidence: 100, lan };
      delete it.recheck.uncertain[p.field];
      _markChange(it, p, 'reverted', lan); keys.push(p.field); out.reverted++;
    });
    it.recheck.lan = Math.max(Number(it.recheck.lan) || 0, lan); it.recheck.lastAt = now;
    if (keys.length) {
      if (typeof markFieldsChecked === 'function') markFieldsChecked(it, keys); else keys.forEach(k => { it.fieldChecked = it.fieldChecked || {}; it.fieldChecked[k] = true; });
      const nowD = new Date(), aiTag = AiRevert.revertTag(lan, todo, nowD);
      const v2 = computeView(it);
      const ks = v2.fields.map(f => f.spec.key), rowId = v2.row._rowId;
      const rowBefore = R.rowSnap ? R.rowSnap(v2.row, ks) : null;
      await applyFoundItem(v2, keys, { aiTag, noteRewrite: (n) => AiRevert.rewriteNote(n, todo, nowD) });
      const rowAfter = R.rowSnap ? R.rowSnap(v2.row, ks) : null;
      const chg = { id: it.id, before, after: clone(it), rowId, rowBefore, rowAfter };
      if (collect) collect.push(chg); else { try { if (typeof record === 'function') record(`AI kiểm lần ${lan} – hoàn tác quyết định lần trước – ${it.bienSoRaw || 'xe'}`, [chg]); } catch (_) {} }
    } else await saveItem(it);
    if (doubts.length) await _writeUncertainMeta(it, lan, doubts.map(p => ({ key: p.field })));
    return out;
  }
  // Xem lại các trường AI từng đổi. cmp = kết quả Gemini lần n (có thể null = chỉ so giá trị AI ghi với giá trị Sheet cũ)
  async function aiRevertPass(it, cmp, lan, collect) {
    const res = { reverted: 0, doubt: 0, handled: [] };
    const map = AiRevert.reopenMap(it);
    if (!Object.keys(map).length) return res;
    const v = computeView(it); if (!v.found || !v.row) return res;
    const img = {}, dead = {}, khongRo = new Set(((cmp && cmp.truongKhongRo) || []).map(String));
    ((cmp && cmp.fields) || []).forEach(f => {
      if (!f || !map[f.key]) return;
      const iv = String(f.imageValue || '').trim();
      if (iv && _normKey(iv) === _normKey(f.imageValue2) && (Number(f.confidence) || 0) >= THRESH_CONFIDENT && !khongRo.has(f.key)) img[f.key] = iv;   // chỉ tin lần đọc nhất quán, rõ
      dead[f.key] = !!f.dead;
    });
    const plans = AiRevert.plan(it, (k) => _curSheet(v, k), { img });
    plans.forEach(p => { if (dead[p.field]) p.dead = true; if (img[p.field]) p.img = img[p.field]; });
    it.recheck = it.recheck || {};
    plans.filter(p => p.action === 'keep' || (p.action === 'skip' && !/người dùng/.test(p.why))).forEach(p => _markChange(it, p, 'confirmed', lan));
    const r = await aiApplyRevert(it, lan, plans, collect);
    if (!r.reverted && !r.doubt && plans.length) await saveItem(it);
    plans.filter(p => p.action === 'revert' || p.action === 'doubt').forEach(p => res.handled.push(p.field));
    res.reverted = r.reverted; res.doubt = r.doubt;
    return res;
  }
  // Nút «↩ Rà lại các quyết định AI cũ»: thử khô → hỏi → chạy ngầm (nhường người dùng) → MỘT bước hoàn tác chung trong lịch sử
  async function _reauditAiDecisions(summary) {   /*NP:P9-2*/ // gắn lại độ tin cậy cho quyết định AI cũ bằng bộ quyết định mới; ca mâu thuẫn vào hàng chờ xem thủ công, KHÔNG tự đổi dữ liệu
      try {
        if (!window.ScanReviewDec || typeof window.ScanReviewDec.reaudit !== 'function') return null;
        const r = await window.ScanReviewDec.reaudit();
        if (summary) summary.reaudit = r;
        if (r && r.ai) toast(`Gắn lại độ tin cậy cho ${r.ai} quyết định AI cũ: ${r.conflicts} ca mâu thuẫn với quy tắc đã vào hàng chờ xem thủ công (bộ lọc «AI bất đồng»).`);
        return r;
      } catch (e) { console.warn('[recheck] gắn lại độ tin cậy lỗi', e); return null; }
    }
    async function revertAuditRun(opts) {
    opts = opts || {};
    if (window._aiAuditRunning || window._aiRecheckRunning) { toast('Đang có tiến trình AI khác chạy — thử lại sau.', true); return null; }
    window._aiAuditRunning = true;
    const sleep = (ms) => new Promise(r => setTimeout(r, ms));
    try {
      const cache = new Map();
      const viewOf = (x) => { let v = cache.get(x.id); if (!v) { v = computeView(x); cache.set(x.id, v); } return v; };
      const all = (await DB.dbGetAll(ST_ITEMS)).map(normItem).filter(x => AiRevert.reopenKeys(x).length && viewOf(x).found);
      const dry = AiRevert.dryRun(all, (x, k) => _curSheet(viewOf(x), k));
      const nRev = dry.items.filter(x => x.plan.some(p => p.action === 'revert')).length;
      const nDoubt = dry.items.filter(x => x.plan.some(p => p.action === 'doubt')).length;
      const summary = { revertItems: nRev, doubtItems: nDoubt, items: dry.items.length };
      if (opts.dry) return summary;
      if (!nRev && !nDoubt) { toast('Không có quyết định AI cũ nào cần hoàn tác.'); await _reauditAiDecisions(summary); return summary; }
      const okGo = (opts.confirm === false) || window.confirm(`Rà lại các quyết định AI cũ:\n• ${nRev} mục sẽ hoàn tác về giá trị Sheet cũ\n• ${nDoubt} mục sẽ chuyển NGHI VẤN cho bạn xem\nChạy ngầm bây giờ? (Có thể hoàn tác bằng nút Hoàn tác ở màn So sánh)`);
      if (!okGo) return summary;
      const collect = []; let done = 0, rev = 0, dbt = 0;
      for (const row of dry.items) {
        while (S.isBusy && S.isBusy()) await sleep(1500);                 // nhường người dùng đang quét phiếu
        const raw = await DB.dbGet(ST_ITEMS, row.id); if (!raw) continue;
        const it = normItem(raw);
        const lan = (Number(it.recheck.lan) || 0) + 1;
        try { const r = await aiRevertPass(it, null, lan, collect); rev += r.reverted; dbt += r.doubt; }
        catch (e) { console.warn('[recheck] rà lại lỗi ở mục ' + row.id, e); }
        done++; if (done % 5 === 0) { try { const el = document.getElementById('rvFooterSummary'); if (el) el.textContent = `🤖 Rà lại quyết định AI cũ: ${done}/${dry.items.length}…`; } catch (_) {} }
        await sleep(40);
      }
      try { if (collect.length && typeof record === 'function') record(`Rà lại quyết định AI cũ (${collect.length} mục)`, collect); } catch (_) {}
      await refreshReviewUi(true); refreshMainTable();
      toast(`Rà lại xong: hoàn tác ${rev} trường, ${dbt} trường chuyển nghi vấn.`);
            await _reauditAiDecisions(summary);
      return Object.assign(summary, { reverted: rev, doubt: dbt });
    } finally { window._aiAuditRunning = false; }
  }

  // Ghi meta "AI kiểm lần n: còn nghi vấn" lên cột Kết quả đối chiếu phiếu — KHÔNG đụng dữ liệu trường
    /*NP:P4-2*/ // ====== ĐÁNH GIÁ LẠI CẢ NHÓM: ghi qua ĐÚNG đường có sẵn (aiApplyRevert / applyFoundItem → updateSingleRowFields), có record để hoàn tác ======
    const roleGroupKey = (x) => (window.ScanGroup && window.ScanGroup.groupKeyOf) ? window.ScanGroup.groupKeyOf(x) : ((x.dupOf || !x.bienSo) ? x.id : x.bienSo);   // dùng chung khoá nhóm của P2
    const roleMembersOf = (it, all) => { const k = roleGroupKey(it); return all.filter(x => x.id !== it.id && roleGroupKey(x) === k); };
    async function aiApplyRoleFill(it, lan, fills, collect, tagOverride) {
      it.recheck = it.recheck || {}; it.recheck.uncertain = it.recheck.uncertain || {}; it.recheck.locked = it.recheck.locked || {}; it.recheck.changes = it.recheck.changes || [];
      it.decisions = it.decisions || {}; it.source = it.source || {};
      const todo = fills.filter(p => p.action === 'fill'), doubts = fills.filter(p => p.action === 'doubt'), out = { filled: 0, doubt: 0 };
      if (!todo.length && !doubts.length) return out;
      const v0 = computeView(it); if (!v0.found || !v0.row) return out;
      const before = clone(it), now = Date.now();
      doubts.forEach(p => {
        it.recheck.uncertain[p.field] = { imageValue: String(p.value || ''), matchesScan: false, matchesSheet: false, confidence: 0, reason: 'Rà lại nhiều phiếu: ' + p.why, lan, at: now };
        it.decisions[p.field] = 'later'; out.doubt++;
      });
      const keys = [];
      todo.forEach(p => {
        it.decisions[p.field] = 'apply'; it.source[p.field] = 'scan';
        it.recheck.locked[p.field] = { by: 'ai', at: now, confidence: 100, lan };
        delete it.recheck.uncertain[p.field];
        it.recheck.changes.push({ field: p.field, from: '', to: p.value, n: lan, at: now, by: 'ai', role: 'nguoi_mua' });
        keys.push(p.field); out.filled++;
      });
      it.recheck.lan = Math.max(Number(it.recheck.lan) || 0, lan); it.recheck.lastAt = now;
      if (keys.length) {
        if (typeof markFieldsChecked === 'function') markFieldsChecked(it, keys); else keys.forEach(k => { it.fieldChecked = it.fieldChecked || {}; it.fieldChecked[k] = true; });
        const d = new Date(), p2 = n => String(n).padStart(2, '0');
        const aiTag = tagOverride || `AI kiểm lần ${lan}: xác định đúng (${p2(d.getDate())}/${p2(d.getMonth() + 1)}/${d.getFullYear()})`;
        await saveItem(it);   // lưu nhật ký/khoá TRƯỚC khi ghi Sheet (giống aiApplyCertain)
        const v2 = computeView(it), ks = v2.fields.map(f => f.spec.key), rowId = v2.row._rowId;
        const rowBefore = R.rowSnap ? R.rowSnap(v2.row, ks) : null;
        await applyFoundItem(v2, keys, { aiTag });
        const rowAfter = R.rowSnap ? R.rowSnap(v2.row, ks) : null;
        const chg = { id: it.id, before, after: clone(it), rowId, rowBefore, rowAfter };
        if (collect) collect.push(chg); else { try { if (typeof record === 'function') record(`AI kiểm lần ${lan} – điền Người sử dụng xe – ${it.bienSoRaw || 'xe'}`, [chg]); } catch (_) {} }
      } else await saveItem(it);
      if (doubts.length) await _writeUncertainMeta(it, lan, doubts.map(p => ({ key: p.field })));
      return out;
    }
    // Đánh giá lại MỘT phiếu trong nhóm: (1) hoàn tác trường AI ghi sai theo vai trò → (2) điền AH–AK từ phiếu người mua. Cả hai đi qua đường ghi có sẵn.
    /*NP:P4-7*/ // MỘT bước lịch sử / MỘT mục cho mỗi xe: stepHistory duyệt e.changes theo thứ tự nên 2 mục cùng xe sẽ hoàn tác SAI (chỉ về trạng thái sau bước 1)
      async function aiRoleAuditItem(it, lan, members, collect) {
        const loc = [], res = await aiRoleAuditItemCore(it, lan, members, loc);
        if (loc.length) {
          const a = loc[0], z = loc[loc.length - 1];
          const chg = { id: it.id, before: a.before, after: z.after, rowId: a.rowId || z.rowId,
            rowBefore: (a.rowBefore || z.rowBefore) ? Object.assign({}, z.rowBefore || {}, a.rowBefore || {}) : null,    // khoá của bước 1 thắng; bước 2 bổ sung các ô AH–AK
            rowAfter: (a.rowAfter || z.rowAfter) ? Object.assign({}, a.rowAfter || {}, z.rowAfter || {}) : null };
          if (collect) collect.push(chg); else { try { if (typeof record === 'function') record(`Đánh giá lại nhóm theo vai trò – ${it.bienSoRaw || 'xe'}`, [chg]); } catch (_) {} }
        }
        return res;
      }
      async function aiRoleAuditItemCore(it, lan, members, collect) {
      const res = { reverted: 0, doubt: 0, filled: 0, handled: [] };
      if (!window.ScanRole || !AiRoleAudit.changesOf(it).length) return res;
      const v = computeView(it); if (!v.found || !v.row) return res;
      const cache = new Map(), viewOf = (x) => { let w = cache.get(x.id); if (!w) { w = x.id === it.id ? v : computeView(x); cache.set(x.id, w); } return w; };
      const getCurOf = (x, k) => _curSheet(viewOf(x), k);
      const ctx = { groupHasBuyer: AiRoleAudit.hasBuyer(members, it, getCurOf) };
      const act = AiRoleAudit.planRole(it, (k) => getCurOf(it, k), ctx).filter(p => p.action === 'revert' || p.action === 'doubt');
      let tagRev = '';
      if (act.length) {
        const r1 = await aiApplyRevert(it, lan, act, collect);
        res.reverted = r1.reverted; res.doubt += r1.doubt; act.forEach(p => res.handled.push(p.field));
        const rv = act.filter(p => p.action === 'revert'); if (rv.length) tagRev = AiRevert.revertTag(lan, rv, new Date());   // lần ghi sau dùng LẠI đúng dấu này → ghi chú giữ đúng mẫu «hoàn tác kết quả lần n-1»
      }
      const fills = AiRoleAudit.planFill(it, computeView(it));
      if (fills.some(p => p.action === 'fill' || p.action === 'doubt')) {
        const r2 = await aiApplyRoleFill(it, lan, fills, collect, tagRev);
        res.filled = r2.filled; res.doubt += r2.doubt; fills.filter(p => p.action !== 'skip').forEach(p => res.handled.push(p.field));
      }
      return res;
    }
    // Dùng trong aiApplyCertain (lần n ≥ 2): chỉ chạy khi mục có nhật ký thay đổi AI; nạp cả nhóm cùng biển để biết đã có phiếu người mua chưa
    async function aiRolePassOne(it, lan, collect) {
      if (!it || !it.bienSo || !window.ScanRole || !AiRoleAudit.changesOf(it).length) return { handled: [] };
      const all = (await DB.dbGetAll(ST_ITEMS)).map(normItem);
      return aiRoleAuditItem(it, lan, roleMembersOf(it, all), collect);
    }
    // Nút «🧾 Rà lại các xe nhiều phiếu»: thử khô → hỏi → chạy ngầm (nhường người dùng, lưu tiến độ) → MỘT bước hoàn tác chung
    async function roleAuditRun(opts) {
      opts = opts || {};
      if (!window.ScanRole) { toast('Chưa có cơ chế vai trò phiếu (scan-review.js).', true); return null; }
      if (window._aiAuditRunning || window._aiRecheckRunning) { toast('Đang có tiến trình AI khác chạy — thử lại sau.', true); return null; }
      window._aiAuditRunning = true;
      const sleep = (ms) => new Promise(r => setTimeout(r, ms));
      const getProg = async () => { try { return (typeof idbGet === 'function') ? ((await idbGet(ROLE_AUDIT_CFG.PROG_KEY)) || null) : null; } catch (_) { return null; } };
      const setProg = async (p) => { if (opts.plates) return; try { if (typeof idbSet === 'function') await idbSet(ROLE_AUDIT_CFG.PROG_KEY, p); } catch (_) {} };
      try {
        const all = (await DB.dbGetAll(ST_ITEMS)).map(normItem);
        const cache = new Map(), viewOf = (x) => { let v = cache.get(x.id); if (!v) { v = computeView(x); cache.set(x.id, v); } return v; };
        const getCurOf = (x, k) => _curSheet(viewOf(x), k);
        const groups = new Map();
        all.forEach(x => { if (!x.bienSo || x.dupOf) return; const k = roleGroupKey(x); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(x); });
        const cand = [];
        groups.forEach(ms => {
          if (new Set(ms.map(m => m.scanId)).size < 2) return; if (opts.plates && !opts.plates.has(String(ms[0].bienSo))) return;   /*NP:P4-8*/
          ms.forEach(it => {
            if (!AiRoleAudit.changesOf(it).length || !viewOf(it).found) return;
            const members = ms.filter(m => m.id !== it.id), ctx = { groupHasBuyer: AiRoleAudit.hasBuyer(members, it, getCurOf) };
            const pl = AiRoleAudit.planRole(it, (k) => getCurOf(it, k), ctx).filter(p => p.action === 'revert' || p.action === 'doubt');
            if (pl.length) cand.push({ id: it.id, plan: pl });
          });
        });
        const nRev = cand.filter(c => c.plan.some(p => p.action === 'revert')).length, nDoubt = cand.filter(c => c.plan.some(p => p.action === 'doubt')).length;
        const summary = { items: cand.length, revertItems: nRev, doubtItems: nDoubt, groups: groups.size };
        if (opts.dry) return summary;
        if (!cand.length) { if (!opts.plates) toast('Không có xe nhiều phiếu nào cần sửa.'); await setProg(null); return summary; }
        const okGo = (opts.confirm === false) || window.confirm(`Rà lại các xe nhiều phiếu (thử khô):\n• ${nRev} xe sẽ sửa (trả giá trị cũ về đúng cột, điền «Người sử dụng xe»)\n• ${nDoubt} xe nghi vấn để bạn xem\nChỉ hoàn tác thay đổi do AI; trường bạn đã sửa tay / khoá không bị đụng.\nChạy ngầm bây giờ? (Hoàn tác được bằng nút Hoàn tác ở màn So sánh)`);
        if (!okGo) return summary;
        let prog = opts.plates ? null : await getProg(); if (!prog || !Array.isArray(prog.doneIds)) prog = { startedAt: Date.now(), doneIds: [], total: cand.length };
        prog.total = cand.length;
        const collect = []; let done = 0, rev = 0, dbt = 0, fil = 0;
        for (const row of cand) {
          if (window._aiAuditAbort) { await setProg(prog); break; }
          if (prog.doneIds.indexOf(row.id) >= 0) { done++; continue; }
          while (S.isBusy && S.isBusy()) await sleep(1500);                         // nhường người dùng đang quét phiếu
          const raw = await DB.dbGet(ST_ITEMS, row.id); if (!raw) continue;
          const it = normItem(raw), lan = (Number(it.recheck.lan) || 0) + 1;
          try { const r = await aiRoleAuditItem(it, lan, roleMembersOf(it, all), collect); rev += r.reverted; dbt += r.doubt; fil += r.filled; }
          catch (e) { console.warn('[recheck] rà lại nhiều phiếu lỗi ở mục ' + row.id, e); }
          prog.doneIds.push(row.id); done++; await setProg(prog);
          if (done % 5 === 0) { try { const el = document.getElementById('rvFooterSummary'); if (el) el.textContent = `🧾 Rà lại xe nhiều phiếu: ${done}/${cand.length}…`; } catch (_) {} }
          await sleep(40);
        }
        window._aiAuditAbort = false;
        if (prog.doneIds.length >= cand.length) await setProg(null);
        try { if (collect.length && typeof record === 'function') record(`Rà lại các xe nhiều phiếu (${collect.length} mục)`, collect); } catch (_) {}
        await refreshReviewUi(true); refreshMainTable();
        if (!opts.plates || rev || fil || dbt) toast(`Rà lại xe nhiều phiếu xong: hoàn tác ${rev} trường, điền ${fil} ô Người sử dụng, ${dbt} nghi vấn.`);
        return Object.assign(summary, { reverted: rev, filled: fil, doubt: dbt });
      } finally { window._aiAuditRunning = false; }
    }
    /*NP:P4-9*/ // scan-review.js (createItemsForScan) báo các biển vừa có thêm phiếu → gom 4 giây rồi đánh giá lại cả nhóm, im lặng, nhường người dùng
      const _rolePlates = new Set(); let _roleT = 0;
      async function _runRolePlates() {
        _roleT = 0; if (!_rolePlates.size) return;
        if (window._aiAuditRunning || window._aiRecheckRunning) { _roleT = setTimeout(_runRolePlates, 15000); return; }   // đang bận → thử lại sau
        const plates = new Set(_rolePlates); _rolePlates.clear();
        try { await roleAuditRun({ confirm: false, plates }); } catch (e) { console.warn('[recheck] đánh giá lại khi có phiếu mới lỗi:', e); }
      }
      function roleAuditPlates(plates) {
        if (!ROLE_AUDIT_CFG.AUTO_ON_NEW_SCAN || !window.ScanRole) return;
        (plates || []).forEach(p => { if (p) _rolePlates.add(String(p)); });
        if (_roleT) clearTimeout(_roleT); _roleT = setTimeout(_runRolePlates, 4000);
      }
      /*NP:P4-2-END*/

    async function _writeUncertainMeta(it, lan, uncertain) {
    const d = new Date(), p2 = n => String(n).padStart(2, '0');
    const tag = `AI kiểm lần ${lan}: còn nghi vấn (${p2(d.getDate())}/${p2(d.getMonth() + 1)}/${d.getFullYear()})`;
    // Cập nhật bộ nhớ trước — nếu lỗi Sheet thì dữ liệu local vẫn có (gỡ dấu AI cũ để không cộng dồn)
    const _base = (R && R.stripAiTag) ? R.stripAiTag(it.result) : String(it.result || '').replace(/(?:\s*[|·]\s*)?AI kiểm lần \d+: (?:xác định đúng|còn nghi vấn)(?: \(\d{1,2}\/\d{1,2}\/\d{4}\))?/g, '').trim();
    it.result = (_base ? _base + ' · ' : '') + tag;
    it.aiTag = tag;
    it.aiUncertain = uncertain.map(f => f.key);
    await saveItem(it);
    // Ghi lên cột «Kết quả đối chiếu phiếu» nếu có kết nối Sheet + đúng dòng
    try {
      const v = computeView(it);
      if (!v.found || !v.row) return;
      const meta = {
        ketQuaPhieu: it.result,
        kiemPhieu: it.review === 'da_kiem' ? 'Đã kiểm' : 'Chưa kiểm',
      };
      const _usf = getUpdateSingleRowFields();
      if (typeof _usf === 'function') await _usf(v.row, meta);
    } catch (e) { console.warn('[recheck] không ghi được meta nghi vấn lên Sheet:', e); }
  }

  /* ---------- HÀM MỚI: runRecheckQueue — chạy ngầm, ưu tiên thấp, lưu tiến độ ---------- */
  async function runRecheckQueue(opts) {
    if (window._aiRecheckRunning) { toast('AI đang kiểm lại — vui lòng chờ.', true); return; }
    // Khóa liên tab (giống scan.js runQueue): chỉ 1 tab chạy — tránh 2 tab gọi Gemini trùng cho cùng mục
    if (navigator.locks && navigator.locks.request) {
      let ran = false;
      await navigator.locks.request('scanRecheckRun', { ifAvailable: true }, async (lock) => {
        if (!lock) return;
        ran = true;
        window._aiRecheckRunning = true;
        try { await _runRecheckQueueInner(opts); }
        finally { window._aiRecheckRunning = false; window._aiRecheckAbort = false; }
      });
      if (!ran) toast('Một tab khác đang chạy kiểm lại AI — hãy dùng tab đó.', true);
      return;
    }
    window._aiRecheckRunning = true;
    try { await _runRecheckQueueInner(opts); }
    finally { window._aiRecheckRunning = false; window._aiRecheckAbort = false; }
  }

  /* ---- Tiến độ lưu BỀN trong IndexedDB (store kv của app.js: idbGet/idbSet) ---- */
  const _uiDo = (fn, a, b) => { try { const U = window.AIRecheckUI; if (U && typeof U[fn] === 'function') U[fn](a, b); } catch (_) {} };
  const PROG_IDB_KEY = 'aiRecheckProgressV2';
  async function _idbGetProg() { try { return (typeof idbGet === 'function') ? ((await idbGet(PROG_IDB_KEY)) || null) : _loadProgress(); } catch (_) { return null; } }
  async function _idbSetProg(p) { try { if (typeof idbSet === 'function') await idbSet(PROG_IDB_KEY, p); else _saveProgress(p); } catch (_) {} }
  async function _idbClearProg() { try { if (typeof idbSet === 'function') await idbSet(PROG_IDB_KEY, null); } catch (_) {} _clearProgress(); }

  // Vẽ lại màn So sánh theo dữ liệu mới trong DB (AI ghi vào DB, R.items trong scan-review.js là bản cũ)
  let _lastUi = 0;
  async function refreshReviewUi(force) {
    const modal = document.getElementById('scanReviewModal');
    if (!modal || modal.classList.contains('hidden')) return;
    if (!force && Date.now() - _lastUi < 4000) return;
    _lastUi = Date.now();
    try { if (R && R.reloadItems) await R.reloadItems(); if (typeof renderReview === 'function') renderReview(); } catch (_) {}
  }

  // Kiểm lại 1 mục (nút «🔁 Kiểm lại» trên thẻ): luôn đọc bản mới nhất từ DB
  async function recheckOne(itemId) {
    const it = await DB.dbGet(ST_ITEMS, itemId); if (!it) throw new Error('Không tìm thấy mục');
    const base = normItem(it);
    const lan = ((base.recheck && base.recheck.lan) || 0) + 1;
    const cmp = await aiCompareItem(base, { priority: 'normal' });
    const cur = normItem((await DB.dbGet(ST_ITEMS, itemId)) || base);
    const r = await aiApplyCertain(cur, cmp, lan);
    await refreshReviewUi(true); refreshMainTable();
    return Object.assign({ lan }, r);
  }

  // Mở lại web / có mạng lại → chạy tiếp tiến độ dang dở (không chạy nếu người dùng đã bấm dừng)
  async function resumeIfPending() {
    if (window._aiRecheckRunning) return;
    const prog = await _idbGetProg();
    if (!prog || !prog.lan || prog.paused) return;
    if (prog.retryAt && Date.now() < prog.retryAt) { _uiDo('queued', 'chờ thử lại lúc ' + new Date(prog.retryAt).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' }), prog); return; }
    if (navigator.onLine === false) { _uiDo('queued', 'đang mất mạng — chờ có mạng', prog); return; }
    if (S.isBusy && S.isBusy()) { _uiDo('queued', 'chờ bạn quét xong phiếu', prog); return; }
    await runRecheckQueue({ onlyUnchecked: prog.onlyUnchecked !== false });
  }

  async function _runRecheckQueueInner(opts) {
    opts = opts || {};
    const say = (m) => {
      try { const el = document.getElementById('rvFooterSummary'); if (el) el.textContent = '🤖 ' + m; } catch (_) {}
      if (opts.onStatus) opts.onStatus(m);
    };
    // Nhường người dùng: hàng đợi quét đang chạy, hoặc đang mở bảng «Quét lại phiếu»
    const userBusy = () => {
      try {
        if (S.isBusy && S.isBusy()) return true;
        const m = document.getElementById('rvRescanModal');
        if (m && !m.classList.contains('hidden')) return true;
      } catch (_) {}
      return false;
    };
    const sleep = (ms) => new Promise(r => setTimeout(r, ms));
    const UI = window.AIRecheckUI;
    let prog = null;
    try {
      say('Nạp danh sách mục…');
      const all = (await DB.dbGetAll(ST_ITEMS)).map(normItem);
      prog = await _idbGetProg();
      if (!prog || !prog.lan) {
        let maxLan = 0; all.forEach(x => { maxLan = Math.max(maxLan, (x.recheck && x.recheck.lan) || 0); });
        prog = { lan: maxLan + 1, startedAt: Date.now(), done: 0, certain: 0, unc: 0, onlyUnchecked: opts.onlyUnchecked !== false };
      }
      prog.paused = false; prog.retryAt = 0;
      const need = (x) => {
        if (prog.onlyUnchecked !== false && x.review === 'da_kiem') return false;
        const r = x.recheck || {};
        if (r.status === 'manual') return false;                       // tôn trọng «Đã kiểm thủ công»
        if ((Number(r.lan) || 0) >= prog.lan) return false;           // mục đã kiểm trong lượt này → không gửi lại (resume an toàn)
        if ((Number(r.errLan) || 0) >= prog.lan) return false;
        const v = computeView(x);
        const locked = r.locked || {};
        const reopen = AiRevert.reopenMap(x);   /*AI2:P3-8*/ // trường AI từng đổi ở lần trước: mở lại để lần n xem xét / hoàn tác (khoá của người dùng vẫn giữ)
        const open = (f) => !f.spec.meta && (!locked[f.spec.key] || !!reopen[f.spec.key]);   /*AI2:P3-8*/
        // #3: phiếu lạ VẪN cho chạy AI — nhưng chỉ khi chưa ghi thành công vào Sheet, và biển số đã có
        if (!v.found) {
          if (!x.bienSo) return false;                                // chưa có biển → chưa ghi được
          if (x.orphanSheet && x.orphanDecision === 'apply' && x.orphanExtraSig === (R.orphanSig ? R.orphanSig(x) : x.orphanExtraSig)) return false; // đã ghi đủ → không gửi lại
          return v.fields.some(open);   /*AI2:P3-8*/
        }
        return v.fields.some(open);   /*AI2:P3-8*/
      };
      const ids = all.filter(need).map(x => x.id);
      prog.total = (prog.done || 0) + ids.length;
      await _idbSetProg(prog);
      if (!ids.length) { await _idbClearProg(); say('Không còn mục nào cần kiểm.'); _uiDo('finishEmpty'); return; }

      try { UI && UI.begin && UI.begin({ lan: prog.lan, total: prog.total }); } catch (_) {}

      let stopped = false;
      for (let i = 0; i < ids.length; i++) {
        while (userBusy() && !window._aiRecheckAbort) {
          say(`Tạm dừng: người dùng đang bận (${prog.done}/${prog.total})…`);
          const _rm = document.getElementById('rvRescanModal');
          const _why = (S.isBusy && S.isBusy()) ? 'bạn đang quét phiếu' : (_rm && !_rm.classList.contains('hidden') ? 'bạn đang đọc ảnh / quét lại' : 'bạn đang bận');
          try { UI && UI.wait && UI.wait(_why); } catch (_) {}
          await sleep(1500);
        }
        if (window._aiRecheckAbort) {
          stopped = true; prog.paused = true;
          say('Đã dừng theo yêu cầu — bấm lại nút để chạy tiếp.');
          try { UI && UI.pause && UI.pause('bạn bấm tạm dừng'); } catch (_) {}
          break;
        }

        const raw = await DB.dbGet(ST_ITEMS, ids[i]); if (!raw) continue;
        const it = normItem(raw);
        if (!need(it)) continue;                                       // người dùng vừa xác nhận / khóa xong
        if (navigator.onLine === false) {
          stopped = true; prog.paused = true; prog.retryAt = Date.now() + 10 * 60000;
          say('Tạm dừng: mất mạng — sẽ thử lại sau 10 phút.');
          try { UI && UI.pause && UI.pause('mất mạng'); } catch (_) {}
          break;
        }
        try { UI && UI.tick && UI.tick({
          status: 'running',
          currentPlate: String(it.bienSoRaw || '(không biển)'),
          currentIndex: prog.done + 1, total: prog.total, lan: prog.lan,
        }); } catch (_) {}
        try {
          say(`Đang kiểm ${it.bienSoRaw || '(không biển)'} (${prog.done + 1}/${prog.total}) — lần ${prog.lan}…`);
          _uiDo('calling', String(it.bienSoRaw || ''));
          const cmp = await aiCompareItem(it, { onStatus: say, priority: 'low' });
          _uiDo('called', String(it.bienSoRaw || ''));
          const cur = normItem((await DB.dbGet(ST_ITEMS, it.id)) || it);   // bản mới nhất (người dùng có thể đã sửa trong lúc chờ Gemini)
          /*AL:P2*/ // Kết quả AI trả muộn (kể cả quá tải rồi thử lại): phiếu đã đổi phiên bản trong lúc chờ → bỏ, không đè quyết định người dùng
          const gd = window.ActionLog ? window.ActionLog.guardAiResult({ version: cur.updatedAt, userLocked: false }, it.updatedAt, { agree: true }) : { apply: true };
          if (!gd.apply) { say(`Bỏ kết quả AI cho ${it.bienSoRaw || '(không biển)'}: phiếu đã được đổi trong lúc chờ.`); }
          else {
            const r = await aiApplyCertain(cur, cmp, prog.lan);
            prog.certain += r.certain; prog.unc += r.uncertain;
          }
        } catch (e) {
          const kind = e && e.kind;
          if (kind === 'quota' || kind === 'nokey' || kind === 'nomodel' || kind === 'cancelled') {   // lỗi hạ tầng: dừng, tự thử lại sau
            stopped = true; prog.retryAt = Date.now() + 10 * 60000;
            const reason = (kind === 'quota') ? 'hết quota key'
                         : (kind === 'nokey') ? 'chưa có API key'
                         : (kind === 'nomodel') ? 'model quá tải / không khả dụng'
                         : 'bị huỷ';
            say('Tạm dừng: ' + (e.message || e));
            try {
              if (kind === 'nokey' || kind === 'nomodel') UI && UI.error && UI.error(String(e.message || reason).slice(0, 140));
              else UI && UI.pause && UI.pause(reason);
            } catch (_) {}
            break;
          }
          console.error('[recheck] lỗi', it.id, e);
          try { UI && UI.log && UI.log('Lỗi ' + (it.bienSoRaw || it.id) + ': ' + String((e && e.message) || e).slice(0, 120)); } catch (_) {}
          try {
            const cur = normItem((await DB.dbGet(ST_ITEMS, it.id)) || it);
            cur.recheck.status = 'error'; cur.recheck.errLan = prog.lan;
            cur.recheck.lastError = { error: String((e && e.message) || e), lan: prog.lan, at: Date.now() };
            await saveItem(cur);
          } catch (_) {}
        }
        prog.done = (prog.done || 0) + 1;
        await _idbSetProg(prog);
        await refreshReviewUi(false);
        if (S.yieldToUi) await S.yieldToUi(); else await sleep(30);
      }
      if (!stopped) {
        await _idbClearProg();
        say(`Hoàn tất lần ${prog.lan}: ${prog.certain} trường chắc chắn đã ghi · ${prog.unc} trường nghi vấn.`);
        try { UI && UI.finish && UI.finish({ certain: prog.certain || 0, uncertain: prog.unc || 0,
          written: prog.certain || 0, errored: 0 }); } catch (_) {}
      } else if (window._aiRecheckHard) {
        await _idbClearProg(); _uiDo('stopped');
      } else await _idbSetProg(prog);
      await refreshReviewUi(true); refreshMainTable();
    } catch (e) {
      console.error('[recheck] lỗi hệ thống', e);
      try { if (prog) await _idbSetProg(Object.assign(prog, { paused: true })); } catch (_) {}
      _uiDo('error', String((e && e.message) || e).slice(0, 140));
    } finally {
      window._aiRecheckRunning = false;
      window._aiRecheckAbort = false;
      window._aiRecheckHard = false;
    }
  }

  /* ---------- HÀM MỚI: recheckAllUnchecked — thay nút «🔁 Kiểm lại tất cả chưa kiểm» ---------- */
  async function recheckAllUnchecked() {
    if (!confirm('Bắt đầu KIỂM LẠI bằng AI cho các mục chưa kiểm?\n\n• Mỗi mục: gửi ẢNH các mặt của đúng phiếu + dữ liệu Sheet + dữ liệu đã đọc lần trước cho Gemini.\n• Trường chắc chắn (đọc 2 lần khớp + tin cậy ≥ ' + THRESH_CONFIDENT + ') → tự ghi như thao tác tay, đóng dấu «AI kiểm lần n: xác định đúng».\n• Trường nghi vấn → đánh dấu riêng để bạn kiểm thủ công.\n• Trường đã khoá (bạn xác nhận) → AI không đụng tới.\n\nChạy ngầm ưu tiên thấp; mở lại web sẽ chạy tiếp.')) return;
    await runRecheckQueue({ onlyUnchecked: true });
  }

  /* ---------- HÀM MỚI: ScanReviewAVFilter — bộ lọc #rvAvFilter (passesFilter đã gọi) ---------- */
  // QUAN TRỌNG: passesFilter trong scan-review.js đã gọi window.ScanReviewAVFilter.
  // scan-review-av.js (nếu đã tồn tại) có thể cũng định nghĩa hàm này → phải CHUỖI (chain), không ghi đè.
  function ScanReviewAVFilter(it) {
    if (!it) return true;
    // Chỉ áp dụng khi #rvAvFilter KHÁC 'all' — 'all' = KHÔNG lọc gì thêm (đúng yêu cầu #4)
    const el = document.getElementById('rvAvFilter');
    const mode = el ? String(el.value || 'all') : 'all';
    if (!mode || mode === 'all') return true;
    const cls = (window.ScanReviewAI && window.ScanReviewAI.aiClass) ? window.ScanReviewAI.aiClass(it) : 'chua_kiem_lai';
    switch (mode) {
      case 'uncertain':      return cls === 'nghi_van';
      case 'certain':        return cls === 'dung' || cls === 'da_ghi';
      case 'locked':         return cls === 'khoa_thu_cong';
      case 'none':           return cls !== 'nghi_van';
      case 'chua_kiem_lai':  return cls === 'chua_kiem_lai';
      case 'dung':           return cls === 'dung';
      case 'da_ghi':         return cls === 'da_ghi';
      case 'nghi_van':       return cls === 'nghi_van';
      case 'loi':            return cls === 'loi';
      case 'khoa_thu_cong':  return cls === 'khoa_thu_cong';
      default: return true;
    }
  }
  window.ScanReviewAVFilter = ScanReviewAVFilter;

  /* ---------- HÀM MỚI: goToNextUncertain — nút «Kiểm thủ công mục nghi vấn» ---------- */
  /* ---- KIỂM THỦ CÔNG MỤC NGHI VẤN: mở đúng thẻ + ảnh, chỉ hiện trường nghi vấn, xác nhận xong → khóa → tự nhảy tiếp ---- */
  const MANUAL = { on: false, id: null, keys: new Set() };
  const _aiClassOf = (it) => (window.ScanReviewAI && window.ScanReviewAI.aiClass) ? window.ScanReviewAI.aiClass(it) : 'nghi_van';
  const uncKeys = (it) => Object.keys((it.recheck && it.recheck.uncertain) || {}).filter(k => !k.startsWith('_'));
  (function manualCss() {
    if (document.getElementById('rvManualCss')) return;
    const st = document.createElement('style'); st.id = 'rvManualCss';
    st.textContent = '.rv-card.rv-manual .rv-row.rv-unc-hide{display:none!important}.rv-unc-ok{margin-top:4px}';
    document.head.appendChild(st);
  })();
  function applyManualView() {
    document.querySelectorAll('#rvList .rv-card').forEach(card => {
      const mine = MANUAL.on && card.dataset.id === MANUAL.id;
      card.classList.toggle('rv-manual', mine);
      card.querySelectorAll('.rv-row[data-field]').forEach(row => {
        const key = row.dataset.field, isUnc = MANUAL.keys.has(key);
        row.classList.toggle('rv-unc-hide', mine && !isUnc);
        // Dòng «Khớp» không có nút chọn nguồn → thêm nút xác nhận để người dùng vẫn khóa được trường nghi vấn
        if (mine && isUnc && !row.querySelector('.rv-pick') && !row.querySelector('[data-rvunc-ok]')) {
          const f = row.querySelector('.rv-field');
          if (f) { const b = document.createElement('button'); b.type = 'button'; b.className = 'btn btn-secondary btn-sm rv-unc-ok'; b.dataset.rvuncOk = key; b.textContent = '🔒 Xác nhận trường này đúng'; f.appendChild(b); }
        }
      });
    });
  }
  let _manObs = null;
  function ensureManualObserver() {
    const list = document.getElementById('rvList'); if (!list || _manObs) return;
    let raf = 0;
    _manObs = new MutationObserver(() => { if (raf) return; raf = requestAnimationFrame(() => { raf = 0; applyManualView(); }); });
    _manObs.observe(list, { childList: true, subtree: true });
  }
  document.addEventListener('click', async (e) => {
    const b = e.target.closest && e.target.closest('[data-rvunc-ok]'); if (!b) return;
    e.preventDefault();
    const card = b.closest('.rv-card'); if (!card) return;
    const key = b.dataset.rvuncOk;
    if (!window.confirm('Bạn xác nhận đã đối chiếu với ảnh và giá trị trường này đúng như hiện tại?\n(Trường sẽ bị KHÓA — AI không đọc lại.)')) return;
    const raw = await DB.dbGet(ST_ITEMS, card.dataset.id); if (!raw) return;
    const it = normItem(raw);
    if (R.lockUser) R.lockUser(it, [key]);
    else { delete it.recheck.uncertain[key]; it.recheck.locked[key] = { by: 'user', at: Date.now() }; }
    if (typeof markFieldsChecked === 'function') markFieldsChecked(it, [key]);
    await saveItem(it);
    await refreshReviewUi(true);
  });
  // Người dùng xác nhận xong (mọi đường: nút nguồn / cả xe / nút trên) → hết trường nghi vấn thì tự nhảy xe kế
  let _advT = 0;
  S.on('itemsChanged', () => {
    if (!MANUAL.on || !MANUAL.id) return;
    clearTimeout(_advT);
    _advT = setTimeout(async () => {
      try {
        const raw = await DB.dbGet(ST_ITEMS, MANUAL.id);
        if (!raw) { await goToNextUncertain(); return; }
        const keys = uncKeys(normItem(raw));
        if (!keys.length) { toast('🔒 Đã xác nhận xong các trường nghi vấn của xe — chuyển sang xe kế tiếp.'); await goToNextUncertain(); }
        else { MANUAL.keys = new Set(keys); applyManualView(); }
      } catch (_) {}
    }, 700);
  });
  async function goToNextUncertain() {
    let list = [];
    try { list = (await DB.dbGetAll(ST_ITEMS)).map(normItem); } catch (_) { list = []; }
    list.sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
    const pos = MANUAL.id ? list.findIndex(x => x.id === MANUAL.id) : -1;
    const ordered = list.slice(pos + 1).concat(list.slice(0, pos + 1))
      .filter(x => uncKeys(x).length && _aiClassOf(x) === 'nghi_van');   // cùng định nghĩa «nghi vấn» với bộ lọc / số đếm / chip
    if (!ordered.length) {
      MANUAL.on = false; MANUAL.id = null; MANUAL.keys = new Set(); applyManualView();
      toast('✅ Hoàn tất: không còn mục nghi vấn.'); return;
    }
    const it = ordered[0], keys = uncKeys(it);
    MANUAL.on = true; MANUAL.id = it.id; MANUAL.keys = new Set(keys);
    try {
      // Đặt giá trị RỒI phát sự kiện: handler trong scan-review.js mới cập nhật R.filter / R.checker / R.search / R.page
      // (trước đây chỉ gán .value → ô chọn hiện «Tất cả» nhưng R.filter vẫn là «Cần xem xét» → thẻ nghi vấn bị ẩn)
      const fEl = document.getElementById('rvFilter'); if (fEl && fEl.value !== 'all') { fEl.value = 'all'; fEl.dispatchEvent(new Event('change')); }
      const cEl = document.getElementById('rvChecker'); if (cEl && cEl.value !== '') { cEl.value = ''; cEl.dispatchEvent(new Event('change')); }
      const sEl = document.getElementById('rvSearch'); if (sEl && sEl.value !== '') { sEl.value = ''; sEl.dispatchEvent(new Event('input')); }
      const avEl = document.getElementById('rvAvFilter'); if (avEl && avEl.value !== 'all') { avEl.value = 'all'; avEl.dispatchEvent(new Event('change')); }
    } catch (_) {}
    await refreshReviewUi(true);
    await goToItem(it.id, true);                                       // mở thẻ + khung ảnh đúng phiếu/vùng xe
    ensureManualObserver(); applyManualView();
    setTimeout(() => {
      try {
        const row = document.querySelector(`.rv-card[data-id="${CSS.escape(it.id)}"] .rv-row[data-field="${CSS.escape(keys[0])}"]`);
        if (row) row.scrollIntoView({ block: 'center', behavior: 'smooth' });
      } catch (_) {}
    }, 300);
  }

  /* ---------- HÀM MỚI: bindRecheckUI — gắn sự kiện cho nút/bộ lọc mới ---------- */
  function bindRecheckUI() {
    // #rvAvFilter đã được bindReviewUI (scan-review.js) xử lý — không gắn trùng
    const btnNext = document.getElementById('btnNextUncertain');
    if (btnNext && !btnNext._rvBound) { btnNext._rvBound = true; btnNext.addEventListener('click', goToNextUncertain); }
    // #btnRecheckAll: capture + stopImmediatePropagation → chỉ logic mới chạy. Đang chạy ngầm thì bấm = hỏi dừng.
    const btnAll = document.getElementById('btnRecheckAll');
    if (btnAll && !btnAll._rvBound) {
      btnAll._rvBound = true;
      btnAll.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopImmediatePropagation();
        if (window._aiRecheckRunning) { _uiDo('open'); return; }       // đang chạy → mở bảng trạng thái (Tạm dừng / Dừng hẳn nằm trong đó)
        _idbGetProg().then(pr => { if (pr && pr.lan) return resumeRecheck(); return recheckAllUnchecked(); }).catch(() => {});
      }, true);
    }
    const btnMulti = document.getElementById('btnAuditMulti');   /*NP:P4-5*/
        if (btnMulti && !btnMulti._rvBound) { btnMulti._rvBound = true; btnMulti.addEventListener('click', (e) => { e.preventDefault(); roleAuditRun().catch(err => toast('Rà lại nhiều phiếu lỗi: ' + (err && err.message || err), true)); }); }
        const btnRev = document.getElementById('btnRevertOldAi');   /*AI2:P3-6*/
    if (btnRev && !btnRev._rvBound) { btnRev._rvBound = true; btnRev.addEventListener('click', (e) => { e.preventDefault(); revertAuditRun().catch(err => toast('Rà lại lỗi: ' + (err && err.message || err), true)); }); }
    ensureManualObserver();
  }

  /* ---------- Điều khiển cho bảng trạng thái (scan-ai-status.js) ---------- */
  function pauseRecheck() { if (window._aiRecheckRunning) window._aiRecheckAbort = true; }
  async function resumeRecheck() {
    if (window._aiRecheckRunning) return;
    const pr = await _idbGetProg();
    if (!pr || !pr.lan) return recheckAllUnchecked();
    pr.paused = false; pr.retryAt = 0; await _idbSetProg(pr);
    await runRecheckQueue({ onlyUnchecked: pr.onlyUnchecked !== false });
  }
  async function stopRecheckHard() {
    if (window._aiRecheckRunning) { window._aiRecheckHard = true; window._aiRecheckAbort = true; return; }
    await _idbClearProg(); _uiDo('stopped');
  }
  async function getRecheckProgress() { return _idbGetProg(); }

  /* ---------- Auto-bind khi DOM sẵn sàng ---------- */
  if (document.readyState !== 'loading') bindRecheckUI();
  else document.addEventListener('DOMContentLoaded', bindRecheckUI);

  /* ---------- Export ---------- */
  window.ScanRecheck = {
    THRESH_CONFIDENT,
    aiCompareItem, aiApplyCertain, runRecheckQueue, recheckAllUnchecked,
    recheckOne, resumeIfPending,
    ScanReviewAVFilter, goToNextUncertain, bindRecheckUI,
    stop: () => { window._aiRecheckAbort = true; },
    pause: pauseRecheck, resume: resumeRecheck, stopHard: stopRecheckHard, getProgress: getRecheckProgress,
    clearProgress: () => { _idbClearProg(); },
    auditOldAi: revertAuditRun, aiRevertPass, aiApplyRevert,   /*AI2:P3-6*/
        auditMultiPhieu: roleAuditRun, auditPlates: roleAuditPlates, aiRoleAuditItem, aiRolePassOne, AiRoleAudit,   /*NP:P4-6*/
  };
  // Mở lại web: chạy tiếp tiến độ dang dở (nếu có) sau khi hệ thống ổn định, rồi kiểm tra định kỳ
  setTimeout(() => { resumeIfPending().catch(() => {}); }, 25000);
  setInterval(() => { resumeIfPending().catch(() => {}); }, 10 * 60000);
})();