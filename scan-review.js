/* =========================================================================
   scan-review.js — SO SÁNH & XÁC NHẬN cập nhật từ phiếu scan
   Nạp SAU app.js, scan.js, scan-compare.js. Dùng ScanApp (DB, sự kiện) và các
   hàm toàn cục của app.js (state, FIELD_MAP, updateSingleRowFields, gasRequest...).

   Luồng:
     1. Mỗi tờ quét xong -> ScanApp phát 'sheetDone' -> tạo "mục" (item) cho TỪNG XE
        trên phiếu, lưu store scanItems (không chứa ảnh) + liên kết biển số ↔ phiếu
        (store plateLinks) để bảng chính hiện icon 📷 và lọc được.
        Với các tờ ĐÃ quét từ trước khi có module này: tự tạo mục khi mở màn so sánh.
     2. Màn "So sánh & xác nhận": trái = dữ liệu từ phiếu, phải = dữ liệu hiện có trên
        Sheet; mỗi trường khác/thiếu có quyết định: Cập nhật / Không / Để kiểm sau.
     3. "Áp dụng": ghi qua updateSingleRowFields() -> LOCAL-FIRST rồi đồng bộ NGẦM lên
        Google Sheet bằng hàng đợi sẵn có của app (không phá luồng cũ).
     4. Biển số KHÔNG có trong danh sách ("phiếu lạ"): khi bấm Cập nhật -> ghi vào HÀNG TRỐNG MỚI của sheet đang làm việc, CHỈ 5 cột AL–AP
        «Phiếu lạ - Biển số / Họ tên / CCCD / Địa chỉ / Số điện thoại» (các cột khác để trống; gửi lại cùng biển không tạo hàng trùng). Nếu sau đó xác định trùng xe đã có
        (đổi biển) -> chuyển dữ liệu về đúng dòng xe đó rồi XÓA hàng phiếu lạ.
   ========================================================================= */
const ScanReview = (() => {
  'use strict';
  const S = ScanApp, DB = S.db, C = ScanCompare;
  const ST_ITEMS = DB.ST_ITEMS, ST_LINKS = DB.ST_LINKS, ST_SCANS = DB.ST_SCANS;
  const norm = C.normPlate;
  const hdr = (key) => (FIELD_MAP.find(f => f.key === key) || {}).header || key;

  /* ------------------------------------------------------------------ */
  /* 1. LIÊN KẾT BIỂN SỐ ↔ PHIẾU (nạp RAM để bảng chính tra cứu tức thì) */
  /* ------------------------------------------------------------------ */
  // bienSo chuẩn hóa -> { bienSo, scanIds[], review:'da_kiem'|'chua_kiem', orphan, result }
  const linkMap = new Map();
  /* ===== CỜ TÍNH NĂNG — bật/tắt nút «Áp dụng tất cả» ===== */
  const SHOW_APPLY_ALL = false;   // true: hiện lại #btnRvApplyAll + chữ «(N mục)» ở chân modal So sánh

  /* ===== PHÂN LOẠI AI — DUY NHẤT một nguồn sự thật =====
     Trả về đúng 1 trong 6 giá trị; dùng chung cho: passesFilter, renderStats, renderAvFilterOptions,
     cardHtml (badge), nút «Kiểm thủ công mục nghi vấn» (goToNextUncertain đọc it.recheck gián tiếp),
     chip trạng thái (qua window.ScanReviewAI.aiClass).
     Đảm bảo tổng 6 nhóm = tổng số mục (không sót, không trùng) — có self-check trong console. */
  function aiClass(it) {
    if (!it) return 'chua_kiem_lai';
    const r = it.recheck || {};
    const unc = r.uncertain || {};
    const hasUnc = Object.keys(unc).some(k => !k.startsWith('_'));
    const lock = r.locked || {};
    const locks = Object.values(lock);
    const hasUserLock = locks.some(l => l && l.by === 'user');
    const hasAiLock   = locks.some(l => l && l.by === 'ai');
    const appliedAny  = it.applied && Object.keys(it.applied).length > 0;
    // 1) Lỗi — trừ khi người dùng đã xác nhận thủ công (ưu tiên thấp hơn khoá thủ công)
    if (r.status === 'error' && !hasUserLock) return 'loi';
    // 2) Còn nghi vấn — ưu tiên trên mọi trạng thái khác (đây là việc cần làm)
    if (hasUnc) return 'nghi_van';
    // 3) Người dùng đã xác nhận thủ công (khóa)
    if (r.status === 'manual' || hasUserLock) return 'khoa_thu_cong';
    // 4) AI đã áp dụng (có trường được ghi)
    if (appliedAny) return 'da_ghi';
    // 5) AI đã chắc chắn nhưng chưa cần ghi
    if (hasAiLock) return 'dung';
    // 6) Chưa kiểm lại
    return 'chua_kiem_lai';
  }
  // Tự kiểm tổng: in console, trả true nếu khớp
  function aiClassSelfCheck(views) {
    const arr = Array.isArray(views) ? views : (R.items || []).map(computeView);
    const groups = { chua_kiem_lai: 0, dung: 0, da_ghi: 0, nghi_van: 0, loi: 0, khoa_thu_cong: 0 };
    arr.forEach(v => { const c = aiClass(v.it); if (c in groups) groups[c]++; else console.error('[aiClassSelfCheck] Unknown class:', c, v.it && v.it.id); });
    const sum = Object.values(groups).reduce((a, b) => a + b, 0);
    const ok = sum === arr.length;
    console.log('[aiClassSelfCheck]', { total: arr.length, groups, sum, ok: ok ? 'OK ✓' : 'MISMATCH ✗' });
    return ok;
  }
  // Cập nhật nhãn các <option> của #rvAvFilter kèm số đếm
  function renderAvFilterOptions(views) {
    const el = document.getElementById('rvAvFilter');
    if (!el) return;
    const cur = el.value;
    const c = { chua_kiem_lai: 0, dung: 0, da_ghi: 0, nghi_van: 0, loi: 0, khoa_thu_cong: 0 };
    (views || []).forEach(v => { const k = aiClass(v.it); if (k in c) c[k]++; });
    const map = {
      all: (views || []).length,
      uncertain: c.nghi_van,
      certain:   c.dung + c.da_ghi,
      locked:    c.khoa_thu_cong,
      none:      (views || []).length - c.nghi_van,
      chua_kiem_lai: c.chua_kiem_lai,
      dung:          c.dung,
      da_ghi:        c.da_ghi,
      nghi_van:      c.nghi_van,
      loi:           c.loi,
      khoa_thu_cong: c.khoa_thu_cong,
    };
    Array.from(el.options).forEach(o => {
      const base = (o.textContent || '').replace(/\s*\(\d+\)\s*$/, '').trim();
      const n = map[o.value] != null ? map[o.value] : 0;
      o.textContent = `${base} (${n})`;
    });
    el.value = cur;
  }
  // Expose để scan-recheck.js dùng
  window.ScanReviewAI = { aiClass, selfCheck: aiClassSelfCheck, renderAvFilterOptions };

  let _renderTimer = null;
  // Vẽ lại bảng chính (gộp nhiều lần gọi, tránh vẽ liên tục khi đang quét ngầm)
  function refreshMainTable() {
    clearTimeout(_renderTimer);
    _renderTimer = setTimeout(() => { if (typeof renderTable === 'function' && state.rawData.length) renderTable(); }, 1200);
  }
  async function loadLinks() {
    try { (await DB.dbGetAll(ST_LINKS)).forEach(l => linkMap.set(l.bienSo, l)); } catch (e) { console.warn('Không nạp được plateLinks', e); }
  }
  async function itemsByIndex(index, value) {
    return (await DB.tx(ST_ITEMS, 'readonly', os => os.index(index).getAll(value))) || [];
  }
  // Tính lại liên kết của 1 biển từ các mục của nó (1 biển có thể xuất hiện trên nhiều phiếu)
  async function recomputeLink(plate) {
    if (!plate) return;
    const items = await itemsByIndex('bienSo', plate);
    if (!items.length) { linkMap.delete(plate); await DB.dbDelete(ST_LINKS, plate); return; }
    items.sort((a, b) => a.createdAt - b.createdAt);
    const link = {
      bienSo: plate,
      scanIds: [...new Set(items.map(i => i.scanId))],
      review: items.every(i => i.review === 'da_kiem') ? 'da_kiem' : 'chua_kiem',
      orphan: items.every(i => !!i.orphan),
      result: items[items.length - 1].result || '',
      updatedAt: Date.now(),
    };
    /*NM:P5-20*/ // nhiều phiếu cùng 1 biển: so tình trạng đọc được giữa các phiếu; khác nhau → cờ «mâu thuẫn», KHÔNG tự chọn
    {
      const api = window.ScanStatusApi;
      const keyOf = (it) => {
        const sd = it.scanData || {}, raw = String(sd.statusRaw || sd.tinhTrangGoc || '').trim();
        if (!raw) return '';
        return (api && api.canonicalStatus && api.canonicalStatus(raw)) || (api && api.normText ? api.normText(raw) : raw.toLowerCase());
      };
      const bySc = new Map();
      items.forEach(it => { const k = keyOf(it); if (k && !bySc.has(it.scanId)) bySc.set(it.scanId, k); });
      link.conflict = link.scanIds.length > 1 && new Set(bySc.values()).size > 1;
      if (link.conflict) {
        for (const it of items) {
          if (it.done || it.needsReview) continue;
          it.needsReview = true;
          it.recheck = it.recheck || { uncertain: {}, locked: {}, lan: 0 };
          it.recheck.uncertain = it.recheck.uncertain || {};
          if (!it.recheck.uncertain.trangThaiXe) it.recheck.uncertain.trangThaiXe = 'NGHI VẤN: mâu thuẫn giữa các phiếu cùng biển — xem ảnh từng phiếu rồi chọn';
          try { await DB.dbPut(ST_ITEMS, it); } catch (e) { /* bỏ qua */ }
          const mem = (R.items || []).find(x => x.id === it.id);
          if (mem) { mem.needsReview = true; mem.recheck = it.recheck; }
        }
      }
    }
    linkMap.set(plate, link);
    await DB.dbPut(ST_LINKS, link);
  }

  /* ------------------------------------------------------------------ */
  /* 2. TẠO MỤC SO SÁNH TỪ KẾT QUẢ GEMINI                                */
  /* ------------------------------------------------------------------ */
  // Các trường được so sánh/cập nhật (khóa trùng FIELD_MAP của app.js)
  const SPECS = [
    { key: 'chuXe', label: 'Chủ phương tiện', cmp: C.cmpName },
    { key: 'cccd', label: 'Số CCCD/MST', cmp: C.cmpCccd },
    { key: 'soDienThoai', label: 'Số điện thoại', cmp: C.cmpPhone },
    // «Tình trạng phương tiện» trên phiếu ↔ «Trạng thái xe» ở trang chủ (danh sách STATUS_OPTIONS, bổ sung được)
    { key: 'trangThaiXe', label: 'Trạng thái xe (tình trạng phương tiện)', cmp: C.cmpStatus },
    { key: 'ghiChu', label: 'Ghi chú', cmp: C.cmpNote },
    { key: 'tinhTrangCamKet', label: 'Tình trạng cam kết', cmp: C.cmpCommit },
    // Người kiểm phiếu (cột AQ): trường "meta" — không làm xe bị tính là "có khác biệt", chỉ ghi kèm khi áp dụng.
    // TÁCH RIÊNG với «Người thực hiện» (cột AA, dùng ở bảng chính / Chi tiết chủ phương tiện): màn đối chiếu phiếu KHÔNG đọc/ghi cột AA.
    { key: 'nguoiKiemPhieu', label: 'Người kiểm phiếu', cmp: C.cmpAssignee, meta: true },
  ];
  const NOTEWORTHY = (code) => code && !['khong_ro', 'dang_hoat_dong'].includes(code);

  /* ---- «Chủ xe đã chết»: hậu tố « (Đã chết)» nối vào tên chủ xe bên Google Sheet ---- */
  const DEAD_SUFFIX = ' (Đã chết)';
  const DEAD_RE = /\s*\(\s*(?:đã\s+)?chết\s*\)\s*$/i;   /*AI2:P3-7*/ // nhận cả «(Đã chết)» (cơ chế sẵn có) lẫn «(chết)» mà AI từng ghi sai
  const isDead = (name) => DEAD_RE.test(String(name || ''));
  const stripDead = (name) => String(name || '').replace(DEAD_RE, '').trim();

  /* ---- NGƯỜI MUA / NGƯỜI SỬ DỤNG XE ----
     Thông tin trên phiếu có thể là của người mua hoặc người đang sử dụng xe (không phải chủ xe đứng tên). Mỗi vai trò có 4 cột riêng trên Sheet:
     «Người mua - Họ tên / Địa chỉ / Số CCCD / Số điện thoại» và «Người sử dụng xe - …». Cột chưa có thì Apps Script (updateRow_) tự tạo thêm ở cột trống đầu tiên. */
  const PARTY_ROLES = { buyer: { label: 'Người mua', prefix: 'nguoiMua' }, user: { label: 'Người sử dụng xe', prefix: 'nguoiSuDung' } };
  const PARTY_FIELDS = [
    // from = khóa trong scanData dùng làm giá trị mặc định (partyTen/partyCccd/partySdt do buildScanData tính theo quy tắc ĐKX);
    // legacy = khóa của mục tạo từ bản cũ (chưa có partyXxx) -> vẫn dùng được
    { k: 'ten', suffix: 'Ten', label: 'Họ tên', from: 'partyTen', legacy: 'chuXe' },
    { k: 'diaChi', suffix: 'DiaChi', label: 'Địa chỉ', from: 'partyDiaChi' },   /*NP:P6-9*/
    { k: 'cccd', suffix: 'Cccd', label: 'Số CCCD', from: 'partyCccd', legacy: 'cccd' },
    { k: 'sdt', suffix: 'Sdt', label: 'Số điện thoại', from: 'partySdt', legacy: 'soDienThoai' },
  ];
  const PARTY_OWNER_KEYS = ['chuXe', 'cccd', 'soDienThoai'];               // các trường «chủ xe» không còn so sánh khi phiếu là của người mua / người sử dụng
  const partyKey = (role, f) => PARTY_ROLES[role].prefix + f.suffix;
  const partyHeader = (role, f) => `${PARTY_ROLES[role].label} - ${f.label}`;
  const partyKeys = (role) => PARTY_FIELDS.map(f => partyKey(role, f));
  // Đăng ký 8 cột mới vào FIELD_MAP (app.js) lúc chạy: sao chép dạng của cột «Kết quả đối chiếu phiếu» để updateSingleRowFields / gasRequest
  // hiểu khóa mới → tiêu đề cột. Đã có sẵn trong FIELD_MAP thì bỏ qua (nên chuyển hẳn vào app.js khi tiện).
  function ensurePartyFields() {
    try {
      if (typeof FIELD_MAP === 'undefined' || !Array.isArray(FIELD_MAP)) return;
      const tpl = FIELD_MAP.find(f => f.key === 'ketQuaPhieu') || FIELD_MAP.find(f => f.key === 'kiemPhieu');
      if (!tpl) return;
      for (const role of Object.keys(PARTY_ROLES)) for (const f of PARTY_FIELDS) {
        const key = partyKey(role, f), header = partyHeader(role, f);
        if (FIELD_MAP.some(x => x.key === key)) continue;
        const e = {};
        for (const p of Object.keys(tpl)) e[p] = Array.isArray(tpl[p]) ? [header] : tpl[p];   // không để bí danh của cột mẫu trùng sang cột mới
        e.key = key; e.header = header; FIELD_MAP.push(e);
      }
    } catch (err) { console.warn('[scan-review] không đăng ký được cột người mua / sử dụng', err); }
  }
  ensurePartyFields();

  /* ---- TRƯỜNG THÔNG TIN MỚI (người dùng chọn thêm trong So sánh phiếu) ----
     Người dùng TÌM + CHỌN một cột đã có trên Google Sheet, nhập GIÁ TRỊ → lưu trong mục phiếu (it.customFields) → «Ghi lên Sheet»:
     tên trường = tiêu đề cột có sẵn. KHÔNG cho gõ tên tự do nên không phát sinh cột mới (xem cfSelectable / onCfAdd bên dưới).
     Danh sách tên trường đã từng thêm được nhớ ở localStorage và đăng ký lại vào FIELD_MAP mỗi lần mở trang (để đọc lại đúng cột khi tải Sheet). */
  const CF_DEFS_KEY = 'rvCustomFieldDefs';
  const CF_PREFIX = 'cf_';
  const cfPlain = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/gi, 'd').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const cfKey = (name) => CF_PREFIX + cfPlain(name).replace(/ /g, '_');
  const cfLoadDefs = () => { try { const a = JSON.parse(localStorage.getItem(CF_DEFS_KEY) || '[]'); return Array.isArray(a) ? a.filter(d => d && d.key && d.header) : []; } catch (e) { return []; } };
  const cfSaveDefs = (defs) => { try { localStorage.setItem(CF_DEFS_KEY, JSON.stringify(defs)); } catch (e) { /* bỏ qua */ } };
  function cfRegister(def) {                                           // khóa → tiêu đề cột trong FIELD_MAP (app.js) để updateSingleRowFields / processRows hiểu
    try {
      if (typeof FIELD_MAP === 'undefined' || !Array.isArray(FIELD_MAP)) return false;
      if (FIELD_MAP.some(x => x.key === def.key)) return true;
      const tpl = FIELD_MAP.find(f => f.key === 'ketQuaPhieu') || FIELD_MAP.find(f => f.key === 'kiemPhieu');
      if (!tpl) return false;
      const e = {};
      for (const p of Object.keys(tpl)) e[p] = Array.isArray(tpl[p]) ? [def.header] : tpl[p];
      e.key = def.key; e.header = def.header; FIELD_MAP.push(e);
      return true;
    } catch (err) { console.warn('[scan-review] không đăng ký được trường mới', err); return false; }
  }
  cfLoadDefs().forEach(cfRegister);
  /* ---- NGƯỜI SỬ DỤNG XE = cột AH → AK của sheet «Tong hop» ----
     AH «Người sử dụng xe - Họ tên» · AI «… - Địa chỉ» · AJ «… - Số CCCD» · AK «… - Số điện thoại»  (khóa nguoiSuDungTen / DiaChi / Cccd / Sdt).
     Khi phiếu có dòng «Tên người mua / người sử dụng», 4 trường này được ĐƯA VÀO BẢNG ĐỐI CHIẾU như Chủ xe: so phiếu ↔ Sheet, sửa phiếu, sửa Sheet,
     chọn nguồn (phiếu / Sheet), xác nhận đã đối chiếu ảnh, áp dụng cả xe, hoàn tác… (mọi cơ chế đó chạy theo SPECS nên dùng chung 100% với Chủ xe). */
  const USER_COL_FIRST = 33;                                                   // AH = cột thứ 34 → chỉ số 33 (A = 0); chỉ dùng để ghi chú / log
  // So sánh văn bản thường (địa chỉ): bỏ dấu / hoa-thường / ký tự lạ; phiếu trống => không có gì để đối chiếu
  function cmpPlainText(sv, dsv) {
    const a = C.flat(sv), b = C.flat(dsv);
    if (!a) return { state: 'same' };
    if (!b) return { state: 'fill', newVal: String(sv).trim(), defaultDecision: 'apply', note: 'Sheet đang trống → điền từ phiếu' };
    if (a === b || b.includes(a) || a.includes(b)) return { state: 'same' };
    return { state: 'diff', newVal: String(sv).trim(), defaultDecision: 'later', note: 'Phiếu và Sheet khác nhau — chọn nguồn đúng' };
  }
  const USER_CMP = { ten: (a, b) => C.cmpName(a, b), diaChi: cmpPlainText, cccd: (a, b) => C.cmpCccd(a, b), sdt: (a, b) => C.cmpPhone(a, b) };
  const USER_SPECS = PARTY_FIELDS.map(f => ({ key: partyKey('user', f), label: 'Người sử dụng xe - ' + f.label, cmp: USER_CMP[f.k], pf: f, party: true }));
  const USER_BY_KEY = Object.fromEntries(USER_SPECS.map(sp => [sp.key, sp]));
  // NGƯỜI MUA cũng có 4 dòng đối chiếu riêng (phiếu ↔ Sheet) như Người sử dụng — trước đây chỉ có khung nhập, không đối chiếu được
  const BUYER_SPECS = PARTY_FIELDS.map(f => ({ key: partyKey('buyer', f), label: 'Người mua - ' + f.label, cmp: USER_CMP[f.k], pf: f, party: true }));
  const PARTY_ALL_SPECS = USER_SPECS.concat(BUYER_SPECS);
  const PARTY_BY_KEY = Object.fromEntries(PARTY_ALL_SPECS.map(sp => [sp.key, sp]));
  const buyerMode = (it) => !!it && it.partyRole === 'buyer';
    /*NP:P3-1*/ // VAI TRÒ TỪNG PHIẾU: MỘT NƠI quyết định. Muốn đổi ngưỡng / mã trạng thái thì sửa ROLE_CFG, ROLE_CODES, ROLE_LABELS_BY_STATUS ngay dưới.
    const ROLE = { OLD: 'chu_cu', BUYER: 'nguoi_mua', CUR: 'chu_hien_tai', UNK: 'chua_ro' };
    const ROLE_LABEL = { chu_cu: 'Chủ cũ (đã bán)', nguoi_mua: 'Người mua/đang sử dụng', chu_hien_tai: 'Chủ hiện tại (vẫn dùng)', chua_ro: 'Chưa rõ' };
    const ROLE_CFG = { confExact: 95, confNear: 75, confCccd: 98, confDiff: 85, minConf: 70, minNameLen: 4, levMax: 2, levMinLen: 8 };
    const ROLE_CODES = {
      sold: ['ban_chua_sang_ten', 'da_ban_chua_sang_ten', 'ban_khong_ro', 'ban_khong_ro_nguoi_su_dung', 'ban_da_biet_nguoi_mua', 'mat', 'mat_cap'],
      active: ['con_su_dung', 'dang_hoat_dong'],
      bought: ['mua_chua_sang_ten'],
    };
    const ROLE_LABELS_BY_STATUS = { sold: ['Đã bán chưa sang tên', 'Bán không rõ người sử dụng', 'Mất cắp'], active: ['Còn sử dụng'] };
    const ROLE_NOTE_TXT = { chu_cu: 'chủ cũ, đã bán chưa sang tên', nguoi_mua: 'đang sử dụng theo phiếu', chu_hien_tai: 'chủ hiện tại, vẫn sử dụng' };
    const rolePlain = (s) => String(s == null ? '' : s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/gi, 'd').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    // Tình trạng đọc được trên phiếu → 'sold' | 'active' | 'bought' | '' (chữ trên phiếu thắng mã Gemini, giống mapStatusToOption)
    function roleStatusKind(it) {
      const sd = (it && it.scanData) || {};
      const raw = String(sd.statusRaw || sd.tinhTrangGoc || '').trim();
      if (raw) {
        const t = _normStatusText(raw);
        if (/\bmua\b/.test(t) && /chua sang ten/.test(t)) return 'bought';
        const cn = canonicalStatus(raw);
        if (cn && ROLE_LABELS_BY_STATUS.sold.includes(cn)) return 'sold';
        if (cn && ROLE_LABELS_BY_STATUS.active.includes(cn)) return 'active';
      }
      const code = String(sd.statusCode || sd.tinhTrangCode || '').trim();
      if (ROLE_CODES.sold.includes(code)) return 'sold';
      if (ROLE_CODES.active.includes(code)) return 'active';
      if (ROLE_CODES.bought.includes(code)) return 'bought';
      return '';
    }
    // Người kê khai ↔ chủ xe trên Sheet: { rel: 'same'|'diff'|'unknown', conf, why }
    function roleNameRel(it, row) {
      const sd = it.scanData || {};
      const decl = stripDead(String(sd.chuPhieu || sd.chuXe || '')), own = stripDead(String((row && row.chuXe) || ''));
      const c1 = String(sd.cccd || sd.partyCccd || '').trim(), c2 = String((row && row.cccd) || '').trim();
      if (c1 && c2 && typeof cccdSameLZ === 'function' && cccdSameLZ(c1, c2)) return { rel: 'same', conf: ROLE_CFG.confCccd, why: 'CCCD người kê khai trùng chủ xe trên Sheet' };
      const strip = (s) => (typeof stripNameSuffix === 'function' ? stripNameSuffix(s) : s);
      const a = rolePlain(strip(decl)), b = rolePlain(strip(own));
      if (a.length < ROLE_CFG.minNameLen || b.length < ROLE_CFG.minNameLen) return { rel: 'unknown', conf: 0, why: 'tên người kê khai hoặc chủ xe trên Sheet trống / đọc mờ' };
      if (a === b) return { rel: 'same', conf: ROLE_CFG.confExact, why: 'tên người kê khai trùng chủ xe trên Sheet' };
      if (typeof isFuzzyNameMatch === 'function' && isFuzzyNameMatch(strip(decl), strip(own))) return { rel: 'same', conf: ROLE_CFG.confNear, why: 'tên người kê khai gần đúng chủ xe trên Sheet' };
      if (a.length >= ROLE_CFG.levMinLen && b.length >= ROLE_CFG.levMinLen && typeof levenshtein === 'function' && levenshtein(a, b) <= ROLE_CFG.levMax) return { rel: 'same', conf: ROLE_CFG.confNear, why: 'tên người kê khai gần đúng chủ xe trên Sheet (lệch ≤ ' + ROLE_CFG.levMax + ' ký tự)' };
      return { rel: 'diff', conf: ROLE_CFG.confDiff, why: 'tên người kê khai KHÁC chủ xe trên Sheet' };
    }
    // MỘT hàm duy nhất quyết định vai trò (hiển thị, so sánh, áp dụng, ghi chú, lọc đều dùng qua effRole)
    function decideRole(it, row) {
      const U = (why) => ({ role: ROLE.UNK, why, conf: 0 });
      if (!row) return U('xe chưa có trong Sheet — chưa có chủ xe để đối chiếu');
      const nm = roleNameRel(it, row), kind = roleStatusKind(it);
      if (nm.rel === 'unknown') return U(nm.why);
      if (nm.conf < ROLE_CFG.minConf) return U('độ tin cậy thấp (' + nm.conf + ')');
      if (!kind) return U('chưa đọc được tình trạng phương tiện trên phiếu');
      if (nm.rel === 'same') {
        if (kind === 'sold') return { role: ROLE.OLD, why: nm.why + ' + tình trạng «đã bán»', conf: nm.conf };
        if (kind === 'active') return { role: ROLE.CUR, why: nm.why + ' + tình trạng «đang hoạt động»', conf: nm.conf };
        return U('mâu thuẫn: người kê khai là chủ xe nhưng ghi «mua chưa sang tên»');
      }
      if (kind === 'active' || kind === 'bought') return { role: ROLE.BUYER, why: nm.why + ' + tình trạng «' + (kind === 'bought' ? 'mua chưa sang tên' : 'đang hoạt động') + '»', conf: nm.conf };
      return U('mâu thuẫn: người khác với chủ xe nhưng ghi «đã bán»');
    }
    /*AL:P6*/ // Biển trên phiếu ≠ biển xe: chỉ trùng tên chủ / CCCD không đủ → hạ mạnh độ tin cậy, tối đa mức «Nên xem lại» (vai trò = Chưa rõ)
        function capRoleByPlate(it, row, r) {
          const PG = window.PlateGuard; if (!PG || !row || !it) return r;
          const cmp = PG.comparePlates(row.bienSo, it.bienSoRaw || it.bienSo);
          if (cmp.level !== 'DIFFERENT') return r;
          const sc = PG.scoreConfidence((r.conf || 0) / 100, { plateLevel: 'DIFFERENT', ownerMatch: r.role !== ROLE.UNK });
          return { role: ROLE.UNK, why: cmp.message + ' — chỉ trùng tên chủ, nên xem lại' + (r.why ? ' (' + r.why + ')' : ''), conf: Math.round(sc.score * 100) };
        }
        const _roleMemo = new WeakMap();
    function roleInfo(it) {
      if (!it) return { role: '', why: '', conf: 0, by: '' };
      if (it.roleBy === 'user' && it.role) return { role: it.role, why: it.roleWhy || 'Người dùng chọn', conf: 100, by: 'user' };   // vai trò người dùng chọn: KHOÁ, AI không đổi lại
      const row = (it.bienSo ? (dsIndex().get(it.bienSo) || []) : [])[0] || null, sd = it.scanData || {};
      const sig = [row && row.chuXe, row && row.cccd, row && row.bienSo, it.bienSoRaw, sd.chuPhieu, sd.chuXe, sd.cccd, sd.partyCccd, sd.statusRaw, sd.tinhTrangGoc, sd.statusCode, sd.tinhTrangCode].join('\u0001');
      const m = _roleMemo.get(it); if (m && m.sig === sig) return m.res;
      const r = capRoleByPlate(it, row, decideRole(it, row)), res = { role: r.role, why: r.why, conf: r.conf, by: 'ai' };
      _roleMemo.set(it, { sig, res });
      return res;
    }
    const effRole = (it) => roleInfo(it).role;
    function syncRole(it) {   // lưu kết quả gợi ý của AI vào mục (it.role / roleBy / roleWhy / roleConf); KHÔNG đụng vai trò người dùng chọn
      if (!it || it.roleBy === 'user') return;
      const r = roleInfo(it);
      if (it.role !== r.role || it.roleWhy !== r.why || it.roleConf !== r.conf) { it.role = r.role; it.roleBy = 'ai'; it.roleWhy = r.why; it.roleConf = r.conf; }
    }
    const roleMovesOwner = (it) => !!it && !it.partyRole && !it.userSkip && effRole(it) === ROLE.BUYER;   // phiếu người mua: Chủ xe / CCCD / SĐT không so với Sheet
    function roleBuyerDefault(it, f) {   // phiếu người mua tự khai: người kê khai chính là «Người sử dụng xe»
      if (effRole(it) !== ROLE.BUYER) return '';
      const sd = it.scanData || {};
      return f.k === 'ten' ? String(sd.chuPhieu || sd.chuXe || '') : (f.k === 'cccd' ? String(sd.cccd || '') : (f.k === 'sdt' ? String(sd.soDienThoai || '') : (f.k === 'diaChi' ? String(sd.diaChiChuPhieu || '') : '')));   /*NP:P6-10*/
    }
    function groupHasBuyer(it) {   // nhóm đã có phiếu người mua xác định được người mua?
      return groupMembers(it).some(x => x.id !== it.id && x.scanId !== it.scanId && effRole(x) === ROLE.BUYER && !!String(partyValue(x, PARTY_FIELDS[0]) || '').trim());
    }
    function roleAdjustStatus(it, s) {   // «Trạng thái xe» theo vai trò
      const r = effRole(it);
      if (r === ROLE.BUYER) return '';   // phiếu người mua KHÔNG ghi đè trạng thái do chủ cũ khai
      if (r === ROLE.OLD && s === 'Bán không rõ người sử dụng' && groupHasBuyer(it)) return 'Đã bán chưa sang tên';
      return s;
    }
    function roleNoteText(it) {   // ghi chú nêu đủ các phiếu: ngày, người khai, vai trò
      const r = effRole(it);
      if (r !== ROLE.OLD && r !== ROLE.BUYER && r !== ROLE.CUR) return '';
      const known = groupMembers(it).filter(x => [ROLE.OLD, ROLE.BUYER, ROLE.CUR].includes(effRole(x)));
      if (r !== ROLE.BUYER && known.length < 2) return '';
      const p2 = (n) => String(n).padStart(2, '0'), clean = (s) => String(s || '').replace(/[|;]+/g, ' ').replace(/\s+/g, ' ').trim();
      return '👥Vai trò phiếu: ' + known.map((x) => {
        const d = x.createdAt ? new Date(x.createdAt) : null, sd = x.scanData || {};
        return 'phiếu ' + (d ? p2(d.getDate()) + '/' + p2(d.getMonth() + 1) : '?') + ' (' + (clean(sd.chuPhieu || sd.chuXe) || '?') + '): ' + ROLE_NOTE_TXT[effRole(x)];
      }).join('; ');
    }
    function withRoleNote(note, text) {   // chạy lại không nhân đôi
      const base = String(note || '').trim(), re = /👥Vai trò phiếu: (?:(?! · AI kiểm lần)[^|])*/;   /*NP:P5-2*/
      if (text && base.split(' | ').some(p => p.trim() === String(text).trim())) return base;   /*NP:P3-9*/ // đã có đúng đoạn này → giữ nguyên
            if (re.test(base)) return base.replace(re, (mm) => text + (/\s$/.test(mm) ? ' ' : '')).trim();   /*NP:P5-2*/
      return (base ? base + ' | ' : '') + text;
    }
    function roleSelectHtml(m) {   // menu vai trò ngay cạnh nút «Phiếu k»
      const info = roleInfo(m), byUser = m.roleBy === 'user' && !!m.role, id = escapeHtml(m.id);
      const auto = '↻ Tự động: ' + (ROLE_LABEL[info.role] || 'Chưa rõ') + (info.role && !byUser ? ' (' + info.conf + '%)' : '');
      const opts = [['', auto]].concat(Object.keys(ROLE_LABEL).map(k => [k, ROLE_LABEL[k]]));
      return `<select class="row-inline-select" data-act="role-set" data-id="${id}" title="${escapeHtml((byUser ? '🔒 Bạn đã chọn — AI không đổi lại. ' : 'AI gợi ý: ') + (info.why || ''))}">`
        + opts.map(([k, l]) => `<option value="${k}" ${(byUser ? m.role : '') === k ? 'selected' : ''}>${escapeHtml(l)}</option>`).join('') + '</select>';
    }
    function roleResetDecisions(it) {   // đổi vai trò → quyết định điền lại theo vai trò mới (trừ trường người dùng đã xác nhận / khoá)
      const lock = (it.recheck && it.recheck.locked) || {};
      ['chuXe', 'cccd', 'soDienThoai', 'trangThaiXe'].concat(partyKeys('user')).forEach(k => {
        if ((lock[k] && lock[k].by === 'user') || (it.fieldChecked && it.fieldChecked[k])) return;
        delete it.decisions[k]; delete it.source[k];
      });
    }
    async function onRoleSet(it, val) {
      await track(it, 'Đổi vai trò phiếu', async () => {
        if (val && ROLE_LABEL[val]) { it.role = val; it.roleBy = 'user'; it.roleWhy = 'Người dùng chọn'; it.roleConf = 100; }
        else { it.role = ''; it.roleBy = ''; it.roleWhy = ''; it.roleConf = 0; }
        roleResetDecisions(it);
        cleanPartySpecs(it);
        await persistEdit(it);
      });
      renderReview();
    }
    window.ScanRole = { ROLE, ROLE_LABEL, ROLE_CFG, decideRole, roleInfo, effRole, roleStatusKind, roleAdjustStatus, roleNoteText, withRoleNote, roleSelectHtml, groupHasBuyer };   // cho scan-recheck.js (P4) dùng chung
  /*NP:P3-1-END*/
  // TRƯỜNG THÔNG TIN MỚI (it.customFields) cũng thành 1 dòng đối chiếu: giá trị nhập (bên phiếu) ↔ giá trị hiện có trên Sheet
  const customSpecOf = (cf) => ({ key: cf.key, label: cf.name, cmp: cmpPlainText, custom: true, cfid: cf.id });
  const customSpecs = (it) => ((it && it.customFields) || []).map(customSpecOf);
  const customByKey = (it, key) => ((it && it.customFields) || []).find(c => c.key === key) || null;
  const isCustomKey = (key) => String(key || '').startsWith(CF_PREFIX);
  // Giá trị 1 ô trên Sheet (trường mới: nếu cột chưa nằm trong FIELD_MAP thì đọc ở _extra theo tên cột)
  const sheetVal = (row, key, it) => {
    if (!row) return '';
    if (row[key]) return row[key];
    const cf = isCustomKey(key) ? customByKey(it, key) : null;
    return (cf && row._extra && row._extra[cf.name]) || '';
  };
  // Có đưa «Người sử dụng xe» vào bảng đối chiếu không? — chọn tay vai trò «Người sử dụng xe», hoặc (tự động) phiếu có dòng người mua / sử dụng
  // và người dùng chưa chọn «Không có người sử dụng». Vai trò «Người mua» vẫn dùng khung cũ.
  const userMode = (it) => !!it && (it.partyRole === 'user' || (!it.partyRole && !it.userSkip && (!!String((it.scanData || {}).nguoiDung || '').trim() || effRole(it) === ROLE.BUYER /*NP:P3-3*/)));
  // Danh sách trường của 1 xe: 4 trường Người sử dụng chèn ngay sau Chủ xe / CCCD / SĐT cho dễ nhìn
  const specsFor = (it) => {
    const party = userMode(it) ? USER_SPECS : (buyerMode(it) ? BUYER_SPECS : []);     // vai trò nào được chọn → có ngay 4 dòng đối chiếu của vai trò đó
    return SPECS.slice(0, 3).concat(party, SPECS.slice(3), customSpecs(it));         // trường thông tin mới nằm cuối bảng
  };
  // Giá trị MẶC ĐỊNH bên phiếu của 1 trường người sử dụng (chưa tính chỗ người dùng sửa ở bảng)
  const userDefault = (it, key) => PARTY_BY_KEY[key] ? (partyDefault(it, PARTY_BY_KEY[key].pf) || '').toString().trim() : '';
  // Khớp cột AH–AK theo TIÊU ĐỀ THỰC TẾ trên Sheet (chịu được gạch nối khác / thiếu dấu); gọi từ processRows() của app.js.
  // Khớp được thì gán khóa + đặt tiêu đề trong FIELD_MAP = tiêu đề thật => ghi ngược luôn trúng đúng cột, không tạo cột trùng.
  function resolveUserColumns(headers, headerToKey) {
    const plain = (t) => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/gi, 'd').toLowerCase();
    const WORD = { ten: /(ho ten|\bten\b)/, diaChi: /dia chi/, cccd: /(cccd|cmnd|\bmst\b|can cuoc)/, sdt: /(dien thoai|\bsdt\b|so dt)/ };
    const ROLE_RE = { user: (t) => /su dung/.test(t) && !/nguoi mua/.test(t), buyer: (t) => /nguoi mua/.test(t) && !/su dung/.test(t) };
    ['user', 'buyer'].forEach(role => PARTY_FIELDS.forEach(f => {
      const key = partyKey(role, f);
      if (headers.some(h => headerToKey[h] === key)) return;                    // đã khớp đúng tên
      const h = headers.find(x => !headerToKey[x] && ROLE_RE[role](plain(x)) && WORD[f.k].test(plain(x)));
      if (!h) { console.warn('[scan-review] Không thấy cột «' + partyHeader(role, f) + '»' + (role === 'user' ? ' (dự kiến cột AH–AK)' : '') + ' — sẽ tự tạo khi ghi.'); return; }
      headerToKey[h] = key;
      const e = (typeof FIELD_MAP !== 'undefined') && FIELD_MAP.find(x => x.key === key); if (e) e.header = h;
    }));
  }
  window.resolveUserColumns = resolveUserColumns;
  // Giá trị đang định ghi cho 1 ô của người mua / người sử dụng: ưu tiên chỗ người dùng đã sửa, không thì lấy từ phiếu
  const partyDefaultBase = (it, f) => !f.from ? '' : (f.from in it.scanData ? (it.scanData[f.from] || '') : (f.legacy ? (it.scanData[f.legacy] || '') : ''));
  // Khóa «chủ xe» ↔ trường người mua / sử dụng tương ứng
  const OWNER_TO_PARTY = { chuXe: 'ten', cccd: 'cccd', soDienThoai: 'sdt' };
  // Trường chủ xe này đã bị chuyển sang người mua / sử dụng chưa? (partyMoved null + có vai trò = mục cũ: chuyển cả 3)
  const partyDefault = (it, f) => { const b = partyDefaultBase(it, f); return (b || !f.from) ? b : roleBuyerDefault(it, f); };   /*NP:P3-3*/ // phiếu người mua tự khai: mặc định lấy người kê khai
    const ownerMoved = (it, key) => !!it && PARTY_OWNER_KEYS.includes(key) && ((!!it.partyRole && (!it.partyMoved || it.partyMoved.includes(key))) || roleMovesOwner(it));   /*NP:P3-3*/ // vai trò «người mua» cũng chuyển Chủ xe / CCCD / SĐT khỏi so sánh với Sheet
  const partyValue = (it, f) => String((it.partyEdits && f.k in it.partyEdits) ? it.partyEdits[f.k] : partyDefault(it, f)).trim();

  /* ---- QUY TẮC ĐỌC PHIẾU (chủ phiếu ≠ chủ phương tiện) ----
     • «Chủ hộ» đầu phiếu = CHỦ PHIẾU (người khai) — có thể KHÔNG phải chủ xe.
     • Từng dòng xe: «Tên trong ĐKX» = CHỦ PHƯƠNG TIỆN (chủ xe thật sự); dòng «Tên người mua / người sử dụng» = người đang dùng / mua xe.
     • CHỈ KHI dòng xe không ghi tên ĐKX mới coi tên chủ phiếu là chủ phương tiện.
     • CCCD / SĐT đầu phiếu thuộc CHỦ PHIẾU: chỉ đem so với chủ xe khi chủ phiếu chính là chủ xe; ngược lại chuyển sang «người mua / sử dụng».
     Khóa trên từng xe do scan.js (prompt Gemini) trả về; chấp nhận vài tên gọi để không vỡ khi đổi tên khóa. */
  const VEH_OWNER_KEYS = ['tenDKX', 'tenTrongDKX', 'chuPhuongTien', 'chuXe'];
  const VEH_USER_KEYS = ['nguoiMuaSuDung', 'nguoiMua', 'nguoiSuDung', 'tenNguoiMua', 'tenNguoiSuDung'];
  const pickStr = (o, keys) => { for (const k of keys) { const t = String((o && o[k]) == null ? '' : o[k]).trim(); if (t) return t; } return ''; };

  // Dữ liệu của 1 xe trên phiếu (thông tin chủ phiếu dùng chung cho mọi xe cùng phiếu)
  function buildScanData(ex, v) {
    /*PV2-C*/
    // `ex` có thể là extracted gốc (legacy) HOẶC ctx {chuHo,cccd,sdt,loaiPhieu,backHasContent,ghiChu} (do flattenDocVehicles dựng).
    // `v` có thể là vehicle legacy (bienSo/tinhTrang/tinhTrangGhiTrenPhieu/ghiChu) HOẶC contract mới (plate/statusCode/statusRaw/note/soKhung/soMay/stt/page/checkMark).
    const exS = ex || {};
    const vs = v || {};
    // tinhTrangCode/tinhTrangLabel dùng enum LEGACY (dang_hoat_dong | ban_khong_ro_nguoi_su_dung ...) vì nơi khác đang đọc.
    // statusCode (contract: con_su_dung | ban_khong_ro | ...) là trường thêm, giữ riêng ở `statusCode` bên dưới.
    const code = vs.tinhTrang || vs.tinhTrangCode || 'khong_ro';
    const label = S.TINH_TRANG_LABEL[code] || code;
    const notes = [];
    if (NOTEWORTHY(code)) notes.push(code === 'khac' ? (vs.tinhTrangGhiTrenPhieu || vs.statusRaw || label) : label);   /*QP:Q1-5*/ // «khác» → ghi NGUYÊN VĂN chữ trên phiếu
    const ghi = vs.ghiChu || vs.note;
    if (ghi) notes.push(ghi);
    if (exS.ghiChu) notes.push(exS.ghiChu);
    const chuPhieu = String(exS.chuHo || (exS.owner && exS.owner.name) || '').trim();
    const tenDKX = pickStr(vs, VEH_OWNER_KEYS), nguoiDung = pickStr(vs, VEH_USER_KEYS);
    const ownerName = tenDKX || chuPhieu;
    const holderIsOwner = !tenDKX || (!!C.flat(tenDKX) && C.flat(tenDKX) === C.flat(chuPhieu));
    const exCccd = exS.cccd || (exS.owner && exS.owner.cccd) || '';
    const exSdt = exS.sdt || (exS.owner && exS.owner.phone) || '';
    const exLoai = exS.loaiPhieu || (exS.docType === 'cam_ket' ? 'ban_cam_ket' : '');
        const exDiaChi = String(exS.diaChi || (exS.owner && exS.owner.address) || '').trim();   /*NP:P6-7*/
    return {
      chuXe: ownerName,
      cccd: holderIsOwner ? (pickStr(vs, ['cccd']) || exCccd || '') : '',
      soDienThoai: holderIsOwner ? (pickStr(vs, ['sdt', 'soDienThoai']) || exSdt || '') : '',
      chuPhieu, tenDKX, nguoiDung, ownerFromHead: !tenDKX,
      partyTen: nguoiDung || (holderIsOwner ? '' : chuPhieu),
      partyCccd: holderIsOwner ? '' : (exCccd || ''), partySdt: holderIsOwner ? '' : (exSdt || ''),
            partyDiaChi: holderIsOwner ? '' : exDiaChi, diaChiChuPhieu: exDiaChi,   /*NP:P6-8*/
      ghiChu: notes.join('; '),
      tinhTrangCamKet: (exLoai === 'ban_cam_ket' && exS.backHasContent) ? 'Đã ký cam kết' : '',
      tinhTrangCode: code, tinhTrangLabel: label,
      tinhTrangGoc: vs.tinhTrangGhiTrenPhieu || vs.statusRaw || '',
      loaiXe: vs.loaiXe || '', loaiPhieu: exLoai || '',
      // Trường Hợp đồng dữ liệu mới — thêm, không xoá trường cũ
      soKhung: vs.soKhung || '',
      soMay: vs.soMay || '',
      statusCode: vs.statusCode || '',
      statusRaw: vs.statusRaw || '',
      checkMark: !!vs.checkMark,
      conf: (typeof vs.conf === 'number') ? vs.conf : undefined,
      stt: vs.stt || 0,
      page: vs.page || 1,
      dupOf: vs.dupOf || null,
    };
  }

  /* ---- C1: chuẩn hoá danh sách XE theo Hợp đồng dữ liệu (docs[].vehicles[]) hoặc legacy (extracted.vehicles).
     Trả mảng phẳng: { v, doc, ctx, stt, page, plate, dupOf, statusCode, docComplete }.
     ctx = thông tin chủ phiếu/lọai phiếu "hiệu lực" cho xe đó (owner lấy từ doc.owner nếu có, rơi về ex.chuHo legacy). ---- */
  function flattenDocVehicles(ex) {
    /*PV2-C*/
    if (!ex) return [];
    const docs = Array.isArray(ex.docs) ? ex.docs : null;
    if (docs && docs.length) {
      const out = [];
      docs.forEach((doc, di) => {
        const vehicles = Array.isArray(doc && doc.vehicles) ? doc.vehicles : [];
        const owner = (doc && doc.owner) || {};
        const ctx = {
          chuHo: owner.name || '', cccd: owner.cccd || '', sdt: owner.phone || '', diaChi: owner.address || '',   /*NP:P6-5*/
          loaiPhieu: doc && doc.docType === 'cam_ket' ? 'ban_cam_ket' : (doc && doc.docType === 'danh_sach' ? 'phieu_thu_thap' : 'phieu_thu_thap'),
          backHasContent: !!ex.backHasContent,
          ghiChu: ex.ghiChu || '',
        };
        vehicles.forEach((v, vi) => {
          out.push({
            v, doc, ctx, docIdx: di,
            stt: (v && Number(v.stt)) || (vi + 1),
            page: (v && Number(v.page)) || 1,
            plate: (v && v.plate) || '',
            dupOf: (v && v.dupOf) || null,
            statusCode: (v && v.statusCode) || '',
            docComplete: doc && doc.complete !== false,
          });
        });
      });
      return out;
    }
    const vehicles = Array.isArray(ex.vehicles) ? ex.vehicles : [];
    return vehicles.map((v, i) => ({
      v, doc: ex, docIdx: 0,
      ctx: {
        chuHo: ex.chuHo || '', cccd: ex.cccd || '', sdt: ex.sdt || '', diaChi: ex.diaChi || '',   /*NP:P6-6*/
        loaiPhieu: ex.loaiPhieu || '',
        backHasContent: !!ex.backHasContent,
        ghiChu: ex.ghiChu || '',
      },
      stt: (v && Number(v.stt)) || (i + 1),
      page: (v && Number(v.page)) || 1,
      plate: (v && (v.plate || v.bienSo)) || '',
      dupOf: (v && v.dupOf) || null,
      statusCode: (v && v.statusCode) || '',
      docComplete: true,
    }));
  }

  // Tạo (nếu chưa có) các mục cho 1 tờ. KHÔNG ghi đè mục đã có (giữ quyết định của người dùng).
  async function createItemsForScan(scanId, extracted, label) {
    /*PV2-C*/
    // C1: xử lý TOÀN BỘ xe trong mọi doc và mọi trang. Idempotent theo (scanId + plate chuẩn hoá).
    const list = flattenDocVehicles(extracted);
    const seen = new Set();
    const touched = [];
    const totalStt = list.reduce((m, x) => Math.max(m, x.stt || 0), 0) || list.length;
    for (let i = 0; i < list.length; i++) {
      const ent = list[i];
      // C4: biển trùng trong cùng phiếu (đã bị verifyAndFillMissing đợt A set dupOf) → bỏ, không tạo mục thứ 2.
      const v = ent.v || {};
      const plate = norm(ent.plate || v.plate || v.bienSo || '');   // '' nếu máy không đọc được biển
      const isDup = !!ent.dupOf;   // biển trùng trong cùng phiếu: KHÔNG bỏ, tạo mục riêng + cờ NGHI VẤN
      const key = isDup ? ((plate || 'xe') + '~stt' + (ent.stt || i)) : (plate || ('#stt-' + (ent.stt || i)));
      if (seen.has(key)) continue;
      seen.add(key);
      const id = scanId + '|' + key;
      if (await DB.dbGet(ST_ITEMS, id)) continue;

      const scanData = buildScanData(ent.ctx || extracted, v);

      // C2: điền soKhung / soMay / loaiXe từ sheet nếu phiếu để trống (chỉ khi có biển khớp).
      const datasetFill = {};
      if (plate) {
        try {
          const rows = (dsIndex().get(plate) || []);
          if (rows.length) {
            const row = rows[0];
            ['soKhung', 'soMay', 'loaiXe'].forEach(f => {
              if (!scanData[f]) {
                const sv = sheetVal(row, f);
                if (sv) { scanData[f] = sv; datasetFill[f] = true; }
              }
            });
          }
        } catch (e) { /* dsIndex/sheetVal chưa sẵn sàng → bỏ qua */ }
      }

      const it = {
        id, scanId,
        bienSo: plate,
        bienSoRaw: v.plateRaw || v.bienSo || ent.plate || v.plate || '',   /*QP:Q4-1*/ // hiển thị đúng bản chép gốc «92A-007.35»
        sheetLabel: label || '',
        scanData,
        orphan: false, decisions: {}, applied: {}, review: 'chua_kiem', done: false, dirty: false,
        orphanDecision: null, orphanPushed: false, pushError: '', result: '',
        edits: {}, sheetEdits: {}, fixed: {}, imgChecked: false,
        slotX: ent.stt || (i + 1),
        slotTotal: totalStt,
        source: {}, fieldChecked: {}, sheetOk: {},
        createdAt: Date.now(), updatedAt: Date.now(),
        // Trường mới theo Hợp đồng dữ liệu (chỉ THÊM, không đổi trường cũ)
        stt: ent.stt || (i + 1),
        page: ent.page || 1,
        dupOf: ent.dupOf || null,
        statusCode: ent.statusCode || '',
        datasetFill: Object.keys(datasetFill).length ? datasetFill : null,
        pageNo: ent.page || 1, layoutFlags: Array.isArray(v && v.flags) ? v.flags.slice() : [],   /*NM:P3-10*/ // mục cũ thiếu 2 trường này vẫn mở được
        needsReview: false,
      };

      // C5: đánh dấu cần kiểm lại khi trạng thái không xác định / doc chưa hoàn chỉnh (hiện trong bộ lọc "nghi vấn" hiện có)
      const needFromCode = ent.statusCode === 'khong_xac_dinh' || (ent.statusCode === 'khac' && !!String(v.statusRaw || v.tinhTrangGhiTrenPhieu || '').trim());   /*NM:P1-7*/ // «Không tham gia đào tạo»… → nghi vấn
      const needFromDoc = ent.docComplete === false;
      const lf = (v && Array.isArray(v.flags)) ? v.flags : [];   /*NM:P3-7*/ // cờ theo xe do scan.js đặt
      if (needFromCode || needFromDoc || isDup || lf.includes('o_thieu') || lf.includes('bien_nghi_van')) {   /*NM:P3-8*/
        it.needsReview = true;
        const reason = isDup ? ('NGHI VẤN: biển số trùng STT ' + ent.dupOf + ' trong cùng phiếu — cần người chọn') : (needFromCode ? ('Trạng thái lạ/không xác định' + (v.statusRaw ? ' «' + v.statusRaw + '»' : '') + ' — cần kiểm tra, đã giữ nguyên văn') /*NM:P1-8*/ : (lf.includes('o_thieu') ? ('Ô THIẾU: STT ' + (ent.stt || '?') + ' chưa đọc được — xem ảnh rồi nhập tay') : (lf.includes('bien_nghi_van') ? 'Biển số nghi vấn (sai định dạng) — kiểm với ảnh' : 'Phiếu chưa hoàn chỉnh (thiếu STT)')));   /*NM:P3-9*/
        it.recheck = { uncertain: { trangThaiXe: reason }, locked: {}, lan: 0 };
      }

      await DB.dbPut(ST_ITEMS, it);
      if (isDup && plate) {   // đánh dấu cả mục gốc cùng biển (nếu người dùng chưa xử lý)
        try {
          const first = await DB.dbGet(ST_ITEMS, scanId + '|' + plate);
          if (first && !first.done && !first.needsReview) {
            first.needsReview = true; first.recheck = first.recheck || { uncertain: {}, locked: {}, lan: 0 };
            first.recheck.uncertain = first.recheck.uncertain || {};
            first.recheck.uncertain.trangThaiXe = 'NGHI VẤN: biển số này còn xuất hiện ở STT ' + ent.stt + ' — so sánh trạng thái hai dòng';
            await DB.dbPut(ST_ITEMS, first);
          }
        } catch (e) { /* bỏ qua */ }
      }
      touched.push(plate);
    }
    for (const p of touched) await recomputeLink(p);
        try { if (window.ScanRecheck && ScanRecheck.auditPlates) ScanRecheck.auditPlates(touched.filter(Boolean)); } catch (_) {}   /*NP:P4-9*/ // có thêm phiếu cho biển này → đánh giá lại cả nhóm (im lặng; tắt bằng ROLE_AUDIT_CFG.AUTO_ON_NEW_SCAN)
    if (touched.length) refreshMainTable();
  }

  // Các tờ đã quét TRƯỚC khi có module này (không có mục) -> tạo mục bù (duyệt bằng cursor, mỗi lần 1 bản ghi)
  async function backfillItems(onProgress) {
    /*PV2-C*/
    // C1: KHÔNG chỉ bù khi scan chưa có mục NÀO; còn bù khi scan có ÍT mục hơn số xe thực tế đã đọc được.
    // (Ví dụ trước đây chỉ tạo 2 mục cho phiếu 57 xe → nay phát hiện thiếu và gọi lại createItemsForScan (idempotent).)
    const allItems = await DB.dbGetAll(ST_ITEMS);
    const countByScan = new Map();
    allItems.forEach(i => { countByScan.set(i.scanId, (countByScan.get(i.scanId) || 0) + 1); });
    const db = await DB.openDb();
    const todo = [];
    await new Promise((resolve, reject) => {
      const req = db.transaction(ST_SCANS, 'readonly').objectStore(ST_SCANS).openCursor();
      req.onsuccess = () => {
        const cur = req.result;
        if (!cur) { resolve(); return; }
        const r = cur.value;
        if (r.status === 'done' && !r.isTest && r.extracted) {
          // Đếm kỳ vọng sau khi bỏ dupOf và trùng plate trong 1 scan (idempotent theo scanId|plate).
          const list = flattenDocVehicles(r.extracted);
          const seen = new Set();
          let expected = 0;
          list.forEach(ent => {
            if (ent.dupOf) return;
            const k = norm(ent.plate || (ent.v && (ent.v.plate || ent.v.bienSo)) || '') || ('#stt-' + (ent.stt || 0));
            if (seen.has(k)) return;
            seen.add(k); expected++;
          });
          const current = countByScan.get(r.id) || 0;
          if (current < expected) {
            todo.push({
              id: r.id, ex: r.extracted,
              label: r.sheetLabel || ((r.fileName || '') + (r.pagesDesc ? ' · ' + r.pagesDesc : '')),
              missing: expected - current,
            });
          }
        }
        cur.continue();
      };
      req.onerror = () => reject(req.error);
    });
    let n = 0;
    for (const t of todo) { await createItemsForScan(t.id, t.ex, t.label); if (onProgress) onProgress(++n, todo.length); }
    return todo.length;
  }

  S.on('sheetDone', async (d) => { await createItemsForScan(d.scanId, d.extracted, d.label); });
  // Quét xong toàn bộ -> chuyển sang bước SO SÁNH & XÁC NHẬN. Nếu cửa sổ Quét phiếu đang mở thì
  // mở thẳng màn so sánh; nếu người dùng đang làm việc khác thì chỉ báo nhẹ (không cướp màn hình).
  S.on('queueFinished', async () => {
    refreshMainTable();
    const scanOpen = !$('#scanModal').classList.contains('hidden');
    if (scanOpen) { closeModal('scanModal'); open(); }
    else toast('📷 Quét xong! Bấm «So sánh phiếu» ở đầu trang để xem và xác nhận cập nhật.');
    const b = $('#btnScanOpenReview'); if (b) { b.classList.add('pulse'); setTimeout(() => b.classList.remove('pulse'), 8000); }
  });

  /* ------------------------------------------------------------------ */
  /* 3. TÍNH TOÁN "KHUNG NHÌN" SO SÁNH CHO 1 MỤC                          */
  /* ------------------------------------------------------------------ */
  // Vị trí nhãn biển số (đỏ/cam) trên ảnh do người dùng tự kéo: id mục -> {l, t} (% so với khung xe → phóng/thu ảnh vẫn đúng chỗ)
  const TAGPOS_KEY = 'vehicleScanTagPosV1';
  function loadTagPos() { try { return new Map(Object.entries(JSON.parse(localStorage.getItem(TAGPOS_KEY) || '{}'))); } catch (e) { return new Map(); } }
  function saveTagPos() { try { localStorage.setItem(TAGPOS_KEY, JSON.stringify(Object.fromEntries([...R.pane.tagPos].slice(-400)))); } catch (e) { /* bỏ qua */ } }
  // Trạng thái màn hình (khai báo sớm vì computeView/preview đều dùng)
  const R = {
    items: [], filter: 'review', checker: '', search: '', page: 1, pageSize: 12, busy: false, listIds: [],
    // Khung ảnh phiếu đặt cạnh bảng so sánh (vừa xem ảnh vừa đối chiếu)
    pane: { open: false, id: null, loadedId: null, loadedScan: null, mode: 'both', zoom: 100, urls: [], token: 0,
      regions: new Map(), pendingScroll: null, ro: null,
      edit: null, recRef: null,   // edit: bản NHÁP khung đang chỉnh (chưa lưu) · recRef: {id, extracted} của phiếu đang mở (dựng lại khung sau khi lưu)
      // tagPos: vị trí nhãn đã kéo · userPanned: người dùng tự kéo/cuộn ảnh (khác với ảnh tự cuộn tới xe) · progUntil: mốc giờ tới lúc đó
      // mọi cuộn là do chương trình · focusedId: xe được focus lần gần nhất · dragging: đang kéo nhãn
      tagPos: loadTagPos(), userPanned: false, progUntil: 0, focusedId: null, dragging: false },   // regions: itemId -> vùng xe trên mặt 1 (0..1); pendingScroll: cuộn ảnh tới xe này khi ảnh tải xong
  };
  // Tùy chọn của người dùng (nhớ trên máy): người thực hiện mặc định, ghi dấu 📷, xác nhận nhanh = áp dụng luôn
  const PREF_KEY = 'vehicleScanPrefsV1';
  const prefs = { assignee: '', tag: true, quick: true, full: true };
  try { Object.assign(prefs, JSON.parse(localStorage.getItem(PREF_KEY) || '{}')); } catch (e) { /* bỏ qua */ }
  const savePrefs = () => { try { localStorage.setItem(PREF_KEY, JSON.stringify(prefs)); } catch (e) { /* bỏ qua */ } };

  const ADD_STATUS = '__add_status__';
  const ADD_NEW = (typeof ASSIGNEE_ADD_NEW_VALUE !== 'undefined') ? ASSIGNEE_ADD_NEW_VALUE : '__add_new__';
  const assigneeList = () => { try { return typeof loadAssigneeList === 'function' ? loadAssigneeList() : []; } catch (e) { return []; } };
  // Nhãn NGẮN dùng trong dấu nguồn "📷Phiếu dd/mm: CCCD, SĐT" (Người kiểm phiếu không lấy từ phiếu nên không có)
  const TAG_LABEL = { trangThaiXe: 'Trạng thái', chuXe: 'Chủ xe', cccd: 'CCCD', soDienThoai: 'SĐT', ghiChu: 'Ghi chú', tinhTrangCamKet: 'Cam kết',
    nguoiSuDungTen: 'Người SD-Tên', nguoiSuDungDiaChi: 'Người SD-Địa chỉ', nguoiSuDungCccd: 'Người SD-CCCD', nguoiSuDungSdt: 'Người SD-SĐT',
    nguoiMuaTen: 'Người mua-Tên', nguoiMuaDiaChi: 'Người mua-Địa chỉ', nguoiMuaCccd: 'Người mua-CCCD', nguoiMuaSdt: 'Người mua-SĐT' };
  const isActionable = (st) => st === 'fill' || st === 'diff' || st === 'sheetedit';
  const SIGNED = (typeof COMMITMENT_OPTIONS !== 'undefined' && COMMITMENT_OPTIONS[0]) || 'Đã ký cam kết';

  // Mục cũ (tạo trước bản này) thiếu các trường mới -> bổ sung mặc định
  function normItem(it) {
    it.edits = it.edits || {}; it.sheetEdits = it.sheetEdits || {}; it.fixed = it.fixed || {};
    it.decisions = it.decisions || {}; it.applied = it.applied || {}; it.imgChecked = !!it.imgChecked;
    it.source = it.source || {}; it.fieldChecked = it.fieldChecked || {}; it.sheetOk = it.sheetOk || {};
    // Mục lưu trước khi tách cột: khóa 'nguoiThucHien' (AA) của màn đối chiếu nay là 'nguoiKiemPhieu' (AQ) → đổi tên khóa, KHÔNG mất giá trị
    ['edits', 'sheetEdits', 'fixed', 'decisions', 'applied', 'source', 'fieldChecked', 'sheetOk'].forEach(m => {
      if (it[m] && 'nguoiThucHien' in it[m]) { if (!('nguoiKiemPhieu' in it[m])) it[m].nguoiKiemPhieu = it[m].nguoiThucHien; delete it[m].nguoiThucHien; }
    });
    it.orphanSheet = !!it.orphanSheet; it.orphanStale = it.orphanStale || null;   // phiếu lạ đã ghi thành hàng mới / hàng thừa chờ xóa
    it.partyRole = it.partyRole || ''; it.partyEdits = it.partyEdits || {}; it.partyDoneAt = it.partyDoneAt || null;   // người mua / người sử dụng
    // Các trường «chủ xe» (chuXe/cccd/soDienThoai) đã được CHUYỂN sang Người mua / Người sử dụng. null = mục cũ (chọn vai trò cho cả xe → coi như chuyển hết)
    it.partyMoved = Array.isArray(it.partyMoved) ? it.partyMoved : null;
    it.userSkip = !!it.userSkip;
        it.role = it.role || ''; it.roleBy = it.role ? (it.roleBy || 'ai') : ''; it.roleWhy = it.roleWhy || ''; it.roleConf = Number(it.roleConf) || 0;   /*NP:P3-2*/
    it.customFields = Array.isArray(it.customFields) ? it.customFields : [];   // trường thông tin mới do người dùng thêm: [{id, key, name, value, doneAt}]
    // AI recheck state: uncertain = trường nghi vấn; locked = trường người dùng đã xác nhận, AI tuyệt đối không đọc lại
    it.recheck = it.recheck || {};
    it.recheck.uncertain = it.recheck.uncertain || {};
    it.recheck.locked = it.recheck.locked || {};
    it.recheck.lan = it.recheck.lan || 0;
    // Phiếu nhiều xe: X = thứ tự xe này trên ảnh (Xe 1, Xe 2…), Y = TỔNG số xe ghi trên phiếu. null = chưa có (mục cũ) → tự suy ra, xem slotInfo()
    // Khung biển số người dùng ĐÃ XÁC NHẬN LƯU: {page:1|2, x0,y0,x1,y1 (0..1), at}. boxOvPrev = bản lưu trước (khôi phục); boxOvOld = bản bị bỏ khi ảnh xoay
    it.boxOv = it.boxOv || null; it.boxOvPrev = it.boxOvPrev || null; it.boxOvOld = it.boxOvOld || null;
    it.slotX = (Number.isInteger(it.slotX) && it.slotX > 0) ? it.slotX : null;
    it.slotTotal = (Number.isInteger(it.slotTotal) && it.slotTotal > 0) ? it.slotTotal : null;
    // /*QUET-PHIEU:P1-7*/ Sửa lỗi phân loại cũ: phiếu đã quét trước bản này có tinhTrangGoc rõ "bán không rõ người sử dụng"
    // nhưng code lại là da_ban_chua_sang_ten. Tự sửa MỘT LẦN khi mở/đọc; KHÔNG đụng it.edits (dữ liệu người dùng đã sửa tay).
    if (it.scanData && it.scanData.tinhTrangCode === 'da_ban_chua_sang_ten') {
      try {
        if (typeof looksLikeBanKhongRo === 'function' && looksLikeBanKhongRo(it.scanData.tinhTrangGoc)) {
          it.scanData.tinhTrangCode = 'ban_khong_ro_nguoi_su_dung';
          const lbl = (typeof S !== 'undefined' && S && S.TINH_TRANG_LABEL) ? S.TINH_TRANG_LABEL['ban_khong_ro_nguoi_su_dung'] : '';
          if (lbl) it.scanData.tinhTrangLabel = lbl;
        }
      } catch (e) { /* không làm hỏng việc đọc mục */ }
    }
    return it;
  }

  let _idxCache = { ref: null, len: -1, map: null };
  function dsIndex() {
    const rows = state.rawData || [];
    if (_idxCache.ref === rows && _idxCache.len === rows.length) return _idxCache.map;
    const map = new Map();
    for (const r of rows) {
      const k = norm(r.bienSo);
      if (!k) continue;
      if (!map.has(k)) map.set(k, []);
      map.get(k).push(r);
    }
    _idxCache = { ref: rows, len: rows.length, map };
    return map;
  }

  /* ---- Ánh xạ «Tình trạng phương tiện» (phiếu) -> «Trạng thái xe» (web) ----
     Thứ tự: khớp chữ ghi trên phiếu -> khớp nhãn chuẩn của mã -> mã có tương ứng rõ ràng -> nhãn/chữ trên phiếu (CHƯA có trong
     danh sách => người dùng bấm ➕ để thêm lựa chọn mới). Mã chưa rõ nghĩa thì KHÔNG tự đoán sang trạng thái khác. */
  /*NM:P1-4*/ // BẢNG DUY NHẤT: chữ trên phiếu (đã chuẩn hoá) → trạng thái. Muốn thêm cách viết: thêm 1 dòng vào rules.
  const STATUS_MAP = {
    byCode: {
      dang_hoat_dong: 'Còn sử dụng',
      ban_khong_ro_nguoi_su_dung: 'Bán không rõ người sử dụng',
      ban_da_biet_nguoi_mua: 'Đã bán chưa sang tên',
    },
    rules: [
      { test: (t, raw) => looksLikeBanKhongRo(raw), label: 'Bán không rõ người sử dụng' },
      { test: (t) => /^(ban |chuyen nhuong )?chua sang ten$/.test(t), label: 'Đã bán chưa sang tên' },
      { test: (t) => /^(con )?(dang )?(duoc )?(su dung|hoat dong)$/.test(t), label: 'Còn sử dụng' },
      { test: (t) => /^(mat cap|bi mat cap|bi mat|mat)$/.test(t), label: 'Mất cắp' },
    ],
  };
  const STATUS_BY_CODE = STATUS_MAP.byCode;
  const statusList = () => (typeof STATUS_OPTIONS !== 'undefined' ? STATUS_OPTIONS : []);
  // /*PV2-B*/ Nhan dien "ban khong ro nguoi su dung/mua" tu chu goc.
  // Dung _normStatusText (giu khoang trang giua tu) — KHONG dung C.flat vi C.flat xoa het khoang trang lam mat ranh gioi tu.
  // Quy tac B2: "khong/ko/kg/k0/khg/xo/kh0 + ro/biet" VA "nguoi su dung/nguoi mua/ng sd/ng mua" -> TRUE.
  // Khong bat buoc co chu "ban" o dau (yeu cau 3: cum "khong ro nguoi su dung/mua" thang moi cum khac).
  function looksLikeBanKhongRo(goc) {
    const f = _normStatusText(goc);
    if (!f) return false;
    if (!/\b(khong|k0|kg|khg|ko|xo|kh0)\s+(ro|r0|biet)\b/.test(f) && !/\bkhong\s+gi\s+ro\b/.test(f)) return false;
    return /\bnguoi\s+(su\s+dung|sd|mua)\b/.test(f) || /\bng\s+(sd|mua)\b/.test(f) || /\bnsd\b/.test(f);   /*QP:Q1-1*/
  }
  // /*PV2-B*/ Chuan hoa chuoi de so khop trang thai — GIU KHOANG TRANG giua tu.
  // Bo dau tieng Viet, ha chu, gop khoang trang; chuan hoa viet tat "k0/ko/kg/khg/xo/kh0 ro" -> "khong ro"; "khong biet" -> "khong biet".
  function _normStatusText(s) {
    let f = String(s || '');
    try {
      if (f.normalize) f = f.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\u0111/g, 'd').replace(/\u0110/g, 'D');
    } catch (e) { /* giu nguyen raw neu normalize loi */ }
    f = f.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    if (!f) return '';
    return f
      .replace(/\b(k0|kg|khg|ko|xo|kh0)\s+(ro|r0)\b/g, 'khong ro')
      .replace(/\bkhong\s+gi\s+ro\b/g, 'khong ro')
      .replace(/\b(k0|kg|khg|ko|xo|kh0)\s+biet\b/g, 'khong biet')
      .replace(/\b0\s+(ro|r0)\b/g, 'khong ro')
      .replace(/\s+/g, ' ').trim();
  }
  // bo tien to "da " (sau khi C.flat, chu "da" la ASCII)
  function _stripDaPrefix(f) { return f ? (f.replace(/^da\s+/i, '').trim() || f) : f; }
  // /*PV2-B*/ Khop chuoi trang thai voi option trong Sheet.
  // Buoc 1: khop chinh xac (co + khong co tien to "da "). Buoc 2: 2 chieu contains (>=6 ky tu) de xu ly
  // truong hop nguoi viet thieu "ban" (vd "khong ro nguoi su dung" van khop "Ban khong ro nguoi su dung").
  const _containsAscii = (a, b) => !!a && !!b && (a === b || a.startsWith(b + ' ') || a.endsWith(' ' + b) || a.includes(' ' + b + ' '));
  const matchStatus = (t) => {
    const raw = String(t || '').trim();
    if (!raw) return '';
    const opts = statusList();
    if (!opts.length) return '';
    const vIn = _normStatusText(raw);
    if (!vIn) return '';
    const vInNoDa = _stripDaPrefix(vIn);
    // 1) khop chinh xac (co va khong co tien to "da")
    for (const o of opts) if (_normStatusText(o) === vIn) return o;
    for (const o of opts) if (_stripDaPrefix(_normStatusText(o)) === vInNoDa) return o;
    // 2) khop chua 2 chieu (ung vien >= 6 ky tu de tranh khop bua)
    const sorted = [...opts].sort((a, b) => _normStatusText(b).length - _normStatusText(a).length);
    for (const o of sorted) {
      const oN = _normStatusText(o);
      if (!oN || oN.length < 6) continue;
      const cands = [oN, _stripDaPrefix(oN)].filter(c => c && c.length >= 6);
      for (const cand of cands) {
        if (vIn === cand || vInNoDa === cand) return o;
        if (_containsAscii(vIn, cand) || _containsAscii(cand, vIn)) return o;
        if (_containsAscii(vInNoDa, cand) || _containsAscii(cand, vInNoDa)) return o;
      }
    }
    return '';
  };
  const addStatus = (name) => (typeof addStatusOption === 'function' ? addStatusOption(name) : null);
  /*QP:Q1-1*/ // HÀM MỚI — bảng quy đổi DUY NHẤT chữ viết trên phiếu → trạng thái chuẩn (R4). Không khớp → '' (KHÔNG đoán).
  function canonicalStatus(raw) {
    /*NM:P1-5*/
    const t = _normStatusText(raw).replace(/\bxe\b/g, ' ').replace(/\s+/g, ' ').trim().replace(/^da /, '');
    if (!t) return '';
    for (const r of STATUS_MAP.rules) if (r.test(t, raw)) return r.label;
    return '';   // không khớp → KHÔNG ép; mapStatusToOption trả 'khac' + nguyên văn
  }
  /*NM:P1-6*/ // Tự kiểm trong console:  ScanStatusSelfTest()
  function statusSelfTest() {
    const samples = ['Còn đang sử dụng', 'Còn sử dụng', 'Đã bán không rõ người sử dụng', 'bán ko rõ người sử dụng', 'Đã bán k0 rõ NSD', 'Bán khg rõ ng sd',
      'Đã bán xo rõ người mua', 'Đã bán chưa sang tên', 'Không tham gia đào tạo', 'Xe nát không di chuyển được', 'Mất cắp', 'bị mất cắp', 'Con sd'];
    const rows = samples.map(s => { const r = mapStatusToOption(s, '', statusList()) || {}; return { phieu: s, chuan: canonicalStatus(s) || '(lạ → khac, giữ nguyên văn)', option: r.option || null, code: r.code || '', lạ: !!r.isUnknownStatus }; });
    try { console.table(rows); } catch (e) { console.log(rows); }
    return rows;
  }
  window.ScanStatusSelfTest = statusSelfTest;
  window.ScanStatusApi = { canonicalStatus, normText: _normStatusText, matchStatus };   /*NM:R3-1*/ // cho scan-compare.js dùng chung bảng STATUS_MAP
  function scanStatus(it) { /*NP:P3-5*/ const _s = scanStatusBase(it); return roleAdjustStatus(it, _s); }   // trạng thái theo vai trò phiếu
    function scanStatusBase(it) {
    /*QP:Q1-2*/
    const d = it.scanData || {};
    const goc = String(d.statusRaw || d.tinhTrangGoc || '').trim();
    const code = String(d.statusCode || d.tinhTrangCode || '').trim();
    if (!goc && (!code || code === 'khong_ro' || code === 'khong_xac_dinh')) return '';
    const r = mapStatusToOption(goc, code, statusList());
    const SN = window.StatusNorm;
    if (r && r.option && (!SN || SN.isStandardLabel(r.option))) return r.option;
    if (SN) {   // luôn trả NHÃN NHÓM ngắn; chữ lạ/mơ hồ → «Chưa rõ / Khác» (nguyên văn còn ở scanData.tinhTrangGoc, vào hàng chờ duyệt)
      const n = SN.normalizeStatus(goc, { code, checkMark: d.checkMark });
      if (n.standard && !n.ambiguous) return n.label;
      return SN.DEFAULT_CONFIG.otherLabel;
    }
    if (goc) return goc;
    return STATUS_BY_CODE[code] || '';
  }
  const isUnknownStatus = (v) => !!String(v || '').trim() && !matchStatus(v);

  /* ---- B1: Bảng ánh xạ DUY NHẤT statusCode (và chữ trên phiếu) → option trong sheet ----
     - statusCode (contract) ưu tiên TRƯỚC, statusRaw chỉ để đối chiếu (B5).
     - Mâu thuẫn giữa statusCode và statusRaw → trả conflict:true (caller đánh dấu "nghi ngờ", không ghi đè).
     - Option không có trong danh sách STATUS_OPTIONS → option:null + isUnknownStatus:true (không tự thêm, không đoán).
     - B3: "Đã bán không rõ người sử dụng" thắng "chưa sang tên" (raw looks "không rõ người sử dụng/mua" THẮNG code ban_chua_sang_ten).
     Trả về: { option: string|null, code: string, isUnknownStatus: boolean, conflict: boolean, reason: string }. */
  function mapStatusToOption(statusRaw, statusCode, options) {
    /*PV2-B*/
    const opts = Array.isArray(options) ? options : statusList();
    const raw = String(statusRaw || '').trim();
    const code = String(statusCode || '').trim();

    const CODE_LABEL = {
      con_su_dung: 'Còn sử dụng',
      ban_khong_ro: 'Bán không rõ người sử dụng',
      ban_chua_sang_ten: 'Đã bán chưa sang tên',
      ban_phe_lieu: 'Bán phế liệu',
      hu_hong: 'Hư hỏng',
      mat: 'Mất',
      giai_the: 'Giải thể',
      khong_con_o_dia_phuong: 'Không còn ở địa phương',
      khong_tham_gia_dao_tao: 'Không tham gia đào tạo',
      khac: 'Khác',
      khong_xac_dinh: 'Không xác định',
    };
    const OLD2NEW = {
      dang_hoat_dong: 'con_su_dung',
      da_ban_chua_sang_ten: 'ban_chua_sang_ten',
      ban_khong_ro_nguoi_su_dung: 'ban_khong_ro',
      mua_chua_sang_ten: 'ban_chua_sang_ten',
      mat_cap: 'mat',
      het_nien_han: 'khac',
      khong_ro: 'khong_xac_dinh',
    };
    const normCode = OLD2NEW[code] || code;
    // Alias: các nhãn TƯƠNG ỨNG cho statusCode khi nhãn chuẩn không có trong STATUS_OPTIONS.
    // Chỉ liệt kê những cặp đã XÁC NHẬN tương đương nghĩa (dựa vào C08_STATUS_RULES & nghiệp vụ).
    // KHÔNG thêm alias cho statusCode mà danh sách không có option tương ứng (mat/giai_the/
    // khong_con_o_dia_phuong/khong_tham_gia_dao_tao/khac/khong_xac_dinh/ban_chua_sang_ten) —
    // đúng B1 "không đoán, trả null + isUnknownStatus".
    const CODE_ALIASES = {
      hu_hong: ['Hư hỏng', 'Hỏng, đang quản lý'],   // thực tế STATUS_OPTIONS dùng "Hỏng, đang quản lý"
      ban_phe_lieu: ['Bán phế liệu', 'Đã bán phế liệu'],
      mat: ['Mất cắp', 'Mất'],   // R4: «mất cắp / bị mất» → Mất cắp   // danh sách dùng "Đã bán phế liệu"
    };

    const findOpt = (label) => {
      if (!label) return null;
      const target = _normStatusText(label);
      if (!target) return null;
      for (const o of opts) if (_normStatusText(o) === target) return o;
      for (const o of opts) {
        const oN = _normStatusText(o);
        if (oN && _stripDaPrefix(oN) === _stripDaPrefix(target)) return o;
      }
      for (const o of opts) {
        const oN = _normStatusText(o);
        if (!oN || oN.length < 8) continue;
        if (_containsAscii(target, oN) || _containsAscii(oN, target)) return o;
      }
      return null;
    };

    const rawLooksKhongRo = looksLikeBanKhongRo(raw);

    /*QP:Q1-4*/ // R4: có chữ trên phiếu → chữ thắng mã Gemini. Không khớp mục nào → 'khac' + nguyên văn (không ép sang mục gần giống)
    if (raw) {
      const LBL2CODE = { 'Còn sử dụng': 'con_su_dung', 'Bán không rõ người sử dụng': 'ban_khong_ro', 'Đã bán chưa sang tên': 'ban_chua_sang_ten', 'Mất cắp': 'mat' };
      const cn = canonicalStatus(raw);
      if (cn) { const opt = findOpt(cn); return { option: opt, code: LBL2CODE[cn], isUnknownStatus: !opt, conflict: false, reason: 'chữ trên phiếu' }; }
      const rN = _normStatusText(raw), ex = opts.find(o => _normStatusText(o) === rN || _stripDaPrefix(_normStatusText(o)) === _stripDaPrefix(rN));
      if (ex) return { option: ex, code: normCode || '', isUnknownStatus: false, conflict: false, reason: 'chữ trên phiếu khớp đúng 1 mục' };
      return { option: null, code: 'khac', isUnknownStatus: true, conflict: false, reason: 'chữ trên phiếu không khớp mục nào — giữ nguyên văn' };
    }

    // B3: code "chưa sang tên" NHƯNG raw rõ "không rõ người sử dụng/mua" → chuyển thành ban_khong_ro
    if (normCode === 'ban_chua_sang_ten' && rawLooksKhongRo) {
      const opt = findOpt('Bán không rõ người sử dụng');
      return { option: opt, code: 'ban_khong_ro', isUnknownStatus: !opt, conflict: true,
        reason: 'Raw "không rõ người sử dụng/mua" thắng "chưa sang tên"' };
    }

    // B2: code rỗng/không xác định nhưng raw rõ "không rõ người sử dụng/mua"
    if ((!normCode || normCode === 'khong_xac_dinh' || normCode === 'khac') && rawLooksKhongRo) {
      const opt = findOpt('Bán không rõ người sử dụng');
      return { option: opt, code: 'ban_khong_ro', isUnknownStatus: !opt, conflict: false,
        reason: 'statusRaw nói rõ "không rõ người sử dụng/mua"' };
    }

    // B5: ưu tiên statusCode (contract). Thử lần lượt các nhãn ứng viên (CODE_LABEL + CODE_ALIASES).
    if (normCode && CODE_LABEL[normCode]) {
      const labels = (CODE_ALIASES[normCode] || [CODE_LABEL[normCode]]);
      for (let li = 0; li < labels.length; li++) {
        const opt = findOpt(labels[li]);
        if (!opt) continue;
        const rawN = _normStatusText(raw), optN = _normStatusText(opt);
        const conflict = rawN.length >= 4 && !rawN.includes(optN) && !optN.includes(rawN);
        return { option: opt, code: normCode, isUnknownStatus: false, conflict,
          reason: conflict ? 'statusCode và statusRaw khác nghĩa — cần người kiểm tra' : 'từ statusCode' };
      }
      return { option: null, code: normCode, isUnknownStatus: true, conflict: false,
        reason: 'Nhãn "' + (CODE_ALIASES[normCode] || [CODE_LABEL[normCode]]).join('" / "') + '" chưa có trong danh sách Trạng thái xe' };
    }

    // B2: không có code → thử statusRaw
    if (raw) {
      const m = matchStatus(raw);
      if (m) return { option: m, code: '', isUnknownStatus: false, conflict: false, reason: 'statusRaw khớp option' };
      return { option: null, code: '', isUnknownStatus: true, conflict: false, reason: 'statusRaw không khớp option nào' };
    }
    return { option: null, code: normCode || '', isUnknownStatus: false, conflict: false, reason: 'rỗng' };
  }

  // Giá trị "bên phiếu" của 1 trường: ưu tiên giá trị người dùng đã SỬA TAY; Người kiểm phiếu lấy mặc định ở thanh công cụ.
  function scanValue(it, key) {
    if (it.edits && key in it.edits) return it.edits[key];
    // 4 trường «Người sử dụng xe» (AH–AK): lấy từ dòng người mua / sử dụng của phiếu (hoặc chỗ người dùng đã nhập ở khung cũ)
    if (PARTY_BY_KEY[key]) return partyValue(it, PARTY_BY_KEY[key].pf);
    if (isCustomKey(key)) { const cf = customByKey(it, key); return cf ? cf.value : ''; }   // trường mới: giá trị người dùng đã nhập
    // Phiếu là của NGƯỜI MUA / NGƯỜI SỬ DỤNG: thông tin chủ hộ trên phiếu không phải của chủ xe đứng tên -> không đem so với Sheet
    if (ownerMoved(it, key)) return '';   // trường này đã chuyển sang người mua / sử dụng → không so với Chủ xe trên Sheet
    if (key === 'nguoiKiemPhieu') return prefs.assignee || '';   // người kiểm phiếu mặc định (thanh công cụ)
    if (key === 'trangThaiXe') return scanStatus(it);
    return it.scanData[key] || '';
  }

  // Giá trị CHÍNH XÁC sẽ ghi khi người dùng chọn «Dữ liệu từ phiếu scan đúng» — luôn lấy từ PHIẾU, không lấy lại giá trị Sheet cũ.
  // (Ghi chú là ngoại lệ: luôn NỐI THÊM, không ghi đè.)
  // ---- CCCD: Excel hay bỏ số 0 đầu (012…→12…): 11 số vs 12 số chỉ khác số 0 đầu là CÙNG MỘT SỐ, không phải sửa đổi ----
  const isCccdKey = (key) => key === 'cccd' || key === 'nguoiSuDungCccd' || key === 'nguoiMuaCccd';
  const cccdSameLZ = (a, b) => {
    const x = String(a == null ? '' : a).replace(/[\s.'`]/g, ''), y = String(b == null ? '' : b).replace(/[\s.'`]/g, '');
    if (!x || !y || !/^\d+$/.test(x) || !/^\d+$/.test(y)) return false;
    const pad = (d) => d.length === 11 ? '0' + d : d;                 // 11 số (mất số 0 đầu) -> bù lại 12 số
    return pad(x) === pad(y);
  };
  function exactScanValue(key, sv, c) {
    const s0 = String(sv == null ? '' : sv).trim();
    if (key === 'cccd' || key === 'nguoiSuDungCccd' || key === 'nguoiMuaCccd') return (c && c.newVal != null) ? c.newVal : s0.replace(/\D/g, '');
    if (key === 'soDienThoai' || key === 'nguoiSuDungSdt' || key === 'nguoiMuaSdt') return C.normPhone(s0);
    if (key === 'ghiChu') return (c && c.newVal != null) ? c.newVal : s0;
    return s0;
  }

  // So sánh luôn dùng dữ liệu HIỆN TẠI của Sheet + giá trị phiếu SAU KHI chỉnh sửa
  // => sửa tay xong mà khớp Sheet thì trường tự chuyển thành "khớp" (đối chiếu/cập nhật bình thường).
  function computeView(it) {
    normItem(it);
    const rows = it.bienSo ? (dsIndex().get(it.bienSo) || []) : [];
    const row = rows[0] || null;
    syncRole(it);   /*NP:P3-4*/ // lưu gợi ý vai trò (nếu người dùng chưa khoá)
        const v = { it, row, rowCount: rows.length, found: !!row, fields: [], actionable: 0, later: 0 };
    if (!row) {   // PHIẾU LẠ: vẫn dựng đủ các trường để người dùng xem / sửa / tick kiểm ảnh như phiếu đã khớp (bên Sheet để trống)
      v.fields = specsFor(it).map(spec => ({ spec, scanVal: scanValue(it, spec.key), dsVal: '', state: 'orphan', note: '', decision: null,
        writeVal: undefined, srcSel: null, edited: spec.key in it.edits, sheetEdit: null, checked: !!it.fieldChecked[spec.key] }));
      return v;
    }
    for (const spec of specsFor(it)) {
      const key = spec.key;
      const sv = scanValue(it, key), dsv = sheetVal(row, key, it);
      const srcSel = it.source[key] || null;      // nguồn người dùng đã CHỌN RÕ cho trường này: 'scan' | 'sheet'
      // Chủ xe đã đánh dấu « (Đã chết)» trên Sheet: bỏ hậu tố khi so sánh để không báo khác biệt giả
      const deadSuffix = key === 'chuXe' && isDead(dsv), dsvCmp = deadSuffix ? stripDead(dsv) : dsv;
      let c = spec.cmp(sv, dsvCmp);
      if (isCccdKey(key) && cccdSameLZ(sv, dsvCmp)) c = { state: 'same' };   // chỉ khác số 0 đầu (Excel) -> coi là KHỚP, không ghi / không đánh dấu đã sửa
      // Đã chọn «phiếu đúng» nhưng hàm so sánh coi là khớp (lệch số 0 đầu / dấu / thiếu số cuối...) -> vẫn phải ghi đúng giá trị phiếu
      if (srcSel === 'scan' && c.state === 'same' && key !== 'ghiChu' && String(sv).trim() && !(isCccdKey(key) && cccdSameLZ(sv, dsvCmp)) && exactScanValue(key, sv, c) !== String(dsvCmp).trim())
        c = { state: 'diff', newVal: exactScanValue(key, sv, c), defaultDecision: 'apply', note: 'Bạn chọn lấy từ phiếu: sẽ ghi đúng giá trị trên phiếu thay cho giá trị Sheet' };
      let dec = it.decisions[key] || null;                              // quyết định người dùng đã chọn (nếu có)
      // Người dùng đã sửa giá trị bên Sheet (khác giá trị gốc) -> trường này là "sửa Sheet"
      const sheetEdit = (key in it.sheetEdits && it.sheetEdits[key] !== dsv) ? it.sheetEdits[key] : null;
      if (dec === 'sheetfix' && sheetEdit === null) dec = null;
      let state_ = c.state, note = c.note || '', decision = null;
      if (sheetEdit !== null) { state_ = 'sheetedit'; note = 'Bạn đã sửa giá trị Sheet tại chỗ'; decision = dec || 'sheetfix'; }
      else if (state_ === 'fill' || state_ === 'diff') {
        decision = dec || c.defaultDecision || (state_ === 'fill' ? 'apply' : 'later');
        // Biển trùng nhiều dòng trên Sheet -> không chắc dòng nào: mặc định để kiểm sau (trừ trường meta)
        if (v.rowCount > 1 && !dec && !spec.meta) decision = 'later';
      } else if (state_ === 'same' && key in it.edits) note = 'Sau khi chỉnh sửa, dữ liệu phiếu đã KHỚP Google Sheet';
      if (spec.meta && decision === 'later') decision = 'skip';          // trường meta không có "để kiểm sau"
      if (isActionable(state_)) { if (!spec.meta) { v.actionable++; if (decision === 'later') v.later++; } }
      // Giá trị sẽ ghi vào Sheet theo quyết định hiện tại
      let writeVal;
      if (decision === 'sheetfix') writeVal = sheetEdit;
      else if (decision === 'apply') {
        if (srcSel === 'scan' && String(sv).trim()) writeVal = exactScanValue(key, sv, c);   // đã chọn nguồn = phiếu -> BẮT BUỘC ghi giá trị phiếu
        else writeVal = c.newVal != null ? c.newVal : (state_ === 'sheetedit' && sv ? sv : undefined);
        // Ghi tên từ phiếu đè lên tên chủ xe đã chết thì giữ lại hậu tố « (Đã chết)» (không làm mất thông tin)
        if (deadSuffix && typeof writeVal === 'string' && writeVal) writeVal = stripDead(writeVal) + DEAD_SUFFIX;
      }
      v.fields.push({ spec, scanVal: sv, dsVal: dsv, state: state_, newVal: c.newVal, note, decision, writeVal, srcSel,
        edited: key in it.edits, sheetEdit, checked: !!it.fieldChecked[key] });
    }
    return v;
  }
  const viewCategory = (v) => !v.found ? 'orphan' : (v.actionable ? 'diff' : 'match');
  const willWrite = (f) => (f.decision === 'apply' || f.decision === 'sheetfix') && f.writeVal != null;
  // Các trường lấy TỪ PHIẾU (không tính meta/sửa Sheet) sẽ ghi -> dùng cho dấu nguồn
  const plannedFromScan = (v) => v.fields.filter(f => !f.spec.meta && f.decision === 'apply' && f.writeVal != null).map(f => f.spec.key);

  /* ---- DẤU NGUỒN: "📷Phiếu 07/10: CCCD, SĐT" nối vào Ghi chú để sau này biết dữ liệu lấy từ phiếu thu thập ---- */
  function withSourceTag(note, keys) {
    const d = new Date(), p2 = (n) => String(n).padStart(2, '0');
    const date = `${p2(d.getDate())}/${p2(d.getMonth() + 1)}`;
    const labels = [...new Set(keys.map(k => TAG_LABEL[k] || labelOf(k)))];
    const base = String(note || '').trim();
    const re = new RegExp('📷Phiếu ' + date + ': ([^|]*)');
    const m = base.match(re);
    if (m) { // cùng ngày đã có dấu -> gộp thêm trường, không nhân đôi
      const all = [...new Set([...m[1].split(',').map(x => x.trim()).filter(Boolean), ...labels])];
      return base.replace(re, (s0) => `📷Phiếu ${date}: ${all.join(', ')}` + (/\s$/.test(s0) ? ' ' : ''));
    }
    return (base ? base + ' | ' : '') + `📷Phiếu ${date}: ${labels.join(', ')}`;
  }

  /* ---- GIỮ DỮ LIỆU CŨ: khi giá trị từ phiếu GHI ĐÈ giá trị đang có trên Sheet, nối giá trị cũ vào Ghi chú để hồi tố sau này.
     Dạng: "⏪Trước cập nhật từ phiếu 07/10: CCCD=0123…; SĐT=09…". Cùng ngày + cùng trường thì giữ giá trị cũ NHẤT (gốc), không nhân đôi. ---- */
  const OLD_MAX = 60;   // mỗi giá trị cũ tối đa 60 ký tự để Ghi chú không phình to
  function withOldValues(note, pairs) {   // pairs: [{ label, old }]
    if (!pairs.length) return note;
    const d = new Date(), p2 = (n) => String(n).padStart(2, '0'), date = `${p2(d.getDate())}/${p2(d.getMonth() + 1)}`;
    const clean = (v) => { const t = String(v).replace(/[|\n\r]+/g, ' ').replace(/\s+/g, ' ').trim(); return t.length > OLD_MAX ? t.slice(0, OLD_MAX) + '…' : t; };
    const base = String(note || '').trim();
    const re = new RegExp('⏪Trước cập nhật từ phiếu ' + date + ': ([^|]*)');
    const m = base.match(re);
    const have = m ? m[1] : '';
    const add = pairs.filter(x => !have.includes(x.label + '=')).map(x => `${x.label}=${clean(x.old)}`);
    if (!add.length) return base;
    if (m) return base.replace(re, (s0) => s0.replace(/\s+$/, '') + '; ' + add.join('; ') + (/\s$/.test(s0) ? ' ' : ''));
    return (base ? base + ' | ' : '') + `⏪Trước cập nhật từ phiếu ${date}: ${add.join('; ')}`;
  }

  // Chuỗi mô tả ghi vào cột "Kết quả đối chiếu phiếu" của Sheet
  function buildResultText(v, plannedKeys) {
    const it = v.it, parts = [];
    const lab = (k) => TAG_LABEL[k] || labelOf(k);
    if (it.scanData.tinhTrangCode !== 'khong_ro') parts.push(it.scanData.tinhTrangLabel);
    if (!v.found) parts.push('Chưa có trong DS');
    else {
      const byKey = Object.fromEntries(v.fields.map(f => [f.spec.key, f]));
      // «Đã cập nhật từ phiếu» chỉ tính trường ĐANG lấy từ phiếu — bỏ trường vừa chuyển sang «Sheet đúng» / «Để kiểm sau»
      const applied = [...new Set([...Object.keys(it.applied || {}).filter(k => it.applied[k] && TAG_LABEL[k]), ...(plannedKeys || [])])]
        .filter(k => { const f = byKey[k]; return !(f && isActionable(f.state) && (f.decision === 'skip' || f.decision === 'later')); });
      const keepKeys = [...new Set([...v.fields.filter(f => !f.spec.meta && f.decision === 'skip').map(f => f.spec.key),
        ...Object.keys(it.sheetOk || {}).filter(k => it.sheetOk[k] && TAG_LABEL[k])])].filter(k => !applied.includes(k));
      const keep = keepKeys.map(lab);
      const pend = v.fields.filter(f => f.decision === 'later').map(f => `${f.spec.label}: phiếu "${f.scanVal}" ≠ Sheet "${f.dsVal || 'trống'}"`);
      if (applied.length) parts.push('Đã cập nhật từ phiếu: ' + applied.map(lab).join(', '));
      if (keep.length) parts.push('Sheet đúng: ' + keep.join(', '));
      if (pend.length) parts.push('Cần kiểm: ' + pend.join('; '));
      if (!applied.length && !keep.length && !pend.length) parts.push('Khớp DS');
    }
    if (it.imgChecked) parts.push('✔ đã kiểm với ảnh');
    return parts.join(' · ').slice(0, 400);
  }

  /* ------------------------------------------------------------------ */
  /* 4. ÁP DỤNG                                                           */
  /* ------------------------------------------------------------------ */
  // Lưu mục + báo cho scan-sync.js đẩy lại meta phiếu lên online (trước đây thiếu sự kiện này nên thay đổi đối chiếu không lên Drive)
  async function saveItem(it) { it.updatedAt = Date.now(); await DB.dbPut(ST_ITEMS, it); S.emit('itemsChanged', { scanId: it.scanId }); }
  // Gỡ dấu «AI kiểm lần n: …» cũ trước khi nối dấu mới (chạy lại không nhân đôi dấu)
  const AI_TAG_RE = /(?:\s*[|·]\s*)?AI kiểm lần \d+: (?:xác định đúng|còn nghi vấn|đọc gần đúng, giữ Sheet)(?: \(\d{1,2}\/\d{1,2}\/\d{4}\))?(?: hoàn tác kết quả lần \d+ \(\d{1,2}\/\d{1,2}\/\d{4}\) mục [^|·]*)?/g;   /*AI2:P3-3*/ // gỡ cả dấu «hoàn tác…» và «giữ Sheet» để chạy lại không nhân đôi
  const stripAiTag = (s) => String(s == null ? '' : s).replace(AI_TAG_RE, '').replace(/^\s*[|·]\s*/, '').trim();
  // Người dùng xác nhận trường nào thì KHÓA trường đó: AI không đọc lại / không sửa ở mọi lần kiểm sau
  function lockUser(it, keys) {
    it.recheck = it.recheck || {}; it.recheck.uncertain = it.recheck.uncertain || {}; it.recheck.locked = it.recheck.locked || {};
    (keys || []).forEach(k => { delete it.recheck.uncertain[k]; it.recheck.locked[k] = { by: 'user', at: Date.now() }; });
  }

  // Áp dụng 1 mục có trên DS. onlyKeys (tùy chọn) = chỉ áp dụng các trường này (áp dụng RIÊNG LẺ từng trường).
  async function applyFoundItem(v, onlyKeys, opts) {
    const it = v.it, row = v.row;
    const toWrite = {}, wrote = [], fromScan = [];
    for (const f of v.fields) {
      if (onlyKeys && !onlyKeys.includes(f.spec.key)) continue;
      const k = f.spec.key;
      if (!willWrite(f)) {
        // Ghi nhận nguồn đã chọn: «Sheet đúng» / «Để kiểm sau» => KHÔNG còn tính là «đã cập nhật từ phiếu»
        if (isActionable(f.state) && f.decision === 'skip') { delete it.applied[k]; it.sheetOk[k] = true; }
        else if (isActionable(f.state) && f.decision === 'later') { delete it.applied[k]; delete it.sheetOk[k]; }
        continue;
      }
      toWrite[k] = f.writeVal; wrote.push(k);
      if (f.decision === 'sheetfix') { it.fixed[k] = true; delete it.applied[k]; }   // sửa tay giá trị Sheet khi kiểm
      else { it.applied[k] = true; delete it.sheetOk[k]; if (!f.spec.meta) fromScan.push(k); }
    }
    // Trạng thái xe mới (chưa có trong danh sách) được ghi vào Sheet -> bổ sung luôn vào danh sách chọn ở trang chủ
    // Trạng thái ghi lên Sheet CHỈ là nhãn nhóm chuẩn; phần chữ dài còn lại đã nằm ở Ghi chú (extractNotes). Không tạo nhóm mới ngầm.
    if (toWrite.trangThaiXe && window.StatusNorm) { const _n = window.StatusNorm.normalizeStatus(toWrite.trangThaiXe); if (_n.standard && !_n.ambiguous) toWrite.trangThaiXe = _n.label; }
    // DẤU NGUỒN: chỉ nối vào Ghi chú (không làm bẩn CCCD/SĐT/Chủ xe) khi thật sự có trường lấy từ phiếu
    if (prefs.tag && fromScan.length) toWrite.ghiChu = withSourceTag(('ghiChu' in toWrite) ? toWrite.ghiChu : row.ghiChu, fromScan);
    // GIỮ DỮ LIỆU CŨ: trường lấy từ phiếu mà Sheet ĐANG CÓ giá trị khác -> ghi giá trị cũ vào Ghi chú (luôn bật, không phụ thuộc dấu 📷)
    const olds = v.fields.filter(f => willWrite(f) && f.decision === 'apply' && !f.spec.meta && f.spec.key !== 'ghiChu' && (!onlyKeys || onlyKeys.includes(f.spec.key))
      && String(f.dsVal || '').trim() && String(f.dsVal).trim() !== String(f.writeVal).trim()
      && !(isCccdKey(f.spec.key) && cccdSameLZ(f.dsVal, f.writeVal)))   // CCCD chỉ khác số 0 đầu: không ghi «Trước cập nhật»
      .map(f => ({ label: TAG_LABEL[f.spec.key] || f.spec.label, old: f.dsVal }));
    if (olds.length) toWrite.ghiChu = withOldValues(('ghiChu' in toWrite) ? toWrite.ghiChu : row.ghiChu, olds);
        { /*NP:P3-6*/ const rn = roleNoteText(it); if (rn && wrote.length) toWrite.ghiChu = withRoleNote(('ghiChu' in toWrite) ? toWrite.ghiChu : row.ghiChu, rn); }   // ghi chú nêu đủ phiếu / ngày / người khai / vai trò
    // Còn trường chưa giải quyết? ('later' hoặc đã chọn ghi nhưng chưa áp dụng vì chỉ áp dụng 1 phần)
    const unresolved = v.fields.filter(f => !f.spec.meta && (f.decision === 'later' || (willWrite(f) && !wrote.includes(f.spec.key))));
    it.review = unresolved.length ? 'chua_kiem' : 'da_kiem';
    it.dirty = unresolved.some(f => f.decision !== 'later');            // còn mục đã chọn ghi mà chưa ghi -> vẫn "chờ áp dụng"
    it.result = buildResultText(v, fromScan);
    // Metadata luôn ghi (kể cả "để kiểm sau") -> phần \"ghi vào cột trống tương ứng, tạo cột mới nếu cần\":
    // updateRow_() trong Apps Script tự tạo cột chưa có.
    // AI tag: chỉ append khi opts.aiTag có — KHÔNG đổi cú pháp ghi hiện tại
    if (opts && opts.aiTag) {
      const noteCurrent0 = stripAiTag((toWrite.ghiChu != null) ? toWrite.ghiChu : row.ghiChu);
      const noteCurrent = (opts && typeof opts.noteRewrite === 'function') ? String(opts.noteRewrite(noteCurrent0) || '').trim() : noteCurrent0;   /*AI2:P3-7*/ // tuỳ chọn mới: viết lại Ghi chú khi hoàn tác / đánh dấu chết (không đổi chữ ký hàm)
      const sep = noteCurrent ? ' | ' : '';
      toWrite.ghiChu = noteCurrent + sep + opts.aiTag;
      it.aiTag = opts.aiTag;
      // Đưa tag vào it.result để _writeUncertainMeta (nếu chạy sau) nối tiếp không làm mất tag này
      { const baseRes = stripAiTag(it.result); it.result = (baseRes ? baseRes + ' · ' : '') + opts.aiTag; }
    }
    const meta = {
      phieuScan: `Có — ${it.sheetLabel} (mã ${it.scanId.slice(0, 8)})`,
      kiemPhieu: it.review === 'da_kiem' ? 'Đã kiểm' : 'Chưa kiểm',
      ketQuaPhieu: it.result,   // đã bao gồm aiTag nếu có → _writeUncertainMeta nối thêm uncertainTag
      // Cột AQ «Người kiểm phiếu»: giá trị vừa ghi > người đang chọn ở thanh công cụ > đã có trên Sheet. KHÔNG còn lấy / ghi cột AA «Người thực hiện».
      nguoiKiemPhieu: String(toWrite.nguoiKiemPhieu || prefs.assignee || row.nguoiKiemPhieu || '').trim(),
    };
    // updateSingleRowFields = local-first + hàng đợi đồng bộ ngầm sẵn có của app
    await updateSingleRowFields(row, { ...toWrite, ...meta });
    it.done = unresolved.length === 0;
    it.orphan = false;
    await saveItem(it);
    await recomputeLink(it.bienSo);
    return { writes: wrote.length };
  }

  /* ---- PHIẾU LẠ → ghi 1 HÀNG TRỐNG MỚI vào chính sheet đang làm việc (không còn tab «PhieuLa»; chỉ ghi 5 cột AL–AP) ----
     Gửi theo TIÊU ĐỀ CỘT (kèm bí danh) để Apps Script tự khớp cột đúng; cột chưa có thì tự tạo ở cột trống đầu tiên; ô chưa có dữ liệu để trống.
     Apps Script nhận dạng hàng bằng (biển số đã ghi + «mã phiếu» trong cột Phiếu scan) nên GỬI LẠI nhiều lần cũng không tạo hàng trùng
     => phiếu lạ từng bị lỗi trước đây chỉ cần bấm «Cập nhật» lại là ghi được. */
  const colSpec = (key) => {
    const e = FIELD_MAP.find(f => f.key === key) || {}, al = [];
    for (const p of Object.keys(e)) if (Array.isArray(e[p])) e[p].forEach(x => { if (typeof x === 'string') al.push(x); });   // bí danh tiêu đề (nếu app.js có)
    return { key, header: e.header || key, aliases: [...new Set(al)] };
  };
  const currentSheetName = () => { try { return String((state && (state.sheetName || state.sheet || state.activeSheet)) || ''); } catch (e) { return ''; } };
  const id8 = (it) => String(it.scanId).slice(0, 8);
  // PHIẾU LẠ → chỉ 5 cột AL–AP «Phiếu lạ - Biển số / Họ tên / CCCD / Địa chỉ / Số điện thoại»; mọi cột khác của hàng để TRỐNG.
  // Họ tên / CCCD / SĐT: lấy giá trị phiếu (đã sửa tay nếu có); nếu phiếu đã gán cho người mua / sử dụng thì lấy từ dòng đó. Địa chỉ: phiếu chưa đọc được -> chỉ ghi khi người dùng đã nhập tay.
  const partyF = (k) => PARTY_FIELDS.find(f => f.k === k);
  function orphanCells(it) {
    const pick = (key, k) => String(scanValue(it, key) || partyValue(it, partyF(k)) || '').trim();
    return {
      bienSo: String(it.bienSoRaw || it.bienSo || '').trim(),
      hoTen: pick('chuXe', 'ten'),
      cccd: pick('cccd', 'cccd'),
      diaChi: partyValue(it, partyF('diaChi')),
      sdt: pick('soDienThoai', 'sdt'),
    };
  }
  /* ---- CỘT BỔ SUNG CỦA HÀNG PHIẾU LẠ (ngoài 5 cột AL–AP) ----
     Trạng thái xe · Ghi chú · Tình trạng cam kết · Người kiểm phiếu · Người sử dụng xe (Họ tên / Địa chỉ / CCCD / SĐT) · trường thông tin mới · Kiểm phiếu · Kết quả đối chiếu.
     Gửi theo TIÊU ĐỀ CỘT (+ bí danh) trong rows[].extra; Apps Script tự khớp cột, cột chưa có thì tự tạo ở cột trống đầu tiên; ô không có dữ liệu thì BỎ QUA (không ghi đè trống).
     forSig = true: dựng bản để TÍNH CHỮ KÝ (không kèm dấu nguồn có ngày) → chữ ký ổn định giữa các ngày, dùng cho nút «Rà lại». */
  const orphanResultText = (it) => [it.scanData.tinhTrangCode !== 'khong_ro' ? it.scanData.tinhTrangLabel : '', 'Chưa có trong DS'].filter(Boolean).join(' · ');
  const orphanChecker = (it) => String(it.orphanChecker || prefs.assignee || '').trim();   // Người kiểm phiếu: giữ người đã ghi lần đầu, chưa có thì lấy «Người thực hiện» đang chọn
  function orphanExtra(it, forSig) {
    const out = [], fromScan = [];
    const add = (key, val, tracked) => {
      const t = String(val == null ? '' : val).trim(); if (!t) return;
      const c = colSpec(key); out.push({ key, header: c.header, aliases: c.aliases, value: t });
      if (tracked) fromScan.push(key);
    };
    const st = scanValue(it, 'trangThaiXe');
    add('trangThaiXe', st, true);                   // chỉ nhãn nhóm chuẩn; không tự thêm vào danh sách chọn
    const role = userMode(it) ? 'user' : (buyerMode(it) ? 'buyer' : '');                // Người sử dụng xe / Người mua (4 cột)
    if (role) PARTY_FIELDS.forEach(f => add(partyKey(role, f), scanValue(it, partyKey(role, f)), true));
    add('tinhTrangCamKet', scanValue(it, 'tinhTrangCamKet'), true);
    (it.customFields || []).forEach(cf => add(cf.key, cf.value, true));
    let note = String(scanValue(it, 'ghiChu') || '').trim();
    if (!forSig && prefs.tag && fromScan.length) note = withSourceTag(note, fromScan);   // dấu nguồn «📷Phiếu dd/mm: …» như xe có trong DS
    add('ghiChu', note);
    add('nguoiKiemPhieu', orphanChecker(it));
    add('kiemPhieu', 'Đã kiểm');
    add('ketQuaPhieu', it.result || orphanResultText(it));
    return out;
  }
  // Chữ ký nội dung đã gửi: so với it.orphanExtraSig để biết hàng phiếu lạ trên Sheet đã ĐỦ cột chưa (nút «Rà lại»)
  const orphanSig = (it) => { const t = orphanExtra(it, true).map(e => e.key + '=' + e.value).join('\u0001'); let h = 5381; for (let i = 0; i < t.length; i++) h = ((h << 5) + h + t.charCodeAt(i)) | 0; return String(h >>> 0) + ':' + t.length; };
  // Phiếu lạ đã chốt «Thêm hàng mới» nhưng chưa ghi hàng, hoặc ghi chưa đủ cột bổ sung (đã xử lý từ bản cũ / Apps Script chưa hỗ trợ / giá trị đã đổi)
  const orphanNeedsSync = (it) => it.orphanDecision === 'apply' && !!it.bienSo && !dsIndex().has(it.bienSo) && (!it.orphanSheet || it.orphanExtraSig !== orphanSig(it));
  let _extraSupported = null;   // null = chưa biết · true/false = Apps Script có / chưa trả xác nhận đã ghi cột bổ sung
  const reloadSheetData = () => { try { const b = document.getElementById('btnReload'); if (b) b.click(); } catch (e) { /* bỏ qua */ } };
  const gasErr = (res, def) => (res && res.error) || def;
  const needPatch = (m) => /Unknown POST action|Action không hỗ trợ/i.test(m) ? 'doPost của Apps Script chưa nối với scanDispatch_ — dán bản mới AppsScript_UpdateRow.gs (doPost DUY NHẤT), xóa AppsScript_DoPost.gs, đổi tên doPost trong Code.gs thành doPostOld1_, rồi Deploy PHIÊN BẢN MỚI.' : m;

  // Gọi Apps Script (POST text/plain như gasRequest) nhưng NÉM LỖI RÕ RÀNG khi mạng hỏng / trả về trang HTML (chưa cấp quyền, sai URL, lỗi code)
  // Danh sách URL thử lần lượt: URL chính, rồi URL kho lưu phiếu (nếu khác) — để máy trỏ bản triển khai cũ vẫn tự tìm được bản mới
  function scanUrlCandidates() {
    const urls = [state.gasUrl];
    try { const alt = window.ScanSync && ScanSync.storeUrl && ScanSync.storeUrl(); if (alt && !urls.includes(alt)) urls.push(alt); } catch (e) { /* bỏ qua */ }
    return urls.filter(Boolean);
  }
  let _scanUrl = '';   // URL đã chạy tốt gần nhất (nhớ lại để khỏi dò lại)
  async function gasCall(payload) {
    const cands = scanUrlCandidates(); if (_scanUrl && cands.includes(_scanUrl)) cands.unshift(_scanUrl);
    let last;
    for (const u of [...new Set(cands)]) {
      try {
        const r = await gasCallTo(u, payload);
        if (r && r.ok === false && /Unknown POST action|Action không hỗ trợ/i.test(String(r.error || ''))) { last = r; continue; }   // bản cũ → thử URL kế
        _scanUrl = u; return r;
      } catch (e) { if (u === cands[cands.length - 1]) throw e; last = { ok: false, error: String(e.message || e) }; }
    }
    return last;
  }
  async function gasCallTo(url, payload) {
    let text;
    try {
      const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' }, body: JSON.stringify(payload) });
      text = await res.text();
    } catch (e) { throw new Error('Không gọi được Apps Script (mất mạng, URL sai, hoặc bản triển khai chưa đặt «Ai cũng truy cập được»): ' + (e.message || e)); }
    try { return JSON.parse(text); }
    catch (e) {
      const t = String(text || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 160);
      throw new Error('Apps Script trả về trang lỗi thay vì dữ liệu: «' + t + '». Thường do: chưa cấp quyền khi Deploy, URL không phải bản /exec đã triển khai, hoặc code Apps Script bị lỗi.');
    }
  }
  // Hỏi Apps Script «bạn đang chạy bản nào» TRƯỚC khi ghi phiếu lạ → báo ĐÚNG nguyên nhân thay vì im lặng. Trả null nếu ổn, ngược lại trả câu báo lỗi.
  let _orphanBackendOk = false;
  async function checkOrphanBackend() {
    if (_orphanBackendOk) return null;
    let r;
    try { r = await gasCall({ action: 'scanPing' }); } catch (e) { return String(e.message || e); }
    if (!r || r.ok === false) {
      const m = gasErr(r, '');
      if (/Unknown POST action|Action không hỗ trợ/i.test(m)) {
        const id = ((String(state.gasUrl || '').match(/\/s\/([^/]+)\//) || [])[1]) || '';
        const tail = id ? id.slice(0, 6) + '…' + id.slice(-8) : String(state.gasUrl || '(chưa có URL)');
        // Code mới đã chạy đúng trong trình soạn thảo mà web vẫn báo lỗi này ⇒ web đang gọi bản triển khai CŨ / dự án khác
        return 'Bản triển khai mà web đang gọi (ID ' + tail + ') chưa chạy code mới (nó trả: «' + m + '»). Vào Apps Script → Triển khai → Quản lý bản triển khai: bản có ID đó phải được sửa sang «Phiên bản mới»; nếu danh sách không có ID đó, hãy tạo «Bản triển khai mới» rồi dán URL /exec mới vào ô kết nối của web.';
      }
      return m || 'Apps Script không phản hồi đúng.';
    }
    if (!(r.actions || []).includes('scanOrphanUpsert') || Number(r.version || 0) < 7)
      return 'Apps Script đang chạy BẢN CŨ (version ' + (r.version || '?') + ', cần ≥ 7 để ghi đủ cột phiếu lạ). Xóa sạch file «Ma lenh luu anh.gs», dán lại bản mới rồi Deploy → Phiên bản mới (không dùng «Bản triển khai mới»).';
    _orphanBackendOk = true; return null;
  }

  async function pushOrphans(items) {
    if (!items.length) return { ok: true, n: 0 };
    if (!isWriteConnected()) return { ok: false, error: 'Chưa kết nối Apps Script 2 chiều (đang ở chế độ chỉ đọc) — vào «Kết nối» và chọn chế độ Apps Script.' };
    const bad = await checkOrphanBackend();                       // báo đúng nguyên nhân nếu Apps Script chưa sẵn sàng
    if (bad) return { ok: false, error: bad };
    try {
      const res = await gasCall({ action: 'scanOrphanUpsert', sheetName: currentSheetName(), plate: colSpec('bienSo'),
        rows: items.map(it => ({ plateRaw: String(it.bienSoRaw || it.bienSo), cells: orphanCells(it), extra: orphanExtra(it) })) });
      if (!res || res.ok === false) return { ok: false, error: needPatch(gasErr(res, 'Apps Script không phản hồi.')) };
      if (!Array.isArray(res.results) || res.results.length < items.length) return { ok: false, error: 'Apps Script trả về thiếu kết quả (' + (res.results || []).length + '/' + items.length + ') — chưa chắc đã ghi, hãy bấm lại.' };
      const by = {}; (res.results || []).forEach(r => { by[r.plateRaw] = r; });
      let extraMissing = 0;
      items.forEach(it => {   // nhớ biển ĐÃ GHI + dòng, để sau này xóa đúng hàng nếu hóa ra trùng xe đã có
        const r = by[String(it.bienSoRaw || it.bienSo)] || {};
        it.orphanSheet = true; it.orphanSheetPlateRaw = String(it.bienSoRaw || it.bienSo); it.orphanSheetRow = r.row || null; it.orphanSheetName = res.sheet || '';
        // Apps Script bản mới trả r.extra = số cột bổ sung đã ghi. Không có = bản cũ chỉ ghi 5 cột AL–AP → báo rõ, KHÔNG coi là đã đủ
        const sent = orphanExtra(it).length;
        if (!sent || typeof r.extra === 'number') { it.orphanExtraSig = orphanSig(it); it.orphanExtraAt = Date.now(); it.orphanExtraMsg = ''; if (it.orphanChecker !== orphanChecker(it)) it.orphanChecker = orphanChecker(it); if (sent) _extraSupported = true; }
        else { extraMissing++; it.orphanExtraSig = ''; it.orphanExtraMsg = 'Hàng phiếu lạ mới có 5 cột AL–AP — Apps Script chưa ghi các cột bổ sung (Trạng thái, Ghi chú, Người kiểm phiếu, Người sử dụng xe…). Dán lại file «Ma lenh luu anh.gs» bản 7, Deploy → Phiên bản mới rồi bấm «🔁 Đồng bộ dữ liệu treo».'; _extraSupported = false; }
      });
      return { ok: true, n: items.length, sheet: res.sheet, extraMissing };
    } catch (e) { return { ok: false, error: needPatch(String(e.message || e)) }; }
  }

  // Trả về { pushed, failed, error, sheet, notes[] } — applyViews gom lại thành 1 thông báo (trước đây toast lỗi bị toast «Đã áp dụng» ghi đè nên người dùng thấy như im lặng).
  async function applyOrphanItems(vs) {
    const toPush = [], out = { pushed: 0, failed: 0, error: '', sheet: '', notes: [] };
    for (const v of vs) {
      const it = v.it, dec = it.orphanDecision || 'later';
      it.orphan = true;
      // #3: giữ dấu «AI kiểm lần n: xác định đúng» (nếu AI vừa chốt) trong cột Kết quả đối chiếu — gửi cùng lúc, không phải chờ đồng bộ sau
      it.result = orphanResultText(it) + ((it.aiTag && /xác định đúng/.test(it.aiTag)) ? ' · ' + it.aiTag : '');
      if (dec === 'apply' && it.bienSo && (!it.orphanSheet || it.orphanExtraSig !== orphanSig(it))) toPush.push(it);   // chưa ghi hàng, hoặc đã ghi nhưng thiếu / đổi cột bổ sung → gửi lại (không tạo hàng trùng)
      else if (dec === 'apply' && !it.bienSo) out.notes.push(`«${it.bienSoRaw || '(chưa có biển)'}»: chưa có biển số nên KHÔNG ghi được — nhập biển số rồi bấm lại`);
      else if (dec === 'later') out.notes.push(`«${it.bienSoRaw || it.bienSo}»: đang ở «Để kiểm sau» nên CHƯA ghi — bấm nút «📷 Dữ liệu từ phiếu scan đúng → ghi phiếu lạ» để ghi`);
      // 'skip' = đã xem và quyết định không ghi => coi là đã kiểm; 'later' = để kiểm sau
      it.review = (dec === 'later' || (dec === 'apply' && !it.orphanSheet)) ? 'chua_kiem' : 'da_kiem';
    }
    if (toPush.length) {
      const r = await pushOrphans(toPush);
      toPush.forEach(it => { if (r.ok) { it.orphanPushed = true; it.review = 'da_kiem'; it.pushError = ''; } else { it.pushError = r.error; it.review = 'chua_kiem'; } });
      if (r.ok) {
        out.pushed = toPush.length; out.sheet = r.sheet || '';
        if (r.extraMissing) out.notes.push(`${r.extraMissing} phiếu lạ mới ghi được 5 cột AL–AP: Apps Script chưa hỗ trợ ghi cột bổ sung (cần dán lại «Ma lenh luu anh.gs» bản 7 rồi Deploy → Phiên bản mới)`);
      } else { out.failed = toPush.length; out.error = r.error; }
    }
    for (const v of vs) {
      const it = v.it, failed = it.orphanDecision === 'apply' && !!it.bienSo && !it.orphanSheet;   // (thiếu cột bổ sung KHÔNG phải lỗi ghi hàng: đã có hàng, chờ «Rà lại»)
      // Ghi lỗi => giữ ở trạng thái CHỜ ÁP DỤNG (để bấm «Cập nhật» lại là thử lại)
      it.done = !failed; it.dirty = failed;
      await saveItem(it); await recomputeLink(it.bienSo);
    }
    return out;
  }

  /* ---- PHIẾU LẠ THỰC RA TRÙNG XE ĐÃ CÓ: xóa đúng hàng phiếu lạ đã ghi ----
     Server chỉ xóa hàng thỏa CẢ HAI: biển số đúng bằng biển đã ghi + cột Phiếu scan chứa đúng mã phiếu này. Không khớp thì không đụng gì. */
  async function deleteOrphanRow(ref) {
    if (!isWriteConnected()) return { ok: false, error: 'Chưa kết nối Apps Script 2 chiều.' };
    try {
      const res = await gasCall({ action: 'scanOrphanDelete', sheetName: ref.sheetName || currentSheetName(), scanId8: ref.scanId8, plateRaw: ref.plateRaw,
        plate: colSpec('bienSo') });
      if (!res || res.ok === false) return { ok: false, error: needPatch(gasErr(res, 'Apps Script không phản hồi.')) };
      return { ok: true, deleted: res.deleted || 0 };
    } catch (e) { return { ok: false, error: needPatch(String(e.message || e)) }; }
  }
  // Thử xóa hàng phiếu lạ còn tồn đọng (it.orphanStale) — dùng khi đổi sang xe có sẵn hoặc bấm «Xóa hàng phiếu lạ»
  async function cleanupOrphanRow(it) {
    if (!it.orphanStale) return true;
    const r = await deleteOrphanRow(it.orphanStale);
    if (!r.ok) { it.pushError = 'Chưa xóa được hàng phiếu lạ: ' + r.error; await saveItem(it); toast(it.pushError, true); return false; }
    it.orphanStale = null; it.pushError = ''; await saveItem(it);
    reloadSheetData();   // hàng bị xóa làm dòng phía dưới dịch lên -> nạp lại để chỉ số dòng không lệch
    toast(r.deleted ? 'Đã xóa hàng phiếu lạ trên Sheet.' : 'Hàng phiếu lạ không còn trên Sheet (đã xóa trước đó).');
    return true;
  }
  // Sau khi đổi biển sang xe CÓ SẴN: chuyển dữ liệu phiếu vào đúng dòng xe đó (chỉ điền ô TRỐNG; ô khác biệt để người dùng quyết định, không ghi đè)
  async function moveOrphanDataToExisting(it) {
    const v = computeView(it); if (!v.found) return 0;
    const fillKeys = v.fields.filter(f => !f.spec.meta && f.state === 'fill' && f.decision === 'apply' && f.writeVal != null).map(f => f.spec.key);
    const r = await applyFoundItem(v, fillKeys);          // luôn ghi kèm Phiếu scan / Kiểm phiếu / Kết quả đối chiếu vào dòng xe có sẵn
    // Người mua / Người sử dụng / trường thông tin mới đều là dòng trong bảng đối chiếu → đã nằm trong fillKeys ở trên (chỉ điền ô trống)
    return r.writes;
  }

  /* ------------------------------------------------------------------ */
  /* 5. MÀN HÌNH SO SÁNH                                                  */
  /* ------------------------------------------------------------------ */
  const DEC_LABEL = { apply: '✅ Lấy từ phiếu', skip: '📋 Giữ Sheet (Sheet đúng)', later: '🕓 Để kiểm sau', sheetfix: '✏️ Ghi giá trị Sheet đã sửa' };
  const CAT_LABEL = { match: 'Khớp hoàn toàn', diff: 'Có khác biệt', orphan: 'Phiếu lạ (chưa có trong DS)' };

  // Ô chọn Người kiểm phiếu mặc định trên thanh công cụ (dùng chung DANH SÁCH TÊN với bảng chính; chỉ ghi vào cột AQ)
  function buildAssigneeSelect() {
    const sel = $('#rvAssignee'), list = assigneeList();
    if (prefs.assignee && !list.includes(prefs.assignee)) list.unshift(prefs.assignee);
    sel.innerHTML = '<option value="">— Chưa chọn —</option>' + list.map(a => `<option value="${escapeHtml(a)}">${escapeHtml(a)}</option>`).join('') + `<option value="${ADD_NEW}">+ Thêm người mới...</option>`;
    sel.value = prefs.assignee || '';
  }

  // Chế độ TOÀN MÀN HÌNH của cửa sổ so sánh (mặc định bật; nhớ lựa chọn)
  function applyFullscreen() {
    const m = document.querySelector('#scanReviewModal .modal'); if (m) m.classList.toggle('rv-full', !!prefs.full);
    syncStickyOffset();
    const b = $('#btnRvFull'); if (b) b.textContent = prefs.full ? '🗗 Thu nhỏ' : '⛶ Toàn màn hình';
  }

  async function open() {
    openModal('scanReviewModal'); applyFullscreen();
    $('#rvList').innerHTML = '<p class="hint">Đang nạp dữ liệu…</p>';
    $('#rvChkTag').checked = !!prefs.tag; $('#rvChkQuick').checked = !!prefs.quick;
    buildAssigneeSelect();
    bindOrphanToolbarBtn(); bindAqBtn(); bindAaAqBtn(); bindLiveBtn();
    const warn = $('#rvWarn');
    const msgs = [];
    if (!state.rawData.length) msgs.push('⚠️ <b>Chưa tải danh sách xe</b> từ Google Sheet — chưa so sánh được. Hãy kết nối Sheet rồi mở lại màn này.');
    else if (!isWriteConnected()) msgs.push('ℹ️ Đang ở chế độ <b>chỉ đọc</b>: cập nhật chỉ lưu trên máy này, <b>chưa lên Google Sheet</b>. Kết nối Apps Script (2 chiều) để đồng bộ.');
    warn.innerHTML = msgs.join('<br>'); warn.classList.toggle('hidden', !msgs.length);
    try {
      const n = await backfillItems((i, t) => { $('#rvList').innerHTML = `<p class="hint">Đang tạo mục so sánh cho các tờ đã quét trước đó… ${i}/${t}</p>`; });
      if (n) toast(`Đã nạp ${n} tờ quét trước đó vào màn so sánh.`);
      R.items = (await DB.dbGetAll(ST_ITEMS)).map(normItem);
    } catch (e) { $('#rvList').innerHTML = '<p class="error-text">Lỗi đọc dữ liệu: ' + escapeHtml(e.message) + '</p>'; return; }
    R.page = 1;
    renderReview();
    autoResendPending();   // đẩy lại việc làm dở (kể cả từ máy khác) lên Google Sheet
  }

  /* ---- Từ «Chi tiết chủ phương tiện» chuyển nhanh sang So sánh phiếu của ĐÚNG xe (biển số) đó ----
     Mở màn So sánh, bỏ các bộ lọc đang bật (hiện cả phiếu đã kiểm), gõ sẵn biển số vào ô tìm để chỉ còn phiếu của xe này,
     rồi nhảy tới thẻ xe + mở khung ảnh phiếu. Panel chi tiết vẫn mở phía dưới, đóng So sánh là quay lại đúng chỗ cũ. */
  async function openForPlate(plateRaw) {
    const plate = norm(plateRaw);
    if (!plate) { toast('Xe này chưa có biển số.', true); return; }
    R.filter = 'all'; R.checker = ''; R.search = String(plateRaw || '').trim(); R.page = 1;
    const f = $('#rvFilter'); if (f) f.value = 'all';
    const q = $('#rvSearch'); if (q) q.value = R.search;
    await open();                                           // nạp mục so sánh + vẽ danh sách (đã áp bộ lọc ở trên)
    const mine = R.items.filter(i => i.bienSo === plate);
    if (!mine.length) { toast('Xe ' + plateRaw + ' chưa có mục so sánh phiếu scan trên máy này.', true); return; }
    const target = mine.find(i => !i.done || i.dirty) || mine[0];   // ưu tiên mục còn phải xử lý
    await goToItem(target.id);
  }
  // Nút «🔍 So sánh phiếu» được gắn cạnh mọi nút/icon 📷 «xem phiếu scan» bên trong panel chi tiết (kể cả bảng xe mini)
  function injectCompareButtons() {
    const body = document.getElementById('detailBody'); if (!body) return;
    body.querySelectorAll('[data-role="scan-view"]').forEach(v => {
      const nx = v.nextElementSibling;
      if (nx && nx.dataset && nx.dataset.role === 'scan-compare') return;           // đã có
      const row = state.rawData.find(r => r._rowId === v.dataset.rowid); if (!row) return;
      const b = document.createElement('button'); b.type = 'button';
      b.dataset.role = 'scan-compare'; b.dataset.rowid = v.dataset.rowid;
      if (v.classList.contains('scan-badge-btn')) {                                  // icon nhỏ cạnh biển số trong bảng
        b.className = 'scan-badge-btn scan-cmp-btn'; b.textContent = '🔍';
        b.title = 'So sánh phiếu scan ↔ Google Sheet của xe ' + row.bienSo;
      } else {                                                                       // nút chữ trong thẻ chủ xe
        b.className = 'btn btn-secondary btn-sm'; b.style.marginLeft = '6px';
        b.textContent = '🔍 So sánh phiếu (' + row.bienSo + ')';
        b.title = 'Mở màn So sánh phiếu scan của đúng xe này';
      }
      v.insertAdjacentElement('afterend', b);
    });
  }
  function bindDetailCompare() {
    const body = document.getElementById('detailBody'); if (!body) return;
    let raf = 0;
    new MutationObserver(() => { if (raf) return; raf = requestAnimationFrame(() => { raf = 0; injectCompareButtons(); }); })
      .observe(body, { childList: true, subtree: true });                            // app.js vẽ lại panel -> gắn lại nút
    injectCompareButtons();
  }

  /* ---- Nút «ghi phiếu lạ» dính trên thanh công cụ: tác động lên thẻ đang chọn (hoặc phiếu lạ đầu tiên đang hiện) ---- */
  function orphanTarget() {
    const foc = document.querySelector('.rv-card.rv-focus [data-act="orphan-apply"]');
    return foc || document.querySelector('#rvList [data-act="orphan-apply"]');
  }
  function updateOrphanToolbarBtn() {
    const b = $('#rvOrphanBtn'); if (!b) return;
    const n = document.querySelectorAll('#rvList [data-act="orphan-apply"]').length;
    b.disabled = !n; b.textContent = '📷 Dữ liệu từ phiếu scan đúng → ghi phiếu lạ (AL–AP)' + (n ? ' · ' + n : '');
  }
  function bindOrphanToolbarBtn() {
    const b = $('#rvOrphanBtn'); if (!b || b._bound) return; b._bound = true;
    b.addEventListener('click', () => { const t = orphanTarget(); if (t) t.click(); else toast('Không có phiếu lạ nào đang hiện trong bộ lọc này.', true); });
  }


  /* ---- Đồng bộ BÙ cột AQ «Người kiểm phiếu» ----
     Lỗi cũ: AQ chỉ được ghi lúc bấm «Áp dụng»; nếu lúc đó Apps Script báo «Action không hỗ trợ: updateRow» thì giá trị chỉ nằm ở máy
     (row.nguoiKiemPhieu đã gán cục bộ nhưng Sheet vẫn trống) và không bao giờ được gửi lại.
     Hàm này quét mọi xe đang có «Người kiểm phiếu» (AQ) trên máy rồi đẩy AQ lên Sheet qua hàng đợi sẵn có (lưu bền, tự thử lại).
     KHÔNG còn đọc cột AA «Người thực hiện» (bản cũ sao AA → AQ nên hai cột bị giẫm nhau; dữ liệu cũ xử lý ở nút «🧹 Rà AA → AQ»).
     Nhớ các xe đã đẩy trong localStorage để lần mở sau không gửi lặp; force=true (nút «Đồng bộ AQ») gửi lại TẤT CẢ.
     Trả về số xe đã đưa vào hàng đợi. */
  const AQ_DONE_KEY = 'vehicleAqBackfillV1';
  function backfillChecker(opts) {
    const force = !!(opts && opts.force);
    if (!isWriteConnected() || !state.rawData.length) return 0;
    let done = {}; try { done = JSON.parse(localStorage.getItem(AQ_DONE_KEY) || '{}') || {}; } catch (e) { done = {}; }
    const hdr = ((FIELD_MAP.find(f => f.key === 'nguoiKiemPhieu') || {}).header) || 'Người kiểm phiếu';
    const seen = new Set(); let n = 0;
    for (const it of R.items) {
      let v; try { v = computeView(it); } catch (e) { continue; }
      const row = v && v.row; if (!row || seen.has(row._rowId)) continue;     // mỗi xe chỉ xét 1 lần
      seen.add(row._rowId);
      const who = String(row.nguoiKiemPhieu || '').trim(); if (!who) continue;  // chưa có Người kiểm phiếu -> không có gì để ghi
      const mk = matchKeyForRow(row); if (!mk) continue;                       // thiếu Mã ID/MOTO_ID/Biển số -> không khớp được dòng
      const sig = mk.header + '=' + mk.value;
      if (!force && done[sig] === who) continue;
      enqueueRowSync(row, { [hdr]: who });                                     // gộp vào job cùng xe nếu đang chờ
      done[sig] = who; n++;
    }
    try { localStorage.setItem(AQ_DONE_KEY, JSON.stringify(done)); } catch (e) { /* bỏ qua */ }
    if (n) { try { persistRawDataToCache(); } catch (e) { /* bỏ qua */ } toast('Đang đồng bộ cột AQ «Người kiểm phiếu» cho ' + n + ' xe lên Google Sheet…'); }
    return n;
  }
  /* ---- ĐỒNG BỘ MỌI DỮ LIỆU ĐANG TREO (mở rộng từ «Đồng bộ AQ») ---- */
  const PENDING_META_KEYS = ['nguoiKiemPhieu', 'kiemPhieu', 'ketQuaPhieu', 'phieuScan'];   // cột app tự ghi → máy luôn là nguồn đúng
  let _syncAll = false;
  async function resyncOrphans(todo) {                     // gửi lại phiếu lạ chưa ghi / thiếu cột (từng lô 20)
    const res = { ok: 0, fail: 0, extraMissing: 0, err: '' };
    const bad = await checkOrphanBackend();
    if (bad) { res.fail = todo.length; res.err = bad; return res; }
    for (let i = 0; i < todo.length; i += 20) {
      const batch = todo.slice(i, i + 20), r = await pushOrphans(batch);
      batch.forEach(it => { if (r.ok) { it.orphanPushed = true; it.review = 'da_kiem'; it.done = true; it.dirty = false; it.pushError = ''; it.result = orphanResultText(it); } else it.pushError = r.error; });
      for (const it of batch) { await saveItem(it); await recomputeLink(it.bienSo); }
      if (r.ok) { res.ok += batch.length; res.extraMissing += r.extraMissing || 0; } else { res.fail += batch.length; res.err = r.error; break; }
      await S.yieldToUi();
    }
    return res;
  }
  async function syncAllPending() {
    if (_syncAll) return;
    if (!isWriteConnected()) { toast('Chưa kết nối Apps Script 2 chiều nên chưa đồng bộ lên Sheet được.', true); return; }
    _syncAll = true;
    const btn = $('#rvAqBtn'), oldTxt = btn ? btn.textContent : '';
    if (btn) { btn.disabled = true; btn.textContent = '⏳ Đang quét dữ liệu treo…'; }
    const st = { rows: 0, fields: 0, skipped: 0, orphan: 0, orphanFail: 0, err: '', liveErr: '' };
    try {
      try { if (typeof processSyncQueue === 'function') processSyncQueue(); } catch (e) { /* bỏ qua */ }   // 1) chạy lại hàng đợi đồng bộ cũ
      // 2) so bản trên máy với Sheet THẬT → gửi những ô máy mới hơn
      try {
        const live = await lvFetchLive(), seen = new Set(), byRow = new Map();
        for (const it of R.items) {
          const row = (it.bienSo ? (dsIndex().get(it.bienSo) || []) : [])[0]; if (!row) continue;
          const liveRow = lvFindLiveRow(live, row); if (!liveRow) continue;
          const keys = specsFor(it).map(sp => sp.key).concat(PENDING_META_KEYS);
          for (const key of keys) {
            const dk = row._rowId + '|' + key; if (seen.has(dk)) continue; seen.add(dk);
            const header = lvHeaderOf(it, key); if (!header) continue;
            const raw = String(sheetVal(row, key, it) || '').trim(); if (!raw) continue;      // máy trống → không có gì để gửi
            const lv = lvLiveVal({ headers: live.headers, row: liveRow }, header), real = lv == null ? '' : lv;
            if (lvNorm(raw) === real) continue;                                              // đã khớp Sheet
            const mine = real === '' || PENDING_META_KEYS.includes(key) || (it.applied && it.applied[key]) || (it.fixed && it.fixed[key]);
            if (!mine) { st.skipped++; continue; }                                           // Sheet có giá trị khác, không chắc máy mới hơn → không ghi đè
            if (!byRow.has(row._rowId)) byRow.set(row._rowId, { row, upd: {} });
            byRow.get(row._rowId).upd[header] = raw; st.fields++;
          }
        }
        for (const { row, upd } of byRow.values()) { enqueueRowSync(row, upd); st.rows++; }  // đi qua hàng đợi sẵn có: lưu bền + tự thử lại
        if (st.rows) { try { persistRawDataToCache(); } catch (e) { /* bỏ qua */ } }
      } catch (e) { st.liveErr = String((e && e.message) || e); }
      // 3) phiếu lạ chưa ghi hàng / ghi thiếu cột
      const todo = R.items.filter(orphanNeedsSync);
      if (todo.length) { const r = await resyncOrphans(todo); st.orphan = r.ok; st.orphanFail = r.fail; st.err = r.err; }
    } finally {
      _syncAll = false; if (btn) { btn.disabled = false; btn.textContent = oldTxt || '🔁 Đồng bộ dữ liệu treo'; }
    }
    try { renderReview(); refreshMainTable(); } catch (e) { /* bỏ qua */ }
    const parts = [];
    if (st.fields) parts.push(`đã đưa ${st.fields} ô của ${st.rows} xe vào hàng đợi ghi lên Sheet`);
    if (st.orphan) parts.push(`đã ghi lại ${st.orphan} phiếu lạ`);
    if (st.skipped) parts.push(`${st.skipped} ô khác Sheet nhưng KHÔNG ghi đè (xem «🔄 Rà soát với Google Sheet thật»)`);
    if (st.liveErr) parts.push('không đọc được Sheet thật: ' + st.liveErr);
    if (st.orphanFail) parts.push(`${st.orphanFail} phiếu lạ chưa ghi được: ${st.err}`);
    toast(parts.length ? '🔁 ' + parts.join(' · ') + '.' : '✅ Không có dữ liệu treo — máy và Google Sheet đã khớp.', !!(st.liveErr || st.orphanFail));
  }
  // Nút giữ id cũ rvAqBtn (không phải sửa CSS / chỗ khác)
  function bindAqBtn() {
    if ($('#rvAqBtn')) return;
    const anchor = $('#rvOrphanBtn'); if (!anchor) return;
    const b = document.createElement('button');
    b.type = 'button'; b.id = 'rvAqBtn'; b.className = 'btn btn-secondary btn-sm';
    b.textContent = '🔁 Đồng bộ dữ liệu treo';
    b.title = 'Gửi lên Google Sheet mọi dữ liệu đang lưu trên máy mà Sheet chưa có (cột AQ, Người sử dụng xe, Ghi chú, Trạng thái, phiếu lạ…)';
    b.addEventListener('click', syncAllPending);
    anchor.insertAdjacentElement('afterend', b);
  }

  /* ---- RÀ DỮ LIỆU CŨ: «Người thực hiện» (AA) → «Người kiểm phiếu» (AQ) ----
     Lỗi cũ: màn đối chiếu phiếu ghi tên người kiểm vào CẢ cột AA «Người thực hiện» lẫn AQ «Người kiểm phiếu» (và còn sao AA → AQ),
     nên tên người kiểm bị lẫn vào AA — giẫm lên «Người thực hiện» ở Chi tiết chủ phương tiện. Từ bản này màn đối chiếu CHỈ dùng AQ.
     Công cụ này liệt kê các xe ĐÃ qua kiểm phiếu mà AA đang có tên và AQ trống HOẶC trùng AA (nghi AA là tên người kiểm). Xe có AA ≠ AQ
     được coi là hai người khác nhau → không đụng tới. Người dùng xác nhận TỪNG xe hoặc THEO LÔ (lọc theo tên) rồi mới ghi.
       • «Chuyển AA → AQ»: AQ = tên đó, AA xóa trống.   • «Giữ cả hai»: AA giữ nguyên, AQ = tên đó nếu đang trống.
       • «Giữ AA»: tên là người thực hiện thật; AQ trùng thì bỏ trống (không còn bản sao).
     Không mất dữ liệu: mọi thay đổi được SAO LƯU (giá trị AA/AQ cũ) trên máy, có nút tải JSON và «Hoàn tác lần gần nhất». Ghi qua hàng đợi đồng bộ sẵn có. */
  const AAQ_DONE_KEY = 'vehicleAaAqConfirmedV1', AAQ_BACKUP_KEY = 'vehicleAaAqBackupV1';
  const aaqLoad = (k, d) => { try { return JSON.parse(localStorage.getItem(k) || 'null') || d; } catch (e) { return d; } };
  const aaqSave = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* đầy bộ nhớ → bỏ qua */ } };
  const aaqT = (v) => String(v == null ? '' : v).trim();
  const aaqAct = { move: 'Chuyển AA → AQ (xóa AA)', both: 'Giữ cả AA và AQ', keep: 'Giữ AA (bỏ AQ trùng)' };
  const aaqSig = (row) => { const mk = matchKeyForRow(row); return mk ? mk.header + '=' + mk.value : ''; };
  function aaqCandidates() {
    const done = aaqLoad(AAQ_DONE_KEY, {}), list = [], seen = new Set(); let noKey = 0;
    for (const row of (state.rawData || [])) {
      const aa = aaqT(row.nguoiThucHien), aq = aaqT(row.nguoiKiemPhieu);
      if (!aa) continue;
      const reviewed = !!(aaqT(row.phieuScan) || aaqT(row.kiemPhieu) || aaqT(row.ketQuaPhieu) || aq);   // xe có dấu vết kiểm phiếu
      if (!reviewed) continue;
      if (aq && aq !== aa) continue;                                                                   // AA ≠ AQ: hai người khác nhau → coi là đúng
      const sig = aaqSig(row); if (!sig) { noKey++; continue; }
      if (seen.has(sig) || done[sig] === aa) continue;                                                 // đã xác nhận với đúng tên này rồi
      seen.add(sig); list.push({ row, sig, aa, aq, kind: aq ? 'same' : 'aaonly' });
    }
    return { list, noKey };
  }
  let _aaq = null;
  function aaqEnsureModal() {
    let m = $('#rvAaqModal'); if (m) return m;
    m = document.createElement('div'); m.id = 'rvAaqModal'; m.className = 'modal-overlay hidden'; m.style.zIndex = 10055;
    m.innerHTML = `<div class="modal modal-xl"><div class="modal-header"><h2>🧹 Rà «Người thực hiện» (AA) → «Người kiểm phiếu» (AQ)</h2><button type="button" class="modal-close" id="rvAaqClose">✕</button></div>
      <div class="modal-body"><div id="rvAaqInfo" class="rv-warn"></div>
      <div class="rv-toolbar" style="margin:8px 0;display:flex;gap:8px;flex-wrap:wrap;align-items:center">
        <select id="rvAaqName" class="row-inline-select" title="Lọc theo tên đang ở cột AA — nút chọn theo lô chỉ áp dụng cho các xe đang hiện"></select>
        <button type="button" class="btn btn-secondary btn-sm" data-bulk="move">Tất cả đang hiện: chuyển AA → AQ</button>
        <button type="button" class="btn btn-secondary btn-sm" data-bulk="both">Tất cả đang hiện: giữ cả hai</button>
        <button type="button" class="btn btn-secondary btn-sm" data-bulk="keep">Tất cả đang hiện: giữ AA</button>
        <button type="button" class="btn btn-ghost btn-sm" data-bulk="">Bỏ chọn</button>
      </div>
      <div id="rvAaqBody" style="overflow:auto;max-height:55vh"></div></div>
      <div class="modal-footer" style="display:flex;gap:8px;justify-content:flex-end;align-items:center;padding:12px 16px;flex-wrap:wrap">
        <span id="rvAaqSummary" class="hint" style="margin-right:auto"></span>
        <button type="button" class="btn btn-ghost btn-sm" id="rvAaqDownload" title="Tải file JSON chứa giá trị AA/AQ cũ của mọi thay đổi đã làm">⬇ Tải sao lưu</button>
        <button type="button" class="btn btn-secondary btn-sm" id="rvAaqUndo" title="Trả AA/AQ của lô vừa ghi gần nhất về giá trị cũ">↩ Hoàn tác lần gần nhất</button>
        <button type="button" class="btn btn-secondary" id="rvAaqCancel">Đóng</button>
        <button type="button" class="btn btn-primary" id="rvAaqApply">✔ Thực hiện các lựa chọn</button></div></div>`;
    document.body.appendChild(m);
    const close = () => m.classList.add('hidden');
    $('#rvAaqClose').addEventListener('click', close); $('#rvAaqCancel').addEventListener('click', close);
    $('#rvAaqName').addEventListener('change', (e) => { _aaq.name = e.target.value; aaqRender(); });
    m.querySelectorAll('[data-bulk]').forEach(b => b.addEventListener('click', () => { aaqShown().forEach(c => { if (b.dataset.bulk) _aaq.dec[c.sig] = b.dataset.bulk; else delete _aaq.dec[c.sig]; }); aaqRender(); }));
    $('#rvAaqBody').addEventListener('change', (e) => { const sel = e.target.closest('select[data-sig]'); if (!sel) return; if (sel.value) _aaq.dec[sel.dataset.sig] = sel.value; else delete _aaq.dec[sel.dataset.sig]; aaqSummary(); });
    $('#rvAaqApply').addEventListener('click', aaqApply);
    $('#rvAaqUndo').addEventListener('click', aaqUndo);
    $('#rvAaqDownload').addEventListener('click', aaqDownload);
    return m;
  }
  const aaqShown = () => _aaq.list.filter(c => !_aaq.name || c.aa === _aaq.name);
  function aaqSummary() {
    const n = Object.keys(_aaq.dec).length;
    $('#rvAaqSummary').textContent = `Đã chọn ${n}/${_aaq.list.length} xe · chưa chọn = chưa ghi gì.`;
    $('#rvAaqApply').disabled = !n;
  }
  function aaqRender() {
    const names = [...new Set(_aaq.list.map(c => c.aa))].sort((a, b) => a.localeCompare(b, 'vi'));
    $('#rvAaqName').innerHTML = `<option value="">Tên ở AA: tất cả (${_aaq.list.length})</option>` + names.map(n => `<option value="${escapeHtml(n)}">${escapeHtml(n)} (${_aaq.list.filter(c => c.aa === n).length})</option>`).join('');
    $('#rvAaqName').value = _aaq.name;
    const shown = aaqShown(), LIM = 300, body = $('#rvAaqBody');
    $('#rvAaqInfo').innerHTML = `Có <b>${_aaq.list.length}</b> xe đã kiểm phiếu mà cột <b>AA «Người thực hiện»</b> đang có tên và <b>AQ «Người kiểm phiếu»</b> trống hoặc trùng AA — nghi tên đó là người kiểm phiếu.`
      + (_aaq.noKey ? `<br>• ${_aaq.noKey} xe thiếu Mã ID/MOTO_ID/Biển số nên không rà được.` : '')
      + `<br><span class="hint">Xe có AA và AQ là hai tên khác nhau được coi là đúng, không hiện ở đây. Mặc định chưa chọn → chưa ghi gì. Giá trị cũ luôn được sao lưu và hoàn tác được.</span>`;
    if (!shown.length) { body.innerHTML = '<p class="hint" style="padding:16px">✅ Không có xe nào cần rà.</p>'; aaqSummary(); return; }
    const opt = (v, t, cur) => `<option value="${v}" ${cur === v ? 'selected' : ''}>${t}</option>`;
    body.innerHTML = `<table class="data-table" style="width:100%"><thead><tr><th>Xe</th><th>AA Người thực hiện</th><th>AQ Người kiểm phiếu</th><th>Gợi ý</th><th>Xác nhận</th></tr></thead><tbody>`
      + shown.slice(0, LIM).map(c => { const cur = _aaq.dec[c.sig] || '';
        return `<tr><td><b>${escapeHtml(c.row.bienSo || '')}</b><div class="hint">${escapeHtml(c.row.chuXe || '')}</div></td>
          <td style="background:rgba(255,200,0,.12)">${escapeHtml(c.aa)}</td><td style="background:rgba(0,150,255,.10)">${c.aq ? escapeHtml(c.aq) : '<i class="hint">(trống)</i>'}</td>
          <td class="hint">${c.kind === 'same' ? 'AA trùng AQ — AQ có thể chỉ là bản sao của AA' : 'Xe đã kiểm phiếu, AQ trống — AA có thể là người kiểm'}</td>
          <td><select class="row-inline-select" data-sig="${escapeHtml(c.sig)}"><option value="">— Chưa xác nhận —</option>${opt('move', aaqAct.move, cur)}${opt('both', aaqAct.both, cur)}${opt('keep', aaqAct.keep, cur)}</select></td></tr>`; }).join('')
      + `</tbody></table>` + (shown.length > LIM ? `<p class="hint" style="padding:8px">Đang hiện ${LIM}/${shown.length} xe — nút chọn theo lô vẫn áp dụng cho cả ${shown.length} xe (lọc theo tên để xem từng nhóm).</p>` : '');
    aaqSummary();
  }
  async function aaqApply() {
    const picks = _aaq.list.filter(c => _aaq.dec[c.sig]);
    if (!picks.length) return;
    if (!isWriteConnected() && !confirm('Chưa kết nối Apps Script 2 chiều: thay đổi chỉ lưu trên máy này, chưa lên Google Sheet. Vẫn thực hiện?')) return;
    if (!confirm(`Thực hiện cho ${picks.length} xe?\nGiá trị AA/AQ cũ được sao lưu, có thể hoàn tác.`)) return;
    const done = aaqLoad(AAQ_DONE_KEY, {}), bak = aaqLoad(AAQ_BACKUP_KEY, []), b = Date.now(); let n = 0;
    for (const c of picks) {
      const act = _aaq.dec[c.sig], row = c.row; let newAa = c.aa, newAq = c.aq;
      if (act === 'move') { newAq = c.aa; newAa = ''; }
      else if (act === 'both') { newAq = c.aq || c.aa; }
      else if (act === 'keep') { newAq = (c.aq === c.aa) ? '' : c.aq; }
      bak.push({ b, t: b, sig: c.sig, bienSo: row.bienSo || '', act, aa: c.aa, aq: c.aq, newAa, newAq });   // SAO LƯU trước khi ghi
      aaqSave(AAQ_BACKUP_KEY, bak.slice(-20000));
      const fu = {};
      if (newAa !== c.aa) fu.nguoiThucHien = newAa;
      if (newAq !== c.aq) fu.nguoiKiemPhieu = newAq;
      if (Object.keys(fu).length) await updateSingleRowFields(row, fu);   // local-first + hàng đợi đồng bộ ngầm sẵn có
      done[c.sig] = c.aa; n++;
    }
    aaqSave(AAQ_DONE_KEY, done);
    try { persistRawDataToCache(); } catch (e) { /* bỏ qua */ }
    toast(`✅ Đã xử lý ${n} xe (AA/AQ). Có thể «Hoàn tác lần gần nhất» hoặc tải bản sao lưu.`);
    try { refreshMainTable(); renderReview(); } catch (e) { /* bỏ qua */ }
    const r = aaqCandidates(); _aaq = { list: r.list, noKey: r.noKey, dec: {}, name: '' }; aaqRender();
  }
  async function aaqUndo() {
    const bak = aaqLoad(AAQ_BACKUP_KEY, []), last = [...bak].reverse().find(e => !e.undone);
    if (!last) { toast('Chưa có lô nào để hoàn tác.', true); return; }
    const batch = bak.filter(e => e.b === last.b && !e.undone);
    if (!confirm(`Hoàn tác lô gần nhất (${batch.length} xe): trả AA và AQ về giá trị cũ?`)) return;
    const byRow = new Map(); (state.rawData || []).forEach(r => { const sg = aaqSig(r); if (sg) byRow.set(sg, r); });
    const done = aaqLoad(AAQ_DONE_KEY, {}); let n = 0;
    for (const e of batch) {
      const row = byRow.get(e.sig); if (!row) continue;
      await updateSingleRowFields(row, { nguoiThucHien: e.aa, nguoiKiemPhieu: e.aq });
      delete done[e.sig]; e.undone = true; n++;
    }
    aaqSave(AAQ_BACKUP_KEY, bak); aaqSave(AAQ_DONE_KEY, done);
    try { persistRawDataToCache(); } catch (e) { /* bỏ qua */ }
    toast(`↩ Đã hoàn tác ${n}/${batch.length} xe.`);
    try { refreshMainTable(); renderReview(); } catch (e) { /* bỏ qua */ }
    const r = aaqCandidates(); _aaq = { list: r.list, noKey: r.noKey, dec: {}, name: '' }; aaqRender();
  }
  function aaqDownload() {
    const bak = aaqLoad(AAQ_BACKUP_KEY, []);
    if (!bak.length) { toast('Chưa có bản sao lưu nào (chưa ghi thay đổi).', true); return; }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(bak, null, 2)], { type: 'application/json' }));
    a.download = 'sao-luu-AA-AQ-' + new Date().toISOString().slice(0, 10) + '.json';
    document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  }
  function aaqOpen() {
    if (!state.rawData || !state.rawData.length) { toast('Chưa tải danh sách xe từ Google Sheet.', true); return; }
    const r = aaqCandidates(); _aaq = { list: r.list, noKey: r.noKey, dec: {}, name: '' };
    aaqEnsureModal().classList.remove('hidden'); aaqRender();
  }
  function bindAaAqBtn() {
    if ($('#rvAaqBtn')) return;
    const anchor = $('#rvAqBtn') || $('#rvOrphanBtn'); if (!anchor) return;
    const b = document.createElement('button');
    b.type = 'button'; b.id = 'rvAaqBtn'; b.className = 'btn btn-secondary btn-sm';
    b.textContent = '🧹 Rà AA → AQ';
    b.title = 'Rà dữ liệu kiểm phiếu cũ: tên người kiểm phiếu từng bị ghi vào cột AA «Người thực hiện» — xác nhận để chuyển sang cột AQ «Người kiểm phiếu»';
    b.addEventListener('click', aaqOpen);
    anchor.insertAdjacentElement('afterend', b);
  }

  /* ---- RÀ SOÁT VỚI GOOGLE SHEET THẬT ----
     Các cột «📋 TRÊN GOOGLE SHEET (sửa được)» là bản LƯU TRÊN MÁY (state.rawData + IndexedDB). Nếu trước đó ghi lên Sheet bị lỗi
     (vd. «Action không hỗ trợ: updateRow») thì bản máy có thể khác Sheet thật mà không ai biết. Chức năng này:
       1) tải Sheet THẬT (đọc trực tiếp, KHÔNG nạp đè dữ liệu đang có trên máy);
       2) so từng ô của các cột trong bảng đối chiếu: «Trên máy» ↔ «Thật trên Sheet»;
       3) CHỈ liệt kê ô khác nhau; người dùng chọn từng ô: ghi bản máy lên Sheet · lấy bản Sheet thật về máy · bỏ qua (mặc định).
     Ghi lên Sheet gọi trực tiếp (không qua hàng đợi) và báo thành/bại rõ ràng từng xe. */
  const lvNorm = (s) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
  const lvHeaderOf = (it, key) => {
    const f = (typeof FIELD_MAP !== 'undefined') && FIELD_MAP.find(x => x.key === key);
    if (f) return f.header;
    const cf = isCustomKey(key) ? customByKey(it, key) : null;
    return cf ? cf.name : '';
  };
  // Giá trị 1 ô trên dòng Sheet thật (tìm cột theo tiêu đề đã chuẩn hóa như app.js)
  const lvLiveVal = (live, header) => {
    const n = normalizeHeader(header);
    const h = live.headers.find(x => normalizeHeader(x) === n);
    return h == null ? null : lvNorm(live.row[h]);       // null = Sheet thật CHƯA có cột này
  };
  async function lvFetchLive() {
    if (!state.gasUrl) throw new Error('Chưa kết nối Apps Script (2 chiều) — không đọc được Sheet thật.');
    let data;
    try { data = await gasRequest(state.gasUrl, null); } catch (e) { throw new Error('Không đọc được Google Sheet: ' + (e.message || e)); }
    if (!data || data.ok === false || !Array.isArray(data.headers)) throw new Error((data && data.error) || 'Phản hồi không hợp lệ từ Apps Script.');
    return { headers: data.headers, rows: rowsFromHeaderArray(data.headers, data.rows) };
  }
  function lvFindLiveRow(live, row) {
    const mk = matchKeyForRow(row); if (!mk) return null;
    const h = live.headers.find(x => normalizeHeader(x) === normalizeHeader(mk.header)); if (!h) return null;
    const want = lvNorm(mk.value);
    return live.rows.find(r => lvNorm(r[h]) === want) || null;
  }
  // Danh sách ô khác biệt + thống kê
  function lvCompute(live) {
    const diffs = [], seen = new Set(); let checkedRows = 0, noRow = 0, noMatch = 0, noKey = 0;
    for (const it of R.items) {
      let rows; try { rows = it.bienSo ? (dsIndex().get(it.bienSo) || []) : []; } catch (e) { rows = []; }
      const row = rows[0]; if (!row) { noRow++; continue; }
      const liveRow = lvFindLiveRow(live, row);
      if (!liveRow) { if (!matchKeyForRow(row)) noKey++; else noMatch++; continue; }
      for (const spec of specsFor(it)) {
        const key = spec.key, header = lvHeaderOf(it, key); if (!header) continue;
        const dupKey = row._rowId + '|' + key; if (seen.has(dupKey)) continue; seen.add(dupKey);
        const edit = (it.sheetEdits && key in it.sheetEdits) ? it.sheetEdits[key] : undefined;
        const local = lvNorm(edit !== undefined ? edit : sheetVal(row, key, it));
        const lv = lvLiveVal({ headers: live.headers, row: liveRow }, header);
        const real = lv == null ? '' : lv;
        if (local === real) continue;
        diffs.push({ id: diffs.length, it, row, key, header, label: spec.label, local, real, missingCol: lv == null, pendingEdit: edit !== undefined, dec: 'skip' });
      }
    }
    const rowsCount = new Set(diffs.map(d => d.row._rowId)).size;
    return { diffs, rowsCount, noRow, noMatch, noKey };
  }
  function lvEnsureModal() {
    let m = $('#rvLiveModal'); if (m) return m;
    m = document.createElement('div'); m.id = 'rvLiveModal'; m.className = 'modal-overlay hidden'; m.style.zIndex = 10050;
    m.innerHTML = `<div class="modal modal-xl"><div class="modal-header"><h2>🔄 Rà soát với Google Sheet thật</h2><button type="button" class="modal-close" id="rvLiveClose">✕</button></div>
      <div class="modal-body"><div id="rvLiveInfo" class="rv-warn"></div>
      <div class="rv-toolbar" id="rvLiveBulk" style="margin:8px 0">
        <button type="button" class="btn btn-secondary btn-sm" data-bulk="write">Chọn tất cả: ghi bản máy lên Sheet</button>
        <button type="button" class="btn btn-secondary btn-sm" data-bulk="take">Chọn tất cả: lấy bản Sheet về máy</button>
        <button type="button" class="btn btn-ghost btn-sm" data-bulk="skip">Bỏ chọn tất cả</button>
      </div>
      <div id="rvLiveBody" style="overflow:auto;max-height:55vh"></div></div>
      <div class="modal-footer" style="display:flex;gap:8px;justify-content:flex-end;align-items:center;padding:12px 16px">
        <span id="rvLiveSummary" class="hint" style="margin-right:auto"></span>
        <button type="button" class="btn btn-secondary" id="rvLiveCancel">Đóng</button>
        <button type="button" class="btn btn-primary" id="rvLiveApply">✔ Thực hiện các lựa chọn</button></div></div>`;
    document.body.appendChild(m);
    const close = () => m.classList.add('hidden');
    $('#rvLiveClose').addEventListener('click', close); $('#rvLiveCancel').addEventListener('click', close);
    return m;
  }
  function lvRender(ctx) {
    const { diffs } = ctx.res, body = $('#rvLiveBody');
    const q = (typeof syncQueue !== 'undefined' && Array.isArray(syncQueue)) ? syncQueue.length : 0;
    $('#rvLiveInfo').innerHTML = `Đã so <b>Bản trên máy</b> với <b>Sheet thật</b> (vừa đọc xong). Có <b>${diffs.length}</b> ô khác nhau ở <b>${ctx.res.rowsCount}</b> xe.`
      + (ctx.res.noRow ? `<br>• ${ctx.res.noRow} mục là phiếu lạ (không có xe trên máy) — không có gì để rà.` : '')
      + (ctx.res.noMatch ? `<br>• ${ctx.res.noMatch} xe có trên máy nhưng <b>không tìm thấy trên Sheet thật</b> (khóa Mã ID/MOTO_ID/Biển số không khớp) — không so được.` : '')
      + (ctx.res.noKey ? `<br>• ${ctx.res.noKey} xe thiếu khóa để khớp dòng — không so được.` : '')
      + (q ? `<br>⚠️ Còn <b>${q}</b> việc đang chờ trong hàng đợi đồng bộ ngầm; việc này có thể ghi lên Sheet sau và ghi đè lựa chọn của bạn.` : '')
      + `<br><span class="hint">Mặc định mọi ô là «Bỏ qua» — chưa ghi gì cho đến khi bạn chọn và bấm «Thực hiện».</span>`;
    if (!diffs.length) { body.innerHTML = '<p class="hint" style="padding:16px">✅ Không có khác biệt: các cột «TRÊN GOOGLE SHEET» lưu trên máy đã khớp Sheet thật.</p>'; $('#rvLiveApply').disabled = true; $('#rvLiveBulk').classList.add('hidden'); lvSummary(ctx); return; }
    $('#rvLiveApply').disabled = false; $('#rvLiveBulk').classList.remove('hidden');
    const cell = (v, miss) => miss ? '<i class="hint">(Sheet chưa có cột này)</i>' : (v === '' ? '<i class="hint">(trống)</i>' : escapeHtml(v));
    body.innerHTML = `<table class="data-table" style="width:100%"><thead><tr><th>Xe</th><th>Cột</th><th>💾 Bản trên máy</th><th>☁️ Thật trên Google Sheet</th><th>Quyết định</th></tr></thead><tbody>`
      + diffs.map(d => `<tr data-d="${d.id}"><td><b>${escapeHtml(d.it.bienSoRaw || d.it.bienSo || '')}</b><div class="hint">${escapeHtml(d.row.chuXe || '')}</div></td>
        <td>${escapeHtml(d.label)}<div class="hint">${escapeHtml(d.header)}${d.pendingEdit ? ' · đang sửa chưa áp dụng' : ''}</div></td>
        <td style="background:rgba(255,200,0,.12)">${cell(d.local)}</td><td style="background:rgba(0,150,255,.10)">${cell(d.real, d.missingCol)}</td>
        <td><select data-sel="${d.id}" class="tpl-input" style="width:auto"><option value="skip">Bỏ qua</option><option value="write">Ghi bản máy lên Sheet</option><option value="take">Lấy bản Sheet về máy</option></select></td></tr>`).join('')
      + '</tbody></table>';
    lvSummary(ctx);
  }
  function lvSummary(ctx) {
    const c = { write: 0, take: 0, skip: 0 }; ctx.res.diffs.forEach(d => c[d.dec]++);
    $('#rvLiveSummary').textContent = `Ghi lên Sheet: ${c.write} · Lấy về máy: ${c.take} · Bỏ qua: ${c.skip}`;
  }
  async function lvApply(ctx) {
    const todo = ctx.res.diffs.filter(d => d.dec !== 'skip');
    if (!todo.length) { toast('Chưa chọn ô nào để ghi / lấy về.', true); return; }
    const wr = todo.filter(d => d.dec === 'write'), tk = todo.filter(d => d.dec === 'take');
    if (wr.length) {
      if (!isWriteConnected()) { toast('Chưa kết nối Apps Script (2 chiều) nên không ghi lên Sheet được.', true); return; }
      const clr = wr.filter(d => d.local === '').length;
      if (!confirm(`GHI THẬT lên Google Sheet ${wr.length} ô (${new Set(wr.map(d => d.row._rowId)).size} xe)` + (clr ? `, trong đó ${clr} ô sẽ bị XÓA TRỐNG` : '') + `.\nLấy bản Sheet về máy: ${tk.length} ô.\n\nTiếp tục?`)) return;
    }
    const btn = $('#rvLiveApply'); btn.disabled = true;
    const touched = new Set(); let okW = 0; const fails = [];
    // 1) Lấy bản Sheet thật về máy (chỉ đổi dữ liệu trên máy)
    for (const d of tk) {
      const f = (typeof FIELD_MAP !== 'undefined') && FIELD_MAP.find(x => x.key === d.key);
      if (f) d.row[d.key] = d.real;
      else { d.row._extra = d.row._extra || {}; if (d.real) d.row._extra[d.header] = d.real; else delete d.row._extra[d.header]; }
      if (d.it.sheetEdits) delete d.it.sheetEdits[d.key];
      if (d.it.decisions && d.it.decisions[d.key] === 'sheetfix') delete d.it.decisions[d.key];
      if (d.it.source && d.it.source[d.key] === 'sheet') delete d.it.source[d.key];
      touched.add(d.it);
    }
    // 2) Ghi bản máy lên Sheet, gộp theo xe, báo kết quả từng xe
    const byRow = new Map();
    wr.forEach(d => { const k = d.row._rowId; if (!byRow.has(k)) byRow.set(k, { row: d.row, ds: [] }); byRow.get(k).ds.push(d); });
    let i = 0;
    for (const { row, ds } of byRow.values()) {
      btn.textContent = `Đang ghi ${++i}/${byRow.size}…`;
      const updates = {}; ds.forEach(d => { updates[d.header] = d.local; });
      const r = await updateRowOnSheet(row, updates);
      if (r && r.ok !== false) {
        okW += ds.length;
        ds.forEach(d => {
          const f = (typeof FIELD_MAP !== 'undefined') && FIELD_MAP.find(x => x.key === d.key);
          if (f) row[d.key] = d.local; else { row._extra = row._extra || {}; if (d.local) row._extra[d.header] = d.local; else delete row._extra[d.header]; }
          if (d.it.sheetEdits) delete d.it.sheetEdits[d.key];
          touched.add(d.it); d.done = true; d.real = d.local;
        });
      } else fails.push(`${row.bienSo || row._rowId}: ${(r && r.error) || 'lỗi không rõ'}`);
    }
    for (const it of touched) { try { await saveItem(it); } catch (e) { /* bỏ qua */ } }
    try { persistRawDataToCache(); } catch (e) { /* bỏ qua */ }
    btn.textContent = '✔ Thực hiện các lựa chọn'; btn.disabled = false;
    try { renderReview(); refreshMainTable(); } catch (e) { /* bỏ qua */ }
    toast(`Đã ghi lên Sheet ${okW}/${wr.length} ô · lấy về máy ${tk.length} ô.` + (fails.length ? ` ${fails.length} xe GHI LỖI.` : ''), !!fails.length);
    if (fails.length) alert('Các xe ghi lên Sheet bị LỖI (chưa ghi, vẫn còn khác biệt):\n\n' + fails.slice(0, 15).join('\n') + (fails.length > 15 ? `\n… và ${fails.length - 15} xe nữa` : '') + '\n\nNếu lỗi «Action không hỗ trợ: updateRow» → cần Deploy lại Apps Script bản mới.');
    // Tải lại so sánh để thấy phần còn khác
    try { await lvOpen(true); } catch (e) { /* bỏ qua */ }
  }
  let _lvCtx = null;
  async function lvOpen(silent) {
    const b = $('#rvLiveBtn');
    if (b && !silent) { b.disabled = true; b.textContent = '⏳ Đang đọc Sheet thật…'; }
    try {
      const live = await lvFetchLive();
      const ctx = { live, res: lvCompute(live) }; _lvCtx = ctx;
      const m = lvEnsureModal();
      if (!m._bound) {
        m._bound = true;
        m.addEventListener('change', (e) => { const s = e.target.closest('select[data-sel]'); if (!s || !_lvCtx) return; const d = _lvCtx.res.diffs[+s.dataset.sel]; if (d) { d.dec = s.value; lvSummary(_lvCtx); } });
        $('#rvLiveBulk').addEventListener('click', (e) => {
          const t = e.target.closest('[data-bulk]'); if (!t || !_lvCtx) return;
          _lvCtx.res.diffs.forEach(d => { d.dec = t.dataset.bulk; });
          m.querySelectorAll('select[data-sel]').forEach(s => { s.value = t.dataset.bulk; }); lvSummary(_lvCtx);
        });
        $('#rvLiveApply').addEventListener('click', () => { if (_lvCtx) lvApply(_lvCtx); });
      }
      lvRender(ctx); m.classList.remove('hidden');
    } catch (e) { toast(e.message || String(e), true); }
    finally { if (b) { b.disabled = false; b.textContent = '🔄 Rà soát với Google Sheet thật'; } }
  }
  function bindLiveBtn() {
    if ($('#rvLiveBtn')) return;
    const anchor = $('#rvAqBtn') || $('#rvOrphanBtn'); if (!anchor) return;
    const b = document.createElement('button');
    b.type = 'button'; b.id = 'rvLiveBtn'; b.className = 'btn btn-secondary btn-sm';
    b.textContent = '🔄 Rà soát với Google Sheet thật';
    b.title = 'So các cột «TRÊN GOOGLE SHEET» đang lưu trên máy với dữ liệu thật trên Google Sheet; chỉ hiện ô khác nhau, bạn quyết định có ghi hay không';
    b.addEventListener('click', () => lvOpen(false));
    anchor.insertAdjacentElement('afterend', b);
  }

  /* ---- NÚT «🔎 RÀ LẠI PHIẾU LẠ» (tương tự «Đồng bộ AQ») ----
     Quét mọi phiếu lạ đã chốt «Thêm hàng mới» → gửi lại những phiếu chưa ghi hàng HOẶC ghi chưa đủ cột (Trạng thái xe, Ghi chú, Người kiểm phiếu, Người sử dụng xe…).
     Server nhận dạng hàng theo (biển số + mã phiếu) nên gửi lại KHÔNG tạo hàng trùng. Gửi từng lô nhỏ, báo kết quả trung thực. */
  let _reviewing = false;
  async function reviewOrphans() {
    if (_reviewing) return;
    if (!isWriteConnected()) { toast('Chưa kết nối Apps Script 2 chiều nên chưa rà / ghi lên Sheet được.', true); return; }
    const todo = R.items.filter(orphanNeedsSync);
    if (!todo.length) { toast('✅ Không có phiếu lạ nào cần rà lại — mọi phiếu lạ đã chốt đều ghi đủ cột lên Sheet.'); return; }
    const noRow = todo.filter(it => !it.orphanSheet).length;
    if (!confirm(`Rà lại ${todo.length} phiếu lạ:\n• ${noRow} phiếu CHƯA có hàng trên Sheet → thêm hàng mới\n• ${todo.length - noRow} phiếu đã có hàng nhưng thiếu cột (Trạng thái, Ghi chú, Người kiểm phiếu, Người sử dụng xe…) → bổ sung\n\nKhông tạo hàng trùng. Tiếp tục?`)) return;
    _reviewing = true;
    const btn = $('#rvOrphanReviewBtn'); if (btn) btn.disabled = true;
    let ok = 0, fail = 0, extraMissing = 0, err = '';
    try {
      const bad = await checkOrphanBackend();
      if (bad) { toast(bad, true); return; }
      for (let i = 0; i < todo.length; i += 20) {
        const batch = todo.slice(i, i + 20);
        if (btn) btn.textContent = `🔎 Đang rà ${Math.min(i + 20, todo.length)}/${todo.length}…`;
        const r = await pushOrphans(batch);
        batch.forEach(it => { if (r.ok) { it.orphanPushed = true; it.review = 'da_kiem'; it.done = true; it.dirty = false; it.pushError = ''; it.result = orphanResultText(it); } else it.pushError = r.error; });
        for (const it of batch) { await saveItem(it); await recomputeLink(it.bienSo); }
        if (r.ok) { ok += batch.length; extraMissing += r.extraMissing || 0; } else { fail += batch.length; err = r.error; break; }   // lỗi hạ tầng: dừng, không đốt hết các lô còn lại
        await S.yieldToUi();
      }
    } finally {
      _reviewing = false; if (btn) { btn.disabled = false; btn.textContent = '🔎 Rà lại phiếu lạ'; }
    }
    try { renderReview(); refreshMainTable(); } catch (e) { /* bỏ qua */ }
    if (fail) toast(`Rà lại: ĐÃ ghi ${ok}, CHƯA ghi ${fail} phiếu lạ — ${err}`, true);
    else if (extraMissing) toast(`Rà lại: đã ghi ${ok} hàng phiếu lạ, nhưng ${extraMissing} phiếu chưa ghi được cột bổ sung (Apps Script chưa hỗ trợ — dán lại «Ma lenh luu anh.gs» bản 7 rồi rà lại).`, true);
    else toast(`✅ Rà lại xong: đã đồng bộ đủ cột cho ${ok} phiếu lạ lên Google Sheet.`);
  }
  function bindOrphanReviewBtn() {
    if ($('#rvOrphanReviewBtn')) return;
    const anchor = $('#rvLiveBtn') || $('#rvAqBtn') || $('#rvOrphanBtn'); if (!anchor) return;
    const b = document.createElement('button');
    b.type = 'button'; b.id = 'rvOrphanReviewBtn'; b.className = 'btn btn-secondary btn-sm';
    b.textContent = '🔎 Rà lại phiếu lạ';
    b.title = 'Rà các phiếu lạ đã xử lý: gửi lại những phiếu chưa có hàng trên Sheet hoặc chưa ghi đủ cột (Trạng thái xe, Ghi chú, Người kiểm phiếu, Người sử dụng xe…)';
    b.addEventListener('click', reviewOrphans);
    anchor.insertAdjacentElement('afterend', b);
  }

  /* ---- Tự gửi lại việc làm dở: phiếu lạ đã chọn «ghi» nhưng chưa lên Sheet (vd. làm trên máy khác lúc Apps Script lỗi) ---- */
  let _resending = false;
  async function autoResendPending() {
    if (_resending || !isWriteConnected() || !state.rawData.length) return;
    backfillChecker();   // đồng bộ BÙ cột AQ «Người kiểm phiếu» còn nằm ở máy chưa lên Sheet
    // Tự gửi lại: phiếu lạ chưa ghi hàng; còn việc bù cột bổ sung chỉ tự chạy khi đã biết Apps Script hỗ trợ (tránh gửi lặp vô ích) — còn lại dùng nút «Rà lại phiếu lạ»
    const pend = R.items.filter(it => it.orphanDecision === 'apply' && it.bienSo && (!it.orphanSheet || (_extraSupported === true && orphanNeedsSync(it))));
    try { if (typeof processSyncQueue === 'function') processSyncQueue(); } catch (e) { /* bỏ qua */ }   // hàng đợi updateRow còn tồn
    if (!pend.length) return;
    _resending = true;
    try {
      const bad = await checkOrphanBackend(); if (bad) return;   // chưa sẵn sàng → để người dùng xử lý theo hướng dẫn
      const r = await pushOrphans(pend);
      pend.forEach(it => { if (r.ok) { it.orphanPushed = true; it.review = 'da_kiem'; it.done = true; it.dirty = false; it.pushError = ''; } else it.pushError = r.error; });
      for (const it of pend) await saveItem(it);
      if (r.ok) { toast('Đã tự gửi lại ' + pend.length + ' phiếu lạ làm dở lên Google Sheet.'); renderReview(); }
    } finally { _resending = false; }
  }

  const matchesSearch = (v) => {
    if (!R.search) return true;
    const q = C.flat(R.search);
    return C.flat((v.it.bienSoRaw || '') + (v.it.scanData.chuXe || '') + (v.row ? v.row.chuXe : '')).includes(q);
  };
  /* ---- Bộ lọc theo quy trình kiểm ---- */
  const NO_CHECKER = '__none__';
  // «Tên người kiểm» = cột AQ «Người kiểm phiếu»: ưu tiên giá trị đã có trên Sheet, chưa có thì lấy giá trị đang chọn bên phiếu (không dùng cột AA)
  const checkerOf = (v) => String((v.row && v.row.nguoiKiemPhieu) || scanValue(v.it, 'nguoiKiemPhieu') || '').trim();
  // Có trường nào (hoặc phiếu lạ) đang để «Để kiểm sau»
  // (chỉ tính lựa chọn «Để kiểm sau» do người dùng chủ động chọn — mặc định chưa chọn cũng hiển thị «Để kiểm sau» nên không dùng f.decision)
  const hasLater = (v) => v.fields.some(f => !f.spec.meta && isActionable(f.state) && v.it.decisions[f.spec.key] === 'later') || (!v.found && v.it.orphanDecision === 'later');
  const passesChecker = (v) => !R.checker || (R.checker === NO_CHECKER ? !checkerOf(v) : checkerOf(v) === R.checker);
  function buildCheckerSelect(views) {
    const sel = $('#rvChecker'); if (!sel) return;
    const names = new Set(assigneeList());
    views.forEach(v => { const c = checkerOf(v); if (c) names.add(c); });
    if (R.checker && R.checker !== NO_CHECKER) names.add(R.checker);
    sel.innerHTML = '<option value="">Người kiểm: tất cả</option><option value="' + NO_CHECKER + '">⚠ Chưa có tên người kiểm</option>' +
      [...names].sort((a, b) => a.localeCompare(b, 'vi')).map(n => `<option value="${escapeHtml(n)}">${escapeHtml(n)}</option>`).join('');
    sel.value = R.checker;
  }
  function passesFilter(v, only) {   /*NP:P2-2*/ // only: 'ai' = chỉ người kiểm + bộ lọc AI · 'main' = chỉ người kiểm + bộ lọc chính · bỏ trống = đủ cả (như cũ)
    if (!passesChecker(v)) return false;
    if (!decPasses(v)) return false;   /*NP:P7-2*/ // bộ lọc duyệt thủ công (độ tin cậy, loại, lý do, nguồn, trạng thái, có biển/khung/máy)
    // Bộ lọc AI: CHỈ áp khi #rvAvFilter khác 'all'
    // Bộ lọc AI: CHỈ áp khi #rvAvFilter khác 'all' (khi 'all' = KHÔNG lọc gì thêm — tập kết quả = đúng bộ lọc chính)
    const avEl = document.getElementById('rvAvFilter');
    const avMode = avEl ? String(avEl.value || 'all') : 'all';
    if (only !== 'main' && avMode && avMode !== 'all') {   /*NP:P2-2*/
      const cls = aiClass(v.it);
      switch (avMode) {
        case 'uncertain':      if (cls !== 'nghi_van') return false; break;
        case 'certain':        if (cls !== 'dung' && cls !== 'da_ghi') return false; break;
        case 'locked':         if (cls !== 'khoa_thu_cong') return false; break;
        case 'none':           if (cls === 'nghi_van') return false; break;
        case 'chua_kiem_lai':  if (cls !== 'chua_kiem_lai') return false; break;
        case 'dung':           if (cls !== 'dung') return false; break;
        case 'da_ghi':         if (cls !== 'da_ghi') return false; break;
        case 'nghi_van':       if (cls !== 'nghi_van') return false; break;
        case 'loi':            if (cls !== 'loi') return false; break;
        case 'khoa_thu_cong':  if (cls !== 'khoa_thu_cong') return false; break;
        default: /* mode lạ: bỏ qua, không lọc thêm */ break;
      }
    }
    if (only === 'ai') return true;   /*NP:P2-2*/
        const cat = viewCategory(v), it = v.it;
    switch (R.filter) {
      case 'later': return hasLater(v);                                   // có trường «Để kiểm sau»
      case 'pending': return !it.done || it.dirty;                        // chưa áp dụng / còn chờ ghi
      case 'applied': return it.done && !it.dirty;                        // đã áp dụng xong
      case 'party': return !!it.partyRole;                                // đã đánh dấu Người mua / Người sử dụng
      case 'party_todo': return !!it.partyRole && !it.partyDoneAt;        // đã đánh dấu nhưng chưa cập nhật lên Sheet
      case 'slot_missing': return !slotInfo(it.scanId).complete;           // phiếu còn thiếu xe (X/Y)
      case 'dead': return !!(v.row && isDead(v.row.chuXe));               // chủ xe đã chết
      case 'review': return (cat !== 'match' && (!it.done || it.dirty || it.review === 'chua_kiem')) || (cat === 'match' && !it.done);
      case 'match': return cat === 'match';
      case 'diff': return cat === 'diff';
      case 'orphan': return cat === 'orphan';
      case 'da_kiem': return it.review === 'da_kiem';
      case 'chua_kiem': return it.review === 'chua_kiem';
      case 'img_chua': return !it.imgChecked;   // tiến độ kiểm với ảnh: còn phải làm
      case 'img_da': return !!it.imgChecked;    // đã tick "Đã kiểm với ảnh"
      default: return true;
    }
  }

  /* ---- Ô chỉnh sửa tại chỗ (cả bên phiếu lẫn bên Sheet) ---- */
  function optionsFor(key, cur) {
    let list = null;
    if (key === 'nguoiKiemPhieu') list = assigneeList();
    else if (key === 'tinhTrangCamKet' && typeof COMMITMENT_OPTIONS !== 'undefined') list = COMMITMENT_OPTIONS.slice();
    else if (key === 'trangThaiXe') list = (window.StatusNorm ? window.StatusNorm.standardLabels() : statusList().slice());   // chỉ nhóm chuẩn
    if (!list) return null;
    if (cur && !list.includes(cur)) list.unshift(cur);
    return list;
  }
  function editorHtml(it, f, side) {
    const key = f.spec.key;
    const val = side === 'scan' ? f.scanVal : (f.sheetEdit != null ? f.sheetEdit : f.dsVal);
    const attrs = `data-act="${side === 'scan' ? 'edit-scan' : 'edit-sheet'}" data-id="${escapeHtml(it.id)}" data-field="${key}"`;
    const list = optionsFor(key, val);
    if (list) {
      return `<select class="row-inline-select rv-edit" ${attrs}><option value="">${key === 'nguoiKiemPhieu' ? '— Chưa chọn —' : '— Chưa cập nhật —'}</option>` +
        list.map(o => `<option value="${escapeHtml(o)}" ${o === val ? 'selected' : ''}>${escapeHtml(key === 'trangThaiXe' && window.StatusNorm && !window.StatusNorm.isStandardLabel(o) ? 'Giữ nguyên văn cũ (chưa chuẩn hoá): ' + String(o).slice(0, 40) : o)}</option>`).join('') +
        (key === 'nguoiKiemPhieu' ? `<option value="${ADD_NEW}">+ Thêm người mới...</option>` : '') + '</select>';
    }
    if (key === 'ghiChu') return `<textarea class="rv-edit" rows="2" ${attrs}>${escapeHtml(val)}</textarea>`;
    return `<input type="text" class="rv-edit" ${attrs} value="${escapeHtml(val)}">`;
  }

  // Nút RIÊNG CỦA TỪNG TRƯỜNG — mỗi nút nằm NGAY TRONG ô/cột mà nó nói đến (hết mơ hồ «trên / dưới / cả phiếu»):
  //   • scan   «✅ Dữ liệu từ phiếu scan đúng» -> dưới ô GIÁ TRỊ TỪ PHIẾU     = trường này lấy theo phiếu (ghi vào Sheet)
  //   • sheet  «✅ Google Sheet đúng»          -> dưới ô GIÁ TRỊ GOOGLE SHEET = trường này giữ nguyên theo Sheet
  //   • tick   huy hiệu «🖼 Đã đối chiếu ảnh»  -> ô tên trường: KHÔNG phải nút, tự bật sau khi người dùng XÁC NHẬN chọn nguồn
  // Bấm nút nguồn luôn hỏi xác nhận (xem confirmSource) — xác nhận = «đã đối chiếu với ảnh», nên không còn ô tick «Đã kiểm ảnh» riêng.
  // Nút «cả xe» (mọi trường) nằm riêng ở khung CẢ XE phía trên — xem quickBarHtml.
  function fieldBtnsHtml(it, f, canSheet, canScan) {
    const key = f.spec.key, id = escapeHtml(it.id), a = `data-id="${id}" data-field="${key}"`, name = escapeHtml(f.spec.label);
    const src = it.source[key];
    const pickBtn = (act, on, label, onLabel, title) => `<button type="button" class="btn btn-sm rv-pick ${on ? 'btn-primary is-on' : 'btn-secondary'}" data-act="${act}" ${a} aria-pressed="${on ? 'true' : 'false'}" title="${title}">${on ? onLabel : label}</button>`;
    return {
      tick: f.checked ? `<div class="rv-checked" title="Bạn đã xác nhận đối chiếu trường «${name}» với ảnh phiếu">🖼 Đã đối chiếu ảnh</div>` : '',
      scan: canScan ? pickBtn('field-scan', src === 'scan', '✅ Dữ liệu từ phiếu scan đúng', '✔ Đã chọn: Phiếu scan đúng', `Chỉ trường «${name}»: lấy giá trị bên PHIẾU và ghi vào Sheet (sẽ hỏi xác nhận)`) : '',
      sheet: canSheet ? pickBtn('field-sheet', src === 'sheet', '✅ Google Sheet đúng', '✔ Đã chọn: Sheet đúng', `Chỉ trường «${name}»: giữ nguyên giá trị Google Sheet (sẽ hỏi xác nhận)`) : ''
    };
  }

  // Hộp xác nhận DÙNG CHUNG cho mọi nút chọn nguồn (từng trường lẫn cả xe/cả phiếu). OK = người dùng khẳng định đã xem ảnh + chọn nguồn này.
  const SRC_NAME = { scan: 'Dữ liệu từ phiếu scan đúng', sheet: 'Google Sheet đúng' };
  function confirmSource(mode, scopeText) {
    return window.confirm(`Bạn xác nhận đã đối chiếu với ảnh và chọn «${SRC_NAME[mode]}» với thông tin này?\n\n(${scopeText})`);
  }
  // Sau khi xác nhận: trường đã đối chiếu ảnh; khi MỌI trường cần quyết định của xe đều đã xác nhận thì cả xe = «đã kiểm với ảnh»
  function markFieldsChecked(it, keys) {
    keys.forEach(k => { it.fieldChecked[k] = true; });
    const open = computeView(it).fields.filter(f => !f.spec.meta && isActionable(f.state));
    if (open.every(f => it.fieldChecked[f.spec.key])) { it.imgChecked = true; it.imgCheckedAt = Date.now(); }
  }

  function fieldRowHtml(it, f, v) {
    const key = f.spec.key, col = hdr(key), id = escapeHtml(it.id), orphan = !v.found;
    // AI ghi chú trường nghi vấn: hiện ngay cạnh ô bên trái để người dùng đối chiếu nhanh
    const aiUnc = (it.recheck && it.recheck.uncertain && it.recheck.uncertain[key]) || null;
    const aiBadge = aiUnc ? `<div class="rv-ai-unc" title="${escapeHtml(aiUnc.reason || '')}">🤖 AI nghi vấn (tin cậy ${escapeHtml(String(aiUnc.confidence == null ? '?' : aiUnc.confidence))}/100): đọc «${escapeHtml(aiUnc.imageValue || '')}» — ${escapeHtml(aiUnc.reason || '')}</div>` : '';
    const leftCls = f.state === 'diff' ? 'diff' : (f.state === 'fill' ? 'fill' : (f.state === 'same' ? 'same' : (f.state === 'sheetedit' ? 'fill' : '')));
    const svT = String(f.scanVal || '').trim(), dsT = String(f.dsVal || '').trim();
    const canSheet = !f.spec.meta && isActionable(f.state);
    // Dòng "khớp" nhưng khác về định dạng (số 0 đầu, dấu, thiếu số cuối...) vẫn cho chọn lấy đúng từ phiếu
    const canScan = !f.spec.meta && (isActionable(f.state) || (f.state === 'same' && svT && svT !== dsT && key !== 'ghiChu'));
    const pick = f.spec.meta ? { tick: '', scan: '', sheet: '' } : fieldBtnsHtml(it, f, canSheet, canScan);
    const btns = '';   // cột «Quyết định» không còn chứa nút chọn nguồn — chúng đã nằm dưới đúng cột nguồn (xem return)
    let dec = '';
    const revert = (f.edited || f.sheetEdit != null) ? `<button type="button" class="rv-revert" data-act="revert" data-id="${id}" data-field="${key}" title="Hoàn tác chỉnh sửa trường này">↺</button>` : '';
    // Trạng thái xe: hiện chữ gốc trên phiếu + nút thêm lựa chọn mới khi chưa có trong danh sách
    let scanExtra = '';
    if (key === 'trangThaiXe') {
      const goc = it.scanData.tinhTrangGoc || it.scanData.tinhTrangLabel;
      if (goc && it.scanData.tinhTrangCode !== 'khong_ro') scanExtra += `<details class="hint"><summary>Nội dung AI đọc được (tham khảo, không ghi lên Sheet)</summary>${escapeHtml(goc)}</details>`;
      if (window.StatusNorm) { const _n = window.StatusNorm.normalizeStatus(it.scanData.tinhTrangGoc || it.scanData.statusRaw, { code: it.scanData.statusCode || it.scanData.tinhTrangCode, checkMark: it.scanData.checkMark }); if (_n.confidence < 0.9) scanExtra += `<div class="hint" title="${escapeHtml(_n.reason)}">⚠ Tin cậy ${Math.round(_n.confidence * 100)}% — ${escapeHtml(_n.reason)}</div>`; }
      if (isUnknownStatus(f.scanVal)) scanExtra += `<button type="button" class="btn btn-secondary btn-sm" data-act="add-status" data-id="${id}" data-field="${key}" title="Thêm vào danh sách Trạng thái xe ở trang chủ">➕ Thêm «${escapeHtml(f.scanVal)}» vào danh sách Trạng thái xe</button>`;
    }
    if (orphan) dec = `<span class="hint">${f.spec.meta ? 'Ghi kèm khi lưu phiếu lạ.' : 'Xe chưa có trong DS — sẽ ghi vào hàng mới: cột «Phiếu lạ» (AL–AP) + các cột liên quan khi cập nhật.'}</span>${btns}`;
    else if (f.state === 'empty') dec = `<span class="hint">${key === 'nguoiKiemPhieu' ? 'Chọn người kiểm phiếu bên trái để ghi vào cột AQ.' : 'Phiếu không có giá trị — nhập/chọn bên trái nếu nhìn ảnh thấy.'}</span>${btns}`;
    else if (f.state === 'same') dec = '<span class="rv-same">✔ Khớp</span>' + (f.note ? `<div class="hint">${escapeHtml(f.note)}</div>` : '') + btns;
    else {
      const opts = ['apply', 'skip'].concat(f.spec.meta ? [] : ['later']).concat(f.sheetEdit != null ? ['sheetfix'] : []);
      const tagNote = (!f.spec.meta && prefs.tag && f.decision === 'apply') ? ' + dấu 📷 trong «Ghi Chú»' : '';
      let target = '→ không ghi gì';
      if (f.decision === 'apply') target = f.writeVal != null ? `→ ghi vào cột «${escapeHtml(col)}» (từ PHIẾU): <b>${escapeHtml(f.writeVal)}</b>${tagNote}` : '→ (chưa có giá trị để ghi)';
      else if (f.decision === 'sheetfix') target = `→ ghi giá trị Sheet đã sửa vào cột «${escapeHtml(col)}»: <b>${escapeHtml(f.writeVal || '')}</b>`;
      else if (f.decision === 'later') target = '→ chỉ ghi cảnh báo vào cột «Kết quả đối chiếu phiếu»';
      else if (f.decision === 'skip') target = '→ giữ nguyên Google Sheet';
      dec = `<select class="row-inline-select rv-dec rv-dec-${f.decision}" data-act="decide" data-id="${id}" data-field="${key}">` +
        opts.map(k => `<option value="${k}" ${f.decision === k ? 'selected' : ''}>${DEC_LABEL[k]}</option>`).join('') + '</select>' +
        (f.note ? `<div class="hint">${escapeHtml(f.note)}</div>` : '') +
        `<div class="rv-target ${willWrite(f) ? 'on' : ''}">${target}</div>` + btns +
        (willWrite(f) ? `<button type="button" class="btn btn-ghost btn-sm" data-act="apply-field" data-id="${id}" data-field="${key}" title="Chỉ ghi trường này, các trường khác giữ nguyên">⚡ Áp dụng riêng trường này</button>` : '');
    }
    const src = it.source[key];
    const right = orphan ? '<div class="rv-cell right na"><span class="rv-src-tag sheet">📋 GOOGLE SHEET</span>— Không có trên Google Sheet —</div>'
      : `<div class="rv-cell right ${f.sheetEdit != null ? 'edited' : ''} ${src === 'sheet' ? 'picked' : ''}"><span class="rv-src-tag sheet">📋 GOOGLE SHEET</span>${editorHtml(it, f, 'sheet')}${deadHtml(it, f)}${pick.sheet ? `<div class="rv-pick-row">${pick.sheet}</div>` : ''}</div>`;
    return `<div class="rv-row ${f.spec.meta ? 'rv-meta' : ''}" data-field="${key}"><div class="rv-field"><b>${escapeHtml(f.spec.label)}</b><div class="hint">cột «${escapeHtml(col)}»</div>${pick.tick}${partyMoveHtml(it, key)}${f.spec.custom ? `<button type="button" class="btn btn-ghost btn-sm rv-cf-del" data-act="cf-del" data-id="${id}" data-field="${escapeHtml(f.spec.cfid)}" title="Bỏ trường này khỏi phiếu (không xóa dữ liệu đã ghi trên Sheet)">🗑 Bỏ trường</button>` : ''}</div>
      <div class="rv-cell left ${leftCls} ${f.edited ? 'edited' : ''} ${src === 'scan' ? 'picked' : ''}"><span class="rv-src-tag scan">📷 PHIẾU SCAN</span>${editorHtml(it, f, 'scan')}${revert}${scanExtra}${aiBadge}${pick.scan ? `<div class="rv-pick-row">${pick.scan}</div>` : ''}</div>
      ${right}
      <div class="rv-dec-cell"><span class="rv-src-tag dec">⚙ QUYẾT ĐỊNH</span>${dec}</div></div>`;
  }

  /* ---- Chủ xe ĐÃ CHẾT: tick ở ô Google Sheet → tên tự thêm « (Đã chết)» (bỏ tick → gỡ lại) ---- */
  function deadHtml(it, f) {
    if (f.spec.key !== 'chuXe') return '';
    const cur = String(f.sheetEdit != null ? f.sheetEdit : (f.dsVal || '')).trim();
    return `<label class="rv-dead ${isDead(cur) ? 'on' : ''}" title="Tick nếu chủ xe đã mất: tên trên Sheet sẽ có thêm “${DEAD_SUFFIX.trim()}”">
      <input type="checkbox" data-act="toggle-dead" data-id="${escapeHtml(it.id)}" data-field="chuXe" ${isDead(cur) ? 'checked' : ''} ${cur ? '' : 'disabled'}> ⚰ Chủ xe đã chết</label>`;
  }
  // Tick / bỏ tick «Đã kiểm với ảnh» bằng tay (không đánh dấu «chờ ghi» — chỉ là tiến độ kiểm ảnh)
  async function onToggleImgChecked(it, checked) {
    await track(it, checked ? 'Đánh dấu «Đã kiểm với ảnh»' : 'Bỏ đánh dấu «Đã kiểm với ảnh»', async () => {
      it.imgChecked = !!checked; it.imgCheckedAt = checked ? Date.now() : null;
      await saveItem(it);
    });
    if (/^img_/.test(R.filter)) renderReview(); else rerenderCard(it);   // đang lọc theo ảnh: mục vừa đổi trạng thái rời khỏi danh sách
  }
  async function onToggleDead(it, checked) {
    const v = computeView(it); if (!v.row) return;
    const cur = String((it.sheetEdits.chuXe != null) ? it.sheetEdits.chuXe : (v.row.chuXe || '')).trim();
    if (!cur) return;
    await onEditSheet(it, 'chuXe', checked ? stripDead(cur) + DEAD_SUFFIX : stripDead(cur));
  }

  /* ---- NGƯỜI MUA / NGƯỜI SỬ DỤNG XE: thông tin trên phiếu không phải của chủ xe → ghi sang cột riêng trên Sheet ----
     Chọn vai trò → các ô Họ tên / Địa chỉ / CCCD / SĐT lấy sẵn từ phiếu (sửa được) → «Cập nhật vào Sheet».
     Khi đã chọn vai trò, CCCD / SĐT / Họ tên trên phiếu KHÔNG còn bị đem so với Chủ xe trên Sheet (xem scanValue). */
  function partyHtml(v) {
    const it = v.it;   // phiếu lạ (chưa có trong DS) cũng dùng được: người dùng chọn vai trò → 4 dòng «Người sử dụng xe - …» hiện trong bảng và được ghi lên hàng phiếu lạ
    const id = escapeHtml(it.id), role = it.partyRole, inUser = userMode(it);
    // Giá trị hiển thị của ô chọn: '' = mặc định (tự theo phiếu) · buyer · user · none = tắt «Người sử dụng»
    const cur = it.userSkip && !role ? 'none' : role;
    const opts = [['', inUser ? '— Tự động: phiếu có dòng người mua / sử dụng —' : '— Phiếu là của chủ xe (mặc định) —']]
      .concat(Object.keys(PARTY_ROLES).map(r => [r, '👤 Là của ' + PARTY_ROLES[r].label]))
      .concat(it.scanData.nguoiDung ? [['none', '🚫 Không có người sử dụng']] : []);
    let body = '';
    if (inUser) {   // Người sử dụng xe: đã nằm trong BẢNG ĐỐI CHIẾU (4 dòng AH–AK) → không cần khung nhập riêng
      body = `<div class="hint">Đã đưa vào bảng đối chiếu bên dưới (4 dòng «Người sử dụng xe - …», cột AH–AK của Sheet): so với Sheet, sửa phiếu / sửa Sheet, chọn nguồn và xác nhận như Chủ phương tiện.</div>`;
    } else if (buyerMode(it)) {   // Người mua: cũng có 4 dòng đối chiếu trong bảng (không còn khung nhập riêng không đối chiếu)
      body = `<div class="hint">Đã đưa vào bảng đối chiếu bên dưới (4 dòng «Người mua - …»): so với Sheet, sửa phiếu / sửa Sheet, chọn nguồn và xác nhận như Chủ phương tiện.</div>`;
    } else if (false) {   // khung nhập cũ của Người mua — không còn dùng (giữ lại để dễ so sánh bản cũ)
      const cols = PARTY_FIELDS.map(f => {
        const curVal = String((v.row && v.row[partyKey(role, f)]) || '').trim(), val = partyValue(it, f);
        return `<label class="rv-party-f"><span>${f.label}</span>
          <input type="text" class="rv-edit" data-act="party-edit" data-id="${id}" data-field="${f.k}" value="${escapeHtml(val)}" placeholder="${f.label}" autocomplete="off">
          <small class="hint">Sheet: ${curVal ? escapeHtml(curVal) : '<i>(trống / chưa có cột)</i>'}</small></label>`;
      }).join('');
      const done = it.partyDoneAt ? `<span class="rv-checked">✔ Đã cập nhật ${new Date(it.partyDoneAt).toLocaleString('vi-VN')}</span>` : '<span class="rv-unchecked">Chưa cập nhật lên Sheet</span>';
      body = `<div class="rv-party-grid">${cols}</div><div class="rv-party-act">${done}
        <button type="button" class="btn btn-primary btn-sm" data-act="party-apply" data-id="${id}" title="Ghi vào các cột «${PARTY_ROLES[role].label} - …» (tự thêm cột nếu chưa có)">⬆ Cập nhật ${PARTY_ROLES[role].label} vào Sheet</button></div>`;
    }
    if (!v.found && (role || inUser)) body += `<div class="hint">📌 Phiếu lạ: thông tin này sẽ được ghi vào các cột «${PARTY_ROLES[role || 'user'].label} - …» của HÀNG MỚI khi bấm «Cập nhật» / «Ghi phiếu lạ». Nhập / sửa ở các dòng trong bảng bên dưới.</div>`;
    const userBtn = inUser
      ? `<button type="button" class="btn btn-ghost btn-sm" data-act="user-remove" data-id="${id}" title="Bỏ 4 dòng «Người sử dụng xe - …» khỏi bảng đối chiếu">✖ Bỏ Người sử dụng xe</button>`
      : `<button type="button" class="btn btn-secondary btn-sm" data-act="user-add" data-id="${id}" title="Thêm 4 dòng «Người sử dụng xe - Họ tên / Địa chỉ / CCCD / SĐT» vào bảng bên dưới">➕ Thêm Người sử dụng xe</button>`;
    return `<div class="rv-party ${(role || inUser) ? 'on' : ''}"><label class="rv-party-head">👥 Thông tin trên phiếu là của:
      <select class="row-inline-select" data-act="party-role" data-id="${id}">${opts.map(([k, l]) => `<option value="${k}" ${cur === k ? 'selected' : ''}>${l}</option>`).join('')}</select></label> ${userBtn}${body}</div>`;
  }
  async function onPartyRole(it, role) {
    await track(it, 'Chọn người mua / sử dụng', async () => {
      it.userSkip = role === 'none';                                  // «Không có người sử dụng» = tắt tự động đưa 4 trường AH–AK vào bảng
      it.partyRole = PARTY_ROLES[role] ? role : ''; it.partyDoneAt = null; it.partyMoved = null;   // chọn vai trò cho cả xe = chuyển hết (kiểu cũ)
      // Đổi chế độ => quyết định / nguồn đã chọn cho 4 trường người sử dụng không còn ý nghĩa
      cleanPartySpecs(it);
      await persistEdit(it);
    });
    rerenderCard(it);
  }
  async function onPartyEdit(it, k, val) {
    const f = PARTY_FIELDS.find(x => x.k === k); if (!f) return;
    await track(it, 'Sửa thông tin ' + f.label, async () => {
      it.partyEdits[k] = String(val || '').trim(); it.partyDoneAt = null; await persistEdit(it);
    });
    scheduleRerender(it);
  }
  async function onPartyApply(it) {
    const v = computeView(it), role = it.partyRole;
    if (!v.row || !PARTY_ROLES[role]) return;
    const toWrite = {};
    PARTY_FIELDS.forEach(f => { toWrite[partyKey(role, f)] = partyValue(it, f); });
    if (!PARTY_FIELDS.some(f => partyValue(it, f))) { toast('Chưa có thông tin nào để cập nhật.', true); return; }
    if (!confirm(`Bạn xác nhận đã đối chiếu với ảnh và ghi thông tin này là của ${PARTY_ROLES[role].label.toUpperCase()} (xe ${it.bienSoRaw || ''}) vào Google Sheet?\n` +
      PARTY_FIELDS.map(f => `• ${f.label}: ${partyValue(it, f) || '(trống)'}`).join('\n') + '\n\nCột chưa có sẽ được tự thêm vào cột trống.')) return;
    const keys = Object.keys(toWrite), before = clone(it), rowBefore = rowSnap(v.row, keys);
    await updateSingleRowFields(v.row, toWrite);
    it.partyDoneAt = Date.now(); it.imgChecked = true; it.imgCheckedAt = it.imgCheckedAt || Date.now();   // xác nhận = đã đối chiếu ảnh
    lockUser(it, partyKeys(role));
    await saveItem(it);
    record('Cập nhật ' + PARTY_ROLES[role].label + ' vào Sheet', [{ id: it.id, before, after: clone(it), rowId: v.row._rowId, rowBefore, rowAfter: rowSnap(v.row, keys) }]);
    refreshMainTable(); rerenderCard(it);
    toast(`Đã cập nhật ${PARTY_ROLES[role].label} (${v.row.bienSo || it.bienSoRaw}). ` + (isWriteConnected() ? 'Đang đồng bộ ngầm lên Google Sheet…' : 'Mới lưu trên máy.'));
  }


  /* ---- CHUYỂN TỪNG TRƯỜNG «CHỦ XE» SANG NGƯỜI MUA / NGƯỜI SỬ DỤNG ----
     Dùng khi máy quét nhầm: người mua / người sử dụng bị nhận thành chủ xe. Người dùng chọn riêng từng trường (Chủ phương tiện, CCCD/MST, SĐT):
     giá trị trên phiếu được chép sang ô «Người mua / Người sử dụng xe - …» (partyEdits), còn ô chủ xe bên phiếu để trống (không đem so với Sheet).
     Vai trò là MỘT cho cả xe: chuyển trường thứ hai sang vai trò khác thì các trường đã chuyển trước đó đi theo vai trò mới. */
  // Bỏ quyết định / nguồn / sửa tay của các dòng Người mua / Người sử dụng KHÔNG còn hiển thị (đổi vai trò hoặc trả về Chủ xe)
  function cleanPartySpecs(it) {
    const active = new Set(specsFor(it).map(sp => sp.key));
    PARTY_ALL_SPECS.filter(sp => !active.has(sp.key)).forEach(sp => {
      delete it.decisions[sp.key]; delete it.source[sp.key]; delete it.sheetEdits[sp.key]; delete it.fieldChecked[sp.key]; delete it.edits[sp.key];
    });
  }
  function resetOwnerField(it, key) { delete it.decisions[key]; delete it.source[key]; delete it.fieldChecked[key]; it.imgChecked = false; }
  async function onPartyMove(it, key, role) {
    const pk = OWNER_TO_PARTY[key], pf = pk && PARTY_FIELDS.find(f => f.k === pk);
    if (!pf || !PARTY_ROLES[role]) { rerenderCard(it); return; }
    await track(it, `Chuyển «${labelOf(key)}» sang ${PARTY_ROLES[role].label}`, async () => {
      if (!ownerMoved(it, key)) {
        const raw = String((key in it.edits) ? it.edits[key] : (it.scanData[key] || '')).trim();
        it.partyEdits[pk] = raw;                                   // chép giá trị phiếu sang ô người mua / sử dụng
        delete it.edits[key]; resetOwnerField(it, key);            // ô chủ xe bên phiếu để trống
        const moved = it.partyMoved ? it.partyMoved.slice() : [];
        if (!moved.includes(key)) moved.push(key);
        it.partyMoved = moved;
      }
      it.partyRole = role; it.userSkip = false; it.partyDoneAt = null;
      cleanPartySpecs(it);                                         // đổi vai trò → bỏ quyết định của 4 dòng của vai trò cũ
      await persistEdit(it);
    });
    rerenderCard(it);
    toast(`Đã chuyển «${labelOf(key)}» sang ${PARTY_ROLES[role].label}. Kiểm tra lại với ảnh rồi cập nhật lên Sheet.`);
  }
  async function onPartyUnmove(it, key) {
    const pk = OWNER_TO_PARTY[key]; if (!pk || !ownerMoved(it, key)) return;
    await track(it, `Trả «${labelOf(key)}» về Chủ xe`, async () => {
      const cur = String(it.partyEdits[pk] || '').trim(), goc = String(it.scanData[key] || '').trim();
      if (cur && cur !== goc) it.edits[key] = cur;                 // giữ lại chỗ người dùng đã sửa tay
      delete it.partyEdits[pk]; resetOwnerField(it, key);
      const moved = (it.partyMoved || PARTY_OWNER_KEYS.slice()).filter(k => k !== key);   // mục cũ (null) = đã chuyển cả 3
      it.partyMoved = moved.length ? moved : null;
      if (!moved.length) it.partyRole = '';                        // không còn trường nào chuyển → về mặc định
      it.partyDoneAt = null;
      cleanPartySpecs(it);
      await persistEdit(it);
    });
    rerenderCard(it);
  }
  // Điều khiển nằm ngay trong ô tên trường của dòng Chủ xe / CCCD / SĐT
  function partyMoveHtml(it, key) {
    const pk = OWNER_TO_PARTY[key]; if (!pk) return '';
    const id = escapeHtml(it.id);
    if (ownerMoved(it, key)) {
      const pf = PARTY_FIELDS.find(f => f.k === pk);
      return `<div class="rv-pmove on">👥 Đã chuyển sang <b>${PARTY_ROLES[it.partyRole].label}</b>: ${escapeHtml(partyValue(it, pf) || '(trống)')}
        <button type="button" class="btn btn-ghost btn-sm" data-act="party-unmove" data-id="${id}" data-field="${key}" title="Trả giá trị về lại dòng chủ xe">↩ Trả về Chủ xe</button></div>`;
    }
    const raw = String((it.edits && key in it.edits) ? it.edits[key] : (it.scanData[key] || '')).trim();
    if (!raw) return '';
    return `<select class="row-inline-select rv-pmove-sel" data-act="party-move" data-id="${id}" data-field="${key}" title="Nếu máy quét nhầm người mua / người sử dụng thành chủ xe: chuyển giá trị phiếu này sang người đó">
      <option value="">👥 Quét nhầm? Chuyển sang…</option><option value="buyer">→ Người mua</option><option value="user">→ Người sử dụng xe</option></select>`;
  }

  /* ---- PHIẾU NHIỀU XE (X / Y) ----
     X = xe thứ mấy trên ảnh (Xe 1, Xe 2…) · Y = TỔNG số xe ghi trên phiếu. Gom các mục cùng scanId (cùng 1 ảnh/tờ) để biết đã đủ xe chưa:
     thiếu = các số trong 1…Y chưa có mục nào mang số đó. Y là 1 giá trị chung cho cả tờ (sửa ở xe nào cũng áp cho mọi xe cùng tờ).
     Mặc định lúc quét: X = thứ tự xe máy đọc được, Y = số xe máy đọc được → nếu phiếu ghi nhiều xe hơn thì người dùng sửa Y để hệ thống báo thiếu. */
  let _slotIdx = { ref: null, len: -1, map: null };
  function slotGroups() {                                          // scanId → các mục (dựng 1 lần cho mỗi lần R.items đổi)
    if (_slotIdx.ref === R.items && _slotIdx.len === R.items.length && _slotIdx.map) return _slotIdx.map;
    const map = new Map();
    R.items.forEach(i => { if (!map.has(i.scanId)) map.set(i.scanId, []); map.get(i.scanId).push(i); });
    _slotIdx = { ref: R.items, len: R.items.length, map };
    return map;
  }
  function slotInfo(scanId) {
    const items = (slotGroups().get(scanId) || []).slice().sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0) || (a.id < b.id ? -1 : 1));
    const xOf = new Map(), by = new Map(), used = new Set();
    items.forEach(i => { if (i.slotX) used.add(i.slotX); });
    let n = 1;
    items.forEach(i => {                                           // mục cũ chưa có X → xếp vào số trống nhỏ nhất
      let x = i.slotX; if (!x) { while (used.has(n)) n++; x = n; used.add(x); }
      xOf.set(i.id, x); if (!by.has(x)) by.set(x, []); by.get(x).push(i);
    });
    const maxX = Math.max(0, ...xOf.values()), declared = Math.max(0, ...items.map(i => i.slotTotal || 0));
    const total = Math.max(declared || items.length, maxX);       // X lớn hơn Y → coi Y ít nhất bằng X
    const missing = [], dups = [];
    for (let k = 1; k <= total; k++) { if (!by.has(k)) missing.push(k); else if (by.get(k).length > 1) dups.push(k); }
    return { items, xOf, by, total, missing, dups, complete: !missing.length };
  }
  const slotMissingText = (info) => info.missing.map(k => 'Xe ' + k).join(', ');
  function slotHtml(it) {
    const info = slotInfo(it.scanId), id = escapeHtml(it.id), x = info.xOf.get(it.id) || '';
    const status = info.complete
      ? '<span class="rv-badge applied rv-slot-st">✔ Đã đủ</span>'
      : `<span class="rv-badge warn rv-slot-st">⚠ Thiếu ${info.missing.length} xe</span>`;
    const addBtns = info.missing.map(k => `<button type="button" class="btn btn-primary btn-sm" data-act="slot-add" data-id="${id}" data-x="${k}" title="Tạo phiếu trống cho Xe ${k} (lấy sẵn thông tin chủ phiếu), rồi nhập biển số và dữ liệu đọc từ ảnh">➕ Thêm Xe ${k}</button>`).join('');
    const have = [...info.by.keys()].sort((a, b) => a - b).map(k => `Xe ${k}${info.by.get(k).map(i => ' (' + escapeHtml(i.bienSoRaw || '?') + ')').join('')}`).join(' · ');
    return `<div class="rv-slot ${info.complete ? 'ok' : 'miss'}">
      <span class="rv-slot-title">🚗 Phiếu nhiều xe</span>
      <label class="rv-slot-f">Xe thứ <input type="number" min="1" step="1" class="rv-edit rv-slot-in" data-act="slot-x" data-id="${id}" value="${x}" title="X — xe này là xe thứ mấy trên ảnh"></label>
      <label class="rv-slot-f">/ tổng <input type="number" min="1" step="1" class="rv-edit rv-slot-in" data-act="slot-y" data-id="${id}" value="${info.total}" title="Y — tổng số xe ghi trên phiếu (áp cho mọi xe cùng tờ)"></label>
      ${status}
      <div class="rv-slot-detail hint">Đã có: ${have || '—'}${info.missing.length ? `<br><b class="rv-slot-miss">Chưa có dữ liệu: ${slotMissingText(info)}</b> — bấm «➕ Thêm Xe …» bên dưới để tạo phiếu còn thiếu` : ''}${info.dups.length ? `<br><b class="rv-slot-miss">Trùng số: ${info.dups.map(k => 'Xe ' + k).join(', ')} — kiểm tra lại X hoặc xóa xe thừa</b>` : ''}</div>
      <div class="rv-slot-act">${addBtns}
        <button type="button" class="btn btn-secondary btn-sm" data-act="slot-add" data-id="${id}" data-x="" title="Ảnh có thêm 1 xe nữa: tạo phiếu mới cho xe thứ ${info.total + 1} và tăng Y lên ${info.total + 1}">➕ Thêm xe mới (Y → ${info.total + 1})</button>
        <button type="button" class="btn btn-ghost btn-sm rv-slot-del" data-act="slot-del" data-id="${id}" ${info.items.length <= 1 ? 'disabled' : ''} title="${info.items.length <= 1 ? 'Đây là xe duy nhất của phiếu' : 'Xe này là phiếu thừa (ảnh không có): xóa mục này, đánh số lại các xe sau và giảm Y'}">🗑 Xóa phiếu thừa này (Xe ${x})</button>
      </div></div>`;
  }
  // Sửa X của 1 xe hoặc Y của cả tờ; ghi nhiều mục nên gom thành 1 bước hoàn tác
  async function onSlotEdit(it, which, raw) {
    const num = parseInt(String(raw).trim(), 10);
    if (!Number.isInteger(num) || num < 1) { toast('X / Y phải là số nguyên từ 1 trở lên.', true); rerenderCard(it); return; }
    const group = slotGroups().get(it.scanId) || [it], before = group.map(clone), info = slotInfo(it.scanId);
    group.forEach(i => { if (!i.slotX) i.slotX = info.xOf.get(i.id); });     // cố định số đã suy ra cho mục cũ
    let total = info.total;
    if (which === 'x') { it.slotX = num; total = Math.max(total, num); }     // X vượt Y → nâng Y theo
    else total = num;
    const maxX = Math.max(...group.map(i => i.slotX || 0));
    if (total < maxX) { toast(`Y không thể nhỏ hơn số thứ tự xe lớn nhất đang có (Xe ${maxX}). Hãy sửa X của xe đó trước.`, true); group.forEach((i, k) => Object.assign(i, before[k])); rerenderCard(it); return; }
    group.forEach(i => { i.slotTotal = total; });
    for (const i of group) await saveItem(i);
    record(which === 'x' ? 'Sửa X (xe thứ mấy)' : 'Sửa Y (tổng số xe)', group.map((i, k) => ({ id: i.id, before: before[k], after: clone(i) })));
    group.forEach(rerenderCard);
    const after = slotInfo(it.scanId);
    toast(after.complete ? '✔ Phiếu đã đủ xe.' : `⚠ Phiếu còn thiếu ${after.missing.length} xe: ${slotMissingText(after)}.`, !after.complete);
  }

  // XÓA PHIẾU THỪA: ảnh không có xe này nhưng hệ thống đã tạo mục. Xóa mục (chỉ trên máy), đánh số lại X các xe phía sau và giảm Y.
  // Trùng số X (2 mục cùng X) thì chỉ xóa, không đánh số lại. Không động tới Sheet. «Quay lại bước trước» sẽ khôi phục.
  async function onSlotDelete(it) {
    const group = (slotGroups().get(it.scanId) || []).slice();
    if (group.length <= 1) { toast('Đây là xe duy nhất của phiếu nên không xóa được.', true); return; }
    const info = slotInfo(it.scanId), x = info.xOf.get(it.id), isDup = (info.by.get(x) || []).length > 1;
    const written = it.done || it.orphanSheet || it.orphanPushed;
    if (!confirm(`Xóa phiếu thừa «${it.bienSoRaw || ('Xe ' + x)}» (Xe ${x}/${info.total})?\n\n` +
      (isDup ? 'Các xe còn lại giữ nguyên số X.' : `Các xe phía sau sẽ được đánh số lại và Y giảm còn ${Math.max(1, info.total - 1)}.`) +
      (written ? '\n\n⚠ Xe này ĐÃ áp dụng / ghi lên Google Sheet: việc xóa chỉ bỏ mục trên máy, KHÔNG hoàn tác dữ liệu đã ghi trên Sheet.' : '') +
      '\n\nCó thể «Quay lại bước trước» để khôi phục.')) return;
    const rest = group.filter(i => i.id !== it.id), beforeMap = new Map(rest.map(i => [i.id, clone(i)])), gone = clone(it);
    rest.forEach(i => { if (!i.slotX) i.slotX = info.xOf.get(i.id); });
    let total = info.total;
    if (!isDup) { rest.forEach(i => { if (i.slotX > x) i.slotX -= 1; }); total = Math.max(1, info.total - 1); }
    total = Math.max(total, ...rest.map(i => i.slotX || 0));
    rest.forEach(i => { i.slotTotal = total; });
    await DB.dbDelete(ST_ITEMS, it.id);
    if (window.ScanSync && ScanSync.noteItemDeleted) await ScanSync.noteItemDeleted(it.scanId, it.id);   // bia mộ: máy khác không kéo mục này sống lại
    for (const i of rest) await saveItem(i);
    R.items = R.items.filter(i => i.id !== it.id);
    if (it.bienSo) await recomputeLink(it.bienSo);
    S.emit('itemsChanged', { scanId: it.scanId });
    record(`Xóa phiếu thừa ${gone.bienSoRaw || ('Xe ' + x)}`, [{ id: it.id, before: gone, after: null }, ...rest.map(i => ({ id: i.id, before: beforeMap.get(i.id), after: clone(i) }))]);
    if (R.pane.open && R.pane.id === it.id) R.pane.id = rest[0].id;
    renderReview(); refreshMainTable();
    const after = slotInfo(it.scanId);
    toast('🗑 Đã xóa phiếu thừa. ' + (after.complete ? '✔ Phiếu đã đủ xe.' : `⚠ Phiếu còn thiếu ${slotMissingText(after)}.`), !after.complete);
  }

  // THÊM PHIẾU THIẾU: tạo mục trống cho Xe k (k = số đang thiếu) hoặc xe mới ngoài cùng (k rỗng → Y tăng 1).
  // Lấy sẵn thông tin chủ phiếu từ xe cùng tờ; người dùng nhập biển số rồi điền dữ liệu đọc từ ảnh (sửa được ở cột phiếu).
  async function onSlotAdd(scanId, wantX) {
    const info = slotInfo(scanId), sib = info.items[0]; if (!sib) return;
    let x = wantX, total = info.total;
    if (!x) { x = total + 1; total = x; }
    else if (info.by.has(x)) { toast(`Xe ${x} đã có trong phiếu.`, true); return; }
    const sd = clone(sib.scanData || {});
    Object.assign(sd, { tenDKX: '', nguoiDung: '', partyTen: '', partyCccd: '', partySdt: '', ghiChu: '', tinhTrangGoc: '', loaiXe: '', tinhTrangCamKet: '',
      tinhTrangCode: 'khong_ro', tinhTrangLabel: S.TINH_TRANG_LABEL.khong_ro || 'khong_ro', ownerFromHead: true });
    sd.chuXe = sd.chuPhieu || sd.chuXe || '';
    const now = Date.now();
    const it = normItem({
      id: scanId + '|#m' + now.toString(36), scanId, bienSo: '', bienSoRaw: '', sheetLabel: sib.sheetLabel || '', scanData: sd,
      orphan: false, decisions: {}, applied: {}, review: 'chua_kiem', done: false, dirty: false, orphanDecision: null, orphanPushed: false, pushError: '', result: '',
      edits: {}, sheetEdits: {}, fixed: {}, imgChecked: false, slotX: x, slotTotal: total, source: {}, fieldChecked: {}, sheetOk: {},
      manual: true, createdAt: now, updatedAt: now,
    });
    const group = info.items.slice(), beforeMap = new Map(group.map(i => [i.id, clone(i)]));
    group.forEach(i => { if (!i.slotX) i.slotX = info.xOf.get(i.id); i.slotTotal = total; });
    await DB.dbPut(ST_ITEMS, it);
    for (const i of group) await saveItem(i);
    R.items.push(it);
    S.emit('itemsChanged', { scanId });
    record(`Thêm phiếu thiếu Xe ${x}`, [{ id: it.id, before: null, after: clone(it) }, ...group.map(i => ({ id: i.id, before: beforeMap.get(i.id), after: clone(i) }))]);
    renderReview();
    await goToItem(it.id, false);
    const inp = document.querySelector(`.rv-card[data-id="${CSS.escape(it.id)}"] .rv-plate-input`); if (inp) inp.focus();
    const after = slotInfo(scanId);
    toast(`➕ Đã thêm phiếu Xe ${x}/${after.total}: nhập biển số rồi điền dữ liệu từ ảnh.` + (after.complete ? '' : ` Còn thiếu ${slotMissingText(after)}.`), !after.complete);
  }

  /* ---- THÊM TRƯỜNG THÔNG TIN MỚI ----
     CHỈ cho TÌM KIẾM và CHỌN trong các cột ĐÃ CÓ SẴN trên Google Sheet (state.sheetHeaders do app.js lưu khi tải dữ liệu).
     Không còn gõ tên tự do → không thể tạo cột mới tùy ý. Cột đã nằm sẵn trong bảng đối chiếu (Chủ xe, CCCD, Người sử dụng…) hoặc do hệ thống
     quản lý (Phiếu lạ AL–AP, Gia đình…) thì không đưa vào danh sách chọn. */
  const CF_RESERVED_RE = /phieu la|gia dinh|ngay xuat cam ket/;           // cột do hệ thống tự quản lý → không cho ghi tay ở đây
  const CF_MAX_RESULTS = 40;                                              // số kết quả gợi ý tối đa hiển thị một lần
  function cfSheetHeaders() {                                             // tiêu đề cột thật trên Sheet (ưu tiên bản vừa tải, dự phòng bản đã nhớ)
    if (state.sheetHeaders && state.sheetHeaders.length) return state.sheetHeaders;
    try { const a = JSON.parse(localStorage.getItem('qlxSheetHeaders') || '[]'); return Array.isArray(a) ? a : []; } catch (e) { return []; }
  }
  const cfExists = (name) => { const p = cfPlain(name); return !!p && cfSheetHeaders().some(h => cfPlain(h) === p); };
  // Các cột được phép chọn cho xe này: có trên Sheet, chưa có trong bảng đối chiếu / chưa thêm cho xe này
  function cfSelectable(it) {
    const taken = new Set((it.customFields || []).map(c => cfPlain(c.name)));
    const builtin = new Set((typeof FIELD_MAP !== 'undefined' ? FIELD_MAP : []).filter(f => !String(f.key).startsWith(CF_PREFIX)).map(f => cfPlain(f.header)));
    const seen = new Set();
    return cfSheetHeaders().filter(h => {
      const p = cfPlain(h);
      if (!p || seen.has(p) || builtin.has(p) || taken.has(p) || CF_RESERVED_RE.test(p)) return false;
      seen.add(p); return true;
    });
  }
  // Vẽ danh sách gợi ý theo từ khóa (không phân biệt hoa-thường / dấu)
  function cfResultsHtml(it, q) {
    const p = cfPlain(q), all = cfSelectable(it);
    const hit = p ? all.filter(h => cfPlain(h).includes(p)) : all;
    if (!all.length) return '<div class="hint rv-cf-empty">Sheet không còn cột nào để thêm (hoặc chưa tải dữ liệu Sheet).</div>';
    if (!hit.length) return '<div class="hint rv-cf-empty">Không có cột nào khớp «' + escapeHtml(q) + '» trên Sheet.</div>';
    const id = escapeHtml(it.id);
    return hit.slice(0, CF_MAX_RESULTS).map(h => `<button type="button" class="rv-cf-opt" data-act="cf-pick" data-id="${id}" data-header="${escapeHtml(h)}">${escapeHtml(h)}</button>`).join('')
      + (hit.length > CF_MAX_RESULTS ? `<div class="hint rv-cf-empty">… còn ${hit.length - CF_MAX_RESULTS} cột nữa — gõ thêm để lọc.</div>` : '');
  }
  function customHtml(v) {
    const it = v.it; if (!v.found) return '';
    const id = escapeHtml(it.id), list = it.customFields || [];
    // Mỗi trường mới là 1 DÒNG ĐỐI CHIẾU trong bảng bên dưới (phiếu ↔ Sheet, chọn nguồn, xác nhận ảnh, áp dụng) — ở đây chỉ liệt kê tóm tắt
    const rows = list.map(cf => {
      const f = v.fields.find(x => x.spec.key === cf.key), st = f ? f.state : 'same';
      const stTxt = st === 'diff' ? '⚠ khác Sheet' : (st === 'fill' ? '＋ Sheet trống → điền' : (st === 'sheetedit' ? '✏ đã sửa Sheet' : '✔ khớp Sheet'));
      return `<div class="rv-cf-row rv-cf-sum"><div class="rv-cf-name" title="Tiêu đề cột trên Sheet">🏷 ${escapeHtml(cf.name)}</div>
        <div class="rv-cf-val"><span class="hint">Đã tạo dòng đối chiếu trong bảng bên dưới · ${stTxt}</span></div>
        <div class="rv-cf-act"><button type="button" class="btn btn-ghost btn-sm" data-act="cf-del" data-id="${id}" data-field="${escapeHtml(cf.id)}" title="Bỏ trường này khỏi phiếu (không xóa dữ liệu đã ghi trên Sheet)">🗑</button></div></div>`;
    }).join('');
    const all = '';   // ghi lên Sheet đi theo bảng đối chiếu (✅ Áp dụng xe này / nút từng trường)
    return `<div class="rv-custom ${list.length ? 'on' : ''}">
      <div class="rv-custom-head">➕ Thêm thông tin mới <small>— tìm và chọn một cột ĐÃ CÓ trên Google Sheet (không tạo cột mới).</small></div>
      ${rows}
      <div class="rv-cf-add" data-cfroot="${id}">
        <div class="rv-cf-search">
          <input type="text" class="rv-edit" data-cf="search" data-id="${id}" placeholder="🔍 Tìm cột trên Sheet (vd: gia đình, ghi chú 2…)" autocomplete="off">
          <div class="rv-cf-results" data-cf="results" hidden></div>
        </div>
        <input type="hidden" data-cf="picked" value="">
        <span class="rv-cf-picked" data-cf="pickedLabel"><i>Chưa chọn cột</i></span>
        <input type="text" class="rv-edit" data-cf="value" placeholder="Giá trị" autocomplete="off">
        <button type="button" class="btn btn-secondary btn-sm" data-act="cf-add" data-id="${id}">➕ Thêm trường</button>${all}
      </div>
    </div>`;
  }
  // Chọn 1 cột từ danh sách gợi ý: ghi nhớ vào ô ẩn + hiện tên cột đã chọn
  function onCfPick(root, header) {
    if (!root) return;
    root.querySelector('[data-cf="picked"]').value = header;
    root.querySelector('[data-cf="pickedLabel"]').innerHTML = '🏷 <b>' + escapeHtml(header) + '</b>';
    const res = root.querySelector('[data-cf="results"]'); res.hidden = true;
    root.querySelector('[data-cf="search"]').value = '';
    const val = root.querySelector('[data-cf="value"]'); if (val) val.focus();
  }
  async function onCfAdd(it, root) {
    if (!root) return;
    const pickedEl = root.querySelector('[data-cf="picked"]'), valEl = root.querySelector('[data-cf="value"]'), searchEl = root.querySelector('[data-cf="search"]');
    const header = String(pickedEl.value || '').trim(), value = String(valEl.value || '').trim();
    if (!header) { toast('Hãy tìm và CHỌN một cột có sẵn trên Google Sheet (không thể gõ tên cột mới).', true); searchEl.focus(); return; }
    // Chốt chặn: tên cột phải có thật trên Sheet và còn nằm trong danh sách được phép chọn → không bao giờ tạo cột mới
    if (!cfExists(header) || !cfSelectable(it).some(h => cfPlain(h) === cfPlain(header))) { toast(`Cột «${header}» không có trong danh sách cột được phép thêm.`, true); return; }
    if (!value) { toast(`Hãy nhập giá trị cho trường «${header}».`, true); valEl.focus(); return; }
    const defs = cfLoadDefs(), plain = cfPlain(header);
    const def = defs.find(d => cfPlain(d.header) === plain) || { key: cfKey(header), header };   // đã dùng ở xe khác → dùng lại đúng khóa
    if ((it.customFields || []).some(c => c.key === def.key)) { toast(`Xe này đã có trường «${def.header}» — hãy sửa giá trị ở dòng đó.`, true); return; }
    if (!cfRegister(def)) { toast('Chưa đăng ký được trường (app.js chưa nạp xong). Tải lại trang rồi thử lại.', true); return; }
    if (!defs.some(d => d.key === def.key)) { defs.push(def); cfSaveDefs(defs); }
    await track(it, `Thêm trường «${def.header}»`, async () => {
      it.customFields.push({ id: 'cf' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), key: def.key, name: def.header, value, doneAt: null });
      await persistEdit(it);
    });
    rerenderCard(it);
    toast(`Đã thêm trường «${def.header}» — xem dòng đối chiếu trong bảng bên dưới, chọn nguồn đúng rồi áp dụng.`);
  }
  async function onCfEdit(it, cfid, val) {
    const cf = (it.customFields || []).find(c => c.id === cfid); if (!cf) return;
    await track(it, `Sửa trường «${cf.name}»`, async () => { cf.value = String(val || '').trim(); cf.doneAt = null; delete it.edits[cf.key]; await persistEdit(it); });
    scheduleRerender(it);
  }
  async function onCfDel(it, cfid) {
    const cf = (it.customFields || []).find(c => c.id === cfid); if (!cf) return;
    if (cf.doneAt && !confirm(`Bỏ trường «${cf.name}» khỏi phiếu này?\nGiá trị đã ghi trên Google Sheet sẽ KHÔNG bị xóa.`)) return;
    await track(it, `Xóa trường «${cf.name}»`, async () => {
      it.customFields = it.customFields.filter(c => c.id !== cfid);
      [it.edits, it.decisions, it.source, it.sheetEdits, it.fieldChecked, it.applied, it.sheetOk, it.fixed].forEach(o => { if (o) delete o[cf.key]; });   // dọn dòng đối chiếu của trường này
      await persistEdit(it);
    });
    rerenderCard(it);
  }
  async function onCfApply(it, ids) {                                   // ids = mảng id trường; null = tất cả
    const v = computeView(it);
    if (!v.row) { toast('Xe này chưa có trong danh sách nên chưa ghi được lên Sheet.', true); return; }
    const cfs = (it.customFields || []).filter(c => (!ids || ids.includes(c.id)) && String(c.value || '').trim());
    if (!cfs.length) { toast('Chưa có giá trị nào để ghi.', true); return; }
    // Không tạo cột mới: trường nào (kể cả trường thêm từ bản cũ) có tên cột KHÔNG còn trên Sheet thì chặn lại
    const missing = cfs.filter(c => !cfExists(c.name));
    if (missing.length) { toast(`Cột ${missing.map(c => '«' + c.name + '»').join(', ')} không có trên Google Sheet nên không ghi (hệ thống không tạo cột mới). Hãy xóa trường này hoặc tải lại dữ liệu Sheet.`, true); return; }
    const toWrite = {};
    cfs.forEach(c => { cfRegister({ key: c.key, header: c.name }); toWrite[c.key] = String(c.value).trim(); });
    const lines = cfs.map(c => { const old = String(v.row[c.key] || '').trim(); return `• ${c.name}: ${toWrite[c.key]}` + (old && old !== toWrite[c.key] ? `   (Sheet đang là: ${old} → sẽ bị thay)` : ''); });
    if (!confirm(`Bạn xác nhận đã đối chiếu với ảnh và ghi thông tin sau cho xe ${it.bienSoRaw || ''} vào Google Sheet?\n${lines.join('\n')}\n\nCột chưa có sẽ được tự tạo; cột đã có cùng tên sẽ được ghi đè ở dòng xe này.`)) return;
    const keys = Object.keys(toWrite), before = clone(it), rowBefore = rowSnap(v.row, keys);
    await updateSingleRowFields(v.row, toWrite);
    cfs.forEach(c => { c.doneAt = Date.now(); });
    lockUser(it, cfs.map(c => c.key));
    it.imgChecked = true; it.imgCheckedAt = it.imgCheckedAt || Date.now();   // xác nhận = đã đối chiếu ảnh
    await saveItem(it);
    record('Ghi trường mới lên Sheet', [{ id: it.id, before, after: clone(it), rowId: v.row._rowId, rowBefore, rowAfter: rowSnap(v.row, keys) }]);
    refreshMainTable(); rerenderCard(it);
    toast(`Đã cập nhật ${cfs.length} trường mới (${v.row.bienSo || it.bienSoRaw}). ` + (isWriteConnected() ? 'Đang đồng bộ ngầm lên Google Sheet…' : 'Mới lưu trên máy.'));
  }

  // Khung «CẢ XE / CẢ PHIẾU»: các nút áp dụng cho TOÀN BỘ xe này (mọi trường khác biệt), tách hẳn khỏi nút của từng trường.
  // Xe đã khớp: giữ hết Sheet / lấy hết phiếu / ký cam kết. Phiếu lạ: thêm hàng mới vào sheet / không ghi. Dùng cho cả thẻ lẫn khung ảnh.
  function quickBarHtml(it, found) {
    const id = escapeHtml(it.id), plate = escapeHtml(it.bienSoRaw || it.bienSo || '');
    // Ô tick «Đã kiểm với ảnh» (bấm được): tự bật khi xác nhận chọn nguồn, người dùng cũng có thể tự tick / bỏ tick. Dùng để lọc ở ô «Bộ lọc».
    const tick = `<label class="rv-tick rv-tick-img${it.imgChecked ? ' on' : ''}" title="${it.imgChecked ? 'Đã kiểm với ảnh — bỏ tick nếu cần kiểm lại' : 'Tick khi bạn đã đối chiếu xe này với ảnh phiếu'}"><input type="checkbox" data-act="tick-img" data-id="${id}" ${it.imgChecked ? 'checked' : ''}> 🖼 Đã kiểm với ảnh</label>`;
    const head = `<span class="rv-scope-title">🚗 CẢ XE${plate ? ' ' + plate : ''} <small>— áp dụng cho TẤT CẢ trường</small></span>`;
    let btns;
    if (found) btns = `<span class="rv-scope-lbl">Mọi trường khác biệt:</span>
      <button type="button" class="btn btn-secondary btn-sm" data-act="quick-sheet" data-id="${id}" title="CẢ XE: mọi trường khác biệt giữ nguyên Google Sheet (sẽ hỏi xác nhận)">📋 Cả xe: Google Sheet đúng</button>
      <button type="button" class="btn btn-primary btn-sm" data-act="quick-scan" data-id="${id}" title="CẢ XE: mọi trường khác biệt lấy giá trị từ phiếu, gồm cả chỗ đã chỉnh sửa (sẽ hỏi xác nhận)">📷 Cả xe: Dữ liệu từ phiếu scan đúng</button>
      <button type="button" class="btn btn-ghost btn-sm" data-act="quick-sign" data-id="${id}" title="Đặt Tình trạng cam kết = ${escapeHtml(SIGNED)}">✍️ Phiếu đã ký cam kết</button>`;
    else btns = it.bienSo
      ? `<span class="rv-scope-lbl">Xe chưa có trong danh sách:</span>
      <button type="button" class="btn btn-primary btn-sm" data-act="orphan-apply" data-id="${id}" title="Dữ liệu phiếu (đã chỉnh sửa) đúng: ghi 1 HÀNG MỚI cuối sheet đang làm việc: cột «Phiếu lạ» AL–AP + Trạng thái xe, Ghi chú, Người kiểm phiếu, Người sử dụng xe… (sẽ hỏi xác nhận)">📷 Dữ liệu từ phiếu scan đúng → ghi phiếu lạ (AL–AP)</button>
      <button type="button" class="btn btn-ghost btn-sm" data-act="orphan-skip" data-id="${id}">⏭ Không ghi</button>`
      : '<span class="hint">Nhập biển số (ô bên trên) để đối chiếu / ghi.</span>';
    return `<div class="rv-scope">${head}<div class="rv-scope-body">${tick}<span class="rv-scope-sep" aria-hidden="true"></span>${btns}</div></div>`;
  }

  /* ---- Sửa BIỂN SỐ khi scan sai + tự tìm biển khớp trong danh sách ---- */
  function lev(a, b) {
    const m = a.length, n = b.length; let prev = Array.from({ length: n + 1 }, (_, j) => j);
    for (let i = 1; i <= m; i++) {
      const cur = [i];
      for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = cur;
    }
    return prev[n];
  }
  // C3: 2 ký tự dễ đọc nhầm trên phiếu giấy / do OCR (0↔O, 8↔B, 1↔I, 5↔S, 2↔Z, 0↔D/Q, 6↔G).
  function _isConfusableChar(a, b) {
    /*PV2-C*/
    const M = { O: '0', '0': 'O', I: '1', '1': 'I', B: '8', '8': 'B', S: '5', '5': 'S', Z: '2', '2': 'Z', D: '0', Q: '0', G: '6', '6': 'G' };
    return M[a] === b || M[b] === a;
  }

  // Biển trong DS "gần giống" biển đang nhập: chứa/được chứa (gõ thiếu-thừa ký tự) hoặc lệch ≤1–2 ký tự. KHÔNG tự gán — người dùng bấm chọn.
  function findPlateCandidates(p, max = 6) {
    /*PV2-C*/
    if (!p || p.length < 4) return [];
    const out = [];
    for (const [k, rows] of dsIndex()) {
      if (k === p) continue;
      let score = null, why = '';
      if (Math.min(k.length, p.length) >= 4 && (k.includes(p) || p.includes(k))) { score = 0.5 + Math.abs(k.length - p.length) * 0.1; why = 'thiếu/thừa ký tự'; }
      else if (Math.abs(k.length - p.length) <= 1) {
        const d = lev(k, p);
        if (d <= (p.length >= 7 ? 2 : 1)) { score = d; why = 'lev=' + d; }
      }
      // C3: cùng độ dài, chỉ khác 1 ký tự VÀ cặp ký tự đó là cặp dễ đọc nhầm (0/O, 8/B, 1/I, 5/S, 2/Z, D/Q↔0, 6↔G)
      if (score == null && k.length === p.length) {
        let diff = 0, confusable = true;
        for (let i = 0; i < k.length; i++) if (k[i] !== p[i]) {
          diff++;
          if (!_isConfusableChar(k[i], p[i])) { confusable = false; break; }
        }
        if (diff === 1 && confusable) { score = 1; why = 'nhầm ký tự'; }
      }
      if (score != null) out.push({ k, score, why, row: rows[0] });
    }
    return out.sort((x, y) => x.score - y.score).slice(0, max);
  }
  // #3: so khớp CHẶT cho phiếu lạ — trả về các biển ĐÃ CÓ trong DS mà biển p có thể chỉ là đọc sai:
  //   Levenshtein <= 2, hoặc chỉ khác đúng 1 ký tự dễ nhầm (O/0, I/1, B/8, S/5, Z/2, D/0, G/6, Q/0).
  const _CONFUSABLE = { O: '0', '0': 'O', I: '1', '1': 'I', B: '8', '8': 'B', S: '5', '5': 'S', Z: '2', '2': 'Z', D: '0', Q: '0', G: '6', '6': 'G' };
  function findSimilarPlates(p, max = 6) {
    p = norm(String(p || ''));
    if (!p || p.length < 4) return [];
    const out = [];
    for (const [k, rows] of dsIndex()) {
      if (k === p) continue;
      if (Math.abs(k.length - p.length) > 2) continue;
      let d = lev(k, p), why = '';
      if (d <= 2) why = 'lev=' + d;
      else if (k.length === p.length) {
        let diff = 0, confusable = true;
        for (let i = 0; i < k.length; i++) if (k[i] !== p[i]) { diff++; if (_CONFUSABLE[k[i]] !== p[i] && _CONFUSABLE[p[i]] !== k[i]) confusable = false; }
        if (diff === 1 && confusable) { why = 'nhầm ký tự'; d = 1; }
      }
      if (why) out.push({ k, score: d, why, row: rows[0] });
    }
    return out.sort((x, y) => x.score - y.score).slice(0, max);
  }
  /*NP:P7-1*/ // ===== Quyết định hợp nhất cho phiếu (scan-match.js + scan-decide.js): thay 2 khối «TRÙNG tên chủ» / «Biển gần giống» =====
  const DEC = { idx: null, ref: null, len: -1, at: 0, ver: 0, mem: null, cache: new Map(), filter: null, scan: null, cfg: null, sorted: false, keysBound: false };
  const DEC_MEM_KEY = 'scanConfuseMem.v1', DEC_LOG_KEY = 'scanDecideLog.v1', DEC_CFG_KEY = 'scanDecideCfg.v1';
  const decReady = () => !!(window.ScanMatch && window.ScanDecide);
  function decCfg() { if (!DEC.cfg) DEC.cfg = {}; return DEC.cfg; }   /*NP:P8-2 bản đầy đủ nạp bất đồng bộ từ kho ScanDecideStore bởi decHydrate()*/
  function decMem() {
    if (!DEC.mem) {
      DEC.mem = window.ScanDecide.newMemory();   /*NP:P8-2*/ // bản đầy đủ nạp bất đồng bộ từ kho ScanDecideStore bởi decHydrate()
      window.ScanMatch.setCostHook(window.ScanDecide.hookFor(DEC.mem, decCfg()));
    }
    return DEC.mem;
  }
  function decSaveMem() { try { if (window.ScanDecideStore) window.ScanDecideStore.saveMemory(decMem()); else localStorage.setItem(DEC_MEM_KEY, window.ScanDecide.exportMemory(decMem())); } catch (e) { /* bỏ qua */ } }
    /*NP:P8-4*/ // Nạp bộ nhớ nhầm lẫn + cấu hình từ kho của app (IndexedDB); lần đầu tự chuyển từ localStorage cũ; xong thì tính lại các ca đang hiện
    async function decHydrate() {
      const St = window.ScanDecideStore; if (!St || !decReady()) return false;
      try {
        await St.migrate('mem', localStorage, [DEC_MEM_KEY]);
        await St.migrate('cfg', localStorage, [DEC_CFG_KEY]);
        const m = await St.loadMemory(), c = await St.loadCfg();
        DEC.cfg = c || {};
        if ((m.ver || 0) >= (decMem().ver || 0)) DEC.mem = m;
        window.ScanMatch.setCostHook(window.ScanDecide.hookFor(DEC.mem, decCfg()));
        DEC.cache.clear(); DEC.hydrated = true;
        try { renderReview(); } catch (e) { /* chưa vẽ được */ }
        return true;
      } catch (e) { console.warn('[scan-review] decHydrate', e); return false; }
    }
    if (document.readyState === 'complete') setTimeout(decHydrate, 500); else window.addEventListener('load', () => setTimeout(decHydrate, 500));
  function decLog(it, before, after, source) {
    try { const a = JSON.parse(localStorage.getItem(DEC_LOG_KEY) || '[]'); a.push(window.ScanDecide.logEntry(it, before, after, source)); localStorage.setItem(DEC_LOG_KEY, JSON.stringify(a.slice(-500))); } catch (e) { /* bỏ qua */ }
  }
  function decIndex() {
    const rows = state.rawData || [];
    if (DEC.idx && DEC.ref === rows && DEC.len === rows.length) return DEC.idx;
    DEC.idx = window.ScanMatch.buildIndex(rows.map((r) => window.ScanDecide.rowFromSheet(r, (row, k) => sheetVal(row, k))), { asOf: Date.now() });
    DEC.ref = rows; DEC.len = rows.length; DEC.at = Date.now(); DEC.ver++; DEC.cache.clear();
    return DEC.idx;
  }
  function decKey(it) {
    const SD = window.ScanDecide, t = SD.ticketFromItem(it);
    if (SD.plateReadStatus(it) === 'khong_ghi') t.bienSo = '';
    return { t, key: SD.cacheKey(it.id, DEC.ver, decMem().ver) + '|' + window.ScanMatch.hashOf(JSON.stringify(t)) };
  }
  function decPeek(it) { try { return DEC.cache.get(decKey(it).key) || null; } catch (e) { return null; } }
  function decideItem(it) {
    const idx = decIndex(), k = decKey(it);   // decIndex() trước: đổi dữ liệu Sheet thì xoá cache cũ
    let dec = DEC.cache.get(k.key);
    if (!dec) { dec = window.ScanMatch.decide(k.t, idx, {}); if (DEC.cache.size > 8000) DEC.cache.clear(); DEC.cache.set(k.key, dec); }
    return dec;
  }
  /*NP:P9-0*/ // ===== Gắn lại độ tin cậy cho quyết định AI cũ bằng bộ quyết định mới (không đổi dữ liệu) =====
    // «Ý kiến AI» của một mục: suy từ trạng thái hiện tại nếu AI từng đổi/khoá trường của mục này (recheck.changes by 'ai' hoặc recheck.locked by 'ai')
    function decAiOpinion(it) {
      const rc = it && it.recheck; if (!rc) return null;
      const aiCh = (Array.isArray(rc.changes) ? rc.changes : []).filter((c) => c && c.by === 'ai');
      const locks = Object.values(rc.locked || {}).filter((l) => l && l.by === 'ai');
      if (!aiCh.length && !locks.length) return null;
      const confs = locks.map((l) => l.confidence).filter((n) => typeof n === 'number');
      const conf = confs.length ? Math.min.apply(null, confs) : 70;
      let v; try { v = computeView(it); } catch (e) { return null; }
      return (v && v.found && v.row) ? { quyet_dinh: 'GAN_XE_CO', id_xe: v.row._rowId, do_tin_cay: conf } : { quyet_dinh: 'XE_MOI', id_xe: null, do_tin_cay: conf };
    }
    // Quyết định hiển thị/lọc: quy tắc, và (nếu mục đã được rà lại AI cũ) gộp thêm ý kiến AI — AI không bao giờ tự nâng độ chắc
    function decideFull(it) {
      let dec = decideItem(it);
      if (it && it.decAiChecked) { const op = decAiOpinion(it); if (op) { try { dec = window.ScanMatch.combineAi(dec, op); } catch (e) { /* giữ quyết định quy tắc */ } } }
      return dec;
    }
    async function decReaudit() {
      const out = { ai: 0, rescored: 0, conflicts: 0, skipped: 0 };
      if (!decReady() || !state.rawData || !state.rawData.length) return out;
      let k = 0;
      for (const it of R.items) {
        const op = decAiOpinion(it); if (!op) continue;
        out.ai++;
        if (it.decReview === 'da_duyet' || it.decReview === 'da_sua' || it.decReview === 'bo_qua') { out.skipped++; continue; }   // người dùng đã quyết: không đụng (giữ nguyên chuẩn đo độ chính xác)
        let dec; try { dec = window.ScanMatch.combineAi(decideItem(it), op); } catch (e) { continue; }
        const conflict = (dec.nhan || []).indexOf('BAT_DONG') >= 0 || dec.quyetDinh === 'KHONG_QUYET_DINH';
        if (it.decAiChecked && it.decScore === dec.diem && !!it.decConflict === conflict) continue;
        it.decAiChecked = true; it.decScore = dec.diem; it.decConflict = conflict; it.decSource = 'ai';
        if (conflict) { it.decReview = 'chua_xem'; out.conflicts++; }
        out.rescored++;
        await saveItem(it); decLog(it, '', conflict ? 'ai_bat_dong' : 'ai_gan_lai', 'ai_ra_lai');
        if (++k % 40 === 0) await new Promise((r) => setTimeout(r, 0));   // nhường luồng chính
      }
      try { renderReview(); } catch (e) { /* chưa vẽ được */ }
      return out;
    }
    window.ScanReviewDec = { reaudit: decReaudit, aiOpinion: decAiOpinion };
    function decStyle() {
    if (document.getElementById('rvDecStyle')) return;
    const s = document.createElement('style'); s.id = 'rvDecStyle';
    s.textContent = '.rv-decision{border:1px solid #cbd5e1;border-radius:8px;padding:8px 10px;margin:6px 0;background:#f8fafc}.rv-lv-chac{border-color:#16a34a}.rv-lv-xem{border-color:#d97706;background:#fffbeb}.rv-lv-thu_cong{border-color:#dc2626;background:#fef2f2}' +
      '.rv-conf{display:inline-block;min-width:44px;text-align:center;font-weight:700;border-radius:10px;padding:1px 8px;background:#e2e8f0}.rv-chip{display:inline-block;font-size:12px;border-radius:10px;padding:1px 8px;background:#e0f2fe;margin:2px 2px 0 0}' +
      '.rv-cmp{border-collapse:collapse;margin:6px 0;font-size:13px}.rv-cmp td,.rv-cmp th{border:1px solid #e2e8f0;padding:2px 8px;text-align:left}.rv-diff{background:#fecaca;color:#b91c1c;font-weight:700;border-radius:2px}' +
      '.rv-dec-fix input{width:130px}.rv-decpanel{margin:6px 0;font-size:13px}.rv-decpanel select,.rv-decpanel input{font-size:12px}.rv-sim-ov{position:fixed;inset:0;background:rgba(0,0,0,.45);z-index:99999;display:flex;align-items:center;justify-content:center}.rv-sim{background:#fff;border-radius:10px;padding:14px;max-width:560px;max-height:80vh;overflow:auto}';
    document.head.appendChild(s);
  }
  /*NP:P8-7*/ // «Xác nhận nhanh = áp dụng luôn» + «Tự áp dụng khi độ tin cậy ≥ X» (mặc định TẮT): chỉ mức «Chắc chắn», chỉ ca GHI PHIẾU LẠ MỚI, chỉ sau khi người dùng bấm «Rà soát phiếu lạ»; ghi nhật ký; hoàn tác cả lô bằng «Quay lại bước trước»
    async function decAutoApply(list) {
      const SD = window.ScanDecide, c = decCfg(), settings = { quickApply: !!prefs.quick, autoApplyOn: !!c.autoApplyOn, autoApplyMin: c.autoApplyMin };
      if (!settings.quickApply || !settings.autoApplyOn || !isWriteConnectedOrLocal()) return 0;
      const views = [], before = {};
      for (const e of (list || [])) {
        const x = e.it; if (!x || x.done || x.decReview || views.length >= 100) continue;   // đã có người xem/duyệt/bỏ qua → không đụng
        const dec = decideItem(x);
        if (dec.quyetDinh !== 'XE_MOI' || !SD.mayAutoApply(dec, settings, c)) continue;
        before[x.id] = clone(x);
        x.orphanDecision = 'apply'; x.decReview = 'tu_dong'; x.decSource = 'quy_tac'; x.decScore = dec.diem; x.dirty = true;   // 'tu_dong' không tính vào «Độ chính xác thực tế»
        await saveItem(x); decLog(x, '', 'tu_dong', 'quy_tac_tu_dong');
        views.push(computeView(x));
      }
      if (!views.length) return 0;
      await applyViews(views, 'Đang áp dụng', undefined, before, { auto: true });
      toast('Đã tự áp dụng ' + views.length + ' phiếu lạ mức «Chắc chắn» (nguồn «Quy tắc tự động»). Mở «Lịch sử» để hoàn tác, hoặc bật «Quay lại cả bước của AI» rồi bấm Quay lại.');
      return views.length;
    }
    function decideShown(it) {   /*NP:P8-5*/
      const dec = decideItem(it);
      if (it.decAiChecked) { try { return decideFull(it); } catch (e) { /* giữ dec */ } }   /*NP:P9-1*/
          try { if (window.ScanDecideStore && window.ScanDecideStore.aiDownIds().indexOf(it.id) >= 0 && (dec.nhan || []).indexOf('AI_CHUA_XU_LY') < 0) return window.ScanMatch.combineAi(dec, null); } catch (e) { /* giữ dec */ }
      return dec;
    }
    function decisionBlock(it) { decStyle(); return window.ScanDecide.decisionHtml(it, decideShown(it), { cfg: decCfg() }); }
  function decEntry(it, dec) {
    const SD = window.ScanDecide;
    return { id: it.id, dec, ticket: SD.ticketFromItem(it), nguon: it.decSource || ((dec.nhan || []).indexOf('AI_QUYET_DINH') >= 0 ? 'ai' : 'quy_tac'), trangThai: it.decReview || 'chua_xem', plateStatus: SD.plateReadStatus(it) };
  }
  // Nối vào bộ lọc hiện có (passesFilter): chỉ lọc khi người dùng đã chọn điều kiện
  function decPasses(v) {
    if (!decReady()) return true;
    if (DEC.filter === null) DEC.filter = window.ScanDecide.loadFilter(localStorage);
    const f = DEC.filter;
    if (!Object.keys(f).some((k) => k !== 'sort' && f[k] != null && f[k] !== 'all' && f[k] !== '')) return true;
    return window.ScanDecide.passes(decEntry(v.it, decideFull(v.it)), f, decCfg());   /*NP:P9-1 mục đã rà lại AI cũ: lọc theo quyết định đã gộp ý kiến AI*/
  }
  function decSortList(list) {
    if (!decReady() || !DEC.filter || !DEC.filter.sort) return;
    const asc = DEC.filter.sort === 'asc', score = (v) => { const d = decPeek(v.it) || decideItem(v.it); return d.diem; };
    list.sort((a, b) => (score(a) - score(b)) * (asc ? 1 : -1));
  }
  function decAccuracy() {
    const rec = R.items.filter((i) => (i.decReview === 'da_duyet' || i.decReview === 'da_sua') && typeof i.decScore === 'number').map((i) => ({ diem: i.decScore, dung: i.decReview === 'da_duyet' }));
    return window.ScanDecide.accuracyBands(rec, decCfg());
  }
  const DEC_OPT = {
    muc: [['all', 'Mọi mức'], ['chac', 'Chắc chắn'], ['xem', 'Nên xem lại'], ['thu_cong', 'Thủ công']],
    loai: [['all', 'Mọi loại'], ['GAN_XE_CO', 'Gán vào xe có sẵn'], ['XE_MOI', 'Ghi phiếu lạ mới'], ['KHONG_QUYET_DINH', 'Không quyết định được'], ['TRUNG_PHIEU', 'Nghi trùng phiếu']],
    ly: [['all', 'Mọi lý do/cờ'], ['xung_dot', 'Xung đột'], ['nhieu_ung_vien', 'Nhiều ứng viên'], ['khong_ghi_bien', 'Không ghi biển'], ['lech_ky_tu', 'Lệch ký tự'], ['trung_khung_may', 'Trùng khung/máy'], ['bat_dong', 'AI bất đồng']],
    nguon: [['all', 'Mọi nguồn'], ['quy_tac', 'Quy tắc'], ['ai', 'AI'], ['nguoi_dung', 'Người dùng']],
    trangThai: [['all', 'Mọi trạng thái'], ['chua_xem', 'Chưa xem'], ['da_duyet', 'Đã duyệt'], ['da_sua', 'Đã sửa'], ['bo_qua', 'Bỏ qua']]
  };
  function renderDecPanel(views) {
    if (!decReady()) return;
    decStyle();
    let el = document.getElementById('rvDecPanel');
    if (!el) {
      const st = document.getElementById('rvStats'); if (!st) return;
      st.insertAdjacentHTML('beforebegin', '<div id="rvDecPanel" class="rv-decpanel"></div>'); el = document.getElementById('rvDecPanel');
      el.addEventListener('change', (e) => { const t = e.target; if (!t.dataset || !t.dataset.dk) return; const v = t.value; DEC.filter = Object.assign({}, DEC.filter || {}); if (v === '' || v === 'all') delete DEC.filter[t.dataset.dk]; else if (t.dataset.dk === 'coBien' || t.dataset.dk === 'coKhungMay') DEC.filter[t.dataset.dk] = v === 'co'; else if (t.dataset.dk === 'minDiem' || t.dataset.dk === 'maxDiem') DEC.filter[t.dataset.dk] = Number(v); else DEC.filter[t.dataset.dk] = v; window.ScanDecide.saveFilter(localStorage, DEC.filter); R.page = 1; renderReview(); });
      el.addEventListener('click', (e) => {
        const b = e.target.closest('[data-dact]'); if (!b) return; const a = b.dataset.dact;
        if (a === 'scan') runDecScan(); else if (a === 'pause') { if (DEC.scan) DEC.scan.paused = !DEC.scan.paused; } else if (a === 'stop') { if (DEC.scan) DEC.scan.stopped = true; }
        else if (a === 'mem-export') { const bl = new Blob([window.ScanDecide.exportMemory(decMem())], { type: 'application/json' }), u = URL.createObjectURL(bl), l = document.createElement('a'); l.href = u; l.download = 'bo-nho-nham-lan.json'; l.click(); setTimeout(() => URL.revokeObjectURL(u), 1000); }
        else if (a === 'mem-clear') { if (confirm('Xoá toàn bộ bộ nhớ nhầm lẫn đã học?')) { DEC.mem = window.ScanDecide.clearMemory(); DEC.mem.ver = Date.now(); window.ScanMatch.setCostHook(window.ScanDecide.hookFor(DEC.mem, decCfg())); decSaveMem(); renderReview(); } }
        else if (a === 'prev' || a === 'next') decStep(a === 'next' ? 1 : -1);
        else if (a === 'auto') { const c = decCfg(); c.autoApplyOn = !!b.checked; try { if (window.ScanDecideStore) window.ScanDecideStore.saveCfg(c); else localStorage.setItem(DEC_CFG_KEY, JSON.stringify(c)); } catch (e) { /* bỏ qua */ } }   /*NP:P8-3*/
      });
    }
    const SD = window.ScanDecide, f = DEC.filter || (DEC.filter = SD.loadFilter(localStorage)), entries = [];
    views.forEach((v) => { const d = decPeek(v.it); if (d) entries.push(decEntry(v.it, v.it.decAiChecked ? decideFull(v.it) : d)); });   /*NP:P9-1 số đếm «AI bất đồng» tính cả ca đã rà lại*/
    const sel = (k, label) => { const cnt = SD.countOptions(entries, k, DEC_OPT[k].map((o) => o[0]), f, decCfg()); return '<select data-dk="' + k + '" title="' + label + '">' + DEC_OPT[k].map(([v, l]) => '<option value="' + v + '"' + ((f[k] || 'all') === v ? ' selected' : '') + '>' + l + (v === 'all' ? '' : ' (' + cnt[v] + ')') + '</option>').join('') + '</select> '; };
    const tri = (k, l) => '<select data-dk="' + k + '" title="' + l + '"><option value="all">' + l + '</option><option value="co"' + (f[k] === true ? ' selected' : '') + '>Có</option><option value="khong"' + (f[k] === false ? ' selected' : '') + '>Không</option></select> ';
    const acc = decAccuracy(), c = decCfg();
    el.innerHTML = '<details' + (DEC.open ? ' open' : '') + ' ontoggle="window.__rvDecOpen=this.open"><summary>🧭 <b>Bộ lọc duyệt thủ công</b> (quy tắc) · đã tính ' + entries.length + '/' + views.length + ' phiếu · dữ liệu Sheet nạp lúc ' + (DEC.at ? new Date(DEC.at).toLocaleTimeString() : '—') + '</summary>' +
      sel('muc', 'Mức tin cậy') + sel('loai', 'Loại quyết định') + sel('ly', 'Lý do / cờ') + sel('nguon', 'Nguồn quyết định') + sel('trangThai', 'Trạng thái duyệt') + tri('coBien', 'Có biển?') + tri('coKhungMay', 'Có khung/máy?') +
      ' Tin cậy từ <input type="number" min="0" max="100" style="width:56px" data-dk="minDiem" value="' + (f.minDiem == null ? '' : f.minDiem) + '"> đến <input type="number" min="0" max="100" style="width:56px" data-dk="maxDiem" value="' + (f.maxDiem == null ? '' : f.maxDiem) + '"> ' +
      '<select data-dk="sort"><option value="">Thứ tự gốc</option><option value="asc"' + (f.sort === 'asc' ? ' selected' : '') + '>Tin cậy tăng dần (nghi nhất trước)</option><option value="desc"' + (f.sort === 'desc' ? ' selected' : '') + '>Tin cậy giảm dần</option></select> ' +
      '<button type="button" class="btn btn-ghost btn-sm" data-dact="prev" title="Phím [">◀</button><button type="button" class="btn btn-ghost btn-sm" data-dact="next" title="Phím ]">▶</button><br>' +
      '<button type="button" class="btn btn-secondary btn-sm" data-dact="scan">🧮 Rà soát phiếu lạ</button> <button type="button" class="btn btn-ghost btn-sm" data-dact="pause">⏸/▶ Tạm dừng</button> <button type="button" class="btn btn-ghost btn-sm" data-dact="stop">⏹ Dừng</button> <span id="rvDecScanInfo" class="hint">' + decScanText() + '</span><br>' +
      '<span class="hint">Bộ nhớ nhầm lẫn: ' + Object.keys(decMem().n).length + ' kiểu đã học</span> <button type="button" class="btn btn-ghost btn-sm" data-dact="mem-export">⬇ Xuất</button> <button type="button" class="btn btn-ghost btn-sm" data-dact="mem-clear">🗑 Xoá</button> ' +
      '<label class="hint"><input type="checkbox" data-dact="auto"' + (c.autoApplyOn ? ' checked' : '') + '> Tự áp dụng khi độ tin cậy ≥ ' + (c.autoApplyMin || window.ScanDecide.CFG.AUTO_APPLY_MIN) + ' (chỉ có tác dụng khi «Xác nhận nhanh = áp dụng luôn» đang bật; mặc định TẮT)</label><br>' +
      '<b>Độ chính xác thực tế</b>: ' + acc.rows.map((r) => '<span class="rv-chip">' + r.band + ': ' + SD.accuracyText(r) + '</span>').join(' ') + (acc.goiY ? ' <span class="error-text">' + acc.goiY + '</span>' : '') + '</details>';
    const det = el.querySelector('details'); if (det && window.__rvDecOpen) det.open = true;
    if (!DEC.keysBound) { DEC.keysBound = true; document.addEventListener('keydown', (e) => { if (/INPUT|TEXTAREA|SELECT/.test((e.target || {}).tagName || '') || !document.getElementById('rvDecPanel') || !document.getElementById('rvDecPanel').offsetParent) return; if (e.key === '[') decStep(-1); else if (e.key === ']') decStep(1); }); }
  }
  function decStep(dir) {
    const ids = R.listIds || []; if (!ids.length) return;
    const i = window.ScanDecide.stepIndex(ids.map((id) => ({ id })), R.pane && R.pane.open ? R.pane.id : null, dir);
    if (i >= 0) goToItem(ids[i]);
  }
  function decScanText() {
    const s = DEC.scan; if (!s) return 'Chưa rà soát lần nào.';
    const m = s.sum; return (s.done ? 'Xong ' : (s.stopped ? 'Đã dừng ' : (s.paused ? 'Tạm dừng ' : 'Đang rà '))) + s.i + '/' + s.list.length + ' · rất chắc ' + m.rat_chac + ' · chắc chắn ' + m.chac + ' · nên xem lại ' + m.xem + ' · thủ công ' + m.thu_cong + ' · xung đột ' + m.xung_dot + (m.loi ? ' · lỗi ' + m.loi : '');
  }
  async function runDecScan() {
    if (!decReady()) { toast('Chưa nạp scan-match.js / scan-decide.js.', true); return; }
    if (!state.rawData.length) { toast('Chưa tải danh sách xe từ Google Sheet.', true); return; }
    if (DEC.scan && !DEC.scan.done && !DEC.scan.stopped) { toast('Đang rà soát — dùng nút Tạm dừng / Dừng.', true); return; }
        try { decIndex(); } catch (e) { /* bỏ qua */ }
        if (DEC.at && Date.now() - DEC.at > 30 * 60 * 1000) toast('⚠ Dữ liệu Sheet đang dùng nạp lúc ' + new Date(DEC.at).toLocaleTimeString() + ' — có thể đã cũ so với Sheet thật. Nên bấm «Rà soát với Google Sheet thật» để tải lại rồi rà soát.', true);   /*NP:P9-3*/
    const list = R.items.filter((i) => viewCategory(computeView(i)) === 'orphan').map((it) => ({ id: it.id, it }));
    DEC.scan = window.ScanDecide.newScan(list); const upd = () => { const e = document.getElementById('rvDecScanInfo'); if (e) e.textContent = decScanText(); };
    await window.ScanDecide.runScan(DEC.scan, (e) => decideItem(e.it), decCfg(), { onProgress: upd });
        try { await decAutoApply(DEC.scan.list); } catch (e) { console.warn('[scan-review] decAutoApply', e); }   /*NP:P8-7 chỉ chạy khi bật cả «Xác nhận nhanh» lẫn «Tự áp dụng»; mặc định không ghi gì lên Sheet*/
    upd(); renderReview();
  }
  /* ---- người dùng sửa/chấp nhận → ghi nhớ nhầm lẫn, gợi ý «Áp dụng cho N phiếu tương tự» (xem trước, bỏ chọn, hoàn tác cả lô) ---- */
  function applyPlateQuiet(x, raw) {
    const rawT = String(raw || '').trim().toUpperCase();
    x.bienSoRaw = rawT; x.bienSo = norm(rawT); x.plateEdited = true;
    x.fieldChecked = {}; x.imgChecked = false; x.imgCheckedAt = null;
    x.decisions = {}; x.source = {}; x.sheetEdits = {}; x.applied = {}; x.sheetOk = {}; x.fixed = {};
    x.orphanDecision = null; x.orphanPushed = false; x.pushError = ''; x.done = false; x.dirty = false; x.review = 'chua_kiem'; x.result = '';
  }
  function showSimilarDialog(rows) {
    return new Promise((resolve) => {
      const ov = document.createElement('div'); ov.className = 'rv-sim-ov';
      ov.innerHTML = '<div class="rv-sim"><b>Áp dụng cho ' + rows.length + ' phiếu tương tự?</b><div class="hint">Bỏ chọn dòng không muốn đổi. Không có gì tự áp dụng khi chưa bấm nút.</div>' +
        rows.map((r, i) => '<label style="display:block;margin:4px 0"><input type="checkbox" data-i="' + i + '" checked> ' + escapeHtml(r.from) + ' → <b>' + escapeHtml(r.to) + '</b> <span class="hint">· ' + escapeHtml(r.why.join(', ')) + '</span></label>').join('') +
        '<div style="margin-top:8px"><button type="button" class="btn btn-secondary btn-sm" data-ok="1">✅ Áp dụng đã chọn</button> <button type="button" class="btn btn-ghost btn-sm" data-ok="0">Không</button></div></div>';
      ov.addEventListener('click', (e) => { const b = e.target.closest('[data-ok]'); if (!b) return; const out = b.dataset.ok === '1' ? [...ov.querySelectorAll('input[data-i]')].filter((c) => c.checked).map((c) => rows[Number(c.dataset.i)]) : []; ov.remove(); resolve(out); });
      document.body.appendChild(ov);
    });
  }
  async function decSuggestSimilar(it, dec, recs) {
    const SD = window.ScanDecide, r0 = recs[0] || {};
    const pending = R.items.filter((x) => x.id !== it.id && !x.done && !x.orphanSheet).map((x) => ({ id: x.id, ticket: SD.ticketFromItem(x), dec: decideItem(x) }));
    const sim = SD.similarTickets(pending, { kind: r0.kind, from: r0.from, to: r0.to, idXe: dec.idXe || null, soKhung: SD.ticketFromItem(it).soKhung, soMay: SD.ticketFromItem(it).soMay }, it.id);
    const rows = sim.map((s) => { const x = R.items.find((i) => i.id === s.id), d = decideItem(x), u = SD.topCandidates(d, decCfg())[0]; return u ? { id: s.id, from: x.bienSoRaw || '(trống)', to: u.bienSo, why: s.why } : null; }).filter(Boolean);
    if (!rows.length) return;
    const chosen = await showSimilarDialog(rows); if (!chosen.length) return;
    const changes = [];
    for (const r of chosen) {
      const x = R.items.find((i) => i.id === r.id); if (!x) continue;
      const before = clone(x), oldPlate = x.bienSo;
      applyPlateQuiet(x, r.to); x.decReview = 'da_sua'; x.decSource = 'nguoi_dung'; x.decScore = decPeek(before) ? decPeek(before).diem : x.decScore;
      await saveItem(x); decLog(x, before.bienSoRaw, x.bienSoRaw, 'ap_dung_tuong_tu');
      changes.push({ id: x.id, before, after: clone(x) }); await recomputeLink(oldPlate); await recomputeLink(x.bienSo);
    }
    record('Áp dụng cho ' + changes.length + ' phiếu tương tự', changes);   // 1 bước «Quay lại bước trước» hoàn tác cả lô
    toast('Đã áp dụng cho ' + changes.length + ' phiếu tương tự. Bấm «Quay lại bước trước» để hoàn tác cả lô.'); renderReview();
  }
  async function decChangePlate(it, after, review) {
    const SD = window.ScanDecide, before = it.bienSoRaw || '', dec = decideItem(it), score = dec.diem;
    await onEditPlate(it, after);
    if (norm(it.bienSoRaw) !== norm(after)) return;                      // người dùng huỷ ở bước xác nhận
    it.decReview = review; it.decSource = 'nguoi_dung'; it.decScore = score; await saveItem(it); decLog(it, before, it.bienSoRaw, 'nguoi_dung');
    const recs = SD.recordsFromEdit('bienSo', before, after);
    if (recs.length) { recs.forEach((r) => SD.learn(decMem(), r)); decSaveMem(); }
    await decSuggestSimilar(it, dec, recs);
  }
  async function decAct(act, b, it) {
    const dec = decideItem(it), mark = async (review, source) => { const bf = it.decReview || ''; it.decReview = review; it.decSource = source; it.decScore = dec.diem; await saveItem(it); decLog(it, bf, review, source); };
    if (act === 'dec-pick' || (act === 'dec-accept' && b.dataset.plate)) {
      const top = dec.idXe && (dec.ungVien || []).find((u) => u.id === dec.idXe);
      await decChangePlate(it, b.dataset.plate, (act === 'dec-accept' || (top && top.bienSo === b.dataset.plate)) ? 'da_duyet' : 'da_sua');
    } else if (act === 'dec-accept' || act === 'dec-orphan') {
      await mutateThenMaybeApply(it, 'Ghi phiếu lạ (chờ «Cập nhật»)', undefined, async () => { it.orphanDecision = 'apply'; await mark(act === 'dec-accept' ? 'da_duyet' : 'da_sua', 'nguoi_dung'); });   /*NP:P8-6*/ // theo «Xác nhận nhanh = áp dụng luôn» như các nút CẢ XE; 1 bước lịch sử
      rerenderCard(it);
    } else if (act === 'dec-skip') {
      await track(it, 'Bỏ qua quyết định', async () => { if (it.orphanDecision == null || it.orphanDecision === 'later') it.orphanDecision = 'skip'; await mark('bo_qua', 'nguoi_dung'); });
      rerenderCard(it);
    } else if (act === 'dec-refit') {
      const card = document.querySelector('.rv-decision[data-id="' + CSS.escape(it.id) + '"]'); if (!card) return;
      const val = (a) => { const n = card.querySelector('[data-act="' + a + '"]'); return n ? String(n.value || '').trim() : ''; };
      const plate = val('dec-fix-plate'), kh = val('dec-fix-khung'), mc = val('dec-fix-may');
      await track(it, 'Sửa số rồi khớp lại', async () => {
        it.scanData = Object.assign({}, it.scanData, { soKhung: kh, soMay: mc });
        if (it.datasetFill) { delete it.datasetFill.soKhung; delete it.datasetFill.soMay; }
        await mark('da_sua', 'nguoi_dung');
      });
      if (norm(plate) !== norm(it.bienSoRaw || '')) { await decChangePlate(it, plate, 'da_sua'); return; }   // đổi biển: đối chiếu lại từ đầu (có xác nhận sẵn có)
      rerenderCard(it);
    }
  }
  function plateSuggestHtml(v) {
    const it = v.it; if (v.found) return '';
    if (decReady()) { try { return decisionBlock(it); } catch (e) { /* lỗi bộ máy mới → rơi về khối cũ bên dưới */ } }
    if (!it.bienSo) return '<div class="rv-sugg"><span class="hint">Chưa đọc được biển số — nhập biển vào ô trên, hệ thống sẽ tự tìm xe khớp trong danh sách.</span></div>';
    const cands = findPlateCandidates(it.bienSo);
    return `<div class="rv-sugg">${cands.length ? '<span class="hint">🔎 Không có «' + escapeHtml(it.bienSoRaw) + '» trong DS. Biển gần giống — bấm để chọn:</span> ' +
      cands.map(c => `<button type="button" class="btn btn-secondary btn-sm" data-act="pick-plate" data-id="${escapeHtml(it.id)}" data-plate="${escapeHtml(c.row.bienSo)}" title="${escapeHtml(c.row.chuXe || '')}">${escapeHtml(c.row.bienSo)}${c.row.chuXe ? ' · ' + escapeHtml(c.row.chuXe) : ''}</button>`).join(' ')
      : '<span class="hint">🔎 Không có biển nào khớp / gần giống trong DS — sửa lại biển số nếu scan sai, hoặc xử lý như phiếu lạ.</span>'}</div>`;
  }
  const staleRow = (ref) => !!ref;
  async function onEditPlate(it, raw) {
    const rawT = String(raw || '').trim().toUpperCase(), plate = norm(rawT), oldPlate = it.bienSo;
    if (plate === it.bienSo && rawT === (it.bienSoRaw || '')) return;
    if (!it.ticketPlateOrig) it.ticketPlateOrig = it.bienSoRaw || '';   /*AL:P6*/ // giữ biển GỐC trên phiếu trước khi bị ghi đè bằng biển xe đích
    if (plate && window.PlateGuard && !(window.__plateGateSkip)) {   /*AL:P6*/ // chặn gán vào xe có biển khác hẳn biển trên phiếu
      const tgt = (dsIndex().get(plate) || [])[0];
      if (tgt) {
        const g = window.PlateGuard.guardApply({ plate: it.ticketPlateOrig, plateConf: ticketInfoOf(it).plateConf }, tgt.bienSo, {});
        if (g.needConfirm && !(await plateGate([{ it: Object.assign({}, it, { bienSoRaw: it.ticketPlateOrig }), row: tgt, found: true }]))) { rerenderCard(it); return; }
      }
    }
    if (it.done && !confirm('Mục này đã được áp dụng cho biển «' + (it.bienSoRaw || '?') + '». Đổi biển số sẽ đối chiếu lại từ đầu (dữ liệu đã ghi trước đó KHÔNG tự hoàn tác — dùng «Quay lại bước trước» nếu cần). Tiếp tục?')) { rerenderCard(it); return; }
    // Phiếu lạ ĐÃ ghi thành hàng mới trên Sheet mà nay đổi sang biển khác -> hàng đó thành thừa, phải xóa (nếu trùng xe có sẵn thì chuyển dữ liệu trước)
    const staleRef = (it.orphanSheet && it.orphanSheetPlateRaw && norm(it.orphanSheetPlateRaw) !== plate)
      ? { scanId8: id8(it), plateRaw: it.orphanSheetPlateRaw, sheetName: it.orphanSheetName || '' } : null;
    const dupTarget = !!(staleRow(staleRef) && plate && dsIndex().has(plate));
    if (staleRef && !confirm(dupTarget
      ? `Biển «${rawT}» ĐÃ CÓ trong danh sách xe.\n\n• Dữ liệu phiếu sẽ được chuyển vào đúng dòng xe «${rawT}» (chỉ điền ô đang trống; ô khác biệt để bạn quyết định, không ghi đè).\n• Sau đó HÀNG PHIẾU LẠ «${staleRef.plateRaw}» đã ghi trước đó sẽ bị XÓA khỏi Sheet.\n\nTiếp tục?`
      : `Phiếu «${staleRef.plateRaw}» đã được ghi thành hàng mới trên Sheet. Đổi sang biển «${rawT || '(trống)'}» (chưa có trong danh sách) sẽ XÓA hàng cũ đó; bạn bấm «Cập nhật» lại để ghi hàng mới với biển đúng. Tiếp tục?`)) { rerenderCard(it); return; }
    await track(it, `Sửa biển số ${it.bienSoRaw || '?'} → ${rawT || '?'}`, async () => {
      if (staleRef) { it.orphanStale = staleRef; it.orphanSheet = false; it.orphanSheetPlateRaw = ''; it.orphanSheetRow = null; }
      it.bienSoRaw = rawT; it.bienSo = plate; it.plateEdited = true;
      // Đổi xe đích = đối chiếu lại từ đầu (giữ giá trị phiếu đã sửa tay; xác nhận đối chiếu ảnh cũ không còn đúng với xe mới nên xóa)
      it.fieldChecked = {}; it.imgChecked = false; it.imgCheckedAt = null;
      it.decisions = {}; it.source = {}; it.sheetEdits = {}; it.applied = {}; it.sheetOk = {}; it.fixed = {};
      it.orphanDecision = null; it.orphanPushed = false; it.pushError = ''; it.done = false; it.dirty = false; it.review = 'chua_kiem'; it.result = '';
      await saveItem(it);
    });
    await recomputeLink(oldPlate); await recomputeLink(plate);
    if (staleRef) {
      try {
        if (dupTarget) await moveOrphanDataToExisting(it);            // 1) chuyển dữ liệu về đúng xe có sẵn  2) CHỈ KHI ghi xong mới xóa hàng lạ
        await cleanupOrphanRow(it);
      } catch (e) { it.pushError = 'Chuyển dữ liệu lỗi, CHƯA xóa hàng phiếu lạ: ' + (e.message || e); await saveItem(it); toast(it.pushError, true); }
    }
    refreshMainTable(); rerenderCard(it);
    const found = plate && dsIndex().has(plate);
    toast(!plate ? 'Đã xóa biển số.' : (found ? `✔ Tìm thấy ${rawT} trong danh sách — đã tự đối chiếu.` : `Không có «${rawT}» trong danh sách — xem gợi ý biển gần giống.`), !plate ? false : !found);
  }

  function cardHtml(v) {
    const it = v.it, cat = viewCategory(v);
    const plate = it.bienSoRaw || '(không đọc được biển số)';
    const badges = [`<span class="rv-badge ${cat}">${CAT_LABEL[cat]}${cat === 'diff' ? ` (${v.actionable})` : ''}</span>`,
      `<span class="rv-badge ${it.review}">${it.review === 'da_kiem' ? '✔ Đã kiểm' : '○ Chưa kiểm'}</span>`];
    // Nhãn AI — dùng CHUNG aiClass với bộ lọc + số đếm + chip trạng thái
    { const cls = aiClass(it);
      const label = { chua_kiem_lai: '🤖 Chưa kiểm lại', dung: '🤖 AI: đúng', da_ghi: '🤖 AI: đã ghi', nghi_van: '🤖 AI: nghi vấn', loi: '🤖 AI: lỗi', khoa_thu_cong: '🔒 Khoá thủ công' }[cls];
      badges.push(`<span class="rv-badge rv-badge-ai rv-badge-${cls}">${label}</span>`);
    }
    if (it.imgChecked) badges.push('<span class="rv-badge applied">🖼 Đã kiểm với ảnh</span>');
    // C2: nguồn dữ liệu cho soKhung / soMay / loaiXe (phiếu để trống → điền từ sheet theo biển số khớp)
    if (it.datasetFill && (it.datasetFill.soKhung || it.datasetFill.soMay || it.datasetFill.loaiXe)) {
      const fl = ['soKhung', 'soMay', 'loaiXe'].filter(k => it.datasetFill[k]);
      badges.push(`<span class="rv-badge" title="Phiếu không ghi các trường này — đã điền từ dữ liệu sheet theo biển số khớp">📊 nguồn: dữ liệu (${fl.join(', ')})</span>`);
    }
    // C4: đánh dấu biển trùng với STT khác trong cùng phiếu (mục chỉ tạo 1 lần, các lần sau bị bỏ qua)
    if (it.dupOf) badges.push(`<span class="rv-badge warn" title="Biển số trùng với STT ${it.dupOf} trong cùng phiếu — NGHI VẤN, hãy tự chọn">🔁 trùng STT ${it.dupOf}</span>`);
    // C5: cần kiểm lại do trạng thái không xác định / phiếu chưa hoàn chỉnh
    if (it.needsReview) badges.push(`<span class="rv-badge warn" title="Cần kiểm tra lại: trạng thái không xác định hoặc phiếu chưa đủ STT">⚠ Cần kiểm lại</span>`);
    if (userMode(it)) badges.push(`<span class="rv-badge warn" title="Dòng «người mua / sử dụng» trên phiếu → đối chiếu với cột AH–AK «Người sử dụng xe - …» ở bảng bên dưới.">👥 Người sử dụng: ${escapeHtml(partyValue(it, PARTY_FIELDS[0]) || '(chưa rõ tên)')}</span>`);
    else if (it.scanData.partyTen && !it.partyRole) badges.push(`<span class="rv-badge warn" title="Theo phiếu: người mua / sử dụng ≠ chủ xe đứng tên ĐKX. Chọn mục «Thông tin trên phiếu là của» để ghi sang cột riêng.">👥 Người mua / sử dụng: ${escapeHtml(it.scanData.partyTen)}</span>`);
    { const si = slotInfo(it.scanId); if (!si.complete) badges.push(`<span class="rv-badge warn" title="Phiếu kê khai ${si.total} xe nhưng chưa có dữ liệu: ${slotMissingText(si)}">⚠ Thiếu ${slotMissingText(si)}</span>`); }
    if (v.rowCount > 1) badges.push(`<span class="rv-badge warn" title="Có ${v.rowCount} dòng cùng biển trên Sheet; chỉ cập nhật dòng đầu">⚠ ${v.rowCount} dòng trùng biển</span>`);
    { /*NM:P5-23*/ // biển này có trên nhiều phiếu → thẻ «Nguồn phiếu»; mở viewer để xem từng phiếu
      const lk = it.bienSo ? linkMap.get(it.bienSo) : null;
      if (lk && lk.scanIds && lk.scanIds.length > 1) badges.push(`<span class="rv-badge ${lk.conflict ? 'warn' : ''}" title="Biển này có trên ${lk.scanIds.length} phiếu khác nhau — mở xem phiếu để chuyển qua lại${lk.conflict ? '. Tình trạng đọc được KHÁC NHAU giữa các phiếu — cần người chọn' : ''}">📚 ${lk.scanIds.length} phiếu${lk.conflict ? ' · ⚠ mâu thuẫn' : ''}</span>`);
    }
    if (it.done && !it.dirty) badges.push('<span class="rv-badge applied">Đã áp dụng</span>');
    let body = v.fields.map(f => fieldRowHtml(it, f, v)).join('');
    if (it.orphanSheet && v.found) {   // hàng phiếu lạ đã ghi và đã tải lại -> vẫn cho xử lý nếu hóa ra trùng xe có sẵn
      const cands = findPlateCandidates(it.bienSo);
      body = `<div class="rv-row"><div class="rv-sugg" style="grid-column: 1 / -1"><span class="hint">🆕 Đây là hàng PHIẾU LẠ vừa thêm vào Sheet${it.orphanSheetRow ? ' (dòng ' + it.orphanSheetRow + ')' : ''}. Nếu thực ra là xe đã có, ${cands.length ? 'bấm biển gần giống:' : 'sửa biển số ở trên thành biển đúng'} — dữ liệu sẽ chuyển về xe đó và hàng này bị xóa.</span> ` +
        cands.map(c => `<button type="button" class="btn btn-secondary btn-sm" data-act="pick-plate" data-id="${escapeHtml(it.id)}" data-plate="${escapeHtml(c.row.bienSo)}">${escapeHtml(c.row.bienSo)}${c.row.chuXe ? ' · ' + escapeHtml(c.row.chuXe) : ''}</button>`).join(' ') + '</div></div>' + body;
    }
    if (cat === 'orphan') {   // phiếu lạ: vẫn đủ các trường để xem/sửa như phiếu đã khớp, thêm 1 dòng quyết định xử lý
      const dec = it.orphanDecision || 'later';
      body += `<div class="rv-row rv-orphan-row"><div class="rv-field">Xử lý phiếu lạ</div>
        <div class="rv-cell left" style="grid-column: 2 / 4"><b>Không có trong danh sách xe.</b><div class="hint">Không tự gán sang biển gần giống. Khi bấm «Cập nhật» sẽ ghi 1 HÀNG MỚI cuối sheet: 5 cột «Phiếu lạ» AL–AP + Trạng thái xe, Ghi chú, Người kiểm phiếu, Người sử dụng xe (nếu có dữ liệu). Cần ghi thêm người sử dụng xe: chọn ở khung «Thông tin trên phiếu là của» bên trên. Nếu thực ra là xe đã có: bấm biển gần giống / sửa biển số ở trên — dữ liệu chuyển về đúng xe và hàng mới bị xóa.</div></div>
        <div class="rv-dec-cell">${it.bienSo ? `<select class="row-inline-select rv-dec rv-dec-${dec}" data-act="decide-orphan" data-id="${escapeHtml(it.id)}">` +
          [['apply', '📥 Thêm hàng mới vào sheet'], ['skip', '⏭ Không ghi'], ['later', '🕓 Để kiểm sau']].map(([k, l]) => `<option value="${k}" ${dec === k ? 'selected' : ''}>${l}</option>`).join('') + '</select>' : '<span class="hint">Chưa có biển số — chỉ lưu local</span>'}
          ${it.pushError ? `<div class="error-text">${escapeHtml(it.pushError)}</div>` : ''}${(it.orphanSheet && it.orphanExtraMsg) ? `<div class="error-text">${escapeHtml(it.orphanExtraMsg)}</div>` : ''}${it.orphanSheet ? `<div class="rv-same">✔ Đã ghi thành hàng mới${it.orphanSheetRow ? ' (dòng ' + it.orphanSheetRow + ')' : ''}</div>` : ''}${it.orphanStale ? `<div class="error-text">Còn hàng phiếu lạ «${escapeHtml(it.orphanStale.plateRaw)}» chưa xóa khỏi Sheet. <button type="button" class="btn btn-secondary btn-sm" data-act="orphan-cleanup" data-id="${escapeHtml(it.id)}">🧹 Xóa hàng phiếu lạ</button></div>` : ''}</div></div>`;
    }
    const focus = R.pane.open && R.pane.id === it.id ? ' rv-focus' : '';
    return `<div class="rv-card rv-${cat}${focus}" data-id="${escapeHtml(it.id)}">
      <div class="rv-card-head">
        <label class="rv-plate-edit" title="Sửa biển số nếu scan sai — hệ thống tự tìm xe khớp trong danh sách">🚗 <input type="text" class="rv-edit rv-plate-input" data-act="edit-plate" data-id="${escapeHtml(it.id)}" value="${escapeHtml(it.bienSoRaw || '')}" placeholder="Nhập biển số" autocomplete="off"></label> ${badges.join(' ')}
        <span class="hint rv-src">${escapeHtml(it.sheetLabel)}${it.scanData.tinhTrangGoc ? ' · trên phiếu: “' + escapeHtml(it.scanData.tinhTrangGoc) + '”' : ''}</span>
        <span class="rv-card-actions">
          ${(v.found && groupMembers(it).length > 1) ? `<button type="button" class="btn btn-ghost btn-sm" data-act="plate-split" data-id="${escapeHtml(it.id)}" title="Tách phiếu này khỏi xe đang xem">✂ Tách phiếu khỏi xe này</button><button type="button" class="btn btn-ghost btn-sm" data-act="plate-move" data-id="${escapeHtml(it.id)}" title="Chuyển phiếu sang xe khác">↪ Chuyển sang xe khác</button>` : ''}
          <button type="button" class="btn btn-ghost btn-sm" data-act="rescan" data-id="${escapeHtml(it.id)}" title="Gọi lại Gemini đọc lại ảnh phiếu, so với lần quét trước (ô khác được tô màu) rồi chọn dùng kết quả nào">🔄 Quét lại</button>
          <button type="button" class="btn btn-ghost btn-sm" data-act="view" data-id="${escapeHtml(it.id)}" title="Mở ảnh phiếu cạnh bảng so sánh để vừa xem vừa sửa">📷 Xem ảnh phiếu</button>
          <button type="button" class="btn btn-secondary btn-sm" data-act="apply-one" data-id="${escapeHtml(it.id)}" ${!state.rawData.length ? 'disabled' : ''}>✅ Áp dụng xe này</button>
        </span>
      </div>
      ${groupBarHtml(it)}<div class="rv-quick">${quickBarHtml(it, v.found)}</div>
      ${slotHtml(it)}
      ${partyHtml(v)}
      ${customHtml(v)}
      ${plateSuggestHtml(v)}
      <div class="rv-split"><div class="rv-split-head"><div class="rv-head-plate" title="Xe đang đối chiếu">🚗 ${escapeHtml(it.bienSoRaw || '(chưa có biển)')}</div><div class="left src-scan">📷 TỪ PHIẾU SCAN <span class="hint">(sửa được)</span></div><div class="right src-sheet">📋 TRÊN GOOGLE SHEET <span class="hint">(sửa được)</span></div><div class="dec">⚙ Quyết định · ghi vào đâu</div></div>${body}</div>
      ${v.found ? `<div class="hint rv-result">Kết quả đối chiếu sẽ ghi: <i>${escapeHtml(buildResultText(v, plannedFromScan(v)))}</i></div>` : ''}
    </div>`;
  }

  function renderStats(views) {
    const cnt = { match: 0, diff: 0, orphan: 0, da: 0, chua: 0, img: 0, later: 0, noChecker: 0 };
    const aiCnt = { chua_kiem_lai: 0, dung: 0, da_ghi: 0, nghi_van: 0, loi: 0, khoa_thu_cong: 0 };
    const gs = buildGroups(views);   /*NP:P2-6*/ // một xe = một mục: không đếm trùng phiếu
        gs.forEach(g => { const v = g.rep; if (g.views.some(hasLater)) cnt.later++; if (!checkerOf(v)) cnt.noChecker++; cnt[viewCategory(v)]++; if (g.views.every(x => x.it.review === 'da_kiem')) cnt.da++; else cnt.chua++; if (g.views.every(x => x.it.imgChecked)) cnt.img++; aiCnt[aiClass(g.leadAi.it)]++; });
    const slotMissingScans = new Set(views.filter(v => !slotInfo(v.it.scanId).complete).map(v => v.it.scanId)).size;
    const withScan = new Set(R.items.filter(i => i.bienSo && dsIndex().has(i.bienSo)).map(i => i.bienSo));
    const dsNoScan = (state.rawData || []).filter(r => !withScan.has(norm(r.bienSo))).length;
    $('#rvStats').innerHTML = `<b>${gs.length}</b> xe trên phiếu · khớp hoàn toàn <b>${cnt.match}</b> · có khác biệt <b>${cnt.diff}</b> · phiếu lạ <b class="${cnt.orphan ? 'scan-warn' : ''}">${cnt.orphan}</b> · đã kiểm <b>${cnt.da}</b> · chưa kiểm <b>${cnt.chua}</b> · 🖼 đã kiểm với ảnh <b>${cnt.img}/${gs.length}</b> · 🕓 để kiểm sau <b>${cnt.later}</b> · chưa có người kiểm <b class="${cnt.noChecker ? 'scan-warn' : ''}">${cnt.noChecker}</b> · ⚠ phiếu thiếu xe <b class="${slotMissingScans ? 'scan-warn' : ''}">${slotMissingScans}</b> · DS chưa có phiếu <b>${dsNoScan}</b>`
      + `<br>🤖 AI: chưa kiểm lại <b>${aiCnt.chua_kiem_lai}</b> · chắc chắn đúng <b>${aiCnt.dung}</b> · đã ghi <b>${aiCnt.da_ghi}</b> · còn nghi vấn <b class="${aiCnt.nghi_van ? 'scan-warn' : ''}">${aiCnt.nghi_van}</b> · lỗi <b class="${aiCnt.loi ? 'scan-warn' : ''}">${aiCnt.loi}</b> · khoá thủ công <b>${aiCnt.khoa_thu_cong}</b>`;
    renderAvFilterOptions(gs.map(g => ({ it: g.leadAi.it })));   /*NP:P2-6*/ // số trong ô lọc 🤖 AI cũng đếm theo nhóm, dùng đúng aiClass
        { const st = { pending: 0, doubt: 0, applied: 0 }; gs.forEach(g => { st[groupStatus(g)]++; }); const multi = gs.filter(g => g.views.length > 1).length;
          $('#rvStats').insertAdjacentHTML('beforeend', `<br>🧾 Theo xe: chờ áp dụng <b>${st.pending}</b> · nghi vấn <b class="${st.doubt ? 'scan-warn' : ''}">${st.doubt}</b> · đã áp dụng <b>${st.applied}</b> · xe có nhiều phiếu <b>${multi}</b>`); }
  }

  /*NP:P2-1*/ // GOM NHÓM THEO BIỂN SỐ: lớp trình bày. Mục (it) vẫn theo từng phiếu (scanId + biển số) nên áp dụng / hoàn tác / đồng bộ không đổi.
    const GROUP_EVERY_FILTERS = ['applied', 'match', 'da_kiem', 'img_da'];   // bộ lọc đòi MỌI phiếu của xe cùng thoả; bộ lọc khác chỉ cần 1 phiếu
    const AI_RANK = ['nghi_van', 'loi', 'khoa_thu_cong', 'da_ghi', 'dung', 'chua_kiem_lai'];   // mức khẩn của nhóm (đầu danh sách = khẩn nhất)
    if (!R.groupSel) R.groupSel = new Map();   // khoá nhóm -> id mục (phiếu) đang xem
    const groupKeyOf = (it) => (it && it.bienSo && !it.dupOf) ? it.bienSo : (it ? it.id : '');
    const isPendingItem = (it) => !it.done || !!it.dirty;
    const _byCreated = (a, b) => (a.createdAt || 0) - (b.createdAt || 0) || (a.id < b.id ? -1 : 1);
    // Các mục (phiếu) cùng nhóm với it, theo thứ tự quét (đọc mới từ R.items nên không bị cũ)
    function groupMembers(it) {
      if (!it) return [];
      if (!it.bienSo || it.dupOf) return [it];
      return (R.items || []).filter(x => x.bienSo === it.bienSo && !x.dupOf).sort(_byCreated);
    }
    // views: computeView của mọi mục. Trả mảng nhóm {key, views, rep (phiếu cần xử lý đầu tiên), shown (phiếu đang xem), leadAi (phiếu khẩn nhất theo AI)}
    function buildGroups(views) {
      const by = new Map(), out = [];
      (views || []).forEach(v => {
        const k = groupKeyOf(v.it); let g = by.get(k);
        if (!g) { g = { key: k, views: [] }; by.set(k, g); out.push(g); }
        g.views.push(v);
      });
      out.forEach(g => {
        if (g.views.length > 1) g.views.sort((a, b) => _byCreated(a.it, b.it));
        g.rep = g.views.find(v => isPendingItem(v.it)) || g.views[0];
        const sel = R.groupSel.get(g.key);
        g.shown = g.views.find(v => v.it.id === sel) || g.rep;
        g.leadAi = g.views.reduce((best, v) => AI_RANK.indexOf(aiClass(v.it)) < AI_RANK.indexOf(aiClass(best.it)) ? v : best, g.views[0]);
      });
      R.groups = new Map(out.map(g => [g.key, g]));
      return out;
    }
    // MỘT hàm duy nhất phân loại trạng thái nhóm (hiển thị, thống kê, chân trang)
    function groupStatus(g) {
      if (g.views.some(v => aiClass(v.it) === 'nghi_van')) return 'doubt';
      if (g.views.some(v => isPendingItem(v.it))) return 'pending';
      return 'applied';
    }
    // MỘT hàm duy nhất quyết định nhóm có qua bộ lọc không (bộ lọc AI + bộ lọc chính + người kiểm)
    function groupPasses(g) {
      if (!passesFilter(g.leadAi, 'ai')) return false;
      const f = (v) => passesFilter(v, 'main');
      return GROUP_EVERY_FILTERS.includes(R.filter) ? g.views.every(f) : g.views.some(f);
    }
    // Biểu ngữ «Xe có N phiếu» + dải nút nhảy tới từng phiếu (chỉ khi N ≥ 2)
    function groupBarHtml(it) {
      const mem = groupMembers(it); if (mem.length < 2) return '';
      const e = (s) => escapeHtml(String(s == null ? '' : s)), p2 = (n) => String(n).padStart(2, '0');
      const curIdx = Math.max(0, mem.findIndex(m => m.id === it.id));
      const btns = mem.map((m, k) => {
        const d = m.createdAt ? new Date(m.createdAt) : null, dt = d ? p2(d.getDate()) + '/' + p2(d.getMonth() + 1) : '';
        const sd = m.scanData || {}, st = String(sd.tinhTrangGoc || sd.statusRaw || sd.tinhTrangLabel || '').trim();
        const nm = String(m.sheetLabel || '').trim(), sn = nm.length > 24 ? nm.slice(0, 23) + '…' : nm;
        const txt = 'Phiếu ' + (k + 1) + (sn ? ' · ' + sn : '') + (dt ? ' · quét ' + dt : '') + (st ? ' · «' + st + '»' : '') + (m.done && !m.dirty ? ' ✔' : '');
        return `<button type="button" class="btn ${m.id === it.id ? 'btn-primary' : 'btn-ghost'} btn-sm" data-act="grp-pick" data-id="${e(it.id)}" data-pick="${e(m.id)}" title="Nhảy tới phiếu ${k + 1}: khung ảnh về đúng trang và đúng khung xe">${e(txt)}</button>${(typeof roleSelectHtml === 'function' ? roleSelectHtml(m) : '') /*NP:P3-7*/}`;
      }).join(' ');
      return `<div class="rv-groupbar" style="margin:6px 0;padding:6px 8px;border:1px dashed #f0ad4e;border-radius:6px"><span class="rv-badge warn">🧾 Xe có ${mem.length} phiếu thu thập khác nhau</span> ${btns}<div class="hint">Cột «TỪ PHIẾU SCAN» bên dưới đang là của phiếu ${curIdx + 1}. Bấm nút phiếu khác để xem / đối chiếu phiếu đó.</div></div>`;
    }
    window.ScanGroup = { groupKeyOf, groupMembers, buildGroups, groupStatus, groupPasses, groupBarHtml, AI_RANK };   // cho scan-recheck.js (P4) dùng chung
  /*NP:P2-1-END*/
    function renderReview() {
    syncStickyOffset();
    const scroller = document.querySelector('#scanReviewModal .modal-body'), keepTop = scroller ? scroller.scrollTop : 0;
    const views = R.items.map(computeView);
    renderStats(views); buildCheckerSelect(views); try { renderDecPanel(views); } catch (e) { /* NP:P7-3 không làm hỏng việc vẽ danh sách */ }
    // --- danh sách ---
    const groups = buildGroups(views), list = groups.filter(g => groupPasses(g) && g.views.some(v => matchesSearch(v))).map(g => g.shown);   /*NP:P2-3*/ // mỗi nhóm = 1 thẻ (phiếu đang xem); phần dưới giữ nguyên vì list vẫn là mảng view
    try { decSortList(list); } catch (e) { /* NP:P7-4 sắp xếp theo độ tin cậy (ca nghi nhất trước) khi người dùng chọn */ }
    R.listIds = list.map(v => v.it.id);
    const pages = Math.max(1, Math.ceil(list.length / R.pageSize));
    if (R.page > pages) R.page = pages;
    const slice = list.slice((R.page - 1) * R.pageSize, R.page * R.pageSize);
    // Khung ảnh đang mở mà mục đang xem vừa biến khỏi danh sách (vd. đã áp dụng xong) -> tự chuyển sang mục kế tiếp
    { /*NP:P2-4*/ const pit = R.pane.open && R.items.find(i => i.id === R.pane.id), pg = pit && R.groups.get(groupKeyOf(pit)); if (pg && list.includes(pg.shown) && pg.shown.it.id !== R.pane.id) R.pane.id = pg.shown.it.id; }   // khung ảnh đang ở 1 phiếu của nhóm vẫn còn trong danh sách → bám phiếu đang hiển thị, không nhảy sang xe khác
        if (R.pane.open && !R.listIds.includes(R.pane.id)) {
      const next = slice[0];
      if (next) R.pane.id = next.it.id; else { R.pane.open = false; }
    }
    $('#rvList').innerHTML = slice.length ? slice.map(cardHtml).join('') : '<p class="hint">Không có mục nào trong bộ lọc này.</p>';
    $('#rvPager').innerHTML = pages > 1
      ? `<button type="button" class="btn btn-ghost btn-sm" data-act="page" data-p="${R.page - 1}" ${R.page <= 1 ? 'disabled' : ''}>‹ Trước</button> Trang ${R.page}/${pages} (${list.length} mục) <button type="button" class="btn btn-ghost btn-sm" data-act="page" data-p="${R.page + 1}" ${R.page >= pages ? 'disabled' : ''}>Sau ›</button>`
      : `${list.length} mục`;
    renderFooter(views);
    updateOrphanToolbarBtn();
    renderPane(false);
    if (scroller) scroller.scrollTop = keepTop;   // vẽ lại xong vẫn giữ vị trí đang làm việc
    updateHistoryButtons();
  }

  // Tóm tắt toàn bộ phần SẼ ghi + bản xem trước chi tiết từng thay đổi
  function pendingViews(views) { return views.filter(v => !v.it.done || v.it.dirty); }
  function renderFooter(views) {
    const todo = pendingViews(views || R.items.map(computeView));
    let fApply = 0, fFix = 0, fLater = 0, fSkip = 0, xeApply = 0, orphanPush = 0;
    const lines = [];
    for (const v of todo) {
      const P = escapeHtml(v.it.bienSoRaw);
      if (!v.found) {
        if ((v.it.orphanDecision) === 'apply' && v.it.bienSo) { orphanPush++; lines.push(`<li><b>${P}</b> (phiếu lạ) → thêm 1 <b>hàng mới</b> vào sheet</li>`); }
        continue;
      }
      let has = false;
      v.fields.forEach(f => {
        if (willWrite(f)) {
          has = true; if (f.decision === 'sheetfix') fFix++; else fApply++;
          lines.push(`<li><b>${P}</b> · cột «${escapeHtml(hdr(f.spec.key))}»${f.decision === 'sheetfix' ? ' (sửa Sheet)' : ''}: <del>${escapeHtml(f.dsVal || 'trống')}</del> → <ins>${escapeHtml(f.writeVal || '')}</ins></li>`);
        } else if (f.decision === 'later') fLater++; else if (f.decision === 'skip' && !f.spec.meta) fSkip++;
      });
      if (has) xeApply++;
      const planned = plannedFromScan(v);
      if (prefs.tag && planned.length) lines.push(`<li><b>${P}</b> · cột «Ghi Chú»: thêm dấu nguồn <ins>📷Phiếu dd/mm: ${escapeHtml(planned.map(k => TAG_LABEL[k] || labelOf(k)).join(', '))}</ins></li>`);
      lines.push(`<li class="rv-meta-line"><b>${P}</b> · cột «Phiếu scan», «Kiểm phiếu», «Kết quả đối chiếu phiếu» (luôn ghi)</li>`);
    }
    $('#rvFooterSummary').innerHTML = `Chờ áp dụng: <b>${new Set(todo.map(v => groupKeyOf(v.it))).size}</b> mục · sẽ cập nhật <b>${fApply}</b> trường từ phiếu${fFix ? ` + <b>${fFix}</b> trường Sheet sửa tay` : ''} (${/*NP:P5-4*/ new Set(todo.filter(v => v.found && v.fields.some(f => willWrite(f))).map(v => groupKeyOf(v.it))).size} xe) · để kiểm sau <b>${fLater}</b> · giữ Sheet <b>${fSkip}</b>` + (orphanPush ? ` · phiếu lạ ghi tab riêng <b>${orphanPush}</b>` : '');
    $('#rvPreview').innerHTML = lines.length ? '<ul class="rv-preview-list">' + lines.slice(0, 400).join('') + (lines.length > 400 ? `<li>… và ${lines.length - 400} dòng nữa</li>` : '') + '</ul>' : '<p class="hint">Chưa có thay đổi nào chờ ghi.</p>';
    // #2: ẩn / hiện theo SHOW_APPLY_ALL. Khi false → display:none + không cập nhật text (không còn chữ «(N mục)» ở footer).
    { const btnAll = document.getElementById('btnRvApplyAll');
      if (btnAll) {
        if (SHOW_APPLY_ALL) {
          btnAll.style.display = '';
          btnAll.disabled = R.busy || !todo.length || !state.rawData.length;
          btnAll.textContent = `✅ Áp dụng tất cả (${todo.length} mục)`;
        } else {
          btnAll.style.display = 'none';
        }
      } }
  }

  /* ---- LỊCH SỬ THAO TÁC: «Quay lại bước trước» / «Tới bước sau» ----
     Mỗi thao tác = 1 bước, lưu ảnh chụp mục (item) TRƯỚC/SAU và, nếu có ghi vào Sheet, cả các cột của dòng xe TRƯỚC/SAU
     => quay lại sẽ khôi phục luôn giá trị trên Sheet (qua updateSingleRowFields nên vẫn đồng bộ ngầm). Chỉ giữ trong phiên. */
  const HIST = { undo: [], redo: [], max: 100 };
  const clone = (o) => JSON.parse(JSON.stringify(o));
  const ROW_KEYS = ['trangThaiXe', 'chuXe', 'cccd', 'soDienThoai', 'ghiChu', 'tinhTrangCamKet', 'nguoiThucHien', 'nguoiKiemPhieu', 'phieuScan', 'kiemPhieu', 'ketQuaPhieu', 'trangThaiXeChuaKiem', ...PARTY_ALL_SPECS.map(sp => sp.key)];   // gồm 4 cột Người sử dụng (AH–AK) + 4 cột Người mua để hoàn tác
  // extra = các khóa cột phụ (vd. cột Người mua / Người sử dụng) cần chụp thêm để hoàn tác được
  const rowSnap = (row, extra = []) => row ? Object.fromEntries(ROW_KEYS.concat(extra).map(k => [k, row[k] || ''])) : null;
  const findRow = (rowId) => state.rawData.find(r => r._rowId === rowId);
  const labelOf = (k) => (SPECS.concat(PARTY_ALL_SPECS).find(sp => sp.key === k) || {}).label || (isCustomKey(k) ? (cfDefName(k) || k) : k);
  const cfDefName = (k) => { const d = cfLoadDefs().find(x => x.key === k); return d ? d.header : ''; };
  /*AL:HIST*/ // ===== Nhật ký hành động ↔ ngăn xếp hoàn tác HIST: AI tách khỏi Quay lại, nhãn nút, xung đột, hộp xác nhận 2 bước, lịch sử bền =====
  const AI_SRC = 'AI_KIEM';
  const isAutoSrc = (s) => s === 'AI_KIEM' || s === 'QUY_TAC_TU_DONG' || s === 'DONG_BO';
  const ALCFG = (() => {
    try { return window.ActionLog.mergeConfig(JSON.parse(localStorage.getItem('qlx_alog_cfg') || '{}')); }
    catch (_) { return { maxRecords: 5000, maxDays: 90, toastSeconds: 8, bulkConfirmMin: 5, aiBackUndo: false }; }
  })();
  const ALOG_KEY = 'actionLog';
  let ALOG = null, _alSaveT = 0;
  const DIFF_SKIP = new Set(['updatedAt', 'createdAt', 'imgCheckedAt', 'partyDoneAt', 'recheck', 'aiTag', 'decScore']);
  const LOG_TYPE_RULES = [
    ['GHI_PHIEU_LA', ['phiếu lạ']],
    ['CHON_CA_XE', ['cả xe', 'phiếu đúng', 'sheet đúng', 'dữ liệu từ phiếu', 'google sheet đúng']],
    ['DA_KIEM_ANH', ['đã kiểm', 'đối chiếu ảnh', 'kiểm với ảnh']],
    ['DOI_TRANG_THAI', ['trạng thái']],
    ['CHINH_KHUNG', ['khung']],
    ['KY_CAM_KET', ['cam kết', 'ký']],
    ['XOA_PHIEU_THUA', ['xóa', 'xoá', 'phiếu thừa']],
    ['GAN_PHIEU', ['áp dụng', 'gán', 'biển', 'chuyển', 'tách']]
  ];
  const alPad = (n) => (n < 10 ? '0' : '') + n;
  const alTime = (ts) => { const d = new Date(ts); return alPad(d.getHours()) + ':' + alPad(d.getMinutes()) + ':' + alPad(d.getSeconds()); };
  const ticketInfoOf = (it) => ({ plate: (it && it.bienSoRaw) || '', plateConf: (it && it.scanData && typeof it.scanData.conf === 'number') ? it.scanData.conf : undefined });
  const carsOf = () => (state.rawData || []).map((r) => ({ plate: r.bienSo, vin: r.soKhung, engine: r.soMay, owner: r.chuXe }));

  function alStore() {
    if (!ALOG && window.ActionLog) { ALOG = window.ActionLog.createStore(ALCFG); alLoad(); }
    return ALOG;
  }
  function alSave() {
    clearTimeout(_alSaveT);
    _alSaveT = setTimeout(() => {
      try { if (ALOG && typeof idbSet === 'function') idbSet('actionLog', window.ActionLog.exportJSON(ALOG)).catch(() => {}); } catch (_) { /* bỏ qua */ }
    }, 600);
  }
  async function alLoad() {
    try {
      if (typeof idbGet !== 'function' || !ALOG) return;
      const txt = await idbGet(ALOG_KEY); if (!txt) return;
      window.ActionLog.importJSON(ALOG, typeof txt === 'string' ? txt : JSON.stringify(txt));
      window.ActionLog.prune(ALOG);
    } catch (_) { /* nhật ký cũ hỏng: bỏ qua, vẫn ghi mới */ }
  }

  function logType(e) {
    const AL = window.ActionLog;
    if (e && e.type && AL && AL.TYPE_LABEL[e.type]) return e.type;
    const l = String((e && e.label) || '').toLowerCase();
    for (const rule of LOG_TYPE_RULES) { if (rule[1].some((k) => l.indexOf(k) >= 0)) return rule[0]; }
    return 'SUA_TRUONG';
  }

  // So 2 bản chụp mục: trả [{path, before, after}] (trường lồng 1 cấp được tách: decisions.chuXe …)
  function diffItem(a, b) {
    const out = [], A = a || {}, B = b || {};
    const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
    const nz = (v) => (v === undefined ? null : v);
    const same = (x, y) => JSON.stringify(nz(x)) === JSON.stringify(nz(y));
    new Set(Object.keys(A).concat(Object.keys(B))).forEach((k) => {
      if (DIFF_SKIP.has(k)) return;
      const x = A[k], y = B[k];
      if (same(x, y)) return;
      if (isObj(x) || isObj(y)) {
        new Set(Object.keys(isObj(x) ? x : {}).concat(Object.keys(isObj(y) ? y : {}))).forEach((s) => {
          const xv = isObj(x) ? x[s] : undefined, yv = isObj(y) ? y[s] : undefined;
          if (!same(xv, yv)) out.push({ path: k + '.' + s, before: nz(xv), after: nz(yv) });
        });
      } else out.push({ path: k, before: nz(x), after: nz(y) });
    });
    return out;
  }

  // Mỗi bước HIST → 1 bản ghi nhật ký (nhiều phiếu → mỗi phiếu 1 bản ghi, chung batchId = id bước HIST)
  function logPush(e) {
    const AL = window.ActionLog, st = alStore(); if (!AL || !st || !e) return;
    try {
      const PG = window.PlateGuard, type = logType(e), src = e.source || 'NGUOI_DUNG';
      const mk = (c, id, batchId) => {
        const it = c.after || c.before || {}, key = String(c.id || it.id || '?').replace(/\./g, '_');
        const ch = diffItem(c.before, c.after).map((d) => ({ path: key + '.' + d.path, before: d.before, after: d.after }));
        const rb = c.rowBefore || {}, ra = c.rowAfter || {};
        Object.keys(Object.assign({}, rb, ra)).forEach((k) => {
          const x = rb[k] === undefined ? null : rb[k], y = ra[k] === undefined ? null : ra[k];
          if (JSON.stringify(x) !== JSON.stringify(y)) ch.push({ path: 'row' + (c.rowId || '') + '.' + k, before: x, after: y });
        });
        const fromCar = String((c.before && c.before.bienSo) || ''), toCar = String((c.after && c.after.bienSo) || '');
        const tp = String(it.bienSoRaw || ''), sd = it.scanData || {};
        let bad = false;
        if (PG && toCar && tp) bad = PG.comparePlates(toCar, tp, { conf: typeof sd.conf === 'number' ? sd.conf : undefined }).level === 'DIFFERENT';
        AL.append(st, { id: id, ts: e.ts, source: src, actor: e.actor, type: type, ticketId: String(it.scanId || '').slice(0, 8), fileName: it.sheetLabel || '',
          ticketPlate: tp, fromCar: fromCar, toCar: toCar, changes: ch, batchId: batchId, plateMismatch: bad, linkedTo: e.linkedTo || null, reason: e.label || '',
          extra: { itemId: c.id || it.id || '', sheet: !!(c.rowBefore || c.rowAfter), label: e.label || '' } });
      };
      const cs = e.changes || [];
      if (cs.length <= 1) mk(cs[0] || {}, e.id, null);
      else cs.forEach((c, i) => mk(c, e.id + '#' + i, e.id));
      AL.prune(st); alSave();
    } catch (err) { console.warn('[scan-review] ghi nhật ký lỗi', err); }
  }

  // Quay lại / Tới bước sau mặc định chỉ đi qua bước của NGƯỜI DÙNG; bật HIST.aiBack mới đi qua cả bước AI / quy tắc tự động
  const histPick = (list) => { for (let i = list.length - 1; i >= 0; i--) { if (HIST.aiBack || !isAutoSrc(list[i].source)) return i; } return -1; };

  function histDesc(e) {
    const cs = (e && e.changes) || [], c = cs[0] || {}, it = c.after || c.before || {};
    const parts = [String((e && e.label) || '')];
    if (cs.length > 1) parts.push(cs.length + ' phiếu');
    else { const code = String(it.scanId || '').slice(0, 8); if (code) parts.push(code); if (it.bienSoRaw) parts.push(it.bienSoRaw); }
    parts.push(alTime((e && e.ts) || Date.now()));
    return parts.filter(Boolean).join(' · ');
  }

  // Phiếu đã bị thao tác sau đổi kể từ bước này → danh sách mô tả xung đột
  function histConflicts(e, dir) {
    const out = [], list = dir < 0 ? HIST.undo : HIST.redo, i0 = list.indexOf(e);
    (e.changes || []).forEach((c) => {
      const want = dir < 0 ? c.after : c.before, cur = (R.items || []).find((x) => x.id === c.id);
      if (!want || !cur || !diffItem(want, cur).length) return;
      let by = null;
      if (dir < 0) for (let j = i0 + 1; j < list.length && !by; j++) { if (list[j].changes.some((x) => x.id === c.id)) by = list[j]; }
      out.push('phiếu ' + String(cur.scanId || '').slice(0, 8) + ' · ' + (cur.bienSoRaw || '') + (by ? ' — đã bị đổi bởi ' + histDesc(by) : ' — đã bị đổi'));
    });
    return out;
  }
  async function histConfirm(e, dir) {
    const sheet = (e.changes || []).some((c) => c.rowBefore || c.rowAfter), conf = histConflicts(e, dir);
    if (!sheet && !conf.length) return true;
    let msg = (dir < 0 ? 'Hoàn tác: ' : 'Làm lại: ') + histDesc(e) + '\n';
    if (sheet) msg += '\n• Bước này đã ghi lên Google Sheet: app sẽ GHI LẠI giá trị cũ vào các ô đó (đẩy ngầm qua hàng đợi đồng bộ).';
    if (conf.length) msg += '\n• ' + conf.length + ' phiếu đã bị đổi sau bước này:\n' + conf.slice(0, 6).map((x) => '   – ' + x).join('\n') + '\n   OK = đặt về giá trị của bước này (ghi đè thay đổi mới). Huỷ = giữ nguyên.';
    return window.confirm(msg);
  }

  // «Quay lại trạng thái trước mục này»: đảo mọi bước từ mục đó đến nay (mới → cũ), có danh sách xem trước
  async function histRestoreTo(hid) {
    const idx = HIST.undo.findIndex((x) => x.id === hid); if (idx < 0) return;
    const list = HIST.undo.slice(idx).reverse();
    const txt = list.slice(0, 15).map((x) => '• ' + histDesc(x)).join('\n') + (list.length > 15 ? '\n… và ' + (list.length - 15) + ' bước nữa' : '');
    if (!window.confirm('Quay lại trạng thái TRƯỚC mục này sẽ đảo ' + list.length + ' thao tác (mới → cũ):\n' + txt + '\n\nTiếp tục?')) return;
    for (let i = HIST.undo.length - 1; i >= idx; i--) { const x = HIST.undo[i]; if (!x) break; await stepHistory(-1, x.id, { noConfirm: true }); }
  }
  // «Sửa lại thành…»: hoàn tác mục, rồi thao tác kế tiếp của người dùng được ghi là SUA_LAI liên kết tới mục gốc (record() đọc HIST.linkNext)
  async function histAmend(hid) {
    const e = HIST.undo.find((x) => x.id === hid);
    if (!e) { toast('Chỉ sửa lại được thao tác của phiên đang mở.', true); return; }
    const c = e.changes[0] || {}, itemId = c.id || (c.before && c.before.id);
    await stepHistory(-1, hid);
    if (HIST.redo.indexOf(e) < 0) return;
    HIST.linkNext = hid;
    setTimeout(() => { if (HIST.linkNext === hid) HIST.linkNext = null; }, 300000);
    if (itemId) { try { await goToItem(itemId, true); } catch (_) { /* bỏ qua */ } }
    toast('Đã hoàn tác mục này. Hãy chọn lại xe đích / trạng thái / trường: thao tác kế tiếp sẽ được ghi là «Sửa lại» và liên kết tới mục gốc.');
  }

  function showUndoBar(text, label, fn) {
    let b = document.getElementById('rvUndoBar');
    if (!b) {
      b = document.createElement('div'); b.id = 'rvUndoBar';
      b.style.cssText = 'position:fixed;left:50%;bottom:18px;transform:translateX(-50%);z-index:100001;background:#0f172a;color:#fff;border-radius:8px;padding:8px 12px;font-size:13px;display:none;gap:10px;align-items:center;box-shadow:0 4px 18px rgba(0,0,0,.35);max-width:92vw';
      document.body.appendChild(b);
    }
    clearTimeout(showUndoBar._t);
    b.innerHTML = '';
    const sp = document.createElement('span'); sp.textContent = text;
    const bt = document.createElement('button'); bt.type = 'button'; bt.className = 'btn btn-secondary btn-sm'; bt.textContent = label;
    const x = document.createElement('button'); x.type = 'button'; x.className = 'btn btn-ghost btn-sm'; x.textContent = '✕'; x.title = 'Ẩn';
    const hide = () => { b.style.display = 'none'; };
    bt.addEventListener('click', () => { hide(); try { Promise.resolve(fn()).catch(() => {}); } catch (_) { /* bỏ qua */ } });
    x.addEventListener('click', hide);
    b.appendChild(sp); b.appendChild(bt); b.appendChild(x); b.style.display = 'flex';
    showUndoBar._t = setTimeout(hide, Math.max(2, Number(ALCFG.toastSeconds) || 8) * 1000);
  }

  // Hộp xác nhận: bước 1 nút mặc định (có focus) là Huỷ; needType = thêm bước 2 gõ GHI
  function gateDialog(title, bodyHtml, needType) {
    return new Promise((resolve) => {
      const ov = document.createElement('div');
      ov.style.cssText = 'position:fixed;inset:0;z-index:100002;background:rgba(0,0,0,.5);display:flex;align-items:center;justify-content:center;padding:16px';
      ov.innerHTML = '<div style="background:#fff;color:#111;max-width:580px;width:100%;border-radius:10px;padding:16px;font-size:14px;line-height:1.5;max-height:85vh;overflow:auto;box-shadow:0 8px 30px rgba(0,0,0,.4)">' +
        '<div style="font-weight:700;margin-bottom:8px;color:' + (needType ? '#b91c1c' : '#111') + '">' + title + '</div><div class="rvg-body">' + bodyHtml + '</div>' +
        '<div class="rvg-act" style="display:flex;gap:8px;margin-top:12px;justify-content:flex-end"></div></div>';
      document.body.appendChild(ov);
      const act = ov.querySelector('.rvg-act'), body = ov.querySelector('.rvg-body');
      const done = (v) => { document.removeEventListener('keydown', onKey, true); ov.remove(); resolve(v); };
      const onKey = (ev) => { if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); done(false); } };
      document.addEventListener('keydown', onKey, true);
      const btn = (label, cls, fn) => { const b = document.createElement('button'); b.type = 'button'; b.className = 'btn ' + cls + ' btn-sm'; b.textContent = label; b.addEventListener('click', fn); act.appendChild(b); return b; };
      const step2 = () => {
        body.innerHTML = '<div>Bước 2/2: để chắc chắn, gõ GHI rồi bấm «Xác nhận».</div><input type="text" class="rv-edit rvg-in" style="margin-top:6px;width:120px" autocomplete="off">';
        act.innerHTML = '';
        const cancel = btn('Huỷ', 'btn-primary', () => done(false));
        const okb = btn('Xác nhận', 'btn-secondary', () => done(true)); okb.disabled = true;
        const inp = body.querySelector('.rvg-in');
        inp.addEventListener('input', () => { okb.disabled = inp.value.trim().toUpperCase() !== 'GHI'; });
        cancel.focus();
      };
      const cancel1 = btn('Huỷ', 'btn-primary', () => done(false));
      btn(needType ? 'Tiếp tục…' : 'Áp dụng', 'btn-secondary', needType ? step2 : () => done(true));
      cancel1.focus();
    });
  }

  // Chặn TRƯỚC khi áp dụng / gán / ghi phiếu lạ: biển trên phiếu ≠ biển xe đích → hộp 2 bước; từ bulkConfirmMin phiếu → bắt buộc xác nhận kèm danh sách
  async function plateGate(vs) {
    const PG = window.PlateGuard;
    if (!PG || !vs || !vs.length) return true;
    const bad = [];
    vs.forEach((v) => {
      if (!v || !v.found || !v.row) return;
      const g = PG.guardApply(ticketInfoOf(v.it), v.row.bienSo, {});
      if (g.needConfirm) bad.push({ it: v.it, row: v.row, ticketPlate: ticketInfoOf(v.it).plate });
    });
    const bulk = vs.length >= (Number(ALCFG.bulkConfirmMin) || 5);
    if (!bad.length && !bulk) return true;
    const cars = (bad.length && bad.length <= 5) ? carsOf() : null;
    const lines = [];
    bad.slice(0, 8).forEach((b) => {
      const sd = b.it.scanData || {};
      let s = '<b>Biển trên phiếu: ' + escapeHtml(b.ticketPlate) + ' ≠ biển xe: ' + escapeHtml(b.row.bienSo) + '</b> · phiếu ' + escapeHtml(String(b.it.scanId || '').slice(0, 8));
      if (cars) {
        const sg = PG.suggestCars({ plate: b.ticketPlate, plateConf: ticketInfoOf(b.it).plateConf, vin: sd.soKhung, engine: sd.soMay, owner: sd.tenDKX || sd.chuXe || sd.chuPhieu }, cars).filter((x) => String(x.plate) !== String(b.row.bienSo))[0];
        s += sg ? ' — xe đề xuất: <b>' + escapeHtml(sg.plate) + '</b> (' + escapeHtml(sg.reasons.join(', ')) + ')' : ' — chưa có xe này trong Sheet: có thể dùng «Ghi phiếu lạ (AL–AP)»';
      }
      lines.push('<li>' + s + '</li>');
    });
    let html = '';
    if (bad.length) html += '<div>' + bad.length + ' phiếu có biển ghi trên phiếu KHÁC biển xe đích. Trùng tên chủ không đủ để gán: một người có thể có nhiều xe.</div><ul style="margin:6px 0 0 18px">' + lines.join('') + '</ul>';
    if (bulk) {
      html += '<div style="margin-top:8px">Áp dụng cho <b>' + vs.length + '</b> phiếu:</div><ul style="margin:4px 0 0 18px">' +
        vs.slice(0, 12).map((v) => '<li>' + escapeHtml((v.row && v.row.bienSo) || v.it.bienSoRaw || '(chưa có biển)') + ' · phiếu ' + escapeHtml(String(v.it.scanId || '').slice(0, 8)) + '</li>').join('') + (vs.length > 12 ? '<li>… và ' + (vs.length - 12) + ' phiếu nữa</li>' : '') + '</ul>';
    }
    return gateDialog(bad.length ? '⚠ Biển trên phiếu khác biển xe đích' : 'Xác nhận áp dụng hàng loạt', html, bad.length > 0);
  }

  // Chỉ đọc: liệt kê phiếu có biển trên phiếu ≠ biển xe đã gán (cho Lịch sử → «Quét biển phiếu ≠ biển xe»)
  function plateMismatchScan() {
    const PG = window.PlateGuard; if (!PG) return [];
    const tickets = [], by = new Map();
    (R.items || []).forEach((it) => {
      const row = it.bienSo ? (dsIndex().get(it.bienSo) || [])[0] : null; if (!row) return;
      const ti = ticketInfoOf(it);
      tickets.push({ id: it.id, fileName: it.sheetLabel, plate: ti.plate, plateConf: ti.plateConf, carPlate: row.bienSo }); by.set(it.id, it);
    });
    return PG.scanMismatches(tickets).map((m) => ({ id: m.id, scanId: String((by.get(m.id) || {}).scanId || '').slice(0, 8), message: m.message }));
  }

  // «Tách phiếu khỏi xe này» / «Chuyển sang xe khác»: dùng lại onEditPlate (đã lo recomputeLink, lịch sử, cờ nhiều phiếu của xe cũ)
  async function plateMoveAct(act, it) {
    const PG = window.PlateGuard, n1 = (s) => String(s || '').toUpperCase().replace(/[^0-9A-Z]/g, '');
    if (act === 'plate-split') {
      const p = String(window.prompt('Tách phiếu khỏi xe ' + (it.bienSoRaw || '') + '.\nNhập biển số GHI TRÊN PHIẾU này (phiếu thành phiếu của biển đó, hoặc phiếu lạ nếu Sheet chưa có):', '') || '').trim();
      if (!p) return;
      if (n1(p) === n1(it.bienSo)) { toast('Biển nhập trùng biển xe hiện tại, không có gì để tách.', true); return; }
      await onEditPlate(it, p);
      toast('Đã tách phiếu sang biển ' + p + '. Mở «Lịch sử» để hoàn tác nếu nhầm.');
      return;
    }
    const sd = it.scanData || {}, ti = ticketInfoOf(it);
    const sg = PG ? PG.suggestCars({ plate: ti.plate, plateConf: ti.plateConf, vin: sd.soKhung, engine: sd.soMay, owner: sd.tenDKX || sd.chuXe || sd.chuPhieu }, carsOf()).filter((x) => n1(x.plate) !== n1(it.bienSo)).slice(0, 5) : [];
    const msg = 'Chuyển phiếu sang xe khác.\n' + (sg.length ? 'Gợi ý (điểm cao → thấp):\n' + sg.map((x, i) => (i + 1) + '. ' + x.plate + ' — ' + x.reasons.join(', ')).join('\n') + '\n' : 'Không thấy xe gợi ý trong Sheet.\n') +
      'Nhập biển số xe đích (để trống = huỷ). Chưa có trong Sheet: phiếu thành phiếu lạ, rồi bấm «Ghi phiếu lạ (AL–AP)».';
    const p = String(window.prompt(msg, sg[0] ? sg[0].plate : '') || '').trim();
    if (!p) return;
    if (n1(p) === n1(it.bienSo)) { toast('Xe đích trùng xe hiện tại.', true); return; }
    await onEditPlate(it, p);
    toast('Đã chuyển phiếu sang biển ' + p + '. Mở «Lịch sử» để hoàn tác nếu nhầm.');
  }

  function ensureHistUi() {
    alStore();
    if (document.getElementById('rvHistWrap')) return;
    const r = $('#rvRedo'); if (!r || !r.parentNode) return;
    const w = document.createElement('span'); w.id = 'rvHistWrap';
    w.style.cssText = 'display:inline-flex;flex-direction:column;vertical-align:top;gap:2px;margin-left:6px;max-width:460px';
    const row = document.createElement('span'); row.style.cssText = 'display:inline-flex;flex-wrap:wrap;gap:4px;align-items:center';
    row.innerHTML = '<button type="button" class="btn btn-ghost btn-sm" id="rvHistBtn" title="Lịch sử thao tác (Alt+H)">🕘 Lịch sử <span id="rvHistBadge" style="display:none;background:#dc2626;color:#fff;border-radius:8px;padding:0 5px;font-size:11px"></span></button>' +
      '<button type="button" class="btn btn-ghost btn-sm" id="rvHistMine" title="Mở Lịch sử đã lọc: chỉ của tôi, 30 phút qua">Thao tác gần đây của tôi</button>' +
      '<label class="chk-inline" title="Mặc định Quay lại chỉ đảo thao tác của bạn; bật để đảo cả bước của AI kiểm / quy tắc tự động"><input type="checkbox" id="rvHistAi"> Quay lại cả bước của AI</label>';
    const info = document.createElement('span'); info.id = 'rvHistInfo'; info.className = 'hint'; info.style.cssText = 'font-size:11px;line-height:1.3';
    w.appendChild(row); w.appendChild(info);
    r.insertAdjacentElement('afterend', w);
    row.addEventListener('click', (ev) => {
      const b = ev.target.closest('button'); if (!b) return;
      const H = window.ScanHistoryUI; if (!H) { toast('Chưa nạp scan-history-ui.js.', true); return; }
      if (b.id === 'rvHistBtn') H.toggle(); else if (b.id === 'rvHistMine') H.openMine();
    });
    row.querySelector('#rvHistAi').addEventListener('change', (ev) => { HIST.aiBack = !!ev.target.checked; updateHistoryButtons(); });
  }

  const HISTORY_API = {
    log: alStore, save: alSave, me: () => prefs.assignee || '',
    has: (id) => HIST.undo.some((x) => x.id === id),
    undoById: (id) => stepHistory(-1, id),
    restoreTo: (id) => histRestoreTo(id),
    amend: (id) => histAmend(id),
    // Dựng bản ghi «ước lượng» cho thao tác cũ chưa có nhật ký (chỉ đọc dữ liệu có sẵn)
    estimate: () => {
      const HE = window.HistoryEstimate, st = alStore();
      if (!HE || !st) return { added: 0, skipped: 0 };
      const r = HE.estimateRecords(R.items || [], { store: st, PG: window.PlateGuard });
      r.records.forEach((x) => window.ActionLog.append(st, x));
      if (r.records.length) alSave();
      return { added: r.records.length, skipped: r.skipped };
    }
  };
  /*AL:HIST-END*/

  function updateHistoryButtons() {
    const u = $('#rvUndo'), r = $('#rvRedo'); if (!u || !r) return;
    ensureHistUi();
    const iu = histPick(HIST.undo), ir = histPick(HIST.redo);
    const lu = iu >= 0 ? HIST.undo[iu] : null, lr = ir >= 0 ? HIST.redo[ir] : null;
    u.disabled = R.busy || !lu; r.disabled = R.busy || !lr;
    u.title = lu ? 'Hoàn tác: ' + histDesc(lu) : 'Chưa có bước nào của bạn để quay lại';
    r.title = lr ? 'Làm lại: ' + histDesc(lr) : 'Chưa có bước nào để tới';
    const info = document.getElementById('rvHistInfo');
    if (info) info.textContent = (lu ? '↶ Sắp hoàn tác: ' + histDesc(lu) : '↶ Không có bước để quay lại') + (lr ? '  ·  ↷ Sắp làm lại: ' + histDesc(lr) : '');
    const badge = document.getElementById('rvHistBadge');
    if (badge) { const n = (ALOG && window.ActionLog) ? window.ActionLog.pendingQueue(ALOG).length : 0; badge.textContent = n ? String(n) : ''; badge.style.display = n ? '' : 'none'; }
  }
  function record(label, changes, meta) {   // meta = { source, type } — scan-recheck.js luôn truyền source 'AI_KIEM'
    const real = changes.filter(c => JSON.stringify(c.before) !== JSON.stringify(c.after) || (c.rowBefore && JSON.stringify(c.rowBefore) !== JSON.stringify(c.rowAfter)));
    if (!real.length) return;
    const source = (meta && meta.source) || 'NGUOI_DUNG';
    const e = { id: 'h' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6), ts: Date.now(), label, changes: real, source, actor: prefs.assignee || '', type: (meta && meta.type) || '', linkedTo: null };
    if (HIST.linkNext) { e.linkedTo = HIST.linkNext; e.type = 'SUA_LAI'; HIST.linkNext = null; }
    HIST.undo.push(e);
    if (HIST.undo.length > HIST.max) { const k = HIST.undo.findIndex(x => isAutoSrc(x.source)); HIST.undo.splice(k >= 0 ? k : 0, 1); }   // đầy thì bỏ bước AI trước, không đẩy bước người dùng ra
    if (!isAutoSrc(source)) HIST.redo.length = 0;   // bước AI nền KHÔNG được xoá «Tới bước sau» của người dùng
    logPush(e); updateHistoryButtons();
    if (!isAutoSrc(source) && prefs.quick && /^(Áp dụng|«Phiếu đúng»|«Sheet đúng»|«Dữ liệu từ phiếu scan đúng»|«Google Sheet đúng»)/.test(label)) showUndoBar('Đã áp dụng: ' + histDesc(e), 'Hoàn tác', () => stepHistory(-1, e.id));
  }
  // Chạy 1 thao tác sửa mục và ghi thành 1 bước lịch sử
  async function track(it, label, fn) { const before = clone(it); await fn(); record(label, [{ id: it.id, before, after: clone(it) }]); }
  async function stepHistory(dir, pickId, opts) {          // dir = -1: quay lại · +1: tới · pickId: hoàn tác đúng mục này
    if (R.busy) return;
    opts = opts || {};
    const from = dir < 0 ? HIST.undo : HIST.redo, to = dir < 0 ? HIST.redo : HIST.undo;
    const idx = pickId ? from.findIndex(x => x.id === pickId) : histPick(from);
    if (idx < 0) return;
    const e = from[idx];
    if (!opts.noConfirm && !(await histConfirm(e, dir))) return;
    from.splice(idx, 1);
    R.busy = true; updateHistoryButtons();
    try {
      for (const c of e.changes) {
        const item = dir < 0 ? c.before : c.after, other = dir < 0 ? c.after : c.before, rowState = dir < 0 ? c.rowBefore : c.rowAfter;
        if (rowState && c.rowId) {
          const row = findRow(c.rowId), api = window.SyncQueueAPI;
          if (row) {
            // giá trị còn CHỜ GỬI bị đảo thì huỷ khỏi hàng đợi; đã gửi rồi thì ghi lại giá trị đích lên Sheet
            const write = () => updateSingleRowFields(row, rowState);
            if (api && api.cancelByRow && window.SyncJournal) await api.cancelByRow(c.rowId, window.SyncJournal.revertPairs(dir < 0 ? c.rowAfter : c.rowBefore, rowState), write);
            else await write();
          }
        }
        // before/after = null khi bước đó là «thêm phiếu thiếu» (before null) hoặc «xóa phiếu thừa» (after null)
        // Hoàn tác / làm lại là MỘT LẦN SỬA MỚI: đóng dấu updatedAt = bây giờ, nếu không bản cũ sẽ thua bản đã đẩy lên Drive và bị máy khác đè lại
        if (item) { const ci = clone(item); ci.updatedAt = Date.now(); await DB.dbPut(ST_ITEMS, ci); }
        else if (other) { await DB.dbDelete(ST_ITEMS, other.id); if (window.ScanSync && ScanSync.noteItemDeleted) await ScanSync.noteItemDeleted(other.scanId, other.id); }
        S.emit('itemsChanged', { scanId: (item || other).scanId });
        if (c.before) await recomputeLink(c.before.bienSo);
        if (c.after) await recomputeLink(c.after.bienSo);
      }
      to.push(e);
      logPush({ id: 'u' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5), ts: Date.now(), source: 'NGUOI_DUNG', actor: prefs.assignee || '',
        label: (dir < 0 ? 'Hoàn tác: ' : 'Làm lại: ') + e.label, type: dir < 0 ? 'HOAN_TAC' : 'LAM_LAI',
        changes: dir < 0 ? e.changes.map(c => ({ id: c.id, before: c.after, after: c.before, rowId: c.rowId, rowBefore: c.rowAfter, rowAfter: c.rowBefore })) : e.changes });
    } catch (err) { from.splice(idx, 0, e); toast('Không hoàn tác được: ' + (err.message || err), true); }
    finally { R.busy = false; }
    R.items = (await DB.dbGetAll(ST_ITEMS)).map(normItem);
    renderReview(); refreshMainTable(); updateHistoryButtons();
    showUndoBar((dir < 0 ? '↶ Đã quay lại bước: ' : '↷ Đã làm lại bước: ') + histDesc(e), dir < 0 ? 'Làm lại' : 'Quay lại', () => stepHistory(-dir, e.id, { noConfirm: true }));
  }

  // pre (tùy chọn) = { [itemId]: bản chụp mục TRƯỚC thao tác chọn nguồn } để gộp "chọn + áp dụng" thành 1 bước lịch sử
  async function applyViews(vs, label, onlyKeys, pre, opts) {
    if (!(opts && (opts.guarded || opts.aiTag || opts.auto)) && !(await plateGate(vs))) return;   // «Áp dụng xe này», áp dụng hàng loạt, áp dụng riêng trường
    R.busy = true; renderFooter(); updateHistoryButtons();
    let ok = 0, writes = 0, orphanRes = null;
    const orphans = vs.filter(v => !v.found);
    const founds = vs.filter(v => v.found);
    const changes = [];
    try {
      for (const v of founds) {
        const before = (pre && pre[v.it.id]) || clone(v.it), rowBefore = rowSnap(v.row, v.fields.map(f => f.spec.key));
        if (onlyKeys && !(opts && opts.aiTag)) lockUser(v.it, onlyKeys);   // «Áp dụng riêng trường» = người dùng xác nhận → khóa
        const r = await applyFoundItem(v, onlyKeys, opts);
        changes.push({ id: v.it.id, before, after: clone(v.it), rowId: v.row._rowId, rowBefore, rowAfter: rowSnap(v.row, v.fields.map(f => f.spec.key)) });
        writes += r.writes; ok++;
        if (ok % 10 === 0) { $('#rvFooterSummary').textContent = `${label}… ${ok}/${founds.length}`; await S.yieldToUi(); } // chạy ngầm, nhường UI
      }
      if (orphans.length) {
        const olds = orphans.map(v => clone(v.it));
        orphanRes = await applyOrphanItems(orphans);
        orphans.forEach((v, i) => changes.push({ id: v.it.id, before: olds[i], after: clone(v.it) }));
      }
    } finally { R.busy = false; }
    record(onlyKeys ? 'Áp dụng riêng 1 trường' : (vs.length === 1 ? 'Áp dụng xe ' + (vs[0].it.bienSoRaw || '') : `Áp dụng ${vs.length} mục`), changes,
      { source: (opts && opts.auto) ? 'QUY_TAC_TU_DONG' : ((opts && opts.aiTag) ? AI_SRC : (vs.length > 1 ? 'HANG_LOAT' : 'NGUOI_DUNG')) });
    R.items = (await DB.dbGetAll(ST_ITEMS)).map(normItem);
    // Thông báo TRUNG THỰC: phiếu lạ ghi lỗi / chưa ghi thì báo ĐỎ, không nói «đã áp dụng»
    const parts = [];
    if (ok) parts.push(`Đã áp dụng ${ok} xe (${writes} trường cập nhật)` + (isWriteConnected() ? ', đang đồng bộ ngầm lên Google Sheet' : ', mới lưu trên máy'));
    if (orphanRes && orphanRes.pushed) parts.push(`Đã ghi ${orphanRes.pushed} phiếu lạ (hàng mới, AL–AP + cột liên quan) của sheet${orphanRes.sheet ? ' «' + orphanRes.sheet + '»' : ''}`);
    if (orphanRes && orphanRes.failed) parts.push(`CHƯA ghi được ${orphanRes.failed} phiếu lạ lên Sheet: ${orphanRes.error}`);
    if (orphanRes && orphanRes.notes.length) parts.push(orphanRes.notes.join('; '));
    if (!parts.length) parts.push('Không có gì để áp dụng.');
    const orphanProblem = !!orphanRes && (orphanRes.failed > 0 || (!orphanRes.pushed && orphanRes.notes.length > 0));
    toast(parts.join('. ') + '.', orphanProblem);
    if (orphanProblem) { clearTimeout(toast._t); toast._t = setTimeout(() => { const el = $('#toast'); if (el) el.classList.add('hidden'); }, 12000); }   // lỗi hiển thị lâu hơn để kịp đọc
    renderReview();
    refreshMainTable();
    updateHistoryButtons();
  }

  /* ---- Chỉnh sửa tại chỗ: vẽ lại thẻ SAU một nhịp ngắn ----
     (vẽ lại ngay sẽ làm mất cú click vào nút nằm cùng thẻ: ô nhập mất focus -> "change" chạy giữa mousedown và mouseup) */
  const _rrTimers = new Map();
  function scheduleRerender(it, delay = 250) {
    clearTimeout(_rrTimers.get(it.id));
    _rrTimers.set(it.id, setTimeout(() => rerenderCard(it), delay));
  }
  function rerenderCard(it) {
    const card = document.querySelector(`.rv-card[data-id="${CSS.escape(it.id)}"]`);
    if (card) {
      // Giữ focus ở ô đang nhập (nếu có) sau khi vẽ lại
      const a = document.activeElement;
      const keep = (a && a.dataset && a.dataset.act && a.dataset.id === it.id && a.dataset.field) ? `[data-act="${a.dataset.act}"][data-field="${a.dataset.field}"]` : null;
      card.outerHTML = cardHtml(computeView(it));
      if (keep) { const n = document.querySelector(`.rv-card[data-id="${CSS.escape(it.id)}"] ${keep}`); if (n) n.focus(); }
    }
    renderFooter(); renderStats(R.items.map(computeView)); refreshPaneActions();
  }
  async function persistEdit(it) { it.dirty = it.dirty || it.done; await saveItem(it); }

  // Sửa giá trị BÊN PHIẾU (đọc ảnh thấy khác máy đọc)
  async function onEditScan(it, key, raw) {
    let val = String(raw || '').trim();
    if (val === ADD_NEW) { // chọn "+ Thêm người mới..." ở ô Người kiểm phiếu
      const added = typeof addAssigneeToList === 'function' ? addAssigneeToList(window.prompt('Nhập tên người kiểm phiếu mới:')) : '';
      val = added || '';
    }
    if (val === ADD_STATUS) {              // chọn "+ Thêm Trạng thái mới..." -> bổ sung vào danh sách Trạng thái xe
      val = addStatus(window.prompt('Nhập Trạng thái xe mới (sẽ có trong danh sách chọn ở trang chủ):', scanStatus(it))) || '';
      if (!val) { scheduleRerender(it, 0); return; }
    }
    await track(it, `Sửa «${labelOf(key)}» bên phiếu`, async () => {
      const base = key === 'nguoiKiemPhieu' ? (prefs.assignee || '') : (PARTY_BY_KEY[key] ? userDefault(it, key) : (isCustomKey(key) ? ((customByKey(it, key) || {}).value || '') : (it.scanData[key] || '')));
      if (val === base) delete it.edits[key]; else it.edits[key] = val;
      // Sửa xong: còn khác Sheet -> chọn nguồn = phiếu (người dùng đã chủ động sửa); đã khớp -> bỏ quyết định cũ
      const f = computeView(it).fields.find(x => x.spec.key === key);
      if (f && isActionable(f.state) && (key in it.edits)) { it.decisions[key] = 'apply'; it.source[key] = 'scan'; }
      else if (f && !isActionable(f.state)) { delete it.decisions[key]; delete it.source[key]; }
      await persistEdit(it);
    });
    scheduleRerender(it, val === ADD_NEW ? 0 : 250);
  }
  // Sửa giá trị BÊN SHEET ngay tại chỗ (Sheet gõ sai) -> ghi giá trị đã sửa lên Sheet khi áp dụng
  async function onEditSheet(it, key, raw) {
    const v = computeView(it); if (!v.row) return;
    let val = String(raw || '').trim(); const orig = sheetVal(v.row, key, it);
    if (val === ADD_STATUS) { val = addStatus(window.prompt('Nhập Trạng thái xe mới:')) || ''; if (!val) { scheduleRerender(it, 0); return; } }
    await track(it, `Sửa «${labelOf(key)}» bên Sheet`, async () => {
      if (val === orig) { delete it.sheetEdits[key]; if (it.decisions[key] === 'sheetfix') delete it.decisions[key]; if (it.source[key] === 'sheet') delete it.source[key]; }
      else { it.sheetEdits[key] = val; it.decisions[key] = 'sheetfix'; it.source[key] = 'sheet'; }
      await persistEdit(it);
    });
    scheduleRerender(it);
  }

  const isWriteConnectedOrLocal = () => state.rawData.length > 0; // local-first: vẫn áp dụng được khi chưa nối Sheet 2 chiều
  // Chạy thao tác chọn nguồn rồi (nếu bật «Xác nhận nhanh») áp dụng luôn; cả hai gộp thành 1 bước lịch sử.
  async function mutateThenMaybeApply(it, label, onlyKeys, fn, force) {   // force = true: ghi NGAY dù ô «áp dụng ngay» đang tắt
    const before = clone(it);
    const direct = (force || prefs.quick) && isWriteConnectedOrLocal();
    // Chặn TRƯỚC khi đổi/lưu bất cứ thứ gì (gán phiếu, cờ «Đã kiểm với ảnh», lựa chọn «Cả xe», khoá): biển phiếu ≠ biển xe thì phải qua hộp 2 bước
    if (direct && !(await plateGate([computeView(it)]))) { rerenderCard(it); return; }
    await fn();
    it.dirty = true; await saveItem(it);
    if (direct) await applyViews([computeView(it)], 'Đang áp dụng', onlyKeys, { [it.id]: before }, { guarded: true });
    else { record(label, [{ id: it.id, before, after: clone(it) }]); rerenderCard(it); }
  }

  // CHỌN NGUỒN RIÊNG TỪNG TRƯỜNG: 'sheet' = Google Sheet đúng (giữ nguyên) · 'scan' = Dữ liệu từ phiếu scan đúng (ghi đúng giá trị phiếu)
  async function setFieldSource(it, key, mode) {
    const f = computeView(it).fields.find(x => x.spec.key === key); if (!f) return;
    if (!confirmSource(mode, 'Trường: ' + labelOf(key) + (it.bienSoRaw ? ' · xe ' + it.bienSoRaw : ''))) return;   // không xác nhận -> không đổi gì
    const label = (mode === 'scan' ? '«Phiếu đúng» — ' : '«Sheet đúng» — ') + labelOf(key);
    await mutateThenMaybeApply(it, label, [key], async () => {
      it.source[key] = mode;
      if (mode === 'sheet') it.decisions[key] = f.sheetEdit != null ? 'sheetfix' : 'skip';
      else { delete it.sheetEdits[key]; it.decisions[key] = 'apply'; }
      markFieldsChecked(it, [key]);          // xác nhận = đã đối chiếu với ảnh
      // KHÓA trường — AI tuyệt đối không đọc lại/sửa
      it.recheck = it.recheck || { uncertain: {}, locked: {}, lan: 0 };
      it.recheck.uncertain = it.recheck.uncertain || {};
      it.recheck.locked = it.recheck.locked || {};
      delete it.recheck.uncertain[key];
      it.recheck.locked[key] = { by: 'user', at: Date.now() };
    });
  }

  // XÁC NHẬN NHANH cho CẢ XE: đặt nguồn cho MỌI trường đang khác/thiếu chỉ bằng 1 cú bấm
  //  mode 'sheet' = Google Sheet đúng (giữ Sheet; trường người dùng đã sửa Sheet vẫn được ghi)
  //  mode 'scan'  = Dữ liệu từ phiếu scan đúng (lấy giá trị phiếu, gồm cả chỗ đã chỉnh sửa)
  async function quickConfirm(it, mode) {
    const v = computeView(it);
    if (!v.found) return;
    if (!confirmSource(mode, 'Áp dụng cho CẢ XE' + (it.bienSoRaw ? ' ' + it.bienSoRaw : '') + ' — mọi trường đang khác biệt')) return;
    await mutateThenMaybeApply(it, mode === 'sheet' ? '«Google Sheet đúng» cho cả xe' : '«Dữ liệu từ phiếu scan đúng» cho cả xe', undefined, async () => {
      const keys = [];
      for (const f of v.fields) {
        if (f.spec.meta || !isActionable(f.state)) continue;
        const k = f.spec.key; keys.push(k);
        if (mode === 'sheet') { it.decisions[k] = (f.state === 'sheetedit') ? 'sheetfix' : 'skip'; it.source[k] = 'sheet'; }
        else { delete it.sheetEdits[k]; it.decisions[k] = 'apply'; it.source[k] = 'scan'; }
      }
      markFieldsChecked(it, keys);
      it.imgChecked = true; it.imgCheckedAt = Date.now();   // xác nhận cả xe = đã đối chiếu xong với ảnh
      // KHÓA mọi trường đã xác nhận — AI không đụng tới ở các lần recheck sau
      it.recheck = it.recheck || { uncertain: {}, locked: {}, lan: 0 };
      it.recheck.uncertain = it.recheck.uncertain || {};
      it.recheck.locked = it.recheck.locked || {};
      for (const k of keys) { delete it.recheck.uncertain[k]; it.recheck.locked[k] = { by: 'user', at: Date.now() }; }
    });
  }

  // Đặt "Tình trạng cam kết = Đã ký cam kết" khi nhìn ảnh thấy phiếu đã ký (máy chưa chắc nên cần người xác nhận)
  async function quickSign(it) {
    let f;
    await track(it, 'Phiếu đã ký cam kết', async () => {
      it.edits.tinhTrangCamKet = SIGNED;
      lockUser(it, ['tinhTrangCamKet']);
      f = computeView(it).fields.find(x => x.spec.key === 'tinhTrangCamKet');
      if (f && isActionable(f.state)) { it.decisions.tinhTrangCamKet = 'apply'; it.source.tinhTrangCamKet = 'scan'; }
      else { delete it.decisions.tinhTrangCamKet; delete it.source.tinhTrangCamKet; }
      it.dirty = it.dirty || it.done; await saveItem(it);
    });
    rerenderCard(it);
    toast(f && f.state === 'same' ? 'Tình trạng cam kết trên Sheet đã là «' + SIGNED + '».' : 'Đã chọn «' + SIGNED + '» — bấm Áp dụng để ghi.');
  }

  /* ---- KHUNG ẢNH PHIẾU cạnh bảng so sánh ---- */
  const revoke = (u) => URL.revokeObjectURL(u);
  function pageBlock(label, blob, mime, urls, page) {
    if (!blob) return `<div class="rv-pg" data-page="${page}"><div class="rv-pg-label">${label}</div><div class="sv-empty">Không có ${escapeHtml(label.toLowerCase())}.</div></div>`;
    const url = URL.createObjectURL(blob); urls.push(url);
    const media = mime === 'application/pdf' ? `<iframe class="rv-pg-pdf" src="${url}" title="${escapeHtml(label)}"></iframe>`
      : `<div class="rv-pg-wrap"><img class="rv-pg-img" src="${url}" alt="${escapeHtml(label)}" title="Bấm vào ảnh để chuyển tới xe · kéo để dời ảnh · nhấp đúp để phóng to / thu nhỏ"><div class="rv-boxes" aria-hidden="true"></div></div>`;   // lớp khung nằm TRONG wrap (position:relative) nên luôn dính theo ảnh khi kéo / phóng
    const rot = (window.ScanRotate && mime !== 'application/pdf') ? ScanRotate.buttonsHtml(page) : '';   /*NM:P4-10*/ // mở nút xoay cho mọi mặt (mặt ≥3 do rotateExtra xử lý)   // nút xoay RIÊNG từng mặt (scan-rotate.js)
    return `<div class="rv-pg" data-page="${page}"><div class="rv-pg-label">${label} <a class="btn btn-ghost btn-sm" href="${url}" target="_blank" rel="noopener">↗ Mở tab mới</a>${rot}</div>${media}</div>`;
  }

  /* ---- XOAY ẢNH (scan-rotate.js): bấm nút xoay từng mặt + tự nhận hướng phiếu cũ ---- */
  async function onRotateClick(e) {
    const b = e.target.closest('[data-rot]'); if (!b || !window.ScanRotate) return;
    const [page, deg] = b.dataset.rot.split(':').map(Number), it = R.items.find(i => i.id === R.pane.id); if (!it) return;
    if (!cancelBoxEdit()) return;
    const btns = document.querySelectorAll('#rvImgBody [data-rot]'); btns.forEach(x => { x.disabled = true; });
    try { await ScanRotate.rotate(it.scanId, page, deg); resetTagPos(it.scanId); await invalidateBoxOv(it.scanId, page); await renderPane(true); }   // nạp lại ảnh + khung xe (vùng đã quy đổi theo góc xoay)
    catch (err) { btns.forEach(x => { x.disabled = false; }); toast('Không xoay được ảnh: ' + (err.message || err), true); }
  }
  // Phiếu cũ chưa kiểm hướng: nhờ Gemini nhận hướng (nền, 1 lần / phiếu) rồi nạp lại ảnh nếu có xoay
  async function maybeAutoOrient(rec) {
    if (!window.ScanRotate || !ScanRotate.needsAuto(rec)) return;
    const info = $('#rvImgInfo'); if (info) info.insertAdjacentHTML('beforeend', ' <span id="rvRotNote" class="hint">⏳ Đang nhận hướng ảnh…</span>');
    const r = await ScanRotate.autoOrient(rec.id);
    const note = $('#rvRotNote'); if (note) note.remove();
    if (r && r.changed && R.pane.open && R.pane.loadedScan === rec.id) { resetTagPos(rec.id); R.pane.edit = null; await invalidateBoxOv(rec.id); await renderPane(true); toast('Đã tự xoay ảnh phiếu cho đúng chiều (có thể chỉnh lại bằng nút xoay).'); }
  }

  /* ---- BẤM ẢNH ↔ XE ----
     Mỗi xe trên phiếu có «vùng» (khung chữ nhật trên mặt 1, tọa độ 0–1000 do Gemini trả: vungY0/X0/Y1/X1 trong rec.extracted.vehicles).
     Id mục = scanId|biển (hoặc scanId|#thứ-tự) nên dựng lại được từ bản ghi quét, không phụ thuộc chỗ người dùng sửa biển. Phiếu quét trước bản này
     chưa có vùng → bấm ảnh sẽ hiện danh sách xe để chọn (phiếu 1 xe thì đi thẳng tới xe đó). */
  function regionsFor(rec) {
    const m = new Map(), seen = new Set(), vs = (rec && rec.extracted && rec.extracted.vehicles) || [];
    const perPage = !!(rec && rec.extracted && rec.extracted.boxPerPage);   // chỉ bản quét mới có khung THEO TRANG
    vs.forEach((v, i) => {
      let key = norm(v.bienSo) || ('#stt-' + (Number(v.stt) || (i + 1)));   /*NM:P4-1*/ // khớp đúng id mục do createItemsForScan tạo
      if (seen.has(key)) { if (!norm(v.bienSo)) return; key = key + '~stt' + (Number(v.stt) || (i + 1)); if (seen.has(key)) return; }
      seen.add(key);
      let y0 = Number(v.vungY0), x0 = Number(v.vungX0), y1 = Number(v.vungY1), x1 = Number(v.vungX1);
      if (![y0, x0, y1, x1].every(Number.isFinite)) return;
      const cl = (n) => Math.min(1000, Math.max(0, n));
      y0 = cl(y0); x0 = cl(x0); y1 = cl(y1); x1 = cl(x1);
      if (y0 > y1) [y0, y1] = [y1, y0]; if (x0 > x1) [x0, x1] = [x1, x0];
      if (y1 - y0 < 15 || x1 - x0 < 30) return;                          // khung quá nhỏ = không đáng tin
      if ((y1 - y0) * (x1 - x0) > 0.85 * 1e6) return;                    // gần kín cả trang = vô nghĩa (phân biệt xe)
      m.set(rec.id + '|' + key, { x0: x0 / 1000, y0: y0 / 1000, x1: x1 / 1000, y1: y1 / 1000, page: perPage ? Math.max(1, Number(v.page) || 1) : 1 });   // bản cũ: vùng trên MẶT 1; bản mới: trên trang v.page
    });
    return m;
  }
  const itemsOfScan = (scanId) => slotInfo(scanId).items;
  const boxLabel = (it) => escapeHtml(it.bienSoRaw || ('Xe ' + (slotInfo(it.scanId).xOf.get(it.id) || '?')));
  // Vẽ lại các khung xe (đúng MẶT của từng khung) + đặt đúng vị trí lên ảnh. Đang chỉnh khung: khung nháp thay cho khung đã lưu của xe đó.
  function drawBoxes() {
    const p = R.pane; if (!p.open) return;
    const regs = boxRegions(), ov = overlapIds(regs);
    document.querySelectorAll('#rvImgBody .rv-pg').forEach(pg => {
      const layer = pg.querySelector('.rv-boxes'); if (!layer) return;
      const page = Number(pg.dataset.page) || 1;
      layer.innerHTML = [...regs].filter(([id, r]) => (r.page || 1) === page).map(([id, r]) => {
        const it = R.items.find(i => i.id === id); if (!it) return '';
        const tp = p.tagPos.get(id);   // nhãn đã được người dùng kéo tới chỗ khác
        const editing = !!(p.edit && p.edit.id === id);
        const cls = `rv-box ${id === p.id ? 'cur' : ''}${editing ? ' editing' : ''}${ov.has(id) ? ' overlap' : ''}`;
        const ttl = editing ? 'Đang chỉnh khung: kéo để dời · kéo góc/cạnh để đổi cỡ' : (ov.has(id) ? 'Khung này đang trùng đè lên khung xe khác — bấm «📐 Chỉnh khung xe này» để dời. ' : '') + 'Bấm để chuyển tới xe ' + (it.bienSoRaw || '');
        return `<div class="${cls}" data-box="${escapeHtml(id)}" style="left:${r.x0 * 100}%;top:${r.y0 * 100}%;width:${(r.x1 - r.x0) * 100}%;height:${(r.y1 - r.y0) * 100}%" title="${escapeHtml(ttl)}"><span class="rv-box-tag${tp ? ' moved' : ''}"${tp ? ` style="left:${tp.l}%;top:${tp.t}%"` : ''} title="Kéo để dời nhãn tránh che chữ · nhấp đúp để về chỗ cũ">${boxLabel(it)}</span>${editing ? BOX_HANDLES : ''}</div>`;
      }).join('');
    });
    layoutBoxes(); updateBoxBar();
  }
  // Lớp khung nằm đè đúng lên ảnh (ảnh đổi kích thước khi phóng to / đổi cỡ khung → gọi lại)
  function layoutBoxes() {
    const p = R.pane; if (!p.open) return;
    let ready = true;
    document.querySelectorAll('#rvImgBody .rv-pg').forEach(pg => {
      const img = pg.querySelector('.rv-pg-img'), layer = pg.querySelector('.rv-boxes'); if (!img || !layer) return;
      if (!img.complete || !img.naturalWidth) { ready = false; img.addEventListener('load', layoutBoxes, { once: true }); return; }
      // Lớp khung đã phủ kín wrap (CSS: absolute, 100%×100%) và khung xe tính theo % → không cần đặt px, tự theo ảnh khi kéo / phóng.
      layer.style.left = layer.style.top = layer.style.width = layer.style.height = '';
    });
    if (ready && p.pendingScroll) { const id = p.pendingScroll; p.pendingScroll = null; scrollImageToItem(id); }
    followTag();
  }
  function markBoxes() {
    document.querySelectorAll('#rvImgBody .rv-box').forEach(b => b.classList.toggle('cur', b.dataset.box === R.pane.id));
    followTag(); updateBoxBar();
  }
  /* ---- CHỈNH KHUNG BIỂN SỐ TRÊN ẢNH ----
     Trước đây khung chỉ lấy từ vùng Gemini trả (luôn là MẶT 1) nên xe ở mặt 2 vẫn hiện khung ở mặt 1, và khung của nhiều xe có thể đè nhau.
     Nay mỗi xe có thể có «khung đã xác nhận» it.boxOv = {page, x0,y0,x1,y1}: đúng mặt, đúng chỗ; khung này ƯU TIÊN hơn vùng Gemini.
     Cách dùng: «📐 Chỉnh khung xe này» → kéo khung để dời · kéo góc/cạnh để đổi cỡ · kéo trên chỗ trống để VẼ LẠI (mặt nào được kéo thì khung chuyển sang mặt đó)
     · phím mũi tên nhích nhẹ (Shift = nhanh) → «💾 Lưu vị trí». Chưa bấm Lưu thì chỉ là bản nháp trong bộ nhớ, đổi xe / đóng / tải lại là bỏ.
     BẢO VỆ: (1) chỉ lưu khi bấm «Lưu vị trí» (có hỏi nếu còn đè khung khác), mỗi lần chỉ 1 xe; (2) phím: giữ phím chỉ nhích tối đa ~12 nhịp, nhích bằng phím
     tối đa ±8% so với vị trí lúc bắt đầu, mất tiêu điểm cửa sổ là reset; (3) chuột: nhả nút ngoài cửa sổ / mất sự kiện thả → chốt ngay, không kéo theo con trỏ;
     Esc / mất tiêu điểm khi đang kéo = trả khung về chỗ cũ; (4) khung quá nhỏ / gần kín trang bị từ chối; (5) «Khôi phục khung trước» + «Về khung tự động» hoàn tác được. */
  const BOX_MINW = 0.03, BOX_MINH = 0.015, KEY_STEP = 0.002, KEY_STEP_BIG = 0.01, KEY_MAX_REPEAT = 12, KEY_MAX_DRIFT = 0.08;
  const BOX_HANDLES = ['nw', 'n', 'ne', 'w', 'e', 'sw', 's', 'se'].map(h => `<span class="rv-h" data-h="${h}"></span>`).join('');
  const clamp01 = (n, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, n));
  // Chuẩn hóa + kiểm tra 1 khung; null nếu không hợp lệ (cùng ngưỡng với regionsFor)
  function normBox(b) {
    if (!b) return null;
    let x0 = Number(b.x0), y0 = Number(b.y0), x1 = Number(b.x1), y1 = Number(b.y1);
    if (![x0, y0, x1, y1].every(Number.isFinite)) return null;
    x0 = clamp01(x0); y0 = clamp01(y0); x1 = clamp01(x1); y1 = clamp01(y1);
    if (x0 > x1) [x0, x1] = [x1, x0]; if (y0 > y1) [y0, y1] = [y1, y0];
    if (x1 - x0 < BOX_MINW || y1 - y0 < BOX_MINH || (x1 - x0) * (y1 - y0) > 0.85) return null;
    const r4 = (n) => Math.round(n * 1e4) / 1e4;
    return { page: Math.max(1, Math.min(64, Math.round(Number(b.page)) || 1)), x0: r4(x0), y0: r4(y0), x1: r4(x1), y1: r4(y1) };
  }
  // Vùng hiệu lực của 1 phiếu: vùng Gemini (mặt 1) rồi ĐÈ bằng khung người dùng đã lưu (đúng mặt)
  function effectiveRegions(rec) {
    const m = rec ? regionsFor(rec) : new Map();
    (R.items || []).forEach(i => {
      if (!rec || i.scanId !== rec.id) return;
      const b = normBox(i.boxOv); if (b) m.set(i.id, { ...b, manual: true });
    });
    return m;
  }
  const boxRegions = () => { const p = R.pane, m = new Map(p.regions); if (p.edit) m.set(p.edit.id, { x0: p.edit.x0, y0: p.edit.y0, x1: p.edit.x1, y1: p.edit.y1, page: p.edit.page, draft: true }); return m; };
  // Các khung trùng đè (cùng mặt, phần giao > 35% khung nhỏ hơn)
  function overlapIds(m) {
    const ids = new Set(), arr = [...m];
    for (let i = 0; i < arr.length; i++) for (let j = i + 1; j < arr.length; j++) {
      const [ia, a] = arr[i], [ib, b] = arr[j];
      if ((a.page || 1) !== (b.page || 1)) continue;
      const w = Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0), h = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
      if (w <= 0 || h <= 0) continue;
      const small = Math.min((a.x1 - a.x0) * (a.y1 - a.y0), (b.x1 - b.x0) * (b.y1 - b.y0));
      if (small > 0 && (w * h) / small > 0.35) { ids.add(ia); ids.add(ib); }
    }
    return ids;
  }
  // Ảnh vừa xoay (hoặc tự nhận hướng): tọa độ khung đã lưu không còn đúng → cất sang boxOvOld (KHÔNG xóa mất), quay về khung tự động
  async function invalidateBoxOv(scanId, page) {
    let n = 0;
    for (const i of R.items.filter(x => x.scanId === scanId && x.boxOv && (!page || (Number(x.boxOv.page) || 1) === page))) {
      i.boxOvOld = i.boxOv; i.boxOv = null; await saveItem(i); n++;
    }
    if (n) toast(`Ảnh vừa xoay nên ${n} khung đã chỉnh được cất lại — đang dùng khung tự động, hãy chỉnh lại nếu cần.`);
  }
  let _boxToastAt = 0;
  const boxToastOnce = (msg) => { if (Date.now() - _boxToastAt > 2500) { _boxToastAt = Date.now(); toast(msg, true); } };
  const hasPageImg = (n) => !!document.querySelector(`#rvImgBody .rv-pg[data-page="${n}"] .rv-pg-img`);

  /* thanh công cụ chỉnh khung (tự chèn dưới #rvImgActions) */
  function ensureBoxBar() {
    let b = $('#rvBoxBar'); if (b) return b;
    const a = $('#rvImgActions'); if (!a) return null;
    if (!document.getElementById('rvBoxEditCss')) {
      const st = document.createElement('style'); st.id = 'rvBoxEditCss';
      st.textContent = `#rvBoxBar{display:flex;flex-wrap:wrap;gap:6px;align-items:center;padding:4px 8px;font-size:12px}
#rvBoxBar .rv-bx-warn{color:#b71c1c;border-color:#e57373}
#rvBoxBar .rv-bx-state{font-weight:600;color:#1565c0}
.rv-box.overlap{outline:2px dashed #d32f2f}
.rv-box.editing{outline:2px solid #1976d2;background:rgba(25,118,210,.14);cursor:move;pointer-events:auto;touch-action:none;z-index:6}
.rv-h{position:absolute;width:12px;height:12px;box-sizing:border-box;background:#1976d2;border:2px solid #fff;border-radius:3px;pointer-events:auto;touch-action:none;z-index:7}
.rv-h[data-h=nw]{left:-7px;top:-7px;cursor:nwse-resize}.rv-h[data-h=ne]{right:-7px;top:-7px;cursor:nesw-resize}
.rv-h[data-h=sw]{left:-7px;bottom:-7px;cursor:nesw-resize}.rv-h[data-h=se]{right:-7px;bottom:-7px;cursor:nwse-resize}
.rv-h[data-h=n]{left:50%;top:-7px;margin-left:-6px;cursor:ns-resize}.rv-h[data-h=s]{left:50%;bottom:-7px;margin-left:-6px;cursor:ns-resize}
.rv-h[data-h=w]{left:-7px;top:50%;margin-top:-6px;cursor:ew-resize}.rv-h[data-h=e]{right:-7px;top:50%;margin-top:-6px;cursor:ew-resize}
#rvImgBody[data-editing="1"] .rv-pg-wrap{cursor:crosshair}`;
      document.head.appendChild(st);
    }
    b = document.createElement('div'); b.id = 'rvBoxBar';
    a.insertAdjacentElement('afterend', b);
    b.addEventListener('click', onBoxBarClick);
    return b;
  }
  function updateBoxBar() {
    const p = R.pane, bar = ensureBoxBar(), body = $('#rvImgBody');
    if (p.edit && p.edit.id !== p.id) p.edit = null;                      // xe đang xem đã đổi (xóa / áp dụng xong tự sang xe khác) → bỏ nháp cũ
    if (body) body.dataset.editing = p.edit ? '1' : '';
    if (!bar) return;
    if (!p.open || !p.id) { bar.innerHTML = ''; return; }
    const it = R.items.find(i => i.id === p.id); if (!it) { bar.innerHTML = ''; return; }
    const btn = (k, t, cls, ttl) => `<button type="button" class="btn ${cls || 'btn-secondary'} btn-sm" data-bx="${k}"${ttl ? ` title="${escapeHtml(ttl)}"` : ''}>${t}</button>`;
    if (p.edit) {
      const e = p.edit, ov = overlapIds(boxRegions());
      bar.innerHTML = `<span class="rv-bx-state">📐 Đang chỉnh khung: ${escapeHtml(it.bienSoRaw || '(chưa có biển)')}${e.dirty ? ' · ⚠ chưa lưu' : ''}</span>`
        + btn('page1', 'Mặt 1', e.page === 1 ? 'btn-primary' : 'btn-secondary', 'Đặt khung này lên Mặt 1') + btn('page2', 'Mặt 2', e.page === 2 ? 'btn-primary' : 'btn-secondary', 'Đặt khung này lên Mặt 2')
        + btn('save', '💾 Lưu vị trí', 'btn-primary', 'Chỉ khi bấm nút này khung mới được lưu') + btn('cancel', '✖ Hủy', 'btn-secondary', 'Bỏ bản nháp (Esc)')
        + (ov.has(e.id) ? '<span class="rv-bx-warn">⚠ đang đè khung xe khác</span>' : '')
        + '<span class="hint">Kéo khung để dời · kéo góc/cạnh để đổi cỡ · kéo trên chỗ trống để vẽ lại · mũi tên = nhích nhẹ (Shift = nhanh)</span>';
      return;
    }
    const regs = boxRegions(), ov = overlapIds(regs), mine = p.regions.get(it.id);
    bar.innerHTML = btn('edit', '📐 Chỉnh khung xe này', 'btn-secondary', 'Dời / đổi cỡ / vẽ lại khung, chuyển sang mặt 2 nếu xe nằm ở mặt 2')
      + (it.boxOv ? btn('auto', '↩ Về khung tự động', 'btn-ghost', 'Bỏ khung đã chỉnh, dùng lại vùng Gemini đọc') : '')
      + (it.boxOvPrev ? btn('prev', '⏪ Khôi phục khung trước', 'btn-ghost', 'Quay lại khung đã lưu ở lần trước') : '')
      + (ov.size ? `<button type="button" class="btn btn-secondary btn-sm rv-bx-warn" data-bx="overlap" title="Nhảy tới khung đầu tiên đang đè khung khác và mở chỉnh">⚠ ${ov.size} khung trùng đè — bấm để sửa</button>` : '')
      + (!mine ? '<span class="hint">Xe này chưa có khung trên ảnh — bấm «Chỉnh khung» để đặt.</span>' : (mine.manual ? `<span class="hint">Khung đã chỉnh tay (mặt ${mine.page}).</span>` : ''));
  }
  async function onBoxBarClick(ev) {
    const b = ev.target.closest('[data-bx]'); if (!b || b.disabled) return;
    const p = R.pane, act = b.dataset.bx;
    if (act === 'edit') enterBoxEdit(p.id);
    else if (act === 'cancel') cancelBoxEdit();
    else if (act === 'save') { b.disabled = true; try { await saveBoxEdit(); } finally { b.disabled = false; } }
    else if (act === 'page1' || act === 'page2') setBoxEditPage(act === 'page2' ? 2 : 1);
    else if (act === 'auto' || act === 'prev') await swapBoxOv(p.id, act);
    else if (act === 'overlap') {
      const ids = [...overlapIds(boxRegions())]; if (!ids.length) return;
      const target = ids.find(i => i !== p.id) || ids[0];
      if (target !== p.id) { await goToItem(target); if (R.pane.id !== target) return; }
      enterBoxEdit(target);
    }
  }
  function defaultBox(id) {
    const it = R.items.find(i => i.id === id), x = (it && slotInfo(it.scanId).xOf.get(id)) || 1, y0 = Math.min(0.8, 0.08 + 0.14 * (x - 1));
    return { page: 1, x0: 0.1, y0, x1: 0.6, y1: y0 + 0.12 };
  }
  function enterBoxEdit(id) {
    const p = R.pane; if (!p.open || !id || p.id !== id) return;
    if (p.edit) { if (p.edit.id === id) return; if (!cancelBoxEdit()) return; }
    if (!hasPageImg(1) && !hasPageImg(2)) { toast('Phiếu này không có ảnh để đặt khung (PDF hoặc chưa tải ảnh).', true); return; }
    const base = normBox(p.regions.get(id)) || normBox(defaultBox(id));
    if (!hasPageImg(base.page)) base.page = hasPageImg(1) ? 1 : 2;
    p.edit = { id, ...base, dirty: false, orig: { ...base }, keyOrigin: { x0: base.x0, y0: base.y0 } };
    drawBoxes(); scrollImageToItem(id);
  }
  // Hủy nháp. Có thay đổi chưa lưu thì hỏi; trả false nếu người dùng chọn ở lại
  function cancelBoxEdit() {
    const p = R.pane; if (!p.edit) return true;
    if (p.edit.dirty && !confirm('Khung đang chỉnh CHƯA LƯU. Bỏ thay đổi?')) return false;
    p.edit = null; drawBoxes(); return true;
  }
  function setBoxEditPage(n) {
    const e = R.pane.edit; if (!e || e.page === n) return;
    if (!hasPageImg(n)) { toast('Phiếu không có ảnh ở Mặt ' + n + '.', true); return; }
    e.page = n; e.dirty = true;
    const p = R.pane; if ((n === 1 && p.mode === 'side2') || (n === 2 && p.mode === 'side1')) { p.mode = 'both'; applyPaneView(); }
    drawBoxes(); scrollImageToItem(e.id);
  }
  async function saveBoxEdit() {
    const p = R.pane, e = p.edit; if (!e) return;
    if (!e.dirty) { p.edit = null; drawBoxes(); return; }
    const it = R.items.find(i => i.id === e.id); if (!it) return;
    const nb = normBox(e); if (!nb) { toast('Khung không hợp lệ (quá nhỏ hoặc gần kín cả trang) — chỉnh lại rồi lưu.', true); return; }
    if (!hasPageImg(nb.page)) { toast('Phiếu không có ảnh ở Mặt ' + nb.page + '.', true); return; }
    const regs = new Map(p.regions); regs.set(e.id, { ...nb });
    if (overlapIds(regs).has(e.id) && !confirm('Khung này đang ĐÈ lên khung của xe khác. Vẫn lưu?')) return;
    it.boxOvPrev = it.boxOv || null; it.boxOv = { ...nb, at: Date.now() };
    await saveItem(it);                                     // lưu đúng 1 mục (đồng bộ online qua sự kiện itemsChanged)
    p.edit = null; p.regions = effectiveRegions(p.recRef); drawBoxes();
    toast('💾 Đã lưu vị trí khung cho xe ' + (it.bienSoRaw || '') + ' (Mặt ' + nb.page + ').');
  }
  // «Về khung tự động» / «Khôi phục khung trước» — đều cất bản hiện tại vào boxOvPrev nên đổi ý được
  async function swapBoxOv(id, act) {
    const it = R.items.find(i => i.id === id); if (!it) return;
    if (!cancelBoxEdit()) return;
    if (act === 'auto') { if (!it.boxOv || !confirm('Bỏ khung đã chỉnh tay và dùng lại khung tự động?')) return; it.boxOvPrev = it.boxOv; it.boxOv = null; }
    else { if (!it.boxOvPrev) return; const cur = it.boxOv || null; it.boxOv = it.boxOvPrev; it.boxOvPrev = cur; }
    await saveItem(it);
    R.pane.regions = effectiveRegions(R.pane.recRef); drawBoxes();
  }
  // Cập nhật DOM khung nháp khi đang kéo (không vẽ lại cả lớp)
  function paintDraft() {
    const e = R.pane.edit; if (!e) return;
    const el = document.querySelector('#rvImgBody .rv-box.editing'), pg = el && el.closest('.rv-pg');
    if (!el || Number(pg.dataset.page) !== e.page) { drawBoxes(); return; }
    el.style.left = e.x0 * 100 + '%'; el.style.top = e.y0 * 100 + '%'; el.style.width = (e.x1 - e.x0) * 100 + '%'; el.style.height = (e.y1 - e.y0) * 100 + '%';
  }
  function setDraft(b) {
    const e = R.pane.edit; if (!e) return; const was = e.dirty;
    Object.assign(e, b); e.dirty = true; paintDraft(); if (!was) updateBoxBar();
  }
  // Kéo / đổi cỡ / vẽ lại bằng chuột (bút, cảm ứng) — mọi thay đổi chỉ vào bản nháp
  function enableBoxEdit(body) {
    if (!body) return;
    let st = null;
    const fin = (commit) => {
      if (!st) return; const s = st; st = null; R.pane.dragging = false;
      try { body.releasePointerCapture(s.pid); } catch (err) { /* bỏ qua */ }
      const e = R.pane.edit; if (!e) return;
      if (!commit) { Object.assign(e, s.orig, { dirty: s.wasDirty }); }
      else if (s.mode === 'draw' && s.moved && !normBox(e)) { Object.assign(e, s.orig, { dirty: s.wasDirty }); toast('Khung vẽ quá nhỏ — giữ nguyên khung cũ.', true); }
      e.keyOrigin = { x0: e.x0, y0: e.y0 };                 // mốc mới cho giới hạn nhích bằng phím
      drawBoxes();
    };
    body.addEventListener('pointerdown', (ev) => {
      const p = R.pane; if (!p.edit || ev.button !== 0) return;
      if (ev.target.closest('a,button,select,input,textarea,.rv-box-tag')) return;     // nhãn có cơ chế kéo riêng
      const wrap = ev.target.closest('.rv-pg-wrap'); if (!wrap) return;
      const layer = wrap.querySelector('.rv-boxes'), pgEl = wrap.closest('.rv-pg'); if (!layer || !pgEl) return;
      const rect = layer.getBoundingClientRect(); if (!rect.width || !rect.height) return;
      const h = ev.target.closest('.rv-h'), onBox = ev.target.closest('.rv-box.editing');
      const e = p.edit, page = Number(pgEl.dataset.page) || 1;
      st = { mode: h ? 'resize' : (onBox ? 'move' : 'draw'), h: h ? h.dataset.h : '', pid: ev.pointerId, rect, page, px: ev.clientX, py: ev.clientY,
        sx: clamp01((ev.clientX - rect.left) / rect.width), sy: clamp01((ev.clientY - rect.top) / rect.height),
        orig: { page: e.page, x0: e.x0, y0: e.y0, x1: e.x1, y1: e.y1 }, wasDirty: e.dirty, moved: false };
      ev.stopPropagation(); ev.preventDefault();
      p.dragging = true;
      try { body.setPointerCapture(ev.pointerId); } catch (err) { /* bỏ qua */ }
    }, true);
    body.addEventListener('pointermove', (ev) => {
      if (!st || ev.pointerId !== st.pid) return;
      if (ev.pointerType === 'mouse' && ev.buttons === 0) { fin(true); return; }       // nút chuột đã nhả mà không có sự kiện thả (kẹt) → chốt tại chỗ
      const dx = (ev.clientX - st.px) / st.rect.width, dy = (ev.clientY - st.py) / st.rect.height, o = st.orig;
      if (!st.moved) { if (Math.hypot(ev.clientX - st.px, ev.clientY - st.py) < 4) return; st.moved = true; }
      if (st.mode === 'move') {
        const w = o.x1 - o.x0, hh = o.y1 - o.y0, x0 = clamp01(o.x0 + dx, 0, 1 - w), y0 = clamp01(o.y0 + dy, 0, 1 - hh);
        setDraft({ x0, y0, x1: x0 + w, y1: y0 + hh });
      } else if (st.mode === 'resize') {
        let { x0, y0, x1, y1 } = o;
        if (st.h.includes('w')) x0 = clamp01(o.x0 + dx, 0, o.x1 - BOX_MINW);
        if (st.h.includes('e')) x1 = clamp01(o.x1 + dx, o.x0 + BOX_MINW, 1);
        if (st.h.includes('n')) y0 = clamp01(o.y0 + dy, 0, o.y1 - BOX_MINH);
        if (st.h.includes('s')) y1 = clamp01(o.y1 + dy, o.y0 + BOX_MINH, 1);
        setDraft({ x0, y0, x1, y1 });
      } else {                                                                          // vẽ lại: mặt được kéo = mặt của khung
        const fx = clamp01((ev.clientX - st.rect.left) / st.rect.width), fy = clamp01((ev.clientY - st.rect.top) / st.rect.height);
        setDraft({ page: st.page, x0: Math.min(st.sx, fx), y0: Math.min(st.sy, fy), x1: Math.max(st.sx, fx), y1: Math.max(st.sy, fy) });
      }
      ev.preventDefault();
    });
    body.addEventListener('pointerup', (ev) => { if (st && ev.pointerId === st.pid) fin(true); });
    body.addEventListener('pointercancel', (ev) => { if (st && ev.pointerId === st.pid) fin(false); });
    body.addEventListener('lostpointercapture', (ev) => { if (st && ev.pointerId === st.pid) fin(false); });
    // Mất tiêu điểm cửa sổ / chuyển tab giữa lúc kéo → trả khung về chỗ cũ (không để kẹt)
    const abort = () => { if (st) fin(false); };
    window.addEventListener('blur', abort); document.addEventListener('visibilitychange', () => { if (document.hidden) abort(); });
    body._boxAbort = abort;
  }
  // Phím mũi tên nhích khung nháp (chỉ khi đang chỉnh, chỉ khung đó) + Esc. Có chặn kẹt phím / giữ phím.
  function bindBoxKeys() {
    let repeat = 0;
    const ARROWS = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
    document.addEventListener('keydown', (ev) => {
      const e = R.pane.edit; if (!e) return;
      if (ev.target.closest && ev.target.closest('input,textarea,select,[contenteditable="true"]')) return;
      if (ev.key === 'Escape') { const body = $('#rvImgBody'); if (body && body._boxAbort) body._boxAbort(); if (!R.pane.dragging) cancelBoxEdit(); return; }
      const d = ARROWS[ev.key]; if (!d || ev.ctrlKey || ev.metaKey || ev.altKey) return;
      ev.preventDefault();
      if (ev.repeat) { if (++repeat > KEY_MAX_REPEAT) return; } else repeat = 0;       // giữ / kẹt phím: chỉ nhích tối đa KEY_MAX_REPEAT nhịp rồi bỏ qua đến khi nhả
      const step = ev.shiftKey ? KEY_STEP_BIG : KEY_STEP, w = e.x1 - e.x0, h = e.y1 - e.y0;
      const nx = clamp01(e.x0 + d[0] * step, 0, 1 - w), ny = clamp01(e.y0 + d[1] * step, 0, 1 - h);
      if (Math.abs(nx - e.keyOrigin.x0) > KEY_MAX_DRIFT || Math.abs(ny - e.keyOrigin.y0) > KEY_MAX_DRIFT) { boxToastOnce('Đã đủ giới hạn nhích bằng phím (±8%). Muốn dời xa hơn hãy kéo bằng chuột.'); return; }
      setDraft({ x0: nx, y0: ny, x1: nx + w, y1: ny + h });
    });
    document.addEventListener('keyup', () => { repeat = 0; });
    window.addEventListener('blur', () => { repeat = 0; });
    window.addEventListener('beforeunload', (ev) => { if (R.pane.edit && R.pane.edit.dirty) { ev.preventDefault(); ev.returnValue = ''; } });
  }

  // Cuộn khung ảnh tới đúng vị trí xe (và nháy khung cho dễ thấy)
  function scrollImageToItem(id) {
    const p = R.pane, body = $('#rvImgBody'); if (!p.open || !body) return false;
    const reg = (p.edit && p.edit.id === id) ? p.edit : p.regions.get(id), pgNo = (reg && reg.page) || 1;
    if (!reg) return false;                                              // không có vùng (phiếu cũ) → để nguyên ảnh
    if (p.mode !== 'both' && ((pgNo === 1 && p.mode === 'side2') || (pgNo === 2 && p.mode === 'side1') || pgNo >= 3)) { p.mode = 'both'; applyPaneView(); }   /*NM:P4-2*/
    const img = body.querySelector(`.rv-pg[data-page="${pgNo}"] .rv-pg-img`);
    if (img && (!img.complete || !img.naturalWidth)) { p.pendingScroll = id; return false; }
    requestAnimationFrame(() => {
      const box = body.querySelector(`.rv-box[data-box="${CSS.escape(id)}"]`); if (!box) return;
      const bb = box.getBoundingClientRect(), r = body.getBoundingClientRect();
      const top = body.scrollTop + (bb.top - r.top) - Math.max(12, (body.clientHeight - bb.height) / 2);
      const left = body.scrollLeft + (bb.left - r.left) - Math.max(12, (body.clientWidth - bb.width) / 2);
      p.userPanned = false; markProg(1200);                 // cuộn tự động tới xe: chưa phải do người dùng kéo
      body.scrollTo({ top: Math.max(0, top), left: Math.max(0, left), behavior: 'smooth' });
      followTag();
      box.classList.remove('pulse'); void box.offsetWidth; box.classList.add('pulse');
    });
    return true;
  }
  /* ---- NHÃN BIỂN SỐ TRÊN ẢNH: kéo dời · chạy theo khi kéo ảnh · hành vi cuộn ảnh / danh sách ---- */
  const markProg = (ms) => { R.pane.progUntil = Date.now() + ms; };   // trong khoảng này mọi sự kiện scroll coi như do chương trình gây ra
  function resetTagPos(scanId) {                                       // ảnh vừa xoay → vị trí nhãn cũ không còn đúng
    itemsOfScan(scanId).forEach(i => R.pane.tagPos.delete(i.id)); saveTagPos();
  }
  // (1) Kéo nhãn biển số tới chỗ không che chữ. Chạm nhẹ (không kéo) vẫn là «bấm khung xe» như cũ; nhấp đúp = đặt lại vị trí gốc.
  function enableTagDrag(body) {
    if (!body) return;
    let st = null, lastDrag = 0;
    body.addEventListener('pointerdown', (e) => {
      const tag = e.target.closest && e.target.closest('.rv-box-tag');
      if (!tag || e.button !== 0) return;
      const box = tag.closest('.rv-box'), wrap = tag.closest('.rv-pg-wrap'); if (!box || !wrap) return;
      e.stopPropagation();                                              // không để enablePan kéo cả ảnh
      const tr = tag.getBoundingClientRect();                           // đo vị trí đang NHÌN THẤY (đã gồm độ lệch «chạy theo»)
      st = { tag, box, wrap, id: box.dataset.box, pid: e.pointerId, x: e.clientX, y: e.clientY, gx: e.clientX - tr.left, gy: e.clientY - tr.top, w: tr.width, h: tr.height, moved: false, l: 0, t: 0 };
    }, true);
    body.addEventListener('pointermove', (e) => {
      if (!st || e.pointerId !== st.pid) return;
      if (e.pointerType === 'mouse' && e.buttons === 0) { end(e); return; }   // nút chuột đã nhả (mất sự kiện thả / kẹt) → chốt, không kéo nhãn theo con trỏ nữa
      if (!st.moved) {
        if (Math.hypot(e.clientX - st.x, e.clientY - st.y) < 4) return;   // chưa đủ xa = vẫn là cú bấm
        st.moved = true; R.pane.dragging = true;
        st.tag.classList.add('dragging', 'moved'); st.tag.style.transform = '';
        try { st.tag.setPointerCapture(st.pid); } catch (err) { /* bỏ qua */ }
      }
      const wr = st.wrap.getBoundingClientRect(), br = st.box.getBoundingClientRect();
      // Giữ nhãn trong phạm vi tấm ảnh
      const vx = Math.min(Math.max(e.clientX - st.gx, wr.left), Math.max(wr.left, wr.right - st.w));
      const vy = Math.min(Math.max(e.clientY - st.gy, wr.top), Math.max(wr.top, wr.bottom - st.h));
      // Đổi sang % so với khung xe (vùng padding của .rv-box) để phóng/thu ảnh vẫn giữ đúng chỗ
      st.l = Math.round((vx - (br.left + st.box.clientLeft)) / st.box.clientWidth * 1e4) / 100;
      st.t = Math.round((vy - (br.top + st.box.clientTop)) / st.box.clientHeight * 1e4) / 100;
      st.tag.style.left = st.l + '%'; st.tag.style.top = st.t + '%';
      e.preventDefault();
    });
    const end = (e) => {
      if (!st || (e && e.pointerId !== st.pid)) return;
      const s = st; st = null; R.pane.dragging = false; s.tag.classList.remove('dragging');
      try { s.tag.releasePointerCapture(s.pid); } catch (err) { /* bỏ qua */ }
      if (!s.moved) return;
      lastDrag = Date.now();
      R.pane.tagPos.delete(s.id); R.pane.tagPos.set(s.id, { l: s.l, t: s.t }); saveTagPos();
      followTag();
    };
    body.addEventListener('pointerup', end); body.addEventListener('pointercancel', end);
    // Thả chuột sau khi kéo nhãn không được tính là «bấm khung xe»
    body.addEventListener('click', (e) => {
      if (Date.now() - lastDrag < 300 && e.target.closest && e.target.closest('.rv-box-tag')) { e.stopPropagation(); e.preventDefault(); }
    }, true);
    body.addEventListener('dblclick', (e) => {
      const tag = e.target.closest && e.target.closest('.rv-box-tag'), box = tag && tag.closest('.rv-box'); if (!box) return;
      e.stopPropagation();
      R.pane.tagPos.delete(box.dataset.box); saveTagPos();
      tag.classList.remove('moved'); tag.style.left = tag.style.top = ''; tag.style.transform = '';
      followTag();
    }, true);
  }
  // (2) Nhãn của xe đang xem CHẠY THEO: khi người dùng kéo ảnh sang phải/xuống để đọc thông tin xe, nhãn không trôi ra ngoài khung nhìn —
  // nó dịch vào phần giao giữa «khung xe» và «vùng đang nhìn thấy» (không trôi sang vùng của xe khác). Nhãn còn nằm trọn trong vùng nhìn thì giữ nguyên vị trí người dùng đặt.
  let _followRaf = 0;
  function followTag() { if (_followRaf) return; _followRaf = requestAnimationFrame(() => { _followRaf = 0; applyFollow(); }); }
  function shiftInto(pos, size, bMin, bMax, vMin, vMax) {              // độ dịch cần thiết trên 1 trục
    let lo = Math.max(bMin, vMin), hi = Math.min(bMax, vMax);
    if (lo >= hi) { if (bMax <= vMin) { lo = vMin; hi = vMin + size; } else { hi = vMax; lo = vMax - size; } }   // khung xe nằm hẳn ngoài vùng nhìn → bám mép gần nhất
    const target = (hi - lo) >= size ? Math.min(Math.max(pos, lo), hi - size) : lo;
    return target - pos;
  }
  function applyFollow() {
    const p = R.pane, body = $('#rvImgBody'); if (!p.open || !body || p.dragging) return;
    body.querySelectorAll('.rv-box-tag.following').forEach(t => { t.style.transform = ''; t.classList.remove('following'); });   // bỏ độ lệch cũ để đo vị trí gốc
    const box = body.querySelector(`.rv-box[data-box="${CSS.escape(p.id || '')}"]`), tag = box && box.querySelector('.rv-box-tag'); if (!tag) return;
    const br = body.getBoundingClientRect(), vl = br.left, vt = br.top, vr = br.left + body.clientWidth, vb = br.top + body.clientHeight;   // clientWidth/Height: trừ thanh cuộn
    const xr = box.getBoundingClientRect(), tr = tag.getBoundingClientRect(); if (!tr.width || !xr.width) return;   // mặt 1 đang ẩn
    if (tr.left >= vl && tr.right <= vr && tr.top >= vt && tr.bottom <= vb) return;                                   // vẫn thấy trọn → không cần chạy theo
    const dx = shiftInto(tr.left, tr.width, xr.left, xr.right, vl, vr), dy = shiftInto(tr.top, tr.height, xr.top, xr.bottom, vt, vb);
    if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) return;
    tag.style.transform = `translate(${dx}px, ${dy}px)`; tag.classList.add('following');
  }
  // Mọi lần cuộn khung ảnh: nhãn chạy theo; nếu không phải do chương trình cuộn thì ghi nhận «người dùng đã tự kéo ảnh»
  function onImgScroll() { const p = R.pane; if (Date.now() > p.progUntil) p.userPanned = true; followTag(); }
  // Khung xe có đang (một phần đáng kể) nằm trong vùng nhìn của khung ảnh không?
  function boxInView(id) {
    const body = $('#rvImgBody'), box = body && body.querySelector(`.rv-box[data-box="${CSS.escape(id)}"]`); if (!box) return false;
    const bb = box.getBoundingClientRect(), r = body.getBoundingClientRect(); if (!bb.width) return false;
    const w = Math.min(bb.right, r.left + body.clientWidth) - Math.max(bb.left, r.left), h = Math.min(bb.bottom, r.top + body.clientHeight) - Math.max(bb.top, r.top);
    return w >= Math.min(bb.width, 80) && h >= Math.min(bb.height, 80);
  }
  // (3) Đưa PHẦN ĐẦU thẻ đối chiếu lên ngay dưới thanh công cụ dính. Đang xem đúng thẻ đó (phần nhìn thấy đủ lớn) thì không cuộn — không giật về đầu thẻ.
  function revealCardHead(card) {
    const sc = document.querySelector('#scanReviewModal .modal-body'), tb = document.querySelector('#scanReviewModal .rv-toolbar'); if (!sc || !card) return;
    const sr = sc.getBoundingClientRect(), cr = card.getBoundingClientRect();
    const visTop = sr.top + (tb ? tb.offsetHeight + 2 : 44), visBottom = sr.top + sc.clientHeight, vh = Math.max(1, visBottom - visTop);
    const overlap = Math.min(cr.bottom, visBottom) - Math.max(cr.top, visTop);
    if (overlap >= Math.min(cr.height, vh * 0.5)) return;               // đang xem đúng xe này rồi
    sc.scrollTo({ top: Math.max(0, sc.scrollTop + (cr.top - visTop) - 4), behavior: 'smooth' });
  }
  function closeChooser() {
    const d = document.getElementById('rvChooser'); if (d) d.remove();
    document.removeEventListener('mousedown', onChooserOutside, true); document.removeEventListener('keydown', onChooserKey, true);
  }
  function onChooserOutside(e) { const d = document.getElementById('rvChooser'); if (d && !d.contains(e.target)) closeChooser(); }
  function onChooserKey(e) { if (e.key === 'Escape') closeChooser(); }
  // Phiếu nhiều xe mà không xác định được xe nào từ chỗ bấm → hỏi
  function showChooser(x, y, group, curId) {
    closeChooser();
    const d = document.createElement('div'); d.id = 'rvChooser'; d.className = 'rv-chooser';
    d.innerHTML = '<div class="hint">Phiếu có nhiều xe — chọn xe cần xem:</div>' + group.map(i =>
      `<button type="button" class="btn ${i.id === curId ? 'btn-primary' : 'btn-secondary'} btn-sm" data-pick="${escapeHtml(i.id)}">${escapeHtml(i.bienSoRaw || '(chưa có biển)')}${i.scanData.chuXe ? ' · ' + escapeHtml(i.scanData.chuXe) : ''}</button>`).join('');
    document.body.appendChild(d);
    d.style.left = Math.max(8, Math.min(x, window.innerWidth - d.offsetWidth - 8)) + 'px';
    d.style.top = Math.max(8, Math.min(y, window.innerHeight - d.offsetHeight - 8)) + 'px';
    d.addEventListener('click', (ev) => { const b = ev.target.closest('[data-pick]'); if (b) { closeChooser(); goToItem(b.dataset.pick); } });
    document.addEventListener('mousedown', onChooserOutside, true); document.addEventListener('keydown', onChooserKey, true);
  }
  // Bấm lên ảnh → xe tương ứng: trúng khung xe nào → xe đó; trượt khung → khung gần nhất (theo chiều dọc) nếu MỌI xe đều có vùng; phiếu 1 xe → xe đó; còn lại → hỏi
  function onImageClick(e) {
    if (e.target.closest('a,button,.rv-chooser')) return;
    if (R.pane.edit) return;                                             // đang chỉnh khung: bấm ảnh không được nhảy sang xe khác
    const pg = e.target.closest('.rv-pg'); if (!pg || !pg.querySelector('.rv-pg-img')) return;
    const p = R.pane, cur = R.items.find(i => i.id === p.id); if (!cur) return;
    const group = itemsOfScan(cur.scanId);
    let target = null;
    const boxEl = e.target.closest('.rv-box');
    if (boxEl) target = boxEl.dataset.box;
    else if (group.length === 1) target = group[0].id;
    else if (p.regions.size && group.every(i => p.regions.has(i.id))) {
      const r = pg.querySelector('.rv-pg-img').getBoundingClientRect(), fy = (e.clientY - r.top) / r.height, fx = (e.clientX - r.left) / r.width;
      let best = null, bd = Infinity;
      p.regions.forEach((g, id) => {
        if ((g.page || 1) !== (Number(pg.dataset.page) || 1)) return;   // chỉ xét khung nằm trên đúng mặt vừa bấm
        const dy = fy < g.y0 ? g.y0 - fy : (fy > g.y1 ? fy - g.y1 : 0), dx = fx < g.x0 ? g.x0 - fx : (fx > g.x1 ? fx - g.x1 : 0), d = dy * 10 + dx;
        if (d < bd) { bd = d; best = id; }
      });
      target = best;
    }
    if (!target) { showChooser(e.clientX, e.clientY, group, cur.id); return; }
    goToItem(target, false);
  }
  // Nhảy tới thẻ xe: nới bộ lọc nếu thẻ đang bị lọc ẩn, sang đúng trang, cuộn tới thẻ và nháy sáng
  async function goToItem(id, scrollImage = true) {
    const it = R.items.find(i => i.id === id); if (!it) return;
    if (R.pane.edit && R.pane.edit.id !== id && !cancelBoxEdit()) return;   // đang chỉnh khung dở: hỏi trước khi chuyển xe
    R.pane.open = true; R.pane.id = id;
        { /*NP:P2-5*/ const gk = groupKeyOf(it); if (R.groupSel.get(gk) !== id) { R.groupSel.set(gk, id); if (R.listIds.length) renderReview(); } }   // đích là phiếu khác của cùng 1 xe: đổi phiếu đang xem của thẻ rồi vẽ lại
    if (!R.listIds.includes(id)) {
      R.filter = 'all'; R.checker = ''; R.search = '';
      const f = $('#rvFilter'); if (f) f.value = 'all'; const c = $('#rvChecker'); if (c) c.value = ''; const q = $('#rvSearch'); if (q) q.value = '';
      R.page = 1; renderReview();
    }
    const idx = R.listIds.indexOf(id), page = idx >= 0 ? Math.floor(idx / R.pageSize) + 1 : R.page;
    if (page !== R.page) { R.page = page; renderReview(); }
    await setFocus(id, 'head', scrollImage);   // 'head': đưa phần ĐẦU thẻ lên (không cuộn nếu đang xem đúng thẻ này)
    const card = document.querySelector(`.rv-card[data-id="${CSS.escape(id)}"]`);
    if (card) { card.classList.remove('rv-flash'); void card.offsetWidth; card.classList.add('rv-flash'); setTimeout(() => card.classList.remove('rv-flash'), 2200); }
  }
  function refreshPaneActions() {
    if (!R.pane.open) return;
    const it = R.items.find(i => i.id === R.pane.id); if (!it) return;
    $('#rvImgActions').innerHTML = quickBarHtml(it, !!(it.bienSo && dsIndex().has(it.bienSo)));
  }
  function applyPaneView() {
    const body = $('#rvImgBody'), p = R.pane;
    markProg(500);                                      // đổi chế độ / mức phóng làm ảnh tự dịch → không tính là người dùng kéo
    body.dataset.mode = p.mode; body.style.setProperty('--z', p.zoom);
    followTag();
    document.querySelectorAll('#rvImgPane [data-pane^="side"], #rvImgPane [data-pane="both"]').forEach(b => b.classList.toggle('btn-primary', b.dataset.pane === (p.mode === 'both' ? 'both' : p.mode)));
  }
  /*NP:P1-1*/ // số mặt của phiếu: rec.pageCount, hoặc suy từ 2 + số phần tử rec.extraBlobs (phiếu cũ chưa có pageCount)
    function pageCountOf(rec) {
      if (!rec) return 0;
      const ex = Array.isArray(rec.extraBlobs) ? rec.extraBlobs.length : 0;
      const pc = Number(rec.pageCount) || Number(rec.pages) || 0;
      const inferred = ex ? 2 + ex : (rec.backBlob ? 2 : 1);
      return Math.max(pc, inferred);
    }
    // Mặt có xe: người dùng ghim > khung đã lưu > it.pageNo/it.page > mặt 1
    function pageOfItem(it, n) {
      const p = R.pane, ov = p.pageOv && p.pageOv.get(it.id), reg = p.regions && p.regions.get(it.id);
      const k = Number(ov) || Number(reg && reg.page) || Number(it.pageNo) || Number(it.page) || 1;
      return Math.min(Math.max(1, k), Math.max(1, n || 1));
    }
    /*NP:P1-2*/ // thanh chọn mặt động; chỉ hiện khi phiếu > 2 mặt (phiếu 1–2 mặt giữ giao diện cũ)
    function markNavCur() {
      const nav = document.getElementById('rvPageNav'); if (!nav) return;
      nav.querySelectorAll('[data-pnav]').forEach(b => {
        const k = Number(b.dataset.pnav); if (!k) return;
        const on = k === R.pane.curPage;
        b.classList.toggle('btn-primary', on); b.classList.toggle('btn-ghost', !on);
      });
    }
    function updatePageNav(it, keepCur) {
      bindPageNav();
      const p = R.pane, nav = document.getElementById('rvPageNav'); if (!nav) return;
      const n = Number(p.navN) || 0, multi = n > 2;
      document.querySelectorAll('#rvImgPane [data-pane="side1"], #rvImgPane [data-pane="side2"]').forEach(b => { b.style.display = multi ? 'none' : ''; });
      const all = document.querySelector('#rvImgPane [data-pane="both"]'); if (all) all.textContent = multi ? 'Tất cả' : 'Cả hai';
      if (!multi || !it) { nav.style.display = 'none'; nav.innerHTML = ''; return; }
      const car = pageOfItem(it, n);
      if (!keepCur) p.curPage = car;
      const known = !!((p.pageOv && p.pageOv.get(it.id)) || (p.regions && p.regions.get(it.id)) || it.pageNo || it.page);
      let h = '';
      for (let k = 1; k <= n; k++) h += `<button type="button" class="btn ${k === p.curPage ? 'btn-primary' : 'btn-ghost'} btn-sm" data-pnav="${k}" title="Xem mặt ${k}">Mặt ${k}</button>`;
      h += '<span class="hint">·</span>'
        + '<button type="button" class="btn btn-secondary btn-sm" data-pnav="owner" title="Nhảy tới mặt 1 (thường có tên chủ xe)">👤 Mặt 1 (chủ xe)</button>'
        + `<button type="button" class="btn btn-secondary btn-sm" data-pnav="car" title="Nhảy tới đúng khung xe đang chọn">🚗 Trang có xe này (mặt ${car})</button>`
        + '<button type="button" class="btn btn-ghost btn-sm" data-pnav="prev" title="Mặt trước (Alt+←)">‹</button>'
        + '<button type="button" class="btn btn-ghost btn-sm" data-pnav="next" title="Mặt sau (Alt+→)">›</button>'
        + '<button type="button" class="btn btn-ghost btn-sm" data-pnav="pin" title="Ghi nhớ: xe này nằm ở mặt đang xem (dùng khi máy chưa xác định được mặt có xe)">📌 Xe ở mặt này</button>'
        + (known ? '' : '<span class="hint">⚠ Chưa biết xe nằm ở mặt nào — chọn mặt rồi bấm 📌</span>');
      nav.innerHTML = h; nav.style.display = 'flex';
    }
    /*NP:P1-3*/ // nhảy tới 1 mặt (cuộn khung ảnh, chuyển về chế độ xem tất cả nếu đang ở chế độ 1 mặt)
    function goPage(k) {
      const p = R.pane, body = document.getElementById('rvImgBody'); if (!p.open || !body) return false;
      const n = Number(p.navN) || 0; k = Math.min(Math.max(1, Number(k) || 1), Math.max(1, n));
      if (p.mode !== 'both') { p.mode = 'both'; applyPaneView(); }
      const pg = body.querySelector(`.rv-pg[data-page="${k}"]`);
      if (!pg) { toast('Mặt ' + k + ' chưa có ảnh trên máy này.', true); return false; }
      const bb = pg.getBoundingClientRect(), r = body.getBoundingClientRect();
      markProg(1200);
      body.scrollTo({ top: Math.max(0, body.scrollTop + (bb.top - r.top) - 8), behavior: 'smooth' });
      p.curPage = k; p.userPanned = true;                  // người dùng chủ động chọn mặt: không tự kéo về xe
      markNavCur();
      return true;
    }
    function bindPageNav() {
      const nav = document.getElementById('rvPageNav'); if (!nav || nav._npBound) return;
      nav._npBound = true;
      nav.addEventListener('click', (e) => {
        const b = e.target.closest('[data-pnav]'); if (!b) return;
        const p = R.pane, it = R.items.find(i => i.id === p.id); if (!it) return;
        const n = Number(p.navN) || 0, v = b.dataset.pnav, cur = Number(p.curPage) || 1;
        if (v === 'owner') goPage(1);
        else if (v === 'car') { p.userPanned = false; if (!scrollImageToItem(it.id)) goPage(pageOfItem(it, n)); }
        else if (v === 'prev') goPage(cur - 1);
        else if (v === 'next') goPage(cur + 1);
        else if (v === 'pin') { (p.pageOv || (p.pageOv = new Map())).set(it.id, cur); updatePageNav(it, true); }
        else goPage(Number(v));
      });
      const body = document.getElementById('rvImgBody');
      if (body && !body._npBound) {
        body._npBound = true; let tm = 0;
        body.addEventListener('scroll', () => {            // theo dõi mặt đang xem để tô sáng nút + làm gốc cho ‹ ›
          if (tm) return;
          tm = setTimeout(() => {
            tm = 0; const p = R.pane; if (!p.open || !(Number(p.navN) > 2)) return;
            const r = body.getBoundingClientRect(); let cur = 1;
            body.querySelectorAll('.rv-pg').forEach(pg => { if (pg.getBoundingClientRect().top <= r.top + body.clientHeight * 0.35) cur = Number(pg.dataset.page) || cur; });
            if (cur !== p.curPage) { p.curPage = cur; markNavCur(); }
          }, 120);
        });
      }
      if (!document._npKeyBound) {
        document._npKeyBound = true;
        document.addEventListener('keydown', (e) => {      // phím tắt mặt trước / sau: Alt+← / Alt+→
          const p = R.pane; if (!p.open || !(Number(p.navN) > 2) || !e.altKey) return;
          if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
          const t = e.target; if (t && /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)) return;
          e.preventDefault(); goPage((Number(p.curPage) || 1) + (e.key === 'ArrowRight' ? 1 : -1));
        });
      }
    }
    async function renderPane(force) {
    const p = R.pane;
    $('#rvImgPane').classList.toggle('hidden', !p.open);
    $('#rvWork').classList.toggle('with-pane', p.open);
    if (!p.open) {   // đóng: dọn ảnh + đặt lại mức phóng
      p.urls.forEach(revoke); p.urls = []; p.loadedId = null; p.loadedScan = null; p.zoom = 100; p.regions = new Map(); p.pendingScroll = null;
      p.userPanned = false; p.focusedId = null; p.dragging = false; p.edit = null; p.recRef = null;
      if (p.ro) { p.ro.disconnect(); p.ro = null; }
      closeChooser(); $('#rvImgBody').innerHTML = ''; { /*NP:P1-4*/ p.navN = 0; p.curPage = 1; const nv0 = document.getElementById('rvPageNav'); if (nv0) { nv0.style.display = 'none'; nv0.innerHTML = ''; } } return;
    }
    const it = R.items.find(i => i.id === p.id); if (!it) return;
    refreshPaneActions();
    $('#rvImgTitle').textContent = '📷 ' + (it.bienSoRaw || '(không đọc được biển)');
    // người dùng đã chuyển sang mục khác trong lúc nạp
        /*NP:P5-1-MOVED*/ // đoạn tải đủ mặt 3..N đã chuyển xuống ngay sau khi nạp rec (tránh dùng rec/token trước khi khai báo)
    if (!force && p.loadedScan === it.scanId) { markBoxes(); updatePageNav(it); /*NP:P1-5*/ return; }
    const token = ++p.token;
    let rec = await DB.dbGet(ST_SCANS, it.scanId);
    if (rec && window.ScanSync && !rec.frontBlob && rec.cloud) {            // phiếu từ máy khác: tải ảnh từ online
      $('#rvImgInfo').textContent = '⏳ Đang tải ảnh từ online…';
      rec = await ScanSync.ensureBlobs(rec);
    }
    if (token !== p.token) return;                      // người dùng đã chuyển sang mục khác trong lúc nạp
    /*NP:P5-1*/ if (rec && window.ScanSync && rec.cloud && rec.frontBlob && (pageCountOf(rec) - 2 > (rec.extraBlobs || []).filter((x) => x && x.blob).length)) { $('#rvImgInfo').textContent = '⏳ Đang tải các mặt còn thiếu từ online…'; rec = await ScanSync.ensureBlobs(rec); if (token !== p.token) return; }
        p.urls.forEach(revoke); p.urls = []; p.loadedId = it.id; p.loadedScan = it.scanId; p.pendingScroll = null;
    p.recRef = rec ? { id: rec.id, extracted: rec.extracted } : null;
    p.regions = effectiveRegions(p.recRef);
    if (p.ro) { p.ro.disconnect(); p.ro = null; }
    if (!rec) { $('#rvImgInfo').textContent = 'Không tìm thấy ảnh phiếu trong máy này (có thể đã xóa hoặc quét ở máy khác).'; $('#rvImgBody').innerHTML = ''; return; }
    $('#rvImgInfo').innerHTML = `Nguồn: <b>${escapeHtml(rec.sheetLabel || rec.fileName || '')}</b> · quét ${new Date(rec.timestamp).toLocaleString('vi-VN')} · mã ${escapeHtml(rec.id.slice(0, 8))}`
      + ` <button type="button" class="btn btn-ghost btn-sm" data-rvrescan="${escapeHtml(it.id)}" title="Gọi lại Gemini đọc lại ảnh phiếu này và so với lần quét trước">🔄 Quét lại</button>`
      + (window.ScanFiles ? ` <button type="button" class="btn btn-ghost btn-sm" data-rvdl="pdf" data-scan="${escapeHtml(rec.id)}">⬇ PDF đầy đủ</button>` : '')
      + (rec._cloudMsg ? ` <span class="error-text">${escapeHtml(rec._cloudMsg)}</span>` : '');
    $('#rvImgBody').innerHTML = pageBlock('Mặt 1', rec.frontBlob, rec.frontMime, p.urls, 1) +
      (rec.backBlob ? pageBlock('Mặt 2 (xác nhận / chữ ký)', rec.backBlob, rec.backMime, p.urls, 2) : '<div class="rv-pg" data-page="2"><div class="rv-pg-label">Mặt 2</div><div class="sv-empty">Phiếu không có mặt 2.</div></div>') +
      (rec.extraBlobs || []).map((x, i) => (x && x.blob) ? pageBlock('Mặt ' + (i + 3), x.blob, x.mime, p.urls, i + 3) : '').join('');   // mặt 3..N
    markProg(600);                                      // nạp ảnh mới: mọi dịch chuyển cuộn lúc này không tính là người dùng kéo
    applyPaneView();
    drawBoxes();
    p.navN = pageCountOf(rec); updatePageNav(it);   /*NP:P1-6*/ // số mặt + thanh chọn mặt (chỉ hiện khi > 2 mặt)
        if (window.ResizeObserver) { p.ro = new ResizeObserver(layoutBoxes); document.querySelectorAll('#rvImgBody .rv-pg-img').forEach(i => p.ro.observe(i)); }
    scrollImageToItem(it.id);                           // mở ảnh là tới ngay chỗ xe đang xem
    maybeAutoOrient(rec);                               // phiếu cũ chưa kiểm hướng -> tự nhận hướng (nền)
    updateBoxBar();
  }
  // scroll: true = cuộn thẻ vào vùng nhìn · 'center' = đưa thẻ ra giữa · imgScroll: cuộn khung ảnh tới đúng chỗ xe này
  async function setFocus(id, scroll, imgScroll = true) {
    if (R.pane.edit && R.pane.edit.id !== id && !cancelBoxEdit()) return;   // đang chỉnh khung dở: hỏi trước khi chuyển xe (không tự lưu)
    const p = R.pane, changed = p.focusedId !== id;     // chuyển sang xe KHÁC so với lần focus trước?
    if (changed) p.userPanned = false;                  // xe mới → bỏ ghi nhận «người dùng đã tự kéo ảnh» của xe cũ
    p.focusedId = id;
    p.open = true; p.id = id;
    document.querySelectorAll('.rv-card.rv-focus').forEach(c => c.classList.remove('rv-focus'));
    const card = document.querySelector(`.rv-card[data-id="${CSS.escape(id)}"]`);
    if (card) {
      card.classList.add('rv-focus');
      if (scroll === 'head') revealCardHead(card);
      else if (scroll) card.scrollIntoView({ block: scroll === 'center' ? 'center' : 'nearest', behavior: scroll === 'center' ? 'smooth' : 'auto' });
    }
    await renderPane(false);
    markBoxes();
    // Đưa ảnh về đúng xe — TRỪ khi vẫn là xe này, người dùng đã tự kéo ảnh để đọc thông tin xe đó và khung xe còn trong tầm nhìn
    if (imgScroll && (changed || !p.userPanned || !boxInView(id))) scrollImageToItem(id);
  }
  function closePane() { if (!cancelBoxEdit()) return; R.pane.open = false; document.querySelectorAll('.rv-card.rv-focus').forEach(c => c.classList.remove('rv-focus')); renderPane(false); }
  // Mục trước / sau trong danh sách đang lọc (tự sang trang nếu cần) — duyệt phiếu liên tục
  function stepFocus(d) {
    const i = R.listIds.indexOf(R.pane.id), j = i + d;
    if (i < 0 || j < 0 || j >= R.listIds.length) return;
    if (!cancelBoxEdit()) return;                                         // đang chỉnh khung dở: hỏi trước khi chuyển xe
    const page = Math.floor(j / R.pageSize) + 1;
    if (page !== R.page) { R.page = page; R.pane.id = R.listIds[j]; renderReview(); setFocus(R.listIds[j], true); }
    else setFocus(R.listIds[j], true);
  }

  /* ---- KÉO ẢNH (pan): bấm giữ chuột trái rồi kéo để dời vị trí xem; kéo xong không bị tính là «click» ---- */
  function enablePan(el) {
    if (!el) return;
    let st = null;
    el.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || e.pointerType === 'touch' || e.target.closest('a,button,iframe,input,select,textarea')) return;   // cảm ứng đã cuộn tự nhiên
      st = { x: e.clientX, y: e.clientY, sl: el.scrollLeft, stp: el.scrollTop, id: e.pointerId }; el._moved = false;
    });
    el.addEventListener('pointermove', (e) => {
      if (!st) return;
      const dx = e.clientX - st.x, dy = e.clientY - st.y;
      if (!el._moved) { if (Math.hypot(dx, dy) < 4) return; el._moved = true; el.classList.add('panning'); try { el.setPointerCapture(st.id); } catch (err) { /* bỏ qua */ } }
      el.scrollLeft = st.sl - dx; el.scrollTop = st.stp - dy; e.preventDefault();
    });
    const end = () => { if (!st) return; st = null; el.classList.remove('panning'); el._panEnd = Date.now(); };
    el.addEventListener('pointerup', end); el.addEventListener('pointercancel', end);
    el.addEventListener('click', (e) => { if (el._moved && Date.now() - (el._panEnd || 0) < 150) { e.stopPropagation(); e.preventDefault(); el._moved = false; } }, true);
    el.addEventListener('dragstart', (e) => e.preventDefault());
  }
  // Chiều cao thanh công cụ dính trên cùng -> các phần dính khác (tiêu đề cột Phiếu/Sheet, khung ảnh) nằm NGAY DƯỚI, không bị đè
  function syncStickyOffset() {
    const tb = document.querySelector('#scanReviewModal .rv-toolbar'), m = document.querySelector('#scanReviewModal .modal');
    if (tb && m) m.style.setProperty('--rv-sticky', (tb.offsetHeight + 2) + 'px');
  }

  function bindReviewUI() {
    enableTagDrag($('#rvImgBody'));                    // phải gắn TRƯỚC enablePan (kéo nhãn không được kéo cả ảnh)
    enableBoxEdit($('#rvImgBody')); bindBoxKeys();     // chỉnh khung biển số (kéo / vẽ lại / phím mũi tên) — cũng phải trước enablePan
    enablePan($('#rvImgBody')); window.addEventListener('resize', syncStickyOffset);
    $('#rvImgBody').addEventListener('scroll', onImgScroll, { passive: true });   // nhãn chạy theo + nhận biết người dùng tự kéo ảnh
    window.addEventListener('resize', followTag);
    $('#rvImgBody').addEventListener('click', onRotateClick);   // nút xoay (nút không kích hoạt «bấm ảnh → xe» vì onImageClick bỏ qua button)
    $('#rvImgBody').addEventListener('click', onImageClick);   // bấm ảnh → tới xe (sau enablePan: kéo ảnh xong không bị tính là click)
    $('#btnScanOpenReview').addEventListener('click', open);
    $('#rvUndo').addEventListener('click', () => stepHistory(-1));
    $('#rvRedo').addEventListener('click', () => stepHistory(1));
    $('#btnRvFull').addEventListener('click', () => { prefs.full = !prefs.full; savePrefs(); applyFullscreen(); });
    $('#rvFilter').addEventListener('change', (e) => { R.filter = e.target.value; R.page = 1; renderReview(); });
    // #rvAvFilter: reset cả R.page để không lệch với danh sách đếm; handler này thay cho handler cũ trong scan-recheck.js (đã bỏ _rvBound)
    { const avEl = document.getElementById('rvAvFilter');
      if (avEl && !avEl._rvBoundNew) {
        avEl._rvBoundNew = true;
        avEl.addEventListener('change', () => { R.page = 1; renderReview(); });
      } }
    $('#rvChecker').addEventListener('change', (e) => { R.checker = e.target.value; R.page = 1; renderReview(); });
    $('#rvSearch').addEventListener('input', (e) => { R.search = e.target.value.trim(); R.page = 1; renderReview(); });
    // Thanh công cụ: người kiểm phiếu mặc định (cột AQ) + 2 tùy chọn
    $('#rvAssignee').addEventListener('change', (e) => {
      let val = e.target.value;
      if (val === ADD_NEW) val = (typeof addAssigneeToList === 'function' && addAssigneeToList(window.prompt('Nhập tên người kiểm phiếu mới:'))) || '';
      prefs.assignee = val; savePrefs(); buildAssigneeSelect(); renderReview();
    });
    $('#rvChkTag').addEventListener('change', (e) => { prefs.tag = e.target.checked; savePrefs(); renderReview(); });
    $('#rvChkQuick').addEventListener('change', (e) => { prefs.quick = e.target.checked; savePrefs(); });
    // #2: cờ SHOW_APPLY_ALL. Khi false KHÔNG gắn handler — không còn đường kích hoạt áp dụng hàng loạt do bấm nhầm.
    if (SHOW_APPLY_ALL) {
      $('#btnRvApplyAll').addEventListener('click', async () => {
        const todo = pendingViews(R.items.map(computeView));
        if (!todo.length) return;
        if (!isWriteConnected() && !confirm('Chưa kết nối Apps Script 2 chiều: thay đổi chỉ lưu trên máy này. Vẫn áp dụng?')) return;
        if (!confirm(`Áp dụng ${todo.length} mục theo các lựa chọn hiện tại?\nMục "Để kiểm sau" sẽ không sửa dữ liệu, chỉ ghi cảnh báo vào cột kết quả.`)) return;
        await applyViews(todo, 'Đang áp dụng');
      });
    } else {
      // Ẩn phòng khi DOM chèn trễ (modal chưa render lúc bind)
      const _hide = () => { const b = document.getElementById('btnRvApplyAll'); if (b) b.style.display = 'none'; };
      _hide(); setTimeout(_hide, 0); setTimeout(_hide, 500);
    }
    $('#rvPager').addEventListener('click', (e) => {
      const b = e.target.closest('[data-act="page"]'); if (!b) return;
      R.page = parseInt(b.dataset.p, 10); renderReview(); $('#rvList').scrollIntoView({ block: 'start' });
    });
    const work = $('#rvWork');
    // --- thay đổi giá trị: quyết định, sửa tay 2 bên, tick kiểm ảnh ---
    work.addEventListener('change', async (e) => {
      const el = e.target.closest('[data-act]'); if (!el) return;
      const it = R.items.find(i => i.id === el.dataset.id); if (!it) return;
      const act = el.dataset.act, key = el.dataset.field;
      if (act === 'decide') {
        await track(it, `Đổi quyết định «${labelOf(key)}»`, async () => {
          it.decisions[key] = el.value;
          // Quyết định chọn rõ nguồn nào thì nguồn đó được ghi nhận (để lúc ghi KHÔNG lấy nhầm nguồn còn lại)
          if (el.value === 'apply') it.source[key] = 'scan'; else if (el.value === 'skip' || el.value === 'sheetfix') it.source[key] = 'sheet'; else delete it.source[key];
          await persistEdit(it);
        });
        rerenderCard(it);
      }
      else if (act === 'decide-orphan') { await track(it, 'Đổi quyết định phiếu lạ', async () => { it.orphanDecision = el.value; await persistEdit(it); }); rerenderCard(it); }
      else if (act === 'edit-plate') await onEditPlate(it, el.value);
      else if (act === 'edit-scan') await onEditScan(it, key, el.value);
      else if (act === 'edit-sheet') await onEditSheet(it, key, el.value);
      else if (act === 'toggle-dead') await onToggleDead(it, el.checked);
      else if (act === 'tick-img') await onToggleImgChecked(it, el.checked);
      else if (act === 'party-role') await onPartyRole(it, el.value);
            else if (act === 'role-set') await onRoleSet(it, el.value);   /*NP:P3-8*/
      else if (act === 'party-move') await onPartyMove(it, key, el.value);
      else if (act === 'slot-x') await onSlotEdit(it, 'x', el.value);
      else if (act === 'slot-y') await onSlotEdit(it, 'y', el.value);
      else if (act === 'party-edit') await onPartyEdit(it, key, el.value);
      else if (act === 'cf-edit') await onCfEdit(it, key, el.value);
    });
    // Enter trong ô «Tên trường» / «Giá trị» = bấm «➕ Thêm trường»
    work.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' || !e.target.dataset || !e.target.dataset.cf) return;
      e.preventDefault(); const box = e.target.closest('.rv-custom');
      // Ô tìm cột: Enter = chọn kết quả đầu tiên; ô giá trị: Enter = thêm trường
      if (e.target.dataset.cf === 'search') { const first = box && box.querySelector('.rv-cf-opt'); if (first) first.click(); return; }
      const add = box && box.querySelector('[data-act="cf-add"]'); if (add) add.click();
    });
    // Ô «Tìm cột trên Sheet»: gõ đến đâu lọc gợi ý đến đó (focus lần đầu = hiện toàn bộ cột chọn được)
    const cfShow = (el) => {
      const it = R.items.find(i => i.id === el.dataset.id), res = el.parentNode.querySelector('[data-cf="results"]'); if (!it || !res) return;
      res.innerHTML = cfResultsHtml(it, el.value); res.hidden = false;
    };
    work.addEventListener('input', (e) => { if (e.target.dataset && e.target.dataset.cf === 'search') cfShow(e.target); });
    work.addEventListener('focusin', (e) => { if (e.target.dataset && e.target.dataset.cf === 'search') cfShow(e.target); });
    // Bấm ra ngoài ô tìm kiếm → đóng danh sách gợi ý
    document.addEventListener('mousedown', (e) => {
      work.querySelectorAll('[data-cf="results"]:not([hidden])').forEach(r => { if (!r.parentNode.contains(e.target)) r.hidden = true; });
    });
    // nhấp đúp ảnh: phóng to / vừa khung (nhấp đơn dành cho kéo ảnh)
    work.addEventListener('dblclick', (e) => { if (R.pane.edit) return; if (e.target.classList && (e.target.classList.contains('rv-pg-img') || e.target.classList.contains('rv-box'))) { R.pane.zoom = R.pane.zoom > 100 ? 100 : 200; applyPaneView(); } });
    // --- bấm nút ---
    work.addEventListener('click', async (e) => {
      const rb = e.target.closest('[data-rvrescan]');   // nút «Quét lại» trong khung ảnh phiếu
      if (rb) { const rit = R.items.find(i => i.id === rb.dataset.rvrescan); if (rit) await rescanSheet(rit); return; }
      const pb = e.target.closest('[data-pane]');
      if (pb) {
        const a = pb.dataset.pane, p = R.pane;
        if (a === 'close') closePane();
        else if (a === 'prev') stepFocus(-1);
        else if (a === 'next') stepFocus(1);
        else if (a === 'side1' || a === 'side2' || a === 'both') { p.mode = a === 'both' ? 'both' : a; applyPaneView(); }
        else if (a === 'zoomin') { p.zoom = Math.min(300, p.zoom + 25); applyPaneView(); }
        else if (a === 'zoomout') { p.zoom = Math.max(50, p.zoom - 25); applyPaneView(); }
        else if (a === 'zoomfit') { p.zoom = 100; applyPaneView(); }
        return;
      }
      // Khung ảnh đang mở: bấm vào thẻ khác -> ảnh chuyển theo thẻ đó
      // Bấm vào thông tin xe → khung ảnh chuyển tới đúng chỗ xe đó (bấm vào ô nhập / nút của thẻ đang xem thì không giật ảnh)
      const card = e.target.closest('.rv-card');
      if (card) {
        const interactive = !!e.target.closest('input,select,textarea,button,a,label,[data-act]');
        if (R.pane.open) { if (card.dataset.id !== R.pane.id || !interactive) setFocus(card.dataset.id, false, true); }
        else if (!interactive && e.target.closest('.rv-card-head,.rv-field,.rv-head-plate,.rv-split-head')) setFocus(card.dataset.id, false, true);
      }
      const b = e.target.closest('[data-act]'); if (!b || ['SELECT', 'INPUT', 'TEXTAREA'].includes(b.tagName)) return;
      const it = R.items.find(i => i.id === b.dataset.id); if (!it) return;
      const act = b.dataset.act;
      if (act === 'view') { R.pane.zoom = 100; await setFocus(it.id, true); }
      else if (act === 'rescan') await rescanSheet(it);
            else if (act === 'grp-pick') { if (b.dataset.pick) await goToItem(b.dataset.pick); }   /*NP:P2-7*/ // nhảy tới phiếu k của cùng 1 xe (đúng trang, đúng khung)
      else if (act === 'apply-one') {
        if (!isWriteConnected() && !confirm('Chưa kết nối ghi Sheet: chỉ lưu trên máy. Vẫn áp dụng?')) return;
        await applyViews([computeView(it)], 'Đang áp dụng');
      } else if (act === 'apply-field') {
        // Áp dụng RIÊNG 1 trường (các trường khác giữ nguyên, vẫn chờ quyết định)
        await applyViews([computeView(it)], 'Đang áp dụng', [b.dataset.field]);
      } else if (act === 'quick-sheet') await quickConfirm(it, 'sheet');
      else if (act === 'quick-scan') await quickConfirm(it, 'scan');
      else if (act === 'quick-sign') await quickSign(it);
      else if (act === 'pick-plate') await onEditPlate(it, b.dataset.plate);
      else if (['dec-accept', 'dec-pick', 'dec-orphan', 'dec-skip', 'dec-refit'].includes(act)) await decAct(act, b, it);   /*NP:P7-5*/
            else if (act === 'plate-split' || act === 'plate-move') await plateMoveAct(act, it);   /*AL:P5*/
      else if (act === 'add-status') {
        toast('Muốn thêm nhóm mới: dùng nút «Thêm nhóm trạng thái» (có xác nhận, hiện số dòng bị ảnh hưởng).');
        rerenderCard(it);
      }
      else if (act === 'orphan-apply' || act === 'orphan-skip') {
        if (act === 'orphan-apply' && !confirmSource('scan', 'Xe chưa có trong danh sách' + (it.bienSoRaw ? ' ' + it.bienSoRaw : '') + ' — thêm 1 hàng mới vào sheet đang làm việc')) return;
        // «Ghi phiếu lạ» là thao tác CHỦ ĐỘNG (đã hỏi xác nhận) → ghi lên Sheet ngay. Server nhận dạng hàng theo biển số nên gửi lại không tạo hàng trùng.
        await mutateThenMaybeApply(it, act === 'orphan-apply' ? 'Phiếu lạ: thêm hàng mới vào sheet' : 'Phiếu lạ: không ghi', undefined, async () => {
          it.orphanDecision = act === 'orphan-apply' ? 'apply' : 'skip';
          if (act === 'orphan-apply') { it.imgChecked = true; it.orphanSheet = false; it.pushError = ''; }   // bỏ cờ «đã ghi» cũ (có thể sót từ lần lỗi) để gửi lại thật sự
        }, act === 'orphan-apply');
      }
      else if (act === 'orphan-cleanup') { await cleanupOrphanRow(it); rerenderCard(it); }
      else if (act === 'user-add') await onPartyRole(it, 'user');
      else if (act === 'user-remove') await onPartyRole(it, 'none');
      else if (act === 'party-apply') await onPartyApply(it);
      else if (act === 'party-unmove') await onPartyUnmove(it, b.dataset.field);
      else if (act === 'cf-pick') onCfPick(b.closest('.rv-cf-add'), b.dataset.header);
      else if (act === 'cf-add') await onCfAdd(it, b.closest('.rv-cf-add'));
      else if (act === 'cf-apply') await onCfApply(it, [b.dataset.field]);
      else if (act === 'cf-apply-all') await onCfApply(it, null);
      else if (act === 'cf-del') await onCfDel(it, b.dataset.field);
      else if (act === 'field-scan') await setFieldSource(it, b.dataset.field, 'scan');
      else if (act === 'field-sheet') await setFieldSource(it, b.dataset.field, 'sheet');
      else if (act === 'slot-add') await onSlotAdd(it.scanId, parseInt(b.dataset.x, 10) || 0);
      else if (act === 'slot-del') await onSlotDelete(it);
      else if (act === 'revert') { // hoàn tác chỉnh sửa của 1 trường
        const k = b.dataset.field;
        await track(it, `Hoàn tác chỉnh sửa «${labelOf(k)}»`, async () => {
          delete it.edits[k]; delete it.sheetEdits[k]; delete it.decisions[k]; delete it.source[k]; delete it.fieldChecked[k];
          if (it.recheck && it.recheck.locked) delete it.recheck.locked[k];   // mở khóa AI cho trường này
          it.imgChecked = false;
          await persistEdit(it);
        });
        rerenderCard(it);
      }
    });
  }

  /* ------------------------------------------------------------------ */
  /* 5b. QUÉT LẠI PHIẾU (gọi lại Gemini → so với lần quét trước)           */
  /* ------------------------------------------------------------------ */
  /* Luồng: bấm «🔄 Quét lại» → đọc ảnh phiếu đang lưu → ScanApp.analyzeSheet (Gemini) → ghép từng xe MỚI đọc được vào đúng mục xe cũ
     (cùng biển số; không thì theo vị trí xe trên ảnh) → bảng so sánh: ô khác lần trước được TÔ MÀU, kèm ảnh phiếu để đối chiếu.
     Người dùng chọn từng trường «Giữ cũ» / «Dùng mới», hoặc bấm «⚡ Tự động áp dụng kết quả mới».
     Hủy / đóng bảng = KHÔNG đổi gì. Giá trị người dùng đã sửa tay được bảo vệ khi tự động (chọn tay vẫn ghi đè được). Chưa ghi gì lên Sheet:
     sau khi áp dụng, mục chuyển sang «chờ áp dụng» và đi theo luồng «Áp dụng» như bình thường. */
  const RS = { busy: false, ctx: null, urls: [] };
  const RS_FIELDS = [
    { k: 'bienSo', label: 'Biển số', kind: 'plate' },
    { k: 'chuXe', label: 'Chủ phương tiện', kind: 'text' },
    { k: 'cccd', label: 'Số CCCD/MST', kind: 'cccd' },
    { k: 'soDienThoai', label: 'Số điện thoại', kind: 'phone' },
    { k: 'trangThaiXe', label: 'Trạng thái xe (tình trạng phương tiện)', kind: 'text' },
    { k: 'ghiChu', label: 'Ghi chú', kind: 'text' },
    { k: 'tinhTrangCamKet', label: 'Tình trạng cam kết', kind: 'text' },
    { k: 'partyTen', label: 'Người sử dụng / mua - Họ tên', kind: 'text' },
    { k: 'partyCccd', label: 'Người sử dụng / mua - CCCD', kind: 'cccd' },
    { k: 'partySdt', label: 'Người sử dụng / mua - SĐT', kind: 'phone' },
  ];
  const RS_PARTY = { partyTen: 'ten', partyCccd: 'cccd', partySdt: 'sdt' };
  // Ghi giá trị MỚI vào scanData của mục (từng nhóm khóa đi cùng nhau)
  const RS_SET = {
    chuXe: (d, n) => { d.chuXe = n.chuXe; d.chuPhieu = n.chuPhieu; d.tenDKX = n.tenDKX; d.ownerFromHead = n.ownerFromHead; },
    cccd: (d, n) => { d.cccd = n.cccd; }, soDienThoai: (d, n) => { d.soDienThoai = n.soDienThoai; },
    ghiChu: (d, n) => { d.ghiChu = n.ghiChu; }, tinhTrangCamKet: (d, n) => { d.tinhTrangCamKet = n.tinhTrangCamKet; },
    trangThaiXe: (d, n) => { d.tinhTrangCode = n.tinhTrangCode; d.tinhTrangLabel = n.tinhTrangLabel; d.tinhTrangGoc = n.tinhTrangGoc; },
    partyTen: (d, n) => { d.partyTen = n.partyTen; d.nguoiDung = n.nguoiDung; },
    partyCccd: (d, n) => { d.partyCccd = n.partyCccd; }, partySdt: (d, n) => { d.partySdt = n.partySdt; },
  };
  const rsRead = (data, k) => k === 'trangThaiXe' ? scanStatus({ scanData: data }) : String((data || {})[k] == null ? '' : data[k]).trim();
  const rsNorm = (kind, v) => kind === 'cccd' ? String(v || '').replace(/\D/g, '') : kind === 'phone' ? C.normPhone(String(v || '')) : kind === 'plate' ? norm(v) : C.flat(v);
  // Giá trị người dùng ĐÃ SỬA TAY của trường này (null = chưa sửa)
  function rsHand(it, k) {
    if (k === 'bienSo') return it.plateEdited ? String(it.bienSoRaw || '') : null;
    if (RS_PARTY[k]) {
      const f = partyF(RS_PARTY[k]);
      for (const role of Object.keys(PARTY_ROLES)) { const pk = partyKey(role, f); if (pk in it.edits) return String(it.edits[pk]); }
      return (f.k in it.partyEdits) ? String(it.partyEdits[f.k]) : null;
    }
    return (k in it.edits) ? String(it.edits[k]) : null;
  }
  // Bỏ chỉnh sửa tay / quyết định cũ của trường vừa nhận giá trị mới (để dòng đối chiếu tính lại từ giá trị mới)
  function rsReset(it, k) {
    const keys = RS_PARTY[k] ? Object.keys(PARTY_ROLES).map(r => partyKey(r, partyF(RS_PARTY[k]))) : [k];
    keys.forEach(x => { delete it.edits[x]; delete it.decisions[x]; delete it.source[x]; delete it.fieldChecked[x]; delete it.sheetEdits[x]; });
    if (RS_PARTY[k]) delete it.partyEdits[RS_PARTY[k]];
  }
  // Ghép xe MỚI đọc được ↔ mục xe CŨ của tờ: 1) cùng biển số  2) cùng vị trí xe trên ảnh. Còn dư: xe mới / xe cũ không còn thấy.
  function rsMatch(items, vehicles) {
    const pairs = [], usedV = new Set(), usedI = new Set();
    items.forEach(it => {
      if (!it.bienSo) return;
      const vi = vehicles.findIndex((v, i) => !usedV.has(i) && norm(v.bienSo) === it.bienSo);
      if (vi >= 0) { pairs.push({ it, v: vehicles[vi], idx: vi, by: 'cùng biển số' }); usedV.add(vi); usedI.add(it.id); }
    });
    items.forEach(it => {
      if (usedI.has(it.id)) return;
      const x = slotInfo(it.scanId).xOf.get(it.id) || it.slotX, vi = x ? x - 1 : -1;
      if (vi >= 0 && vi < vehicles.length && !usedV.has(vi)) { pairs.push({ it, v: vehicles[vi], idx: vi, by: 'theo vị trí xe ' + x + ' trên phiếu' }); usedV.add(vi); usedI.add(it.id); }
    });
    return { pairs, newVs: vehicles.map((v, idx) => ({ v, idx })).filter(o => !usedV.has(o.idx)), lost: items.filter(it => !usedI.has(it.id)) };
  }
  const rsB64 = (blob) => new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(String(fr.result).split(',')[1]); fr.onerror = () => rej(fr.error); fr.readAsDataURL(blob); });
  const rsPrep = async (blob, mime) => ({ blob, mime: mime || blob.type || 'image/jpeg', base64: await rsB64(blob) });
  const rsBusyBtns = (on) => document.querySelectorAll('[data-act="rescan"],[data-rvrescan]').forEach(b => { b.disabled = on; });

  async function rescanSheet(it) {
    if (RS.busy) { toast('Đang quét lại một phiếu — chờ xong rồi thử lại.', true); return; }
    RS.busy = true; rsBusyBtns(true);
    toast('🔄 Đang gọi Gemini đọc lại ảnh phiếu… (có thể mất vài chục giây)');
    try {
      let rec = await DB.dbGet(ST_SCANS, it.scanId);
      if (rec && window.ScanSync && !rec.frontBlob && rec.cloud) rec = await ScanSync.ensureBlobs(rec);   // phiếu từ máy khác: tải ảnh từ online trước
      if (!rec || !rec.frontBlob) throw new Error((rec && rec._cloudMsg) || 'Máy này không có ảnh phiếu để quét lại (đã xóa hoặc quét ở máy khác chưa tải về).');
      const front = await rsPrep(rec.frontBlob, rec.frontMime), back = rec.backBlob ? await rsPrep(rec.backBlob, rec.backMime) : null;
      const extras = []; for (const x of (rec.extraBlobs || [])) if (x && x.blob) extras.push(await rsPrep(x.blob, x.mime));
      const res = await S.analyzeSheet({ front, back, extras, onStatus: (m) => { const el = $('#rvFooterSummary'); if (el) el.textContent = '🔄 ' + m; } });
      await openRescan(it, rec, res);
    } catch (e) { toast('Quét lại không thành công: ' + (e && e.message || e), true); }
    finally { RS.busy = false; rsBusyBtns(false); }
  }

  // Dựng dữ liệu so sánh rồi mở bảng
  async function openRescan(it, rec, res) {
    const items = R.items.filter(i => i.scanId === rec.id), vehicles = (res.extracted && res.extracted.vehicles) || [];
    const m = rsMatch(items, vehicles);
    const rows = m.pairs.map(p => {
      const nd = buildScanData(res.extracted, p.v), fields = [];
      for (const f of RS_FIELDS) {
        const oldV = f.k === 'bienSo' ? String(p.it.bienSoRaw || '') : rsRead(p.it.scanData, f.k);   // «lần quét trước» = dữ liệu máy đọc, chưa tính sửa tay
        const newV = f.k === 'bienSo' ? String(p.v.bienSo || '').trim() : rsRead(nd, f.k);
        const hand = rsHand(p.it, f.k), diff = rsNorm(f.kind, oldV) !== rsNorm(f.kind, newV);
        // Mặc định «Giữ cũ». Tự động: dùng mới cho ô khác, TRỪ ô người dùng đã sửa tay và Biển số (đổi biển ảnh hưởng cả mục — phải chọn tay)
        fields.push({ f, oldV, newV, hand, diff, dec: 'keep', auto: diff && hand == null && f.k !== 'bienSo' });
      }
      return { it: p.it, v: p.v, idx: p.idx, by: p.by, nd, fields, regionKey: rec.id + '|' + (norm(p.v.bienSo) || ('#' + p.idx)), found: !!(p.it.bienSo && dsIndex().has(p.it.bienSo)) };
    });
    RS.ctx = { it, rec, res, rows, newVs: m.newVs.map(o => Object.assign(o, { add: false, regionKey: rec.id + '|' + (norm(o.v.bienSo) || ('#' + o.idx)) })), lost: m.lost, showSame: false };
    rsEnsureModal(); rsRender(); $('#rvRescanModal').classList.remove('hidden');
    const nd = rows.reduce((n, r) => n + r.fields.filter(x => x.diff).length, 0);
    toast(nd || m.newVs.length ? `🔄 Quét lại xong: ${nd} ô khác lần trước${m.newVs.length ? ', ' + m.newVs.length + ' xe mới' : ''} — xem bảng so sánh.` : '🔄 Quét lại xong: kết quả GIỐNG HỆT lần trước.');
  }

  function rsEnsureModal() {
    let md = $('#rvRescanModal'); if (md) return md;
    if (!$('#rvRescanCss')) {
      const st = document.createElement('style'); st.id = 'rvRescanCss';
      st.textContent = `.rs-grid{display:flex;gap:12px;flex-wrap:wrap}.rs-imgs{flex:1 1 300px;max-height:64vh;overflow:auto}.rs-res{flex:2 1 460px;max-height:64vh;overflow:auto}
        .rs-pg{position:relative;width:100%;margin-bottom:8px}.rs-pg.zoom{width:220%}.rs-pg img{width:100%;display:block;cursor:zoom-in;border:1px solid rgba(128,128,128,.4)}.rs-pg.zoom img{cursor:zoom-out}
        .rs-box{position:absolute;box-sizing:border-box;border:2px solid #e67e00;pointer-events:none}.rs-box.cur{border-color:#e00;box-shadow:0 0 0 3px rgba(255,0,0,.35)}
        .rs-box-tag{position:absolute;left:0;top:-1.5em;background:#e67e00;color:#fff;font-size:11px;line-height:1.4;padding:0 4px;white-space:nowrap}.rs-box.cur .rs-box-tag{background:#e00}
        .rs-ch{background:rgba(255,40,40,.55);font-weight:700;border-radius:2px}.rs-ch-new{background:rgba(0,170,80,.6);font-weight:700;border-radius:2px}
        .rs-card{border:1px solid rgba(128,128,128,.35);border-radius:8px;padding:8px;margin-bottom:10px}.rs-card table{width:100%;border-collapse:collapse}.rs-card td,.rs-card th{padding:4px 6px;border-top:1px solid rgba(128,128,128,.25);vertical-align:top;text-align:left}
        .rs-old{background:rgba(255,80,80,.16)}.rs-new{background:rgba(0,170,80,.18)}.rs-diff-row td:first-child{font-weight:600}.rs-same-row{opacity:.65}`;
      document.head.appendChild(st);
    }
    md = document.createElement('div'); md.id = 'rvRescanModal'; md.className = 'modal-overlay hidden'; md.style.zIndex = 10060;
    md.innerHTML = `<div class="modal modal-xl"><div class="modal-header"><h2>🔄 Quét lại phiếu — so với lần quét trước</h2><button type="button" class="modal-close" data-rs="close">✕</button></div>
      <div class="modal-body"><div id="rvRsInfo" class="rv-warn"></div>
      <div class="rv-toolbar" style="margin:8px 0;display:flex;gap:6px;flex-wrap:wrap;align-items:center">
        <button type="button" class="btn btn-secondary btn-sm" data-rs="allnew">Chọn tất cả ô khác: dùng mới</button>
        <button type="button" class="btn btn-ghost btn-sm" data-rs="allkeep">Bỏ chọn tất cả (giữ cũ)</button>
        <label class="hint"><input type="checkbox" data-rs="same"> Hiện cả trường giống nhau</label></div>
      <div class="rs-grid"><div class="rs-imgs" id="rvRsImgs"></div><div class="rs-res" id="rvRsBody"></div></div></div>
      <div class="modal-footer" style="display:flex;gap:8px;justify-content:flex-end;align-items:center;padding:12px 16px;flex-wrap:wrap">
        <span id="rvRsSummary" class="hint" style="margin-right:auto"></span>
        <button type="button" class="btn btn-secondary" data-rs="close">Đóng (không đổi gì)</button>
        <button type="button" class="btn btn-secondary" data-rs="auto" title="Dùng kết quả mới cho mọi ô khác lần trước (trừ ô bạn đã sửa tay và Biển số) + thêm xe mới">⚡ Tự động áp dụng kết quả mới</button>
        <button type="button" class="btn btn-primary" data-rs="apply">✔ Áp dụng các lựa chọn</button></div></div>`;
    document.body.appendChild(md);
    md.addEventListener('click', (e) => {
      const b = e.target.closest('[data-rs]'); const img = e.target.closest('.rs-pg img'), go = e.target.closest('[data-rsgo]');
      if (go) { rsGoto(go.dataset.rsgo); return; }                       // «📍 Xem xe này trên ảnh»
      if (img) { img.parentElement.classList.toggle('zoom'); return; }
      if (!b || !RS.ctx) return;
      const a = b.dataset.rs, x = RS.ctx;
      if (a === 'close') rsClose();
      else if (a === 'allnew') { x.rows.forEach(r => r.fields.forEach(f => { if (f.diff) f.dec = 'new'; })); x.newVs.forEach(n => { n.add = true; }); rsRender(); }
      else if (a === 'allkeep') { x.rows.forEach(r => r.fields.forEach(f => { f.dec = 'keep'; })); x.newVs.forEach(n => { n.add = false; }); rsRender(); }
      else if (a === 'auto') rsApply(true);
      else if (a === 'apply') rsApply(false);
    });
    md.addEventListener('change', (e) => {
      const t = e.target, x = RS.ctx; if (!x) return;
      if (t.dataset.rs === 'same') { x.showSame = t.checked; rsRender(); }
      else if (t.dataset.rsd) { const [i, k] = t.dataset.rsd.split('|'); const f = x.rows[+i].fields.find(q => q.f.k === k); if (f) { f.dec = t.value; rsSummary(); } }
      else if (t.dataset.rsnew != null) { x.newVs[+t.dataset.rsnew].add = t.checked; rsSummary(); }
    });
    return md;
  }
  function rsClose() { const md = $('#rvRescanModal'); if (md) md.classList.add('hidden'); RS.urls.forEach(u => URL.revokeObjectURL(u)); RS.urls = []; RS.ctx = null; }
  // Tô đúng KÝ TỰ khác nhau giữa lần quét trước (a) và kết quả mới (b) — dễ thấy máy đọc sai chữ / số nào (LCS theo ký tự)
  function rsDiffHtml(a, b) {
    a = String(a == null ? '' : a); b = String(b == null ? '' : b);
    const A = [...a], B = [...b], n = A.length, m = B.length;
    if (!n || !m || n * m > 60000) return { a: escapeHtml(a), b: escapeHtml(b) };
    const L = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = A[i] === B[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
    const oa = [], ob = []; let i = 0, j = 0;
    while (i < n && j < m) {
      if (A[i] === B[j]) { oa.push([A[i++], 0]); ob.push([B[j++], 0]); }
      else if (L[i + 1][j] >= L[i][j + 1]) oa.push([A[i++], 1]);
      else ob.push([B[j++], 1]);
    }
    while (i < n) oa.push([A[i++], 1]); while (j < m) ob.push([B[j++], 1]);
    const html = (arr, cls) => { let out = '', open = false; for (const [c, d] of arr) { if (d && !open) { out += `<span class="${cls}">`; open = true; } else if (!d && open) { out += '</span>'; open = false; } out += escapeHtml(c); } return out + (open ? '</span>' : ''); };
    return { a: html(oa, 'rs-ch'), b: html(ob, 'rs-ch-new') };
  }
  // Cuộn khung ảnh bên trái tới đúng xe (khung do Gemini vừa trả về trong lần quét lại) và đánh dấu khung đó
  function rsGoto(id) {
    const wrap = $('#rvRsImgs'); if (!wrap) return;
    wrap.querySelectorAll('.rs-box').forEach(b => b.classList.toggle('cur', b.dataset.rsbox === id));
    const box = wrap.querySelector(`.rs-box[data-rsbox="${id}"]`); if (!box) { toast('Gemini không trả vùng xe này trên ảnh — xem ảnh bằng tay.', true); return; }
    const bb = box.getBoundingClientRect(), r = wrap.getBoundingClientRect();
    wrap.scrollTo({ top: Math.max(0, wrap.scrollTop + (bb.top - r.top) - Math.max(12, (wrap.clientHeight - bb.height) / 2)), left: Math.max(0, wrap.scrollLeft + (bb.left - r.left) - Math.max(12, (wrap.clientWidth - bb.width) / 2)), behavior: 'smooth' });
  }
  function rsSummary() {
    const x = RS.ctx; if (!x) return;
    const nNew = x.rows.reduce((n, r) => n + r.fields.filter(f => f.diff && f.dec === 'new').length, 0), nAdd = x.newVs.filter(n => n.add).length;
    $('#rvRsSummary').textContent = `Sẽ dùng kết quả mới: ${nNew} ô${nAdd ? ' · thêm ' + nAdd + ' xe mới' : ''} · còn lại giữ nguyên`;
  }
  function rsRender() {
    const x = RS.ctx; if (!x) return;
    RS.urls.forEach(u => URL.revokeObjectURL(u)); RS.urls = [];
    // Ảnh hiển thị = ảnh Gemini vừa đọc (đã xoay đúng chiều nếu bị lệch) để khung xe trùng khớp; kèm khung xe MỚI đọc được trên mặt 1
    const fR = x.res.front || { blob: x.rec.frontBlob, mime: x.rec.frontMime }, bR = x.res.back || (x.rec.backBlob ? { blob: x.rec.backBlob, mime: x.rec.backMime } : null);
    const regs = regionsFor({ id: x.rec.id, extracted: x.res.extracted });
    const boxes = x.rows.map((r, i) => ({ id: 'r' + i, key: r.regionKey, tag: r.v.bienSo || r.it.bienSoRaw || ('Xe ' + (r.idx + 1)) }))
      .concat(x.newVs.map((n, j) => ({ id: 'n' + j, key: n.regionKey, tag: '➕ ' + (n.v.bienSo || ('Xe ' + (n.idx + 1))) })))
      .map(o => { const g = regs.get(o.key); return g ? `<div class="rs-box" data-rsbox="${o.id}" style="left:${g.x0 * 100}%;top:${g.y0 * 100}%;width:${(g.x1 - g.x0) * 100}%;height:${(g.y1 - g.y0) * 100}%"><span class="rs-box-tag">${escapeHtml(o.tag)}</span></div>` : ''; }).join('');
    const pic = (side, label, ov) => { if (!side || !side.blob || side.mime === 'application/pdf') return ''; const u = URL.createObjectURL(side.blob); RS.urls.push(u); return `<div class="hint">${label} <a href="${u}" target="_blank" rel="noopener">↗ mở tab mới</a> · bấm ảnh để phóng to</div><div class="rs-pg"><img src="${u}" alt="${label}">${ov || ''}</div>`; };
    const rot = x.res.rotated || {};
    $('#rvRsImgs').innerHTML = pic(fR, 'Mặt 1' + (rot.front ? ' (đã xoay đúng chiều)' : ''), boxes) + pic(bR, 'Mặt 2' + (rot.back ? ' (đã xoay đúng chiều)' : '')) || '<div class="hint">Không hiển thị được ảnh (PDF gốc) — mở ở khung ảnh phiếu.</div>';
    const nd = x.rows.reduce((n, r) => n + r.fields.filter(f => f.diff).length, 0);
    $('#rvRsInfo').innerHTML = `Gemini vừa đọc lại phiếu <b>${escapeHtml(x.rec.sheetLabel || x.rec.fileName || '')}</b> (mã ${escapeHtml(x.rec.id.slice(0, 8))}): thấy <b>${(x.res.extracted.vehicles || []).length}</b> xe, có <b>${nd}</b> ô <b class="scan-warn">khác lần quét trước</b>`
      + ` (<span class="rs-old">&nbsp;lần trước&nbsp;</span> → <span class="rs-new">&nbsp;lần này&nbsp;</span>; ký tự khác nhau được <span class="rs-ch">tô đậm</span> / <span class="rs-ch-new">tô đậm</span>). Đối chiếu với ảnh bên trái rồi chọn từng ô, hoặc bấm «⚡ Tự động áp dụng». <span class="hint">Chưa đổi gì cho đến khi bạn bấm áp dụng.</span>`;
    const body = x.rows.map((r, i) => {
      const ndiff = r.fields.filter(f => f.diff).length;
      const trs = r.fields.filter(f => f.diff || x.showSame).map(f => {
        const cell = (v, h) => v === '' ? '<i class="hint">(trống)</i>' : (h != null ? h : escapeHtml(v));
        const dh = (f.diff && f.oldV !== '' && f.newV !== '') ? rsDiffHtml(f.oldV, f.newV) : { a: null, b: null };   // tô từng ký tự khác nhau
        const dec = f.diff ? `<select class="row-inline-select" data-rsd="${i}|${f.f.k}"><option value="keep" ${f.dec === 'keep' ? 'selected' : ''}>Giữ cũ</option><option value="new" ${f.dec === 'new' ? 'selected' : ''}>Dùng mới</option></select>` : '<span class="rv-same">✔ Giống</span>';
        return `<tr class="${f.diff ? 'rs-diff-row' : 'rs-same-row'}"><td>${escapeHtml(f.f.label)}</td>
          <td class="${f.diff ? 'rs-old' : ''}">${cell(f.oldV, dh.a)}${f.hand != null ? `<div class="hint">✏️ Bạn đang dùng: <b>${escapeHtml(f.hand)}</b></div>` : ''}</td>
          <td class="${f.diff ? 'rs-new' : ''}">${cell(f.newV, dh.b)}</td><td>${dec}</td></tr>`;
      }).join('');
      return `<div class="rs-card"><b>🚗 ${escapeHtml(r.it.bienSoRaw || '(chưa có biển)')}</b> ${regs.has(r.regionKey) ? `<button type="button" class="btn btn-ghost btn-sm" data-rsgo="r${i}">📍 Xem xe này trên ảnh</button>` : ''} <span class="hint">ghép ${escapeHtml(r.by)} · ${r.found ? 'có trong DS' : 'phiếu lạ'}${ndiff ? '' : ' · không có ô nào khác'}</span>
        <table><thead><tr><th>Trường</th><th>Lần quét trước</th><th>Kết quả mới</th><th>Quyết định</th></tr></thead><tbody>${trs || '<tr><td colspan="4" class="hint">✅ Giống hệt lần trước.</td></tr>'}</tbody></table></div>`;
    }).join('');
    const nv = x.newVs.map((n, j) => `<div class="rs-card"><label><input type="checkbox" data-rsnew="${j}" ${n.add ? 'checked' : ''}> ➕ <b>Xe mới thấy: ${escapeHtml(n.v.bienSo || '(không đọc được biển)')}</b></label>${regs.has(n.regionKey) ? ` <button type="button" class="btn btn-ghost btn-sm" data-rsgo="n${j}">📍 Xem trên ảnh</button>` : ''}
      <div class="hint">Lần quét trước không có xe này. Tick để thêm thành mục so sánh mới (chủ xe: ${escapeHtml(pickStr(n.v, VEH_OWNER_KEYS) || x.res.extracted.chuHo || '—')}).</div></div>`).join('');
    const lost = x.lost.length ? `<div class="rv-warn">⚠ Lần quét này KHÔNG thấy lại: ${x.lost.map(l => '<b>' + escapeHtml(l.bienSoRaw || '(chưa có biển)') + '</b>').join(', ')} — các mục đó được giữ nguyên, hãy xem lại ảnh.</div>` : '';
    $('#rvRsBody').innerHTML = (body || '<div class="hint">Không ghép được xe nào với mục cũ.</div>') + nv + lost;
    rsSummary();
  }

  /*QP:Q5-1*/ // Quét lại TỰ ĐỘNG (scan-audit.js gọi): GỘP kết quả mới vào CHÍNH phiếu cũ (giữ scanId).
  // - Mục khớp theo biển số rồi theo vị trí (rsMatch). Ô người dùng đã sửa tay / đã khóa → KHÔNG đụng.
  // - Mục đã áp dụng lên Sheet / đã kiểm xong → KHÔNG đổi giá trị; chỉ ghi «đề xuất» (it.rescanProposal) + cờ cần xem.
  // - Ô mới trống không xóa giá trị cũ. Xe mới tìm thấy → thêm mục mới (có cờ cần xem). Mục không còn thấy → giữ nguyên.
  async function rescanMerge(scanId, res, opts) {
    opts = opts || {};
    const rec0 = await DB.dbGet(ST_SCANS, scanId); if (!rec0) throw new Error('Không tìm thấy phiếu ' + scanId);
    const ex = res && res.extracted; if (!ex || !Array.isArray(ex.vehicles)) throw new Error('Kết quả quét lại không hợp lệ');
    const items = (await itemsByIndex('scanId', scanId)).map(normItem);
    const vehicles = ex.vehicles, m = rsMatch(items, vehicles);
    let changed = 0, proposals = 0; const plates = new Set(), oldIds = new Set(items.map(i => i.id));
    for (const p of m.pairs) {
      const it = p.it, nd = buildScanData(ex, p.v);
      const prot = !!(it.done || it.review === 'da_kiem' || Object.keys(it.applied || {}).length);
      const locked = (it.recheck && it.recheck.locked) || {};
      const auto = [], prop = [];
      for (const f of RS_FIELDS) {
        if (f.k === 'bienSo') continue;
        const oldV = rsRead(it.scanData, f.k), newV = rsRead(nd, f.k);
        if (rsNorm(f.kind, newV) === '' || rsNorm(f.kind, oldV) === rsNorm(f.kind, newV)) continue;
        if (rsHand(it, f.k) != null || locked[f.k]) continue;
        (prot ? prop : auto).push({ f, oldV, newV });
      }
      await track(it, 'Quét lại tự động', async () => {
        for (const a of auto) { RS_SET[a.f.k](it.scanData, nd); rsReset(it, a.f.k); changed++; }
        if (auto.length) it.imgChecked = false;
        if (p.v.stt) { it.stt = Number(p.v.stt) || it.stt; it.slotX = it.stt; }
        if (p.v.page) it.page = Number(p.v.page) || it.page || 1;
        if (prop.length) {
          it.rescanProposal = { at: Date.now(), fields: prop.map(x => ({ k: x.f.k, label: x.f.label, oldV: x.oldV, newV: x.newV })) };
          it.needsReview = true; it.recheck = it.recheck || { uncertain: {}, locked: {}, lan: 0 }; it.recheck.uncertain = it.recheck.uncertain || {};
          it.recheck.uncertain.trangThaiXe = it.recheck.uncertain.trangThaiXe || ('Quét lại tự động thấy khác: ' + prop.map(x => x.f.label).join(', '));
          proposals++;
        }
        if (auto.length) await persistEdit(it); else await saveItem(it);
      });
      plates.add(it.bienSo);
    }
    // Xe mới (không ghép được với mục cũ): tạo mục bằng hàm có sẵn (idempotent, không ghi đè)
    const idxNew = new Set(m.newVs.map(o => o.idx));
    if (idxNew.size) {
      const exNew = (Array.isArray(ex.docs) && ex.docs.length)
        ? Object.assign({}, ex, { docs: ex.docs.map(d => Object.assign({}, d, { vehicles: (d.vehicles || []).filter((_, i) => idxNew.has(i)) })) })
        : Object.assign({}, ex, { vehicles: m.newVs.map(o => o.v) });
      await createItemsForScan(scanId, exNew, rec0.sheetLabel || ((rec0.fileName || '') + (rec0.pagesDesc ? ' · ' + rec0.pagesDesc : '')));
    }
    const all = await itemsByIndex('scanId', scanId);
    const total = Math.max(vehicles.length, ...vehicles.map(v => Number(v.stt) || 0));
    let added = 0;
    for (const it of all) {
      let dirty = false;
      if (!oldIds.has(it.id)) {
        added++; it.needsReview = true; it.recheck = it.recheck || { uncertain: {}, locked: {}, lan: 0 }; it.recheck.uncertain = it.recheck.uncertain || {};
        it.recheck.uncertain.trangThaiXe = it.recheck.uncertain.trangThaiXe || 'Xe MỚI tìm thấy khi quét lại tự động — kiểm tra'; dirty = true; plates.add(it.bienSo);
      }
      if (it.slotTotal !== total) { it.slotTotal = total; dirty = true; }
      if (dirty) await saveItem(it);
    }
    // Lưu kết quả vào CHÍNH bản ghi phiếu (giữ bản trước)
    const rec = (await DB.dbGet(ST_SCANS, scanId)) || rec0;
    rec.prevExtracted = rec.extracted || null; rec.extracted = ex; rec.geminiRaw = res.geminiRaw;
    if (res.meta) { rec.model = res.meta.model || rec.model; rec.keyLabel = res.meta.keyLabel || rec.keyLabel; }
    if (res.rotated && (res.rotated.front || res.rotated.back) && res.front) {
      rec.frontBlob = res.front.blob; rec.frontMime = res.front.mime;
      if (res.back) { rec.backBlob = res.back.blob; rec.backMime = res.back.mime; }
      rec.rotated = res.rotated;
    }
    if (opts.extraBlobs && opts.extraBlobs.length) rec.extraBlobs = opts.extraBlobs;
    if (opts.backBlob && !rec.backBlob) { rec.backBlob = opts.backBlob; rec.backMime = opts.backMime || opts.backBlob.type; }
    if (opts.pagesDesc) rec.pagesDesc = opts.pagesDesc;
    rec.pages = opts.pageCount || (1 + (rec.backBlob ? 1 : 0) + (rec.extraBlobs || []).length);
    rec.rescanAt = Date.now(); rec.rescanCount = (rec.rescanCount || 0) + 1; rec.auditAt = Date.now();
    await DB.dbPut(ST_SCANS, rec);
    try { if (window.ScanSync && ScanSync.touch) ScanSync.touch(scanId); } catch (e) { /* bỏ qua */ }
    for (const pl of plates) if (pl) { try { await recomputeLink(pl); } catch (e) { /* bỏ qua */ } }
    try { R.items = (await DB.dbGetAll(ST_ITEMS)).map(normItem); refreshMainTable(); } catch (e) { /* bỏ qua */ }
    return { matched: m.pairs.length, changed, proposals, added, lost: m.lost.length, vehicles: vehicles.length };
  }

  // Áp dụng: auto = true → dùng mới cho mọi ô khác (trừ ô sửa tay / biển số) + thêm mọi xe mới
  async function rsApply(auto) {
    const x = RS.ctx; if (!x) return;
    if (auto) { x.rows.forEach(r => r.fields.forEach(f => { f.dec = (f.diff && f.auto) ? 'new' : f.dec; })); x.newVs.forEach(n => { n.add = true; }); }
    const nNew = x.rows.reduce((n, r) => n + r.fields.filter(f => f.diff && f.dec === 'new').length, 0), nAdd = x.newVs.filter(n => n.add).length;
    if (!nNew && !nAdd) { toast('Chưa chọn ô nào dùng kết quả mới — không đổi gì.', true); return; }
    if (auto && !confirm(`Tự động áp dụng kết quả mới: ${nNew} ô${nAdd ? ' + ' + nAdd + ' xe mới' : ''}.\nÔ bạn đã sửa tay và Biển số được giữ nguyên.\n\nTiếp tục?`)) return;
    const btns = document.querySelectorAll('#rvRescanModal [data-rs="apply"],#rvRescanModal [data-rs="auto"]'); btns.forEach(b => { b.disabled = true; });
    let changed = 0, plateJobs = [];
    try {
      for (const r of x.rows) {
        const chosen = r.fields.filter(f => f.diff && f.dec === 'new'); if (!chosen.length) continue;
        await track(r.it, 'Quét lại phiếu: dùng kết quả mới', async () => {
          for (const f of chosen) {
            if (f.f.k === 'bienSo') { plateJobs.push({ it: r.it, raw: f.newV }); continue; }   // đổi biển làm sau cùng (đi qua luồng sửa biển có sẵn)
            RS_SET[f.f.k](r.it.scanData, r.nd); rsReset(r.it, f.f.k); changed++;
          }
          r.it.imgChecked = false; r.it.review = 'chua_kiem';
          await persistEdit(r.it);
        });
        await recomputeLink(r.it.bienSo);
      }
      // Xe mới: tạo mục bằng đúng hàm tạo mục có sẵn (không ghi đè mục cũ), rồi chỉnh số thứ tự xe trên ảnh
      const added = x.newVs.filter(n => n.add);
      for (const n of added) {
        await createItemsForScan(x.rec.id, Object.assign({}, x.res.extracted, { vehicles: [n.v] }), x.rec.sheetLabel || x.rec.fileName || '');
        const nid = x.rec.id + '|' + (norm(n.v.bienSo) || '#0'), ni = await DB.dbGet(ST_ITEMS, nid);
        if (ni) { ni.slotX = n.idx + 1; await saveItem(ni); changed++; }
      }
      if (added.length) { const total = (x.res.extracted.vehicles || []).length; for (const it of await itemsByIndex('scanId', x.rec.id)) { it.slotTotal = total; await saveItem(it); } }
      // Lưu kết quả quét mới vào bản ghi phiếu (giữ bản trước để tra lại); ảnh được xoay đúng chiều nếu Gemini phát hiện lệch
      const rec = await DB.dbGet(ST_SCANS, x.rec.id) || x.rec;
      rec.prevExtracted = rec.extracted || null; rec.extracted = x.res.extracted; rec.geminiRaw = x.res.geminiRaw;
      if (x.res.meta) { rec.model = x.res.meta.model || rec.model; rec.keyLabel = x.res.meta.keyLabel || rec.keyLabel; }
      if (x.res.rotated && (x.res.rotated.front || x.res.rotated.back)) { rec.frontBlob = x.res.front.blob; rec.frontMime = x.res.front.mime; if (x.res.back) { rec.backBlob = x.res.back.blob; rec.backMime = x.res.back.mime; } rec.rotated = x.res.rotated; }
      rec.rescanAt = Date.now(); rec.rescanCount = (rec.rescanCount || 0) + 1;
      await DB.dbPut(ST_SCANS, rec);
      R.items = (await DB.dbGetAll(ST_ITEMS)).map(normItem);
      for (const j of plateJobs) { const cur = R.items.find(i => i.id === j.it.id); if (cur) await onEditPlate(cur, j.raw); }   // có hỏi xác nhận như sửa biển thông thường
      R.items = (await DB.dbGetAll(ST_ITEMS)).map(normItem);
    } catch (e) { toast('Áp dụng kết quả quét lại bị lỗi: ' + (e && e.message || e), true); btns.forEach(b => { b.disabled = false; }); return; }
    rsClose();
    try { renderReview(); refreshMainTable(); updateHistoryButtons(); if (R.pane.open) renderPane(true); } catch (e) { /* bỏ qua */ }
    toast(`✅ Đã áp dụng kết quả quét lại: ${changed} thay đổi` + (plateJobs.length ? `, ${plateJobs.length} đổi biển` : '') + '. Mục đã chuyển sang «chờ áp dụng» — bấm «Áp dụng» để ghi lên Sheet.');
  }

  /* ------------------------------------------------------------------ */
  /* 6. XEM ẢNH PHIẾU (mặt 1 + mặt 2 = trọn 1 phiếu, đến chữ ký xác nhận) */
  /* ------------------------------------------------------------------ */
  const V = { ids: [], idx: 0, plate: '', urls: [] };
  const revokeUrls = () => { V.urls.forEach(u => URL.revokeObjectURL(u)); V.urls = []; };
  function pageHtml(blob, mime, title, page) {
    if (!blob) return '<div class="sv-empty">Không có mặt này.</div>';
    const url = URL.createObjectURL(blob); V.urls.push(url);
    // Nút tải nằm ở thanh #svActions (tên file ghi rõ biển số — ScanFiles), không còn link tải riêng từng mặt
    const rot = (page && window.ScanRotate && mime !== 'application/pdf') ? `<div class="rv-rot-bar">${ScanRotate.buttonsHtml(page)}</div>` : '';   // xoay từng mặt
    return rot + (mime === 'application/pdf'
      ? `<iframe class="sv-frame" src="${url}" title="${escapeHtml(title)}"></iframe>`
      : `<img class="sv-img" src="${url}" alt="${escapeHtml(title)}" title="Bấm để phóng to / thu nhỏ">`);
  }
  /*NM:P5-21*/ // HÀM MỚI: thông tin «Nguồn phiếu» của từng phiếu chứa biển này (tên file, ngày quét, trang, tình trạng đọc được)
  async function viewerSources(ids, plate) {
    const out = [];
    for (const id of ids) {
      let rec = null, its = [];
      try { rec = await DB.dbGet(ST_SCANS, id); } catch (e) { /* bỏ qua */ }
      try { its = plate ? (await itemsByIndex('scanId', id)).filter(x => x.bienSo === plate) : []; } catch (e) { /* bỏ qua */ }
      const it = its[0] || null, sd = (it && it.scanData) || {};
      out.push({
        id, fileName: rec ? (rec.sheetLabel || rec.fileName || '') : '', ts: rec ? rec.timestamp : 0,
        pages: rec ? (Number(rec.pageCount) || Number(rec.pages) || 0) : 0,
        pageNo: it ? (it.pageNo || it.page || 1) : 0, stt: it ? (it.stt || 0) : 0,
        statusRaw: String(sd.statusRaw || sd.tinhTrangGoc || '').trim(),
      });
    }
    return out;
  }
  async function showViewerIdx(i) {
    revokeUrls(); V.idx = i;
    let rec = await DB.dbGet(ST_SCANS, V.ids[i]);
    // Phiếu quét ở máy khác: ảnh đang nằm online -> tải về (và nhớ trong máy) trước khi hiển thị
    if (rec && window.ScanSync && rec.cloud && (!rec.frontBlob || (pageCountOf(rec) - 2 > (rec.extraBlobs || []).filter((x) => x && x.blob).length))) {   /*NP:P5-1*/
      $('#svFront').innerHTML = '<div class="sv-empty">⏳ Đang tải ảnh từ online…</div>'; $('#svBack').innerHTML = '';
      rec = await ScanSync.ensureBlobs(rec);
      if (V.idx !== i) return;                       // người dùng đã chuyển phiếu khác trong lúc tải
    }
    if (!rec) { $('#svInfo').textContent = 'Không tìm thấy ảnh phiếu trong máy này (có thể đã xóa).'; $('#svFront').innerHTML = ''; $('#svBack').innerHTML = ''; return; }
    const items = await itemsByIndex('scanId', rec.id);
    const plates = items.map(it => {
      const cur = it.bienSo && it.bienSo === V.plate;
      return `<span class="scan-plate ${cur ? 'ok' : ''}">${escapeHtml(it.bienSoRaw || '(?)')}</span>`;
    }).join(' ');
    /*NM:P5-22*/ // tab «Nguồn phiếu»: liệt kê TẤT CẢ phiếu của biển này; khác tình trạng → cảnh báo mâu thuẫn
    const srcs = V.ids.length > 1 ? await viewerSources(V.ids, V.plate) : [];
    if (V.idx !== i) return;
    const sCanon = (s) => { const a = window.ScanStatusApi; return s ? ((a && a.canonicalStatus && a.canonicalStatus(s)) || (a && a.normText ? a.normText(s) : s.toLowerCase())) : ''; };
    const sConflict = new Set(srcs.map(s => sCanon(s.statusRaw)).filter(Boolean)).size > 1;
    const shortName = (s) => { s = String(s || ''); return s.length > 22 ? s.slice(0, 21) + '…' : s; };
    $('#svTabs').innerHTML = V.ids.length > 1
      ? V.ids.map((id, k) => `<button type="button" class="btn ${k === i ? 'btn-primary' : 'btn-ghost'} btn-sm" data-sv="${k}">Phiếu ${k + 1}${srcs[k] && srcs[k].fileName ? ' · ' + escapeHtml(shortName(srcs[k].fileName)) : ''}</button>`).join(' ')
        + (sConflict ? '<div class="rv-badge warn" style="margin-top:4px">⚠ Mâu thuẫn giữa các phiếu: tình trạng đọc được khác nhau — xem ảnh từng phiếu rồi chọn ở màn So sánh.</div>' : '')
        + '<div class="hint" style="margin-top:4px"><b>Nguồn phiếu:</b><br>' + srcs.map((s, k) => 'Phiếu ' + (k + 1) + ': ' + escapeHtml(s.fileName || s.id.slice(0, 8))
          + (s.ts ? ' · quét ' + new Date(s.ts).toLocaleDateString('vi-VN') : '')
          + (s.pageNo ? ' · trang ' + s.pageNo + (s.pages ? '/' + s.pages : '') + (s.stt ? ' (STT ' + s.stt + ')' : '') : '')
          + ' · đọc: ' + (s.statusRaw ? '«' + escapeHtml(s.statusRaw) + '»' : '—')).join('<br>') + '</div>'
      : '';
    $('#svInfo').innerHTML = `Nguồn: <b>${escapeHtml(rec.sheetLabel || rec.fileName || '')}</b> · quét lúc ${new Date(rec.timestamp).toLocaleString('vi-VN')} · mã ${escapeHtml(rec.id.slice(0, 8))}` +
      `<br>Phiếu này gồm ${items.length} xe (cùng mở ra ảnh này): ${plates}`;
    viewerPageNav(rec, items);   /*NP:P1-8*/
        const act = $('#svActions');
    if (act) act.innerHTML = window.ScanFiles
      ? `<button type="button" class="btn btn-primary btn-sm" data-dl="pdf" ${rec.frontBlob || rec.cloud ? '' : 'disabled'}>⬇ PDF đầy đủ (2 mặt)</button> `
        + `<button type="button" class="btn btn-ghost btn-sm" data-dl="front">⬇ Ảnh mặt 1</button> `
        + `<button type="button" class="btn btn-ghost btn-sm" data-dl="back" ${rec.backBlob || (rec.cloud && rec.cloud.backId) ? '' : 'disabled'}>⬇ Ảnh mặt 2</button>`
        + (rec._cloudMsg ? ` <span class="error-text">${escapeHtml(rec._cloudMsg)}</span>` : '') : '';
    $('#svFront').innerHTML = rec.frontBlob ? pageHtml(rec.frontBlob, rec.frontMime, 'phieu-mat1-' + rec.id.slice(0, 8), 1) : `<div class="sv-empty">${escapeHtml(rec._cloudMsg || 'Không có ảnh mặt 1.')}</div>`;
    $('#svBack').innerHTML = rec.backBlob
      ? pageHtml(rec.backBlob, rec.backMime, 'phieu-mat2-' + rec.id.slice(0, 8), 2) + (rec.backBlank ? '<div class="hint">Mặt 2 gần như trống.</div>' : '')
      : '<div class="sv-empty">Phiếu không có mặt 2.</div>';
    { /*NM:P4-3*/ // các mặt 3..N
      const old = document.getElementById('svExtra'); if (old) old.remove();
      const ex = (rec.extraBlobs || []).filter(x => x && x.blob);
      if (ex.length) {
        const host = $('#svFront').closest('.sv-split'), box = document.createElement('div'); box.id = 'svExtra';
        box.innerHTML = ex.map((x, k) => `<h4>Mặt ${k + 3}</h4><div class="sv-pane">${pageHtml(x.blob, x.mime, 'phieu-mat' + (k + 3) + '-' + rec.id.slice(0, 8), k + 3)}</div>`).join('');   /*NM:P4-11*/
        if (host) host.insertAdjacentElement('afterend', box);
      }
    }
  }
  /*NP:P1-8*/ // màn xem phiếu: thanh chọn mặt khi phiếu > 2 mặt (cuộn tới mặt 1, mặt 2, mặt 3..N); không thêm gì với phiếu 1–2 mặt
    function viewerPageNav(rec, items) {
      let nav = document.getElementById('svPageNav');
      if (!nav) {
        nav = document.createElement('div'); nav.id = 'svPageNav'; nav.className = 'sv-tabs';
        const info = document.getElementById('svInfo'); if (info) info.insertAdjacentElement('afterend', nav);
        nav.addEventListener('click', (e) => {
          const b = e.target.closest('[data-svpg]'); if (!b) return;
          let k = b.dataset.svpg; if (k === 'owner') k = 1; else if (k === 'car') k = Number(nav._car) || 1; else k = Number(k);
          const el = k === 1 ? document.getElementById('svFront') : (k === 2 ? document.getElementById('svBack') : document.querySelectorAll('#svExtra .sv-pane')[k - 3]);
          if (el) el.scrollIntoView({ block: 'start', behavior: 'smooth' }); else toast('Mặt ' + k + ' chưa có ảnh trên máy này.', true);
        });
      }
      const n = pageCountOf(rec);
      if (n <= 2) { nav.style.display = 'none'; nav.innerHTML = ''; return; }
      const mine = (items || []).find(x => x.bienSo && x.bienSo === V.plate), car = mine ? Math.min(n, Math.max(1, Number(mine.pageNo) || Number(mine.page) || 1)) : 1;
      nav._car = car;
      let h = '';
      for (let k = 1; k <= n; k++) h += `<button type="button" class="btn ${k === car ? 'btn-primary' : 'btn-ghost'} btn-sm" data-svpg="${k}">Mặt ${k}</button> `;
      h += '<button type="button" class="btn btn-secondary btn-sm" data-svpg="owner">👤 Mặt 1 (chủ xe)</button> '
        + `<button type="button" class="btn btn-secondary btn-sm" data-svpg="car">🚗 Trang có xe (mặt ${car})</button>`;
      nav.innerHTML = h; nav.style.display = '';
    }
    async function openViewer({ plate, scanId }) {
    const link = plate ? linkMap.get(plate) : null;
    const ids = scanId ? [scanId, ...(link ? link.scanIds.filter(x => x !== scanId) : [])] : (link ? link.scanIds.slice() : []);
    if (!ids.length) { toast('Xe này chưa có phiếu scan lưu trên máy này.', true); return; }
    V.ids = ids; V.plate = plate || '';
    $('#svTitle').textContent = '📷 Phiếu scan' + (plate ? ' — ' + plate : '');
    openModal('scanViewerModal');
    await showViewerIdx(0);
  }
  function bindViewerUI() {
    enablePan($('#svFront')); enablePan($('#svBack'));
    // Tải ảnh / PDF đầy đủ: tên file ghi tất cả biển số của phiếu (scan-files.js)
    document.addEventListener('click', (e) => { const b = e.target.closest('[data-rvdl]'); if (b && window.ScanFiles) ScanFiles.download(b.dataset.scan, b.dataset.rvdl); });
    $('#svActions').addEventListener('click', (e) => { const b = e.target.closest('[data-dl]'); if (b && window.ScanFiles) ScanFiles.download(V.ids[V.idx], b.dataset.dl); });
    $('#svTabs').addEventListener('click', (e) => { const b = e.target.closest('[data-sv]'); if (b) showViewerIdx(parseInt(b.dataset.sv, 10)); });
    $('#scanViewerModal').addEventListener('click', (e) => { if (e.target.classList.contains('sv-img')) e.target.classList.toggle('zoom'); });
    // Nút xoay từng mặt trong viewer: xoay + lưu, rồi vẽ lại; nếu khung ảnh so sánh đang mở đúng phiếu này thì nạp lại luôn
    $('#scanViewerModal').addEventListener('click', async (e) => {
      const b = e.target.closest('[data-rot]'); if (!b || !window.ScanRotate) return;
      const [page, deg] = b.dataset.rot.split(':').map(Number), id = V.ids[V.idx], i = V.idx;
      document.querySelectorAll('#scanViewerModal [data-rot]').forEach(x => { x.disabled = true; });
      try { await ScanRotate.rotate(id, page, deg); if (V.idx === i) await showViewerIdx(i); if (R.pane.open && R.pane.loadedScan === id) renderPane(true); }
      catch (err) { document.querySelectorAll('#scanViewerModal [data-rot]').forEach(x => { x.disabled = false; }); toast('Không xoay được ảnh: ' + (err.message || err), true); }
    });
    // Dọn URL ảnh khi đóng (nút ✕ hoặc click nền — app.js đã xử lý đóng, ta chỉ thu dọn)
    $('#scanViewerModal').addEventListener('click', (e) => { if (e.target.closest('[data-close]') || e.target.id === 'scanViewerModal') setTimeout(revokeUrls, 300); });
  }

  /* ------------------------------------------------------------------ */
  /* 6b. XÓA PHIẾU TRÊN MÁY + LÀM TƯƠI SAU KHI ĐỒNG BỘ (scan-sync.js / scan-store.js gọi)  */
  /* ------------------------------------------------------------------ */
  // Xóa hẳn 1 phiếu trên máy này: bản ghi + ảnh, mọi mục so sánh, rồi tính lại liên kết các biển liên quan.
  // KHÔNG đụng dữ liệu xe trên Sheet (các cột đã cập nhật từ phiếu vẫn giữ — dữ liệu cũ nằm trong Ghi chú).
  async function purgeScanLocal(scanId) {
    const items = await itemsByIndex('scanId', scanId), plates = new Set();
    for (const it of items) { if (it.bienSo) plates.add(it.bienSo); await DB.dbDelete(ST_ITEMS, it.id); }
    await DB.dbDelete(ST_SCANS, scanId);
    for (const pl of plates) await recomputeLink(pl);
    R.items = R.items.filter(i => i.scanId !== scanId);
    if (R.pane.open && !R.items.some(i => i.id === R.pane.id)) R.pane.open = false;
    refreshMainTable();
    return items.length;
  }
  // Sau khi kéo phiếu mới từ online: tính lại liên kết biển số để icon 📷 hiện ngay trên bảng chính
  async function afterRemoteMerge(plates, deletedIds) {
    // Mục vừa được gộp / xóa theo máy khác: nạp lại danh sách trong bộ nhớ để màn so sánh đang mở hiện đúng (ghi DB luôn xảy ra trước)
    try { if (R.items && R.items.length) R.items = (await DB.dbGetAll(ST_ITEMS)).map(normItem); } catch (e) { /* bỏ qua */ }
    if (deletedIds && deletedIds.length && R.pane.open && !R.items.some(i => i.id === R.pane.id)) R.pane.open = false;
    for (const pl of new Set((plates || []).filter(Boolean))) await recomputeLink(pl);
    refreshMainTable();
  }

  /* ------------------------------------------------------------------ */
  /* 7. LỌC + ICON TRÊN BẢNG CHÍNH (qua window.ScanHooks, app.js gọi vào)  */
  /* ------------------------------------------------------------------ */
  const FILTER_KEY = 'vehicleScanFilterV1';
  const filter = { hasScan: false, review: '' };
  try { Object.assign(filter, JSON.parse(localStorage.getItem(FILTER_KEY) || '{}')); } catch (e) { /* bỏ qua */ }
  const saveFilter = () => { try { localStorage.setItem(FILTER_KEY, JSON.stringify(filter)); } catch (e) { /* bỏ qua */ } };

  // Trạng thái "Kiểm phiếu" của 1 xe: ưu tiên dữ liệu local; nếu không có (máy khác) dùng cột trên Sheet
  function reviewOf(row) {
    const l = linkMap.get(norm(row.bienSo));
    if (l && !l.orphan) return l.review;
    const k = (row.kiemPhieu || '').trim();
    return k === 'Đã kiểm' ? 'da_kiem' : (k === 'Chưa kiểm' ? 'chua_kiem' : '');
  }
  function hasScanOf(row) {
    const l = linkMap.get(norm(row.bienSo));
    return !!(l && !l.orphan) || !!(row.phieuScan || '').trim();
  }
  window.ScanHooks = {
    // Lọc: được getFiltered() của app.js gọi cho từng dòng
    // Số điều kiện lọc phiếu đang bật (layout.js dùng để hiện huy hiệu khi khối lọc thu gọn)
    activeCount() { return (filter.hasScan || filter.review) ? 1 : 0; },
    rowPassesFilter(row) {
      if (!filter.hasScan && !filter.review) return true;
      if (!hasScanOf(row)) return false;
      return !filter.review || reviewOf(row) === filter.review;
    },
    // Icon 📷 cạnh biển số (bảng chính + bảng mini trong panel chi tiết)
    badgeHtml(row) {
      const l = linkMap.get(norm(row.bienSo));
      if (l && !l.orphan) {
        const ok = l.review === 'da_kiem';
        return ` <button type="button" class="scan-badge-btn ${ok ? 'ok' : 'pending'}" data-role="scan-view" data-rowid="${row._rowId}" title="${ok ? 'Đã kiểm' : 'Chưa kiểm'} — bấm để xem phiếu scan${l.result ? ': ' + escapeHtml(l.result) : ''}">📷</button>`;
      }
      if ((row.phieuScan || '').trim()) return ` <span class="scan-badge-btn remote" title="Có phiếu scan (${escapeHtml(row.phieuScan)}) — ảnh lưu ở máy khác">📷</span>`;
      return '';
    },
    // Nút "Xem phiếu scan" trong thẻ chủ xe của panel chi tiết
    detailButtonHtml(row) {
      const l = linkMap.get(norm(row.bienSo));
      if (!l || l.orphan) return '';
      return `<button type="button" class="btn btn-secondary btn-sm" data-role="scan-view" data-rowid="${row._rowId}">📷 Xem phiếu scan (${escapeHtml(row.bienSo)})</button>`;
    },
  };

  function syncFilterUI() {
    $('#chkHasScan').checked = !!(filter.hasScan || filter.review);
    $('#selScanReview').value = filter.review || '';
  }
  function bindFilterUI() {
    syncFilterUI();
    const apply = () => { saveFilter(); syncFilterUI(); state.page = 1; renderTable(); };
    $('#chkHasScan').addEventListener('change', (e) => { filter.hasScan = e.target.checked; if (!e.target.checked) filter.review = ''; apply(); });
    $('#selScanReview').addEventListener('change', (e) => { filter.review = e.target.value; if (filter.review) filter.hasScan = true; apply(); });
    // "Xóa bộ lọc" của app.js cũng reset bộ lọc phiếu (listener của app.js chạy trước, ta vẽ lại sau)
    $('#btnClearFilters').addEventListener('click', () => { filter.hasScan = false; filter.review = ''; saveFilter(); syncFilterUI(); renderTable(); });
  }
  // Click icon 📷 / nút "Xem phiếu scan": bắt ở pha capture để KHÔNG kích hoạt mở panel chi tiết của dòng
  document.addEventListener('click', (e) => {
    const b = e.target.closest('[data-role="scan-view"]');
    if (!b) return;
    e.stopPropagation(); e.preventDefault();
    const row = state.rawData.find(r => r._rowId === b.dataset.rowid);
    if (row) openViewer({ plate: norm(row.bienSo) });
  }, true);

  document.addEventListener('click', (e) => {
    const b = e.target.closest('[data-role="scan-compare"]');
    if (!b) return;
    e.stopPropagation(); e.preventDefault();
    const row = state.rawData.find(r => r._rowId === b.dataset.rowid);
    if (row) openForPlate(row.bienSo);
  }, true);

  /* ------------------------------------------------------------------ */
  async function init() {
    await loadLinks();
    bindReviewUI(); bindViewerUI(); bindFilterUI(); bindDetailCompare(); bindOrphanReviewBtn();
    // Chip "Đang quét…" trên thanh đầu trang: bấm để mở lại cửa sổ Quét phiếu
    const chip = $('#scanBgChip'); if (chip) chip.addEventListener('click', () => openModal('scanModal'));
    if (linkMap.size) refreshMainTable(); // dữ liệu xe có thể đã vẽ trước khi nạp liên kết -> vẽ lại để hiện icon
  }
  init();

  // Nạp lại tùy chọn từ localStorage (scan-hub.js gọi khi nhận cài đặt mới từ máy khác)
  function reloadPrefs() { try { Object.assign(prefs, JSON.parse(localStorage.getItem(PREF_KEY) || '{}')); } catch (e) { /* bỏ qua */ } }
  // #3: expose findPlateCandidates cho scan-recheck.js kiểm phiếu lạ
  if (typeof window !== 'undefined') {
    window.ScanReviewAI = window.ScanReviewAI || {};
    window.ScanReviewAI.findPlateCandidates = findPlateCandidates;
    window.ScanReviewAI.findSimilarPlates = findSimilarPlates;
    
  }
  return { backfillChecker, reloadPrefs, open, openForPlate, openViewer, linkMap, computeView, createItemsForScan, backfillItems, purgeScanLocal, afterRemoteMerge, rescanMerge,
    // Mở thêm cho scan-recheck.js dùng (trước đây thiếu → scan-recheck không chạy được):
    applyFoundItem, applyViews, saveItem, normItem, goToItem, setFocus, renderReview, record, clone, markFieldsChecked,
    history: HISTORY_API, plateMismatchScan,
    // Cho scan-recheck.js: hoàn tác được cả cột Sheet, gỡ dấu AI cũ, khóa trường, nạp lại danh sách mục sau khi AI ghi ngầm
    rowSnap, stripAiTag, lockUser, orphanSig,
    // #3 phiếu lạ: scan-recheck.js gọi trực tiếp (trước đây thiếu → kiểm biển gần giống bị bỏ qua, ghi phiếu lạ báo lỗi)
    findPlateCandidates, findSimilarPlates, applyOrphanItems,
    reloadItems: async () => { R.items = (await DB.dbGetAll(ST_ITEMS)).map(normItem); } };
})();
window.ScanReview = ScanReview;