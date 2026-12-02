/* =========================================================================
   QUÉT PHIẾU HÀNG LOẠT — scan.js  (SPRINT 1)
   Nạp SAU app.js (dùng lại các hàm toàn cục: $, $all, toast, openModal,
   closeModal, escapeHtml).

   Sprint 1 gồm:
     1. Schema IndexedDB riêng cho module quét (scans / apiKeys / settings).
     2. Quản lý nhiều API key Gemini (thêm/xóa/bật-tắt/kiểm tra) trong Cài đặt.
     3. Hàm gọi Gemini có XOAY KEY + XOAY MODEL (fallback) + cooldown + chờ quota + phân loại lỗi
        (503 = model quá tải -> cooldown MODEL 30–90s, không phạt key; 429 -> cooldown theo cặp key×model).
     4. Form thử 1 phiếu (mặt 1 + mặt 2 tuỳ chọn) -> Gemini -> JSON -> panel debug.

   ---- CHỌN CSDL: IndexedDB (API gốc, KHÔNG dùng Dexie) ----
   Lý do: miễn phí, offline, lưu được Blob ảnh trực tiếp (không cần base64),
   đủ cho vài nghìn tờ. Dùng API gốc thay vì Dexie để không thêm phụ thuộc CDN
   và đồng bộ với cách app.js đang dùng IndexedDB (openIdb). DB tách riêng
   ('vehicleScanDBV1') khỏi cache dữ liệu xe ('vehicleAppCacheV1') để lỗi/nâng
   cấp schema của module này không ảnh hưởng dữ liệu cũ.
   Không dùng localStorage cho ảnh/key vì quota ~5MB.

   Bảo mật: API key CHỈ nằm trong IndexedDB của trình duyệt này, không có
   trong mã nguồn nên không bị commit lên GitHub. Key gửi qua header
   x-goog-api-key (không nằm trên URL nên không lọt vào log/lịch sử).
   ========================================================================= */

const ScanApp = (() => {
  'use strict';

  /* ---------------------------- 1. SCHEMA INDEXEDDB ---------------------------- */
  const DB_NAME = 'vehicleScanDBV1';
  const DB_VERSION = 3; // v2: thêm store scanItems + plateLinks (màn so sánh & xác nhận) · v3: thêm store scanQueue (lưu tiến độ hàng đợi để chạy tiếp khi mở lại)
  const ST_SCANS = 'scans';       // 1 record / 1 tờ vật lý
  const ST_KEYS = 'apiKeys';      // danh sách key Gemini
  const ST_SETTINGS = 'settings'; // cấu hình module (model, timeout...)
  const ST_ITEMS = 'scanItems';   // v2: 1 mục so sánh / 1 xe trên 1 phiếu (KHÔNG chứa ảnh) — do scan-review.js quản lý
  const ST_LINKS = 'plateLinks';  // v2: biển số -> danh sách phiếu + trạng thái Đã kiểm/Chưa kiểm
  const ST_QUEUE = 'scanQueue';   // v3: 1 record / 1 "nguồn" trong hàng đợi quét (file gốc + trạng thái từng tờ) -> mở lại web tự chạy tiếp

  /* Schema record (ghi chú cho các sprint sau):
     scans: {
       id, timestamp,
       source: 'manual-test' | 'batch',
       isTest: boolean,
       frontBlob, backBlob?,          // Blob ảnh (đã nén) hoặc PDF gốc
       frontMime, backMime,
       frontHash,                     // SHA-256 mặt 1 -> chống quét trùng
       backBlank: boolean,            // mặt 2 trống (Sprint 4)
       status: 'pending'|'analyzing'|'done'|'error',
       error?: string,
       geminiRaw,                     // text JSON thô Gemini trả về
       model, keyLabel,
       extracted: { loaiPhieu, bienSo[], chuHo, cccd, sdt, tinhTrang[], ghiChu,
                    vehicles[], backHasContent, ... },
       matchedBienSo: string[]        // Sprint 2-3: biển khớp DS xe
     }
     apiKeys: { id, label, key, enabled, status:'ok'|'invalid', lastUsed,
                errorCount, cooldownUntil, quotaCooldowns:{[model]:{until,count}}, lastError, createdAt }
     settings: { name:'main', model, fallbackModels[], timeoutSec, maxWaitRounds, maxEdgePx, settingsVer } */
  let _dbPromise = null;
  function openDb() {
    if (_dbPromise) return _dbPromise;
    _dbPromise = new Promise((resolve, reject) => {
      if (!('indexedDB' in window)) { reject(new Error('Trình duyệt không hỗ trợ IndexedDB')); return; }
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(ST_SCANS)) {
          const s = db.createObjectStore(ST_SCANS, { keyPath: 'id' });
          s.createIndex('timestamp', 'timestamp');
          s.createIndex('status', 'status');
          s.createIndex('frontHash', 'frontHash');
        }
        if (!db.objectStoreNames.contains(ST_KEYS)) db.createObjectStore(ST_KEYS, { keyPath: 'id' });
        if (!db.objectStoreNames.contains(ST_SETTINGS)) db.createObjectStore(ST_SETTINGS, { keyPath: 'name' });
        // Nâng cấp v1 -> v2: chỉ THÊM store mới, giữ nguyên toàn bộ ảnh/phiếu đã quét.
        if (!db.objectStoreNames.contains(ST_ITEMS)) {
          const si = db.createObjectStore(ST_ITEMS, { keyPath: 'id' });
          si.createIndex('bienSo', 'bienSo');
          si.createIndex('scanId', 'scanId');
        }
        if (!db.objectStoreNames.contains(ST_LINKS)) db.createObjectStore(ST_LINKS, { keyPath: 'bienSo' });
        // Nâng cấp v2 -> v3: chỉ THÊM store hàng đợi, không đụng dữ liệu cũ.
        if (!db.objectStoreNames.contains(ST_QUEUE)) db.createObjectStore(ST_QUEUE, { keyPath: 'id' });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error('Không mở được IndexedDB'));
    });
    return _dbPromise;
  }
  // Bọc 1 request IDB thành Promise
  async function tx(store, mode, fn) {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const t = db.transaction(store, mode);
      const os = t.objectStore(store);
      let result;
      const r = fn(os);
      if (r && 'onsuccess' in r) r.onsuccess = () => { result = r.result; };
      t.oncomplete = () => resolve(result);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error);
    });
  }
  const dbGetAll = (store) => tx(store, 'readonly', os => os.getAll());
  const dbGet = (store, key) => tx(store, 'readonly', os => os.get(key));
  const dbPut = (store, val) => tx(store, 'readwrite', os => os.put(val));
  const dbDelete = (store, key) => tx(store, 'readwrite', os => os.delete(key));
  const dbCount = (store) => tx(store, 'readonly', os => os.count());

  /* ---------------------------- 2. TIỆN ÍCH ---------------------------- */
  function uid() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    return 'id-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
  }
  const sleep = (ms) => new Promise(r => setTimeout(r, ms));
  // Nhường luồng giao diện: các vòng lặp dài (áp dụng hàng trăm mục) gọi hàm này
  // định kỳ để trang vẫn mượt, người dùng làm việc khác được (chạy ngầm).
  const yieldToUi = () => new Promise(r => (window.requestIdleCallback ? requestIdleCallback(() => r(), { timeout: 50 }) : setTimeout(r, 0)));
  // Bus sự kiện nhỏ: scan-review.js đăng ký 'sheetDone' / 'queueFinished'.
  // Handler chạy KHÔNG chờ (fire-and-forget) và lỗi của handler không làm hỏng hàng đợi quét.
  const _handlers = {};
  const on = (evt, fn) => { (_handlers[evt] = _handlers[evt] || []).push(fn); };
  // Khi chạy SONG SONG nhiều tờ, các sự kiện cùng loại có thể phát gần như đồng thời. Handler (scan-review.js) đọc-ghi
  // chung các store scanItems/plateLinks nên được XẾP HÀNG: mỗi sự kiện chạy xong mới tới sự kiện cùng loại kế tiếp (tránh ghi đè lẫn nhau).
  const _emitChain = {};
  const emit = (evt, data) => {
    const run = () => Promise.all((_handlers[evt] || []).map(fn => {
      try { return Promise.resolve(fn(data)).catch(e => console.warn('[scan] handler ' + evt, e)); } catch (e) { console.warn('[scan] handler ' + evt, e); return null; }
    }));
    _emitChain[evt] = (_emitChain[evt] || Promise.resolve()).then(run, run);
  };

  // Chuẩn hóa biển số: UPPERCASE, bỏ khoảng trắng / chấm / gạch (Sprint 3 sẽ dùng để khớp).
  function normalizeBienSo(s) {
    return String(s || '').toUpperCase().replace(/[\s.\-_]/g, '');
  }
  // Chuẩn hóa CCCD: chỉ giữ chữ số. (Pad 0 đầu về 12 số + so tiền tố: Sprint 3.)
  function normalizeCccd(s) {
    return String(s || '').replace(/\D/g, '');
  }

  async function sha256Hex(blob) {
    try {
      if (!(window.crypto && crypto.subtle)) return null;
      const buf = await blob.arrayBuffer();
      const h = await crypto.subtle.digest('SHA-256', buf);
      return Array.from(new Uint8Array(h)).map(b => b.toString(16).padStart(2, '0')).join('');
    } catch (e) { return null; }
  }
  function blobToBase64(blob) {
    return new Promise((resolve, reject) => {
      const fr = new FileReader();
      fr.onload = () => resolve(String(fr.result).split(',')[1]);
      fr.onerror = () => reject(fr.error);
      fr.readAsDataURL(blob);
    });
  }

  /* ---- XỬ LÝ ẢNH / PDF TRƯỚC KHI GỬI GEMINI ----
     NGUYÊN NHÂN LỖI 400 "Request contains an invalid argument" (Sprint 1):
     file PDF ~120MB bị gửi NGUYÊN VẸN (nhánh PDF cũ không nén) dưới dạng base64
     inline (~160MB). Gemini giới hạn toàn bộ request inline ~20MB nên từ chối.
     Cách sửa: KHÔNG bao giờ gửi PDF thô. PDF được render từng trang -> ảnh JPEG
     (pdf.js chạy ngay trên trình duyệt), mỗi ảnh nén <= ~3,5MB. Có thêm chốt chặn
     dung lượng request trước khi gửi (xem analyzeSheet). */
  const MAX_IMG_BYTES = 3.5 * 1024 * 1024;     // trần dung lượng mỗi ảnh sau nén
  const MAX_REQUEST_B64 = 18 * 1024 * 1024;    // trần tổng base64 của 1 request (Gemini ~20MB)
  const MAX_PAGES_PER_SHEET = 4;   /*QP:Q3-1*/ // ≤4 trang/lần gọi; nhiều hơn → chia khúc 3 trang để JSON không bị cắt
  // 'auto' = dùng autoSegmentPages (mặc định mới). Số nguyên = chế độ thủ công (legacy), vẫn dùng như số trang/phiếu cố định.
  const clampPps = (n) => {
    /*PV2-A*/
    if (n === 'auto' || n == null || n === '') return 'auto';
    const v = parseInt(n, 10);
    if (!Number.isFinite(v) || v < 1) return 'auto';
    return Math.min(64, Math.max(1, v));   // không còn kẹp 8 — danh sách 1 phiếu có thể nhiều trang
  };
  // Trần dung lượng mỗi mặt khi 1 phiếu có n mặt (để tổng request không vượt giới hạn Gemini)
  const pageBytesCap = (n) => Math.min(MAX_IMG_BYTES, Math.floor(MAX_REQUEST_B64 * 0.75 / Math.max(1, n)));

  const canvasToBlob = (canvas, q) => new Promise(res => canvas.toBlob(res, 'image/jpeg', q));

  // Canvas -> JPEG đã nén. Nếu vẫn quá nặng: hạ chất lượng, rồi thu nhỏ 20% và thử lại.
  async function canvasToPrepared(canvas, name, originalSize, maxBytes) {
    const cap = maxBytes || MAX_IMG_BYTES;
    let c = canvas, q = 0.85, blob = await canvasToBlob(c, q), guard = 0;
    while (blob && blob.size > cap && guard++ < 8) {
      if (q > 0.55) q -= 0.1;
      else {
        const small = document.createElement('canvas');
        small.width = Math.max(200, Math.round(c.width * 0.8));
        small.height = Math.max(200, Math.round(c.height * 0.8));
        small.getContext('2d').drawImage(c, 0, 0, small.width, small.height);
        if (c !== canvas) { c.width = c.height = 0; }
        c = small;
      }
      blob = await canvasToBlob(c, q);
    }
    if (!blob) throw new Error('Không nén được ảnh (canvas.toBlob trả về rỗng)');
    const out = { blob, mime: 'image/jpeg', base64: await blobToBase64(blob), name, original: originalSize || blob.size, w: c.width, h: c.height };
    if (c !== canvas) c.width = c.height = 0;
    return out;
  }

  const isPdfFile = (f) => f.type === 'application/pdf' || /\.pdf$/i.test(f.name);
  const isImageFile = (f) => /^image\/(jpeg|png|webp)$/.test(f.type) || /\.(jpe?g|png|webp)$/i.test(f.name);

  // Nén 1 file ảnh: giảm cạnh dài về <= maxEdge, xuất JPEG.
  async function prepareImageFile(file, maxEdge, maxBytes) {
    if (!isImageFile(file)) throw new Error(`Định dạng "${file.type || file.name}" chưa hỗ trợ (dùng JPG/PNG/WebP/PDF).`);
    let bmp;
    // imageOrientation:'from-image' = áp EXIF (ảnh chụp bằng điện thoại xoay ngang/dọc). Trình duyệt cũ không hiểu tùy chọn -> thử lại không tham số.
    try { bmp = await createImageBitmap(file, { imageOrientation: 'from-image' }); }
    catch (e1) {
      try { bmp = await createImageBitmap(file); }
      catch (e) { throw new Error('Không đọc được ảnh "' + file.name + '" (file hỏng hoặc quá lớn): ' + e.message); }
    }
    const scale = Math.min(1, maxEdge / Math.max(bmp.width, bmp.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bmp.width * scale); canvas.height = Math.round(bmp.height * scale);
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height); // nền trắng cho PNG trong suốt
    ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
    if (bmp.close) bmp.close();
    const out = await canvasToPrepared(canvas, file.name, file.size, maxBytes);
    canvas.width = canvas.height = 0;
    return out;
  }

  /* ---- pdf.js (nạp theo yêu cầu từ CDN, chỉ khi người dùng upload PDF) ---- */
  const PDFJS_VER = '3.11.174';
  const PDFJS_BASE = `https://cdnjs.cloudflare.com/ajax/libs/pdf.js/${PDFJS_VER}/`;
  let _pdfjsPromise = null;
  function loadPdfJs() {
    if (_pdfjsPromise) return _pdfjsPromise;
    _pdfjsPromise = new Promise((resolve, reject) => {
      if (window.pdfjsLib) { resolve(window.pdfjsLib); return; }
      const sc = document.createElement('script');
      sc.src = PDFJS_BASE + 'pdf.min.js';
      sc.onload = async () => {
        try {
          // Worker nằm khác origin (CDN) nên trình duyệt chặn nếu trỏ thẳng URL ->
          // tải mã worker về, đóng vào Blob cùng origin rồi mới đưa cho pdf.js.
          const code = await (await fetch(PDFJS_BASE + 'pdf.worker.min.js')).text();
          window.pdfjsLib.GlobalWorkerOptions.workerSrc = URL.createObjectURL(new Blob([code], { type: 'text/javascript' }));
          resolve(window.pdfjsLib);
        } catch (e) { reject(new Error('Không nạp được worker pdf.js: ' + e.message)); }
      };
      sc.onerror = () => { _pdfjsPromise = null; reject(new Error('Không tải được pdf.js từ CDN (kiểm tra mạng).')); };
      document.head.appendChild(sc);
    });
    return _pdfjsPromise;
  }
  async function openPdf(file) {
    const lib = await loadPdfJs();
    const buf = await file.arrayBuffer(); // file lớn (100MB+) vẫn đọc được, chỉ tốn RAM tạm thời
    return lib.getDocument({ data: new Uint8Array(buf), isEvalSupported: false }).promise;
  }
  // Render 1 trang PDF -> ảnh JPEG nén. Chỉ render khi tới lượt tờ đó (tiết kiệm RAM).
  async function renderPdfPage(doc, pageNo, maxEdge, name, maxBytes) {
    const page = await doc.getPage(pageNo);
    const vp1 = page.getViewport({ scale: 1 });
    const vp = page.getViewport({ scale: Math.min(4, maxEdge / Math.max(vp1.width, vp1.height)) });
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(vp.width); canvas.height = Math.round(vp.height);
    await page.render({ canvasContext: canvas.getContext('2d'), viewport: vp, background: '#ffffff' }).promise;
    page.cleanup();
    const out = await canvasToPrepared(canvas, `${name} (tr.${pageNo})`, 0, maxBytes);
    canvas.width = canvas.height = 0;
    return out;
  }

  /* ---------------------------- 3. CÀI ĐẶT MODULE ---------------------------- */
  // Model mặc định + danh sách dự phòng (thử lần lượt khi model trước bị 503 quá tải / 429 hết quota / 404 không tồn tại)
  const DEFAULT_MODEL = 'gemini-3.8-flash';
  const DEFAULT_FALLBACK_MODELS = ['gemini-3.6-flash', 'gemini-3.5-flash-lite', 'gemini-2.5-flash'];
  const OLD_DEFAULT_MODEL = 'gemini-2.5-flash';   // mặc định cũ -> tự nâng lên mặc định mới (xem loadSettings)
  const SETTINGS_VER = 5;   /*QP:Q2-2*/

  const DEFAULT_SETTINGS = {
    name: 'main',
    model: DEFAULT_MODEL,                      // model CHÍNH — sửa được trong Cài đặt (tên model Gemini thay đổi theo thời gian)
    fallbackModels: [...DEFAULT_FALLBACK_MODELS], // model DỰ PHÒNG theo thứ tự ưu tiên — sửa được trong Cài đặt
    timeoutSec: 90,
    maxWaitRounds: 4,          // số lần chờ khi MỌI (model × key) đang cooldown, rồi mới báo lỗi
    maxEdgePx: 2000,
    pagesPerSheet: 'auto',     /*QP:Q2-1*/ // mặc định TỰ NHẬN DIỆN; số nguyên = chế độ thủ công
    skipDuplicates: true,      // bỏ qua tờ đã quét (trùng hash ảnh mặt 1)
    /* ---- CHẠY SONG SONG + GIỚI HẠN TỐC ĐỘ (sửa được trong Cài đặt hoặc trực tiếp ở đây) ---- */
    concurrency: 0,            // số tờ xử lý đồng thời: 0 = TỰ ĐỘNG (số key đang dùng được + 1, tối đa maxConcurrency); 1 = tuần tự như cũ
    maxConcurrency: 4,         // trần khi để TỰ ĐỘNG
    perKeyParallel: 1,         // số request ĐỒNG THỜI tối đa trên 1 key (1 = an toàn nhất, tránh 429)
    keyMinGapMs: 1000,        // khoảng nghỉ tối thiểu GIỮA 2 request liên tiếp của CÙNG 1 key (tính từ lúc request trước kết thúc). Trước 2000ms: xử lý tuần tự nên chỉ tốn thêm giây chờ
    globalStaggerMs: 400,    // khoảng cách tối thiểu giữa 2 lần BẮT ĐẦU request bất kỳ (tránh bắn dồn dập cùng lúc)
    renderConcurrency: 2,      // số tờ được render/nén ảnh cùng lúc (giữ RAM + CPU trình duyệt ổn định)
  };

  // Chuẩn hóa tên model: bỏ tiền tố "models/", chỉ giữ ký tự hợp lệ, bỏ trùng. Nhận mảng hoặc chuỗi "a, b, c".
  function normalizeModelList(v) {
    const arr = Array.isArray(v) ? v : String(v == null ? '' : v).split(/[,;\n\s]+/);
    const out = [];
    for (let m of arr) {
      m = String(m || '').trim().replace(/^models\//i, '');
      if (m && /^[A-Za-z0-9._-]+$/.test(m) && !out.includes(m)) out.push(m);
    }
    return out;
  }
  // Chuỗi model sẽ thử: model chính rồi tới các model dự phòng (không trùng)
  const modelChain = (st) => normalizeModelList([st.model || DEFAULT_MODEL, ...(st.fallbackModels || [])]);
  let _chainCache = [];   // chuỗi model gần nhất (để chip trạng thái key biết đang xét model nào)

  // Cache cài đặt trong RAM: trước đây mỗi tờ + mỗi lần gọi Gemini đều đọc IndexedDB lại. Trả BẢN SAO để nơi gọi sửa thoải mái.
  let _settingsCache = null;
  const cloneSettings = (s) => ({ ...s, fallbackModels: [...(s.fallbackModels || [])] });
  async function loadSettings() {
    if (!_settingsCache) _settingsCache = await loadSettingsRaw();
    return cloneSettings(_settingsCache);
  }
  const clampNum = (v, lo, hi, d) => { v = Number(v); return Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d; };
  async function loadSettingsRaw() {
    let stored = {};
    try { stored = (await dbGet(ST_SETTINGS, 'main')) || {}; } catch (e) { return { ...DEFAULT_SETTINGS, fallbackModels: [...DEFAULT_FALLBACK_MODELS] }; }
    const st = { ...DEFAULT_SETTINGS, ...stored };
    // Migrate 1 lần: người dùng cũ đang lưu 'gemini-2.5-flash' (mặc định cũ) -> đổi sang mặc định mới.
    // Model do người dùng TỰ ĐẶT khác mặc định cũ thì giữ nguyên.
    if ((stored.settingsVer || 0) < SETTINGS_VER) {
      if (!stored.model || stored.model === OLD_DEFAULT_MODEL) st.model = DEFAULT_MODEL;
      if (!Array.isArray(stored.fallbackModels)) st.fallbackModels = [...DEFAULT_FALLBACK_MODELS];
      if (stored.pagesPerSheet == null || stored.pagesPerSheet === 2) st.pagesPerSheet = 'auto';   /*QP:Q2-2*/ // v5: mặc định cũ (2) → Tự nhận diện
      // v3: giá trị nghỉ cũ (2000/500ms — mặc định cũ) -> mặc định mới nhanh hơn; giá trị người dùng tự chỉnh thì giữ nguyên
      // v4: chạy song song thật sự -> nâng mặc định (300/150ms của v3) lên 1000/400ms cho an toàn trước 429; giá trị người dùng tự chỉnh thì giữ nguyên
      if (stored.keyMinGapMs === 2000 || stored.keyMinGapMs === 300 || stored.keyMinGapMs == null) st.keyMinGapMs = DEFAULT_SETTINGS.keyMinGapMs;
      if (stored.globalStaggerMs === 500 || stored.globalStaggerMs === 150 || stored.globalStaggerMs == null) st.globalStaggerMs = DEFAULT_SETTINGS.globalStaggerMs;
      st.settingsVer = SETTINGS_VER;
      try { await dbPut(ST_SETTINGS, { ...st, name: 'main' }); } catch (e) { /* bỏ qua, lần sau migrate lại */ }
    }
    st.model = normalizeModelList(st.model)[0] || DEFAULT_MODEL;
    st.fallbackModels = normalizeModelList(st.fallbackModels);
    // Chuẩn hóa thông số song song (giá trị lạ -> về mặc định, kẹp trong khoảng an toàn)
    st.concurrency = Math.round(clampNum(st.concurrency, 0, 8, DEFAULT_SETTINGS.concurrency));
    st.maxConcurrency = Math.round(clampNum(st.maxConcurrency, 1, 8, DEFAULT_SETTINGS.maxConcurrency));
    st.perKeyParallel = Math.round(clampNum(st.perKeyParallel, 1, 3, DEFAULT_SETTINGS.perKeyParallel));
    st.keyMinGapMs = Math.round(clampNum(st.keyMinGapMs, 0, 60000, DEFAULT_SETTINGS.keyMinGapMs));
    st.globalStaggerMs = Math.round(clampNum(st.globalStaggerMs, 0, 10000, DEFAULT_SETTINGS.globalStaggerMs));
    st.renderConcurrency = Math.round(clampNum(st.renderConcurrency, 1, 4, DEFAULT_SETTINGS.renderConcurrency));
    _chainCache = modelChain(st);
    return st;
  }
  async function saveSettings(s) { _settingsCache = null; await dbPut(ST_SETTINGS, { ...DEFAULT_SETTINGS, ...s, name: 'main' }); }

  /* ---------------------------- 4. QUẢN LÝ API KEY ---------------------------- */
  const listKeys = async () => (await dbGetAll(ST_KEYS)).sort((a, b) => a.createdAt - b.createdAt);
  async function addKey(label, key) {
    const rec = { id: uid(), label: label || 'Key', key: key.trim(), enabled: true, status: 'ok',
      lastUsed: 0, errorCount: 0, cooldownUntil: 0, lastError: '', createdAt: Date.now() };
    await dbPut(ST_KEYS, rec);
    return rec;
  }
  async function patchKey(id, patch) {
    const k = await dbGet(ST_KEYS, id);
    if (!k) return null;
    Object.assign(k, patch);
    await dbPut(ST_KEYS, k);
    notifyKeysChanged();
    return k;
  }
  const removeKey = (id) => dbDelete(ST_KEYS, id);

  let _onKeysChanged = null;
  function notifyKeysChanged() { if (_onKeysChanged) _onKeysChanged(); }

  /* ---------------------------- 5. GỌI GEMINI + XOAY KEY ---------------------------- */
  const GEMINI_BASE = 'https://generativelanguage.googleapis.com/v1beta/models/';

  // Lỗi có phân loại để vòng xoay quyết định: đổi key / chờ / dừng hẳn.
  class GeminiError extends Error {
    constructor(kind, message, extra = {}) { super(message); this.kind = kind; Object.assign(this, extra); }
  }
  // kind:
  //  'quota'     429 hết quota          -> cooldown theo cặp key×model (lũy thừa), thử key/model khác
  //  'invalid'   key sai / bị khóa      -> loại key khỏi vòng, báo đỏ
  //  'overload'  503 (high demand) và 500/502/504 -> cooldown MODEL 30–90s, KHÔNG phạt key, chuyển model dự phòng
  //  'nomodel'   404 model không tồn tại/không hỗ trợ -> bỏ qua model này, thử model kế (không phải lỗi vĩnh viễn của cả yêu cầu)
  //  'transient' mạng / timeout / 5xx lạ -> cooldown ngắn theo key, thử key khác
  //  'fatal'     lỗi do yêu cầu (model sai, JSON schema sai...) -> dừng, KHÔNG phạt key
  //  'blocked'   Gemini chặn nội dung   -> dừng (không do key)
  //  'parse'     trả về không phải JSON hợp lệ
  //  'cancelled' người dùng hủy

  function classifyHttp(status, bodyText) {
    let msg = bodyText, retrySec = 0, errStatus = '';
    try {
      const j = JSON.parse(bodyText);
      msg = (j.error && j.error.message) || bodyText;
      errStatus = (j.error && j.error.status) || '';
      // Gemini trả gợi ý chờ bao lâu trong details (RetryInfo.retryDelay = "23s")
      const info = ((j.error && j.error.details) || []).find(d => d.retryDelay);
      if (info) retrySec = parseFloat(info.retryDelay) || 0;
    } catch (e) { /* body không phải JSON */ }
    msg = String(msg || '').slice(0, 300);
    if (status === 429 || errStatus === 'RESOURCE_EXHAUSTED') return new GeminiError('quota', `429 hết quota: ${msg}`, { retrySec });
    if (status === 401 || status === 403 || /API key not valid|API_KEY_INVALID|API key expired/i.test(msg))
      return new GeminiError('invalid', `Key không hợp lệ/bị từ chối (${status}): ${msg}`);
    if (status === 404) return new GeminiError('nomodel', `Model không tồn tại hoặc không hỗ trợ (404): ${msg}`);
    if (status === 400) return new GeminiError('fatal', `Yêu cầu bị từ chối (400): ${msg}`);
    // 503 "high demand" là lỗi TẠM THỜI của model, không liên quan key -> kind riêng 'overload'
    if (status === 503 || status === 500 || status === 502 || status === 504 || errStatus === 'UNAVAILABLE')
      return new GeminiError('overload', `Lỗi máy chủ Gemini (${status}): ${msg}`, { httpStatus: status });
    if (status >= 500) return new GeminiError('transient', `Lỗi máy chủ Gemini (${status}): ${msg}`);
    return new GeminiError('fatal', `HTTP ${status}: ${msg}`);
  }

  // Gọi Gemini bằng 1 key cụ thể. Ném GeminiError nếu thất bại.
  async function requestOnce(keyRec, model, body, timeoutMs, userSignal) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort('timeout'), timeoutMs);
    const onUserAbort = () => ctrl.abort('user');
    if (userSignal) {
      if (userSignal.aborted) { clearTimeout(timer); throw new GeminiError('cancelled', 'Đã hủy'); }
      userSignal.addEventListener('abort', onUserAbort, { once: true });
    }
    try {
      const res = await fetch(`${GEMINI_BASE}${encodeURIComponent(model)}:generateContent`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': keyRec.key },
        body: JSON.stringify(body),
        signal: ctrl.signal,
      });
      const text = await res.text();
      if (!res.ok) throw classifyHttp(res.status, text);
      let data;
      try { data = JSON.parse(text); } catch (e) { throw new GeminiError('transient', 'Phản hồi Gemini không phải JSON'); }
      return data;
    } catch (e) {
      if (e instanceof GeminiError) throw e;
      if (e && e.name === 'AbortError') {
        if (ctrl.signal.reason === 'user') throw new GeminiError('cancelled', 'Đã hủy');
        throw new GeminiError('transient', `Quá thời gian chờ (${Math.round(timeoutMs / 1000)}s)`);
      }
      // TypeError: Failed to fetch -> mất mạng / CORS / bị chặn
      throw new GeminiError('transient', 'Lỗi mạng: ' + (e && e.message ? e.message : e));
    } finally {
      clearTimeout(timer);
      if (userSignal) userSignal.removeEventListener('abort', onUserAbort);
    }
  }

  /* ---- TRẠNG THÁI MODEL (trong bộ nhớ, mất khi tải lại trang — cooldown chỉ 30–90s nên không cần lưu) ----
     _modelState: model -> { until, overloadCount, dead }
       - until > now && !dead : model đang nghỉ do 503 (cooldown ngắn 30s -> 60s -> 90s theo số lần liên tiếp)
       - dead                 : model báo 404 (không tồn tại/không hỗ trợ) -> bỏ qua ~30 phút để khỏi gọi lại vô ích */
  const OVERLOAD_COOLDOWN_SEC = [30, 60, 90];
  const MODEL_DEAD_MS = 30 * 60000;
  const _modelState = new Map();
  let _lastUsed = null;    // { model, keyLabel, fallback, at } — lần gọi thành công gần nhất (hiển thị trong Cài đặt)

  const isModelDead = (m, now = Date.now()) => { const s = _modelState.get(m); return !!(s && s.dead && s.until > now); };
  const modelCoolUntil = (m, now = Date.now()) => { const s = _modelState.get(m); return s && !s.dead && s.until > now ? s.until : 0; };
  function markModelOverload(m) {
    // Chạy song song: nhiều tờ có thể cùng nhận 503 từ 1 model gần như đồng thời -> chỉ tính 1 lần, không leo thang 30s→60s→90s oan
    const cur = _modelState.get(m);
    if (cur && !cur.dead && cur.until > Date.now()) return Math.ceil((cur.until - Date.now()) / 1000);
    const n = ((_modelState.get(m) || {}).overloadCount || 0) + 1;
    const sec = OVERLOAD_COOLDOWN_SEC[Math.min(n - 1, OVERLOAD_COOLDOWN_SEC.length - 1)];
    _modelState.set(m, { overloadCount: n, until: Date.now() + sec * 1000, dead: false });
    return sec;
  }
  const markModelDead = (m) => _modelState.set(m, { overloadCount: 0, until: Date.now() + MODEL_DEAD_MS, dead: true });
  const markModelOk = (m) => _modelState.delete(m);
  function resetModelState() { _modelState.clear(); notifyKeysChanged(); }

  // Cooldown quota (429) của 1 key trên 1 model cụ thể — lưu trong record key để bền qua tải lại trang
  const quotaUntil = (k, m, now = Date.now()) => { const q = k.quotaCooldowns && k.quotaCooldowns[m]; return q && q.until > now ? q.until : 0; };
  const hasQuotaCooldown = (k) => Object.keys(k.quotaCooldowns || {}).some(m => quotaUntil(k, m) > 0);
  // Số giây key bị chặn trên MỌI model của chuỗi hiện tại (0 = vẫn còn model dùng được)
  function keyQuotaBlockedSec(k, now = Date.now()) {
    if (!_chainCache.length) return 0;
    let min = Infinity;
    for (const m of _chainCache) { const u = quotaUntil(k, m, now); if (!u) return 0; min = Math.min(min, u - now); }
    return Math.ceil(min / 1000);
  }

  // Ghi kết quả của 1 lần gọi (key × model) vào record key (cooldown / loại key / reset lỗi).
  async function recordKeyResult(keyRec, err, model) {
    const cur = (await dbGet(ST_KEYS, keyRec.id)) || keyRec;
    const qc = { ...(cur.quotaCooldowns || {}) };
    if (!err) {
      if (model) delete qc[model];   // gọi được -> hết phạt quota của cặp này
      await patchKey(keyRec.id, { lastUsed: Date.now(), errorCount: 0, cooldownUntil: 0, lastError: '', status: 'ok', quotaCooldowns: qc });
      return;
    }
    const n = (keyRec.errorCount || 0) + 1;
    if (err.kind === 'invalid') {
      await patchKey(keyRec.id, { status: 'invalid', errorCount: n, lastError: err.message, lastUsed: Date.now() });
    } else if (err.kind === 'quota') {
      // 429: quota tính THEO MODEL -> chỉ cooldown cặp key×model này (model khác của key vẫn dùng được).
      // Lũy thừa: 60s, 120s, 240s... tối đa 15 phút; nếu Gemini gợi ý retryDelay dài hơn thì lấy giá trị đó.
      const c = ((qc[model] || {}).count || 0) + 1;
      const backoff = Math.min(60000 * Math.pow(2, c - 1), 15 * 60000);
      const wait = Math.max(backoff, (err.retrySec || 0) * 1000);
      if (model) qc[model] = { until: Date.now() + wait, count: c };
      await patchKey(keyRec.id, { quotaCooldowns: qc, lastError: err.message, lastUsed: Date.now() });
    } else if (err.kind === 'transient') {
      const wait = Math.min(15000 * Math.pow(2, Math.min(n - 1, 3)), 5 * 60000); // 15s..2 phút
      await patchKey(keyRec.id, { errorCount: n, cooldownUntil: Date.now() + wait, lastError: err.message, lastUsed: Date.now() });
    }
    // overload (503) / nomodel (404): lỗi của MODEL, KHÔNG phạt key (cooldown nằm ở _modelState).
    // fatal / blocked / parse / cancelled: lỗi do yêu cầu, KHÔNG phạt key.
  }

  /* ---- TRẠNG THÁI CHẠY CỦA TỪNG KEY (trong RAM) — điều phối khi nhiều tờ gọi Gemini đồng thời ----
     busy: số request đang bay trên key · lastStart/lastEnd: mốc request gần nhất · dùng để (1) không dồn >perKeyParallel request lên 1 key,
     (2) chèn khoảng nghỉ keyMinGapMs giữa 2 request liên tiếp của cùng key, (3) xoay đều key (key bắt đầu lâu nhất được ưu tiên). */
  const _keyRt = new Map();
  const keyRt = (id) => { let r = _keyRt.get(id); if (!r) { r = { busy: 0, lastStart: 0, lastEnd: 0 }; _keyRt.set(id, r); } return r; };
  let _lastGlobalStart = 0;   // lần BẮT ĐẦU request gần nhất (bất kỳ key) — dùng cho globalStaggerMs

  // Chờ có đếm ngược, hủy được.
  async function waitWithCountdown(ms, onTick, signal) {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (signal && signal.aborted) throw new GeminiError('cancelled', 'Đã hủy');
      if (onTick) onTick(Math.ceil((end - Date.now()) / 1000));
      await sleep(Math.min(1000, end - Date.now()));
    }
  }

  /* XOAY MODEL + KEY — thuật toán:
     1. Chuỗi model = [model chính, ...model dự phòng]. Lấy các key: bật + chưa 'invalid'. Không có key -> lỗi NO_KEY.
     2. Duyệt model THEO THỨ TỰ ƯU TIÊN; với mỗi model bỏ qua nếu đang cooldown (503) hoặc 'dead' (404).
        Trong model đó chọn key không cooldown (cả cooldown key lẫn quota 429 của cặp key×model),
        dùng lâu nhất (lastUsed nhỏ nhất) => xoay vòng đều các key, luôn ưu tiên model chính.
     3. Gọi. Kết quả lỗi:
          503/5xx  -> cooldown MODEL 30/60/90s (không phạt key) -> vòng sau tự chọn model dự phòng,
                      hết cooldown thì model chính được thử lại.
          429      -> cooldown cặp key×model -> thử key khác của model đó, hoặc model kế.
          404      -> model bị bỏ qua ~30 phút -> thử model kế.
          401/403  -> loại key. 400 / blocked / parse -> dừng ngay (lỗi do yêu cầu).
     4. Nếu MỌI (model × key) đều đang cooldown -> chờ tới lúc sớm nhất hồi (tối thiểu 5s),
        báo UI "Đang chờ…", tối đa maxWaitRounds lần rồi mới bỏ cuộc (kind 'quota' -> hàng đợi tạm dừng).
        Nếu MỌI model đều 'dead' (sai tên) -> dừng với kind 'nomodel'.
     Chạy TUẦN TỰ (mỗi lần 1 request) theo đúng yêu cầu, không song song. */
  /* ---- «THINKING» của model: mặc định model flash đời mới SUY NGHĨ trước khi trả lời -> thêm nhiều giây/tờ mà OCR theo schema không cần.
     Đặt mức thấp (gemini-3+: thinkingLevel 'low'; gemini-2.5 flash: thinkingBudget 1024; bản lite vốn không suy nghĩ -> không đụng).
     Model nào từ chối tham số này (400 nhắc tới «thinking») -> nhớ lại trong phiên và gọi lại KHÔNG kèm tham số: không bao giờ làm hỏng lần quét. */
  const _noThink = new Set();
  function thinkingCfg(model) {
    if (_noThink.has(model) || /lite/i.test(model)) return null;
    const m = /gemini-(\d+)(?:\.(\d+))?/i.exec(model || ''); if (!m) return null;
    const major = +m[1], minor = +(m[2] || 0);
    if (major >= 3) return { thinkingLevel: 'low' };
    if (major === 2 && minor >= 5) return { thinkingBudget: 1024 };
    return null;
  }
  async function geminiGenerate({ parts, schema, onStatus, signal, systemInstruction, priority }) {
    const st = await loadSettings();
    const chain = modelChain(st);
    const say = (m, level) => { if (onStatus) onStatus(m, level || 'info'); };
    // Thân request dựng 1 lần (ảnh base64 rất nặng — không dựng lại mỗi vòng); chỉ phần generationConfig đổi theo model (thinking)
    const baseBody = { contents: [{ role: 'user', parts }] };
    if (systemInstruction) baseBody.systemInstruction = { parts: [{ text: systemInstruction }] };
    const baseCfg = { temperature: 0 };
    if (schema) { baseCfg.responseMimeType = 'application/json'; baseCfg.responseSchema = schema; }
    const bodyFor = (model) => {   /*QP:Q3-2*/
      const t = thinkingCfg(model), cfg = { ...baseCfg };
      if (schema && /gemini-(2\.5|[3-9])/i.test(model)) cfg.maxOutputTokens = 32768;   // tránh cắt cụt JSON danh sách dài
      if (t) cfg.thinkingConfig = t;
      return { ...baseBody, generationConfig: cfg };
    };
    let waitRound = 0, yielded = false;
    for (;;) {
      if (signal && signal.aborted) throw new GeminiError('cancelled', 'Đã hủy');
      // Ưu tiên thấp (AI kiểm lại ngầm): nhường khi hàng đợi quét của người dùng đang chạy
      if (priority === 'low' && Q.running) {
        if (!yielded) { yielded = true; say('Nhường hàng đợi quét của người dùng — AI kiểm lại chờ…'); }
        await sleep(2000); continue;
      }
      yielded = false;
      const usable = (await listKeys()).filter(k => k.enabled && k.status !== 'invalid');
      if (!usable.length) throw new GeminiError('nokey', 'Chưa có API key Gemini nào dùng được. Thêm key trong ⚙️ Cài đặt.');
      const now = Date.now();
      const alive = chain.filter(m => !isModelDead(m, now));
      if (!alive.length) throw new GeminiError('nomodel', `Không model nào dùng được (đều báo không tồn tại/không hỗ trợ): ${chain.join(', ')}. Kiểm tra lại tên model trong ⚙️ Cài đặt.`);

      // Chọn cặp (model, key): model ưu tiên cao nhất đang sẵn sàng + key rảnh lâu nhất
      // Chạy song song: chỉ nhận key đang RẢNH (busy < perKeyParallel) và đã nghỉ đủ keyMinGapMs. Chọn + giữ chỗ (busy++) diễn ra ĐỒNG BỘ
      // (không có await ở giữa) nên 2 tờ không bao giờ cùng chộp 1 key.
      let pick = null, busyWait = 0;
      for (const model of alive) {
        if (modelCoolUntil(model, now)) continue;
        const cands = usable.filter(k => (k.cooldownUntil || 0) <= now && !quotaUntil(k, model, now));
        if (!cands.length) continue;
        const free = cands.filter(k => { const r = keyRt(k.id); return r.busy < st.perKeyParallel && now - r.lastEnd >= (r.gap != null ? r.gap : st.keyMinGapMs); });
        if (free.length) {
          free.sort((a, b) => (keyRt(a.id).lastStart - keyRt(b.id).lastStart) || ((a.lastUsed || 0) - (b.lastUsed || 0)));
          pick = { model, key: free[0] }; break;
        }
        // Model ưu tiên còn key dùng được nhưng đang BẬN/đang nghỉ giữa 2 request -> chờ ngắn thay vì tụt xuống model dự phòng
        // (model dự phòng yếu hơn có thể làm giảm chất lượng OCR; chỉ chuyển khi model chính thật sự quá tải/hết quota).
        busyWait = Math.min(...cands.map(k => { const r = keyRt(k.id); return r.busy >= st.perKeyParallel ? 300 : Math.max(50, (r.gap != null ? r.gap : st.keyMinGapMs) - (now - r.lastEnd)); }));
        break;
      }
      if (!pick && busyWait) { await sleep(Math.min(busyWait, 1000)); continue; }
      if (pick) {   // giãn cách toàn cục giữa 2 lần bắt đầu request
        const gw = _lastGlobalStart + st.globalStaggerMs - now;
        if (gw > 0) { await sleep(gw); continue; }
      }

      if (!pick) {
        // Mọi (model × key) đều đang nghỉ -> chờ cặp sớm hồi nhất
        if (waitRound >= st.maxWaitRounds) throw new GeminiError('quota', `Mọi model/key đều đang quá tải hoặc hết quota sau ${waitRound} lần chờ.`);
        const times = [];
        for (const m of alive) for (const k of usable) times.push(Math.max(modelCoolUntil(m, now), k.cooldownUntil || 0, quotaUntil(k, m, now)));
        const wait = Math.max(5000, Math.min(...times) - now);
        waitRound++;
        await waitWithCountdown(wait, (s) => say(`Các model đang quá tải/hết quota… thử lại sau ${s}s (lần chờ ${waitRound}/${st.maxWaitRounds})`, 'warn'), signal);
        continue;
      }

      const { model, key } = pick, isFallback = model !== chain[0];
      say(`Gọi ${model}${isFallback ? ' (dự phòng)' : ''} bằng "${key.label}"…`, isFallback ? 'warn' : 'info');
      const t0 = performance.now();
      const rt = keyRt(key.id); rt.busy++; rt.lastStart = _lastGlobalStart = Date.now();   // giữ chỗ key này
      try {
        const data = await requestOnce(key, model, bodyFor(model), st.timeoutSec * 1000, signal);
        const cand = data.candidates && data.candidates[0];
        const block = data.promptFeedback && data.promptFeedback.blockReason;
        if (block) throw new GeminiError('blocked', `Gemini chặn nội dung: ${block}`);
        const txt = cand && cand.content && cand.content.parts
          ? cand.content.parts.map(p => p.text || '').join('') : '';
        if (!txt.trim()) throw new GeminiError('parse', `Gemini trả rỗng (finishReason=${cand && cand.finishReason})`);
        await recordKeyResult(key, null, model);
        markModelOk(model);   // gọi được -> reset đếm quá tải của model
        _lastUsed = { model, keyLabel: key.label, fallback: isFallback, at: Date.now() };
        return {
          text: txt, usage: data.usageMetadata || null, finishReason: cand && cand.finishReason,
          model, primaryModel: chain[0], fallbackUsed: isFallback,   // model THỰC SỰ trả lời (lưu vào phiếu)
          keyId: key.id, keyLabel: key.label, ms: Math.round(performance.now() - t0),
        };
      } catch (e) {
        if (!(e instanceof GeminiError)) throw e;
        await recordKeyResult(key, e, model);
        if (e.kind === 'fatal' && thinkingCfg(model) && /think/i.test(e.message)) { _noThink.add(model); say(`${model} không nhận cấu hình thinking → gọi lại không kèm.`, 'warn'); continue; }
        if (e.kind === 'cancelled' || e.kind === 'fatal' || e.kind === 'blocked' || e.kind === 'parse') throw e;
        if (e.kind === 'invalid') say(`Key "${key.label}" KHÔNG HỢP LỆ — đã loại khỏi vòng. ${e.message}`, 'error');
        else if (e.kind === 'overload') {
          const sec = markModelOverload(model);   // 503: nghỉ MODEL, key vẫn tốt
          say(`${model} quá tải (${e.httpStatus || 503}) → nghỉ ${sec}s, thử model/key khác. ${e.message}`, 'warn');
        } else if (e.kind === 'nomodel') {
          markModelDead(model);
          say(`Model "${model}" không tồn tại/không hỗ trợ → bỏ qua, thử model kế. ${e.message}`, 'error');
        } else if (e.kind === 'quota') say(`Key "${key.label}" hết quota ở ${model} → thử key/model khác`, 'warn');
        else say(`Key "${key.label}": ${e.message} → đổi key`, 'warn');
        notifyKeysChanged();
        // overload / nomodel / quota / transient / invalid: quay lại đầu vòng, chọn cặp (model, key) kế
      } finally {
        rt.busy = Math.max(0, rt.busy - 1); rt.lastEnd = Date.now();
        rt.gap = Math.round(st.keyMinGapMs * (1 + Math.random() * 0.5));   // jitter +0–50%: các request không đều tăm tắp như máy
        // trả key (kể cả khi lỗi/hủy) để tờ khác dùng
      }
    }
  }

  /* ---------------------------- 6. PROMPT + JSON SCHEMA ---------------------------- */
  /*NM:P1-1*/ const TINH_TRANG = ['dang_hoat_dong', 'da_ban_chua_sang_ten', 'ban_khong_ro_nguoi_su_dung', 'ban_da_biet_nguoi_mua', 'mat_cap', 'het_nien_han', 'mua_chua_sang_ten', 'khac', 'khong_ro'];
  /*QUET-PHIEU:P1-1*/ const TINH_TRANG_LABEL = {
    dang_hoat_dong: 'Đang hoạt động', da_ban_chua_sang_ten: 'Đã bán chưa sang tên', ban_khong_ro_nguoi_su_dung: 'Bán không rõ người sử dụng', ban_da_biet_nguoi_mua: 'Bán, biết người mua', /*NM:P1-2*/ mat_cap: 'Mất cắp',
    het_nien_han: 'Hết niên hạn', mua_chua_sang_ten: 'Mua chưa sang tên', khac: 'Khác', khong_ro: 'Không rõ',
  };
  const S = 'STRING';
  const SCAN_SCHEMA = {
    /*PV2-A*/
    type: 'OBJECT',
    properties: {
      loaiPhieu: { type: S, enum: ['phieu_thu_thap', 'ban_cam_ket', 'khac'] },
      docType: { type: S, enum: ['bien_ban', 'cam_ket', 'danh_sach'] },
      startPage: { type: 'INTEGER' },
      endPage: { type: 'INTEGER' },
      declaredTotal: { type: 'INTEGER' },
      lastStt: { type: 'INTEGER' },
      missingStt: { type: 'ARRAY', items: { type: 'INTEGER' } },
      danhSachXe: {
        type: 'ARRAY',
        items: {
          type: 'OBJECT',
          properties: {
            bienSo: { type: S },
            loaiXe: { type: S },
            tinhTrang: { type: S, enum: TINH_TRANG },
            tinhTrangGhiTrenPhieu: { type: S },
            tinhTrangChacChan: { type: 'BOOLEAN' },
            ghiChu: { type: S },
            tenDKX: { type: S },
            nguoiMuaSuDung: { type: S },
            vungY0: { type: 'INTEGER' }, vungX0: { type: 'INTEGER' }, vungY1: { type: 'INTEGER' }, vungX1: { type: 'INTEGER' },
            stt: { type: 'INTEGER' },
            page: { type: 'INTEGER' },
            soKhung: { type: S },
            soMay: { type: S },
            statusRaw: { type: S },
            statusCode: { type: S, enum: ['con_su_dung', 'ban_khong_ro', 'ban_chua_sang_ten', 'ban_phe_lieu', 'hu_hong', 'mat', 'giai_the', 'khong_con_o_dia_phuong', 'khong_tham_gia_dao_tao', 'khac', 'khong_xac_dinh'] },
            checkMark: { type: 'BOOLEAN' },
            conf: { type: 'NUMBER' },
          },
          required: ['bienSo', 'tinhTrang', 'vungY0', 'vungX0', 'vungY1', 'vungX1'],
        },
      },
      chuHo: { type: S },
      cccd: { type: S },
      sdt: { type: S },
      ghiChuTay: { type: S },
      diaChi: { type: S },   /*NP:P6-1*/
            chuPhieuLoai: { type: S, enum: ['ca_nhan', 'to_chuc'] },   /*NM:P3-1*/
      daiDien: { type: 'OBJECT', properties: { ten: { type: S }, cccd: { type: S }, sdt: { type: S }, chucVu: { type: S } } },   /*NM:P3-1*/
      backHasContent: { type: 'BOOLEAN' },
      backNote: { type: S },
      truongKhongRo: { type: 'ARRAY', items: { type: S } },
      huongMat1: { type: 'INTEGER' },
      huongMat2: { type: 'INTEGER' },
    },
    required: ['loaiPhieu', 'danhSachXe', 'chuHo', 'cccd', 'sdt', 'ghiChuTay', 'backHasContent', 'huongMat1', 'huongMat2'],
  };

  function buildPrompt(hasBack, extraN) {
    /*PV2-A*/
    extraN = extraN || 0;
    const pageCount = (hasBack ? 2 : 1) + extraN;
    return `Bạn là công cụ OCR chuyên đọc phiếu giấy tiếng Việt về phương tiện (xe máy/ô tô) do cán bộ cơ sở thu thập. Hãy đọc TẤT CẢ ${pageCount} ảnh và trả về DUY NHẤT một JSON đúng schema.

NGỮ CẢNH: ${pageCount} ảnh có thể là (i) 1 phiếu nhiều mặt (mặt 1 thông tin, mặt 2+ danh sách/chữ ký), HOẶC (ii) 1 DANH SÁCH nhiều trang cùng 1 bảng (vd 57 xe/6 trang, 78 xe/9 trang). Trang sau KHÔNG có tiêu đề bảng vẫn là HÀNG của CÙNG bảng — đọc tiếp theo STT và gộp TOÀN BỘ danh sách vào 1 mảng danhSachXe.

QUY TẮC:
1. loaiPhieu: "phieu_thu_thap" (phiếu thu thập thông tin xe), "ban_cam_ket" (bản cam kết), hoặc "khac".
2. danhSachXe: MỖI xe trên phiếu là 1 phần tử (có thể RẤT NHIỀU xe — danh sách 57, 78 xe là bình thường; đọc hết, KHÔNG bỏ sót, KHÔNG rút gọn). Với mỗi xe:
   - bienSo: chép ĐÚNG như viết trên phiếu (VD "92N2-0582"), không tự sửa/đoán. Nếu không đọc được thì để "".
   - loaiXe: nếu có (VD xe máy, ô tô), không có thì "".
   - stt: số thứ tự STT in/viết trên phiếu cho dòng xe đó (không tự đánh số lại). page: số MẶT (1..N, đúng thứ tự ảnh gửi) chứa dòng xe đó.
   - Trạng thái KHÔNG khớp mục nào (vd "Không tham gia đào tạo"): tinhTrang = khac, statusCode = khac, tinhTrangGhiTrenPhieu = chép NGUYÊN VĂN. Không ép sang mục gần giống sai nghĩa.
   - Cột Ghi chú chỉ có dấu ✗ / x là dấu tick, KHÔNG phải nội dung: ghiChu rỗng.
   - tinhTrang: ${'chọn 1 giá trị: dang_hoat_dong | da_ban_chua_sang_ten | ban_khong_ro_nguoi_su_dung | mat_cap | het_nien_han | mua_chua_sang_ten | khac | khong_ro.'} ${'Căn cứ ô được tích/gạch hoặc chữ ghi tay cạnh xe đó.'}
   ${'PHÂN BIỆT RẤT QUAN TRỌNG: "Đã bán không rõ người sử dụng" (kể cả viết tắt: K0 rõ / khg rõ / ko rõ / xo rõ / kh0 rõ / không gì rõ) LUÔN chọn ban_khong_ro_nguoi_su_dung; "Đã bán chưa sang tên" CHỈ khi phiếu CÓ nêu tên người mua cụ thể hoặc đã giao xe cho ai đó có tên.'}
   - tinhTrangGhiTrenPhieu: chép nguyên văn dòng/ô tình trạng viết trên phiếu cho xe đó.
   ${'- ghiChu: ghi chú riêng của xe đó (nếu có), tối đa 120 ký tự, chỉ ý cần lưu ý. KHÔNG chép SĐT, CCCD, biển số, màu biển, loại xe, toạ độ, trang, checkMark, mã tinhTrang vào ghiChu hay statusRaw; không lặp lại tên trạng thái.'}
   - tenDKX: họ tên ghi ở ô «Tên trong ĐKX» của DÒNG XE đó (đây là CHỦ PHƯƠNG TIỆN thật sự). Dòng xe không ghi tên thì "" — TUYỆT ĐỐI không tự điền tên chủ hộ vào.
   - nguoiMuaSuDung: họ tên ghi ở dòng «Tên người mua / người sử dụng» ngay dưới của xe đó (người đang sử dụng / mua xe hiện tại). Không ghi thì "".
3. chuHo: họ tên CHỦ PHIẾU / chủ hộ ở phần đầu phiếu (người khai). Người này có thể KHÔNG phải chủ xe — chủ xe của từng xe là tenDKX. Giữ nguyên dấu tiếng Việt. Nếu chủ phiếu là TỔ CHỨC (có «Tổ chức», «Mã số thuế», «Đại diện»): chuHo = TÊN TỔ CHỨC, cccd = MÃ SỐ THUẾ; họ tên/CCCD/SĐT/chức vụ người đại diện ghi vào ghiChuTay, KHÔNG làm chủ xe. /*NM:P3-2*/ Đồng thời đặt chuPhieuLoai = "to_chuc" và điền daiDien {ten, cccd, sdt, chucVu} (trường nào không có để ""); chủ phiếu là cá nhân thì chuPhieuLoai = "ca_nhan", daiDien để rỗng.
4. cccd: số CCCD/CMND/MST, CHỈ gồm chữ số đúng như trên phiếu. Nếu thiếu số hoặc mờ, chép phần đọc được — KHÔNG tự thêm số.
5. sdt: số điện thoại, chỉ chữ số.
6. ghiChuTay: toàn bộ chữ viết tay/ghi chú thêm không thuộc ô in sẵn. Không có thì "".
7. truongKhongRo: liệt kê tên trường (VD "cccd", "bienSo xe 2") mà chữ mờ/khó đọc, để con người kiểm tra lại.
8. TUYỆT ĐỐI không bịa dữ liệu. Chỗ không có/không đọc được -> chuỗi rỗng (vd ô GCNĐKX trống thì để trống). Biển số trùng ở nhiều STT: vẫn trả RIÊNG từng STT, không gộp, không tự chọn.
10. HƯỚNG ẢNH: huongMat1${hasBack ? ' / huongMat2' : ''} = số độ cần xoay ảnh THEO CHIỀU KIM ĐỒNG HỒ để chữ in đứng thẳng, đọc xuôi từ trái sang phải: 0 (ảnh đã đúng chiều), 90 (đầu phiếu đang nằm bên TRÁI ảnh), 180 (ảnh bị lộn ngược), 270 (đầu phiếu đang nằm bên PHẢI ảnh). Ảnh gần như trắng/không có chữ -> 0.${hasBack ? '' : ' Đặt huongMat2 = 0.'}${'\n5b. diaChi: địa chỉ thường trú / nơi ở của CHỦ PHIẾU (người kê khai) ghi ở phần đầu phiếu, chép nguyên văn có dấu; không có hoặc không đọc được thì "".'}${/*NP:P6-2*/ ''}
11. VÙNG XE: với mỗi xe, vungY0, vungX0, vungY1, vungX1 là khung chữ nhật bao TOÀN BỘ khối thông tin của xe đó trên ĐÚNG MẶT chứa xe đó (ghi số mặt vào trường page) (dòng biển số, tình trạng, tên trong ĐKX, tên người mua / sử dụng). Tọa độ chuẩn hóa 0–1000 so với cả ảnh của MẶT ĐÓ, gốc ở góc TRÊN-TRÁI (Y = chiều dọc, X = chiều ngang, Y0<Y1, X0<X1), tính theo ảnh đúng như được gửi. Các xe khác nhau phải có khung khác nhau, không chồng lên nhau.
${extraN > 0 ? `12. Phiếu này có thêm ${extraN} MẶT PHỤ (MẶT 3${extraN > 1 ? '–MẶT ' + (2 + extraN) : ''}). Đọc thêm biển số/xe có trên các mặt phụ vào danhSachXe (vẫn không bịa). Với xe ở MẶT 3 trở đi: page = số mặt đó và vungY0/X0/Y1/X1 là khung trên CHÍNH mặt đó (KHÔNG đặt 0). Chỉ huongMat1/huongMat2 áp cho mặt 1/2. Nếu mặt 2 trở đi có chữ/chữ ký/ghi chú → backHasContent = true.\n` : ''}${hasBack
  ? `9. Có ${2 + extraN} ảnh: MẶT 1 (thông tin chính) và MẶT 2. backHasContent = true nếu mặt 2 có chữ/chữ ký/dấu/ghi chú đáng kể; = false nếu trống hoặc gần như trắng. Nếu true, tóm tắt ngắn vào backNote (VD "có chữ ký người kê khai"). Thông tin xe/chủ hộ vẫn lấy chủ yếu từ mặt 1.`
  : `9. Chỉ có 1 ảnh (mặt 1). Đặt backHasContent = false.`}`;
  }

  // Dựng parts cho request từ ảnh đã chuẩn bị (prepareImageFile / renderPdfPage)
  function buildParts(front, back, extras) {
    extras = extras || [];
    const parts = [{ text: buildPrompt(!!back, extras.length) }];
    parts.push({ text: 'MẶT 1:' });
    parts.push({ inlineData: { mimeType: front.mime, data: front.base64 } });
    if (back) {
      parts.push({ text: 'MẶT 2:' });
      parts.push({ inlineData: { mimeType: back.mime, data: back.base64 } });
    }
    extras.forEach((p, i) => {
      parts.push({ text: `MẶT ${i + 3}:` });
      parts.push({ inlineData: { mimeType: p.mime, data: p.base64 } });
    });
    return parts;
  }

  // Parse JSON Gemini trả về (phòng khi có ```json fence dù đã yêu cầu mimeType JSON)
  /*QP:Q3-2*/ // HÀM MỚI: vá JSON bị cắt cụt (cắt tại dấu đóng cuối cùng rồi đóng nốt ngoặc)
  function repairTruncatedJson(s) {
    const stack = []; let inStr = false, esc = false, cut = -1, cutStack = null;
    for (let i = 0; i < s.length; i++) {
      const c = s[i];
      if (inStr) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === '"') inStr = false; continue; }
      if (c === '"') inStr = true;
      else if (c === '{' || c === '[') stack.push(c);
      else if (c === '}' || c === ']') { stack.pop(); cut = i; cutStack = stack.slice(); }
    }
    if (cut < 0) return null;
    return s.slice(0, cut + 1) + cutStack.reverse().map(c => (c === '{' ? '}' : ']')).join('');
  }
  function parseJsonLoose(txt) {
    const clean = String(txt).replace(/^\s*```(?:json)?/i, '').replace(/```\s*$/, '').trim();
    try { return JSON.parse(clean); }
    catch (e) {
      const fixed = repairTruncatedJson(clean);
      if (fixed) { try { const j = JSON.parse(fixed); if (j && typeof j === 'object') { j._truncated = true; return j; } } catch (e2) { /* rơi xuống lỗi gốc */ } }
      throw new GeminiError('parse', 'Không parse được JSON từ Gemini: ' + e.message, { raw: txt });
    }
  }

  // Chuyển JSON Gemini -> object `extracted` theo schema IndexedDB
  // /*PV2-B*/ Phat hien chu goc "ban khong ro nguoi su dung/mua" (ke ca viet tat tay k0/ko/kg/khg/xo/kh0 + ro/biet).
  // Dung cung quy tac voi scan-review.js (giu khoang trang, yeu cau chu the "nguoi su dung/nguoi mua"). Khong bat buoc co chu "ban".
  function _looksLikeBanKhongRoTextScan(s) {
    let t = String(s || '').toLowerCase();
    try {
      if (t.normalize) t = t.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\u0111/g, 'd').replace(/\u0110/g, 'D');
    } catch (e) { /* giu nguyen raw neu normalize loi */ }
    t = t.replace(/[^a-z0-9]+/g, ' ').trim();
    if (!t) return false;
    if (!/\b(khong|k0|kg|khg|ko|xo|kh0)\s+(ro|r0|biet)\b/.test(t) && !/\bkhong\s+gi\s+ro\b/.test(t)) return false;
    return /\bnguoi\s+(su\s+dung|sd|mua)\b/.test(t) || /\bng\s+(sd|mua)\b/.test(t) || /\bnsd\b/.test(t);   /*QP:Q1-3*/
  }
  function toExtracted(j) {
    /*QP:Q3-4*/
    const xe = Array.isArray(j.danhSachXe) ? j.danhSachXe : [];
    const tickOnly = (s) => /^[\s✗✘×xX✓✔\-–.]*$/.test(String(s == null ? '' : s));   // dấu ✗/x ở cột Ghi chú chỉ là dấu tick
    xe.forEach(v => {
      if (!v) return;
      if (v.tinhTrang === 'da_ban_chua_sang_ten' && _looksLikeBanKhongRoTextScan((v.tinhTrangGhiTrenPhieu || '') + ' ' + (v.ghiChu || ''))) v.tinhTrang = 'ban_khong_ro_nguoi_su_dung';
      if (v.ghiChu && tickOnly(v.ghiChu)) v.ghiChu = '';
      // Làm sạch hậu kiểm bằng QUY TẮC (không tin AI tuyệt đối): ghi chú gọn, không siêu dữ liệu/trùng cột; bản AI gốc giữ ở tinhTrangGhiTrenPhieu (chỉ tham khảo, không ghi Sheet).
      if (window.StatusNorm) {
        const _sn = window.StatusNorm.normalizeStatus(v.tinhTrangGhiTrenPhieu || v.statusRaw, { code: v.tinhTrang, checkMark: v.checkMark });
        v.statusConf = _sn.confidence; v.statusAmbiguous = _sn.ambiguous;
        v.ghiChu = window.StatusNorm.extractNotes([v.ghiChu, v.tinhTrangGhiTrenPhieu, v.statusRaw].filter(Boolean).join('. '), { row: { loaiXe: v.loaiXe, bienSo: v.bienSo, soKhung: v.soKhung, soMay: v.soMay, chuXe: v.tenDKX, nguoiMua: v.nguoiMuaSuDung } }).text;
      }
    });
    const TT2CODE = {
      dang_hoat_dong: 'con_su_dung', da_ban_chua_sang_ten: 'ban_chua_sang_ten', ban_khong_ro_nguoi_su_dung: 'ban_khong_ro',
      mat_cap: 'mat', het_nien_han: 'khac', mua_chua_sang_ten: 'ban_chua_sang_ten', ban_da_biet_nguoi_mua: 'ban_chua_sang_ten', /*NM:P1-3*/ khac: 'khac', khong_ro: 'khong_xac_dinh',
    };
    const vehiclesDoc = xe.map((v, i) => ({
      stt: (v && Number(v.stt)) || (i + 1),
      page: (v && Number(v.page)) || 1,
      plate: normalizeBienSo((v && v.bienSo) || ''),
      plateRaw: String((v && v.bienSo) || '').trim(),                 // giữ nguyên bản chép gốc để hiển thị (R5)
      loaiXe: (v && v.loaiXe) || '',
      soKhung: (v && v.soKhung) || '',
      soMay: (v && v.soMay) || '',
      tinhTrang: (v && v.tinhTrang) || '',
      tinhTrangGhiTrenPhieu: (v && v.tinhTrangGhiTrenPhieu) || '',
      statusRaw: (v && (v.tinhTrangGhiTrenPhieu || v.statusRaw)) || '',
      statusCode: (v && v.statusCode) || TT2CODE[(v && v.tinhTrang) || 'khong_ro'] || 'khong_xac_dinh',
      tenDKX: (v && v.tenDKX) || '',
      nguoiMuaSuDung: (v && v.nguoiMuaSuDung) || '',
      vungY0: v && v.vungY0, vungX0: v && v.vungX0, vungY1: v && v.vungY1, vungX1: v && v.vungX1,
      note: (v && v.ghiChu) || '',
      checkMark: !!(v && v.checkMark),
      dupOf: null,
      source: 'scan',
      conf: 0.8,
    }));
    /*NM:P3-3*/ // trường theo HỢP ĐỒNG: trang, vung[x,y,w,h] 0–1, tinCay, flags (đặt cả trên xe gốc lẫn xe trong docs)
    const _plateOk = (p) => /^\d{2}[A-Z]{1,2}\d?\d{4,5}$/.test(p);
    const _cnt = new Map();
    xe.forEach(v => { const k = normalizeBienSo((v && v.bienSo) || ''); if (k) _cnt.set(k, (_cnt.get(k) || 0) + 1); });
    xe.forEach((v, i) => {
      if (!v) return;
      const k = normalizeBienSo(v.bienSo || ''), fl = [];
      if (!k) fl.push('bien_rong'); else { if (!_plateOk(k)) fl.push('bien_nghi_van'); if (_cnt.get(k) > 1) fl.push('trung_bien_trong_phieu'); }
      if (v.tinhTrang === 'khac' || v.statusCode === 'khac' || v.statusCode === 'khong_xac_dinh') fl.push('tinh_trang_la');
      const c = Number(v.conf), x0 = Number(v.vungX0), y0 = Number(v.vungY0), x1 = Number(v.vungX1), y1 = Number(v.vungY1);
      if (Number.isFinite(c) && c < 0.6) fl.push('conf_thap');
      v.trang = Number(v.page) || 1; v.flags = fl;
      v.tinCay = { bienSo: Math.min(k ? (_plateOk(k) ? 0.9 : 0.5) : 0.2, Number.isFinite(c) && c > 0 ? c : 1), tinhTrang: fl.includes('tinh_trang_la') ? 0.5 : 0.85 };
      if ([x0, y0, x1, y1].every(Number.isFinite) && x1 > x0 && y1 > y0) v.vung = [x0 / 1000, y0 / 1000, (x1 - x0) / 1000, (y1 - y0) / 1000];
      const d = vehiclesDoc[i]; if (d) { d.trang = v.trang; d.flags = v.flags; d.tinCay = v.tinCay; if (v.vung) d.vung = v.vung; }
    });
    const _dd = (j.daiDien && typeof j.daiDien === 'object') ? j.daiDien : {};
    const _loai = j.chuPhieuLoai || ((_dd.ten || '').trim() ? 'to_chuc' : 'ca_nhan');
    const ownerObj = { loai: _loai, ten: (j.chuHo || '').trim(), mst: _loai === 'to_chuc' ? normalizeCccd(j.cccd) : '',
      daiDien: { ten: String(_dd.ten || '').trim(), cccd: normalizeCccd(_dd.cccd), sdt: normalizeCccd(_dd.sdt), chucVu: String(_dd.chucVu || '').trim() } };
    const maxStt = vehiclesDoc.reduce((m, v) => Math.max(m, Number(v.stt) || 0), 0);
    const docType = j.loaiPhieu === 'ban_cam_ket' ? 'cam_ket' : 'bien_ban';
    const doc = {
      docType, startPage: 1, endPage: 1,
      owner: { name: (j.chuHo || '').trim(), cccd: normalizeCccd(j.cccd), phone: normalizeCccd(j.sdt),
        address: String(j.diaChi || '').trim() /*NP:P6-3*/, birth: '', issueDate: '', issuePlace: '', representative: '', orgName: '', mst: '' },
      declaredTotal: Number(j.declaredTotal) || 0,
      lastStt: Math.max(Number(j.lastStt) || 0, maxStt) || vehiclesDoc.length,   // STT lớn nhất, không phải số xe đếm được
      complete: true,
      missingStt: Array.isArray(j.missingStt) ? j.missingStt.slice() : [],
      vehicles: vehiclesDoc,
    };
    if (ownerObj.loai === 'to_chuc') { doc.owner.orgName = ownerObj.ten; doc.owner.mst = ownerObj.mst; doc.owner.representative = ownerObj.daiDien.ten; }   /*NM:P3-4*/
    return {
      owner: ownerObj,   /*NM:P3-4*/
      boxPerPage: true,
      loaiPhieu: j.loaiPhieu || 'khac',
      bienSo: xe.map(v => normalizeBienSo(v.bienSo)).filter(Boolean),
      bienSoRaw: xe.map(v => v.bienSo || ''),
      vehicles: xe,
      chuHo: (j.chuHo || '').trim(),
      cccd: normalizeCccd(j.cccd),
      sdt: normalizeCccd(j.sdt),
            diaChi: String(j.diaChi || '').trim(),   /*NP:P6-4*/
      tinhTrang: xe.map(v => v.tinhTrang || 'khong_ro'),
      ghiChu: [j.ghiChuTay, j.backNote].filter(Boolean).join(' | '),
      backHasContent: !!j.backHasContent,
      truongKhongRo: j.truongKhongRo || [],
      docs: [doc],
    };
  }
  /*QP:Q3-4*/ // HÀM MỚI: đồng bộ xe do verifyAndFillMissing bổ sung/sửa (docs[].vehicles) sang danh sách cũ extracted.vehicles
  function syncLegacyFromDocs(ex) {
    const doc = ex && Array.isArray(ex.docs) && ex.docs[0]; if (!doc || !Array.isArray(ex.vehicles)) return;
    for (let i = 0; i < doc.vehicles.length; i++) {
      const v = doc.vehicles[i]; if (!v) continue;
      if (i < ex.vehicles.length) {
        const lv = ex.vehicles[i];
        if (!lv.bienSo && (v.plateRaw || v.plate)) lv.bienSo = v.plateRaw || v.plate;
        if (!lv.statusCode && v.statusCode) lv.statusCode = v.statusCode;
        if (!lv.tinhTrangGhiTrenPhieu && v.statusRaw) lv.tinhTrangGhiTrenPhieu = v.statusRaw;
        if (v.flags && v.flags.length) lv.flags = Array.from(new Set((lv.flags || []).concat(v.flags)));   /*NM:P3-5*/ // cờ do verifyAndFillMissing đặt (trùng biển…)
        continue;
      }
      ex.vehicles.push({ bienSo: v.plateRaw || v.plate || '', loaiXe: v.loaiXe || '', tinhTrang: 'khong_ro', tinhTrangGhiTrenPhieu: v.statusRaw || '',
        statusCode: v.statusCode || '', ghiChu: v.note || '', soKhung: v.soKhung || '', soMay: v.soMay || '', stt: v.stt, page: v.page, trang: v.page, flags: (v.flags || []).slice(), checkMark: !!v.checkMark });   /*NM:P3-5*/
      if (v.plate) ex.bienSo.push(v.plate);
      ex.bienSoRaw.push(v.plateRaw || v.plate || ''); ex.tinhTrang.push('khong_ro');
    }
  }

  /* ---- TỰ XOAY ẢNH CHO ĐÚNG CHIỀU ----
     Gemini báo huongMat1/huongMat2 (0/90/180/270 độ thuận chiều kim đồng hồ). Nếu có mặt nào lệch: xoay ảnh bằng canvas rồi ĐỌC LẠI 1 lần
     (để chữ + tọa độ vùng xe tính trên ảnh đã đúng chiều). Ảnh đúng chiều -> chỉ 1 lần gọi như cũ. EXIF đã được áp ở prepareImageFile. */
  const normDeg = (n) => { n = Math.round(Number(n) || 0); n = ((n % 360) + 360) % 360; return [0, 90, 180, 270].includes(n) ? n : (Math.round(n / 90) * 90) % 360; };
  async function rotatePrepared(page, deg) {
    const bmp = await createImageBitmap(page.blob);
    const w0 = bmp.width, h0 = bmp.height, swap = deg === 90 || deg === 270;
    const canvas = document.createElement('canvas');
    canvas.width = swap ? h0 : w0; canvas.height = swap ? w0 : h0;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
    if (deg === 90) ctx.translate(h0, 0); else if (deg === 180) ctx.translate(w0, h0); else if (deg === 270) ctx.translate(0, w0);
    ctx.rotate(deg * Math.PI / 180);
    ctx.drawImage(bmp, 0, 0);
    if (bmp.close) bmp.close();
    const out = await canvasToPrepared(canvas, page.name, page.original);
    canvas.width = canvas.height = 0;
    return out;
  }
  const stripRegions = (j) => { (j.danhSachXe || []).forEach(v => { delete v.vungY0; delete v.vungX0; delete v.vungY1; delete v.vungX1; }); };

  async function analyzeOnce(front, back, onStatus, signal, extras, priority) {
    extras = extras || [];
    const total = front.base64.length + (back ? back.base64.length : 0) + extras.reduce((a, p) => a + p.base64.length, 0);
    if (total > MAX_REQUEST_B64) {
      throw new GeminiError('fatal', `Dung lượng ảnh quá lớn (${(total / 1048576).toFixed(1)}MB > 18MB) dù đã nén.`);
    }
    const r = await geminiGenerate({ parts: buildParts(front, back, extras), schema: SCAN_SCHEMA, onStatus, signal, priority });
    const json = parseJsonLoose(r.text);
    return { json, extracted: toExtracted(json), geminiRaw: r.text, meta: r };
  }

  /* ---- A3: helpers cho phân tích NHIỀU TRANG (danh sách dài / nhóm autoSegment) ---- */
  function buildChunkPrompt(pageCount, hasCtxPage, prevLastStt) {
    /*PV2-A*/
    const lines = [
      'Bạn là OCR đọc phiếu/danh sách phương tiện tiếng Việt. Đọc TẤT CẢ các trang được gửi và trả DUY NHẤT JSON theo schema.',
      '',
      'Số trang trong request: ' + pageCount + '.' + (hasCtxPage ? ' Trang ĐẦU TIÊN là TRANG NGỮ CẢNH (đầu phiếu, đã đọc ở khúc trước) — chỉ đọc để hiểu cột, KHÔNG đếm lại xe của trang đó vào kết quả.' : ''),
      prevLastStt > 0 ? ('STT cuối của khúc TRƯỚC: ' + prevLastStt + '. Khúc này đọc tiếp từ STT ' + (prevLastStt + 1) + '.') : '',
      '',
      'QUY TẮC:',
      '- Các trang sau không có tiêu đề bảng VẪN là hàng của CÙNG bảng. Đọc tiếp theo STT.',
      '- Với mỗi dòng xe trả: stt, page, bienSo, loaiXe, soKhung, soMay, statusRaw (nguyên văn chữ viết tay / ô tích của DÒNG XE đó), statusCode, checkMark, ghiChu, tinhTrangGhiTrenPhieu, vungY0/X0/Y1/X1, conf.',
      '- statusCode: con_su_dung | ban_khong_ro | ban_chua_sang_ten | ban_phe_lieu | hu_hong | mat | giai_the | khong_con_o_dia_phuong | khong_tham_gia_dao_tao | khac | khong_xac_dinh.',
      '- QUY TẮC ƯU TIÊN: statusRaw có "không rõ người sử dụng/người mua" hoặc viết tắt (ko rõ, kg rõ, k0 rõ, khg rõ, kh0 rõ, xo rõ, không biết) → ban_khong_ro. THẮNG mọi cụm "đã bán/chưa sang tên". "Chưa sang tên" chỉ khi rõ đã bán/mua và có tên người mua cụ thể.',
      '- Biên bản dạng ma trận: với TỪNG dòng, dấu X ở cột nào thì suy statusCode theo cột đó; không dùng dấu X của dòng khác.',
      '- checkMark = true nếu DÒNG XE đó có dấu X ở cột Ghi chú.',
      '- page = số trang trong request (1-based, tính cả trang ngữ cảnh nếu có).',
      '- KHÔNG BỊA số khung/số máy; trống → "".',
      '- lastStt = STT lớn nhất đọc được trong khúc này. declaredTotal = số xe chủ phiếu khai (nếu có, để 0 nếu không).',
      '- Biển số trùng ở nhiều STT vẫn trả riêng từng STT.',
      '- vungY0/X0/Y1/X1 = khung xe trên CHÍNH trang chứa xe (0–1000 so với ảnh trang đó). Trạng thái không khớp mục nào (vd Không tham gia đào tạo) → statusCode = khac, giữ nguyên văn ở statusRaw. Cột Ghi chú chỉ có dấu ✗/x → ghiChu rỗng.',
      '- tinhTrang (bắt buộc theo schema): dang_hoat_dong | da_ban_chua_sang_ten | ban_khong_ro_nguoi_su_dung | mat_cap | het_nien_han | mua_chua_sang_ten | khac | khong_ro. "Đã bán không rõ người sử dụng" (kể cả viết tắt NSD) = ban_khong_ro_nguoi_su_dung; không khớp mục nào = khac + chép NGUYÊN VĂN vào tinhTrangGhiTrenPhieu.',
      '- ghiChu ≤ 120 ký tự, chỉ ý cần lưu ý; KHÔNG chép SĐT/CCCD/biển/màu biển/loại xe/toạ độ/trang/checkMark/mã tinhTrang vào ghiChu hay statusRaw. tinhTrangChacChan = true nếu ô được tích rõ.',
      '- tenDKX = tên ở ô «Tên trong ĐKX» của dòng xe; nguoiMuaSuDung = «Tên người mua / người sử dụng» của dòng xe. Không ghi thì "" (không tự điền tên chủ phiếu).',
      'Trả DUY NHẤT JSON đúng schema.'
    ];
    return lines.filter(Boolean).join('\n');
  }

  async function analyzeOnceChunk(pagesInChunk, page1Ctx, prevLastStt, onStatus, signal, priority) {
    /*PV2-A*/
    const hasCtx = !!page1Ctx;
    const total = pagesInChunk.reduce((a, p) => a + (p.base64 ? p.base64.length : 0), 0) + (hasCtx ? page1Ctx.base64.length : 0);
    if (total > MAX_REQUEST_B64) {
      throw new GeminiError('fatal', 'Khúc trang quá lớn (' + (total / 1048576).toFixed(1) + 'MB > 18MB) dù đã nén.');
    }
    const parts = [{ text: buildChunkPrompt(pagesInChunk.length + (hasCtx ? 1 : 0), hasCtx, prevLastStt || 0) }];
    if (hasCtx) {
      parts.push({ text: 'TRANG 1 (ngữ cảnh):' });
      parts.push({ inlineData: { mimeType: page1Ctx.mime, data: page1Ctx.base64 } });
      pagesInChunk.forEach(function (p, i) {
        parts.push({ text: 'TRANG ' + (i + 2) + ':' });
        parts.push({ inlineData: { mimeType: p.mime, data: p.base64 } });
      });
    } else {
      pagesInChunk.forEach(function (p, i) {
        parts.push({ text: 'TRANG ' + (i + 1) + ':' });
        parts.push({ inlineData: { mimeType: p.mime, data: p.base64 } });
      });
    }
    const r = await geminiGenerate({ parts: parts, schema: SCAN_SCHEMA, onStatus: onStatus, signal: signal, priority: priority });
    const json = parseJsonLoose(r.text);
    return { json: json, extracted: toExtracted(json), geminiRaw: r.text, meta: r };
  }

  async function analyzeOnceWithRotation(pages, onStatus, signal, priority) {
    /*PV2-A*/
    const say = onStatus || function () {};
    const front = pages[0];
    const back = pages[1] || null;
    const extras = pages.slice(2);
    let res = await analyzeOnce(front, back, onStatus, signal, extras, priority);
    const dF = normDeg(res.json.huongMat1), dB = back ? normDeg(res.json.huongMat2) : 0;
    if (!dF && !dB) return { res: res, pages: pages, rotated: { front: 0, back: 0 } };

    say('  ↻ Ảnh lệch chiều (mặt 1: ' + dF + '°, mặt 2: ' + dB + '°) → tự xoay rồi đọc lại…', 'warn');
    let f = front, b = back;
    try {
      if (dF) f = await rotatePrepared(front, dF);
      if (dB && back) b = await rotatePrepared(back, dB);
    } catch (e) {
      say('  Không xoay được ảnh: ' + (e.message || e), 'warn');
      return { res: res, pages: pages, rotated: { front: 0, back: 0 } };
    }
    const rotatedPages = pages.slice();
    rotatedPages[0] = f;
    if (b) rotatedPages[1] = b;

    try {
      const res2 = await analyzeOnce(f, b, onStatus, signal, extras, priority);
      if (normDeg(res2.json.huongMat1) || (b && normDeg(res2.json.huongMat2))) say('  ⚠ Sau khi xoay máy vẫn thấy ảnh lệch — kiểm tra lại.', 'warn');
      return { res: res2, pages: rotatedPages, rotated: { front: dF, back: dB } };
    } catch (e) {
      if (['cancelled', 'quota', 'nokey', 'nomodel'].indexOf(e && e.kind) >= 0) throw e;
      say('  Đọc lại sau khi xoay lỗi (' + (e.message || e) + ') → dùng kết quả lần 1, bỏ vùng xe.', 'warn');
      stripRegions(res.json);
      res.extracted = toExtracted(res.json);
      return { res: res, pages: rotatedPages, rotated: { front: dF, back: dB } };
    }
  }

  /* A3: analyzeSheet nhận pages[] (cả nhóm) — chia khúc khi vượt pageBytesCap/MAX_PAGES_PER_SHEET; mỗi khúc kèm trang 1 + STT cuối khúc trước. A5: verifyAndFillMissing cuối. */
  async function analyzeSheet({ front, back, extras, pages, onStatus, signal, priority }) {
    /*QP:Q3-5*/
    const say = onStatus || (() => {});
    if (!pages) {
      pages = [];
      if (front) pages.push(front);
      if (back) pages.push(back);
      if (extras) extras.forEach(function (e) { pages.push(e); });
    }
    if (!pages.length) throw new GeminiError('fatal', 'analyzeSheet: không có trang nào.');
    const INFRA = ['cancelled', 'quota', 'nokey', 'nomodel'];
    const totalB64 = pages.reduce(function (a, p) { return a + (p.base64 ? p.base64.length : 0); }, 0);
    const tooManyPages = pages.length > MAX_PAGES_PER_SHEET;
    const tooBigBytes = totalB64 > MAX_REQUEST_B64 * 0.85;
    const failedChunks = [];
    let merged;

    if (!tooManyPages && !tooBigBytes) {
      const r = await analyzeOnceWithRotation(pages, onStatus, signal, priority);
      merged = {
        json: r.res.json, extracted: r.res.extracted, geminiRaw: r.res.geminiRaw, meta: r.res.meta,
        front: r.pages[0], back: r.pages[1] || null, rotated: r.rotated, pages: r.pages,
      };
    } else {
      const CHUNK_PAGES = 3;
      say('  Tổng ' + pages.length + ' trang (' + (totalB64 / 1048576).toFixed(1) + 'MB) → đọc theo khúc ' + CHUNK_PAGES + ' trang (kèm trang đầu làm ngữ cảnh).', 'warn');
      const firstR = await analyzeOnceWithRotation(pages.slice(0, CHUNK_PAGES), onStatus, signal, priority);
      const rotatedPages = firstR.pages.concat(pages.slice(CHUNK_PAGES));
      const allXe = (firstR.res.json.danhSachXe || []).slice();
      let lastStt = Number(firstR.res.json.lastStt) || 0;
      allXe.forEach(function (v) { if (v && v.stt && Number(v.stt) > lastStt) lastStt = Number(v.stt); });
      let mergedRaw = firstR.res.geminiRaw;
      let truncated = !!firstR.res.json._truncated;

      for (let i = CHUNK_PAGES; i < rotatedPages.length; i += CHUNK_PAGES) {
        const slice = rotatedPages.slice(i, i + CHUNK_PAGES), no = Math.floor(i / CHUNK_PAGES) + 1;
        say('  Khúc ' + no + ' (' + slice.length + ' trang, STT cuối khúc trước: ' + lastStt + ')…');
        let chRes = null;
        for (let attempt = 0; attempt < 2 && !chRes; attempt++) {
          try { chRes = await analyzeOnceChunk(slice, rotatedPages[0], lastStt, onStatus, signal, priority); }
          catch (e) {
            if (INFRA.indexOf(e && e.kind) >= 0) throw e;
            say('  Khúc ' + no + ' lỗi lần ' + (attempt + 1) + ' (' + (e.message || e) + ')' + (attempt ? ' → bỏ khúc.' : ' → đọc lại…'), 'warn');
          }
        }
        if (!chRes) { failedChunks.push(no); continue; }
        if (chRes.json._truncated) truncated = true;
        (chRes.json.danhSachXe || []).forEach(function (v) {
          if (!v) return;
          const localPage = Number(v.page) || 1;
          if (localPage <= 1) return;                       // bỏ trang ngữ cảnh
          allXe.push(Object.assign({}, v, { page: i + localPage - 1 }));
          if (v.stt && Number(v.stt) > lastStt) lastStt = Number(v.stt);
        });
        mergedRaw += '\n---CHUNK ' + no + '---\n' + chRes.geminiRaw;
      }
      const mergedJson = Object.assign({}, firstR.res.json, { danhSachXe: allXe, lastStt: lastStt, _truncated: truncated });
      merged = {
        json: mergedJson, extracted: toExtracted(mergedJson), geminiRaw: mergedRaw, meta: firstR.res.meta,
        front: rotatedPages[0], back: rotatedPages[1] || null, rotated: firstR.rotated, pages: rotatedPages,
      };
    }

    if (merged.extracted && Array.isArray(merged.extracted.docs)) {
      for (let di = 0; di < merged.extracted.docs.length; di++) {
        const doc = merged.extracted.docs[di];
        try { await verifyAndFillMissing(doc, merged.pages || pages, { onStatus: onStatus, maxRounds: 2, priority: priority }); }
        catch (e) {
          if (INFRA.indexOf(e && e.kind) >= 0) throw e;
          say('  verify lỗi doc ' + (di + 1) + ': ' + (e.message || e), 'warn');
        }
      }
      const d0 = merged.extracted.docs[0];
      if (d0 && (failedChunks.length || (merged.json && merged.json._truncated))) {   // chưa chắc đọc đủ → các xe của phiếu được cờ «cần kiểm lại»
        d0.complete = false; d0.failedChunks = failedChunks; d0.truncated = !!(merged.json && merged.json._truncated);
      }
      syncLegacyFromDocs(merged.extracted);
    }

    return {
      json: merged.json, extracted: merged.extracted, geminiRaw: merged.geminiRaw, meta: merged.meta,
      front: merged.front, back: merged.back, rotated: merged.rotated,
    };
  }

  // (giữ nguyên thân hàm analyzeSheet CŨ bên dưới — không cần thiết nữa, nhưng để tránh xung đột ta đã thay thế toàn bộ)
  async function _analyzeSheetLegacy_removed({ front, back, extras, onStatus, signal }) {
    const say = onStatus || (() => {});
    let res = await analyzeOnce(front, back, onStatus, signal, extras);
    let f = front, b = back, rotated = { front: 0, back: 0 };
    const dF = normDeg(res.json.huongMat1), dB = back ? normDeg(res.json.huongMat2) : 0;
    // Chỉ MẶT 2 lệch: dữ liệu xe/chủ hộ/vùng xe đều lấy từ mặt 1 (đã đúng chiều) -> chỉ xoay ảnh để LƯU, KHÔNG gọi Gemini đọc lại (tiết kiệm cả 1 lượt gọi).
    // Có mặt phụ (3..8) thì vẫn đọc lại như cũ vì xe trên mặt phụ cũng được đọc từ ảnh.
    if (!dF && dB && !(extras && extras.length)) {
      say(`  ↻ Mặt 2 lệch chiều (${dB}°) → xoay ảnh lưu, không cần đọc lại.`, 'warn');
      let b2 = back, rot = { front: 0, back: 0 };
      try { b2 = await rotatePrepared(back, dB); rot = { front: 0, back: dB }; } catch (e) { say('  Không xoay được ảnh mặt 2: ' + (e.message || e), 'warn'); }
      return { ...res, front, back: b2, rotated: rot };
    }
    if (dF || dB) {
      say(`  ↻ Ảnh lệch chiều (mặt 1: ${dF}°, mặt 2: ${dB}°) → tự xoay rồi đọc lại…`, 'warn');
      try {
        if (dF) f = await rotatePrepared(front, dF);
        if (dB) b = await rotatePrepared(back, dB);
        rotated = { front: dF, back: dB };
      } catch (e) { say('  Không xoay được ảnh: ' + (e.message || e), 'warn'); f = front; b = back; }
      if (f !== front || b !== back) {
        try {
          res = await analyzeOnce(f, b, onStatus, signal, extras);
          if (normDeg(res.json.huongMat1) || (b && normDeg(res.json.huongMat2))) say('  ⚠ Sau khi xoay máy vẫn thấy ảnh lệch — hãy kiểm tra lại ảnh.', 'warn');
        } catch (e) {
          if (['cancelled', 'quota', 'nokey', 'nomodel'].includes(e && e.kind)) throw e;   // lỗi hạ tầng: để hàng đợi tạm dừng như thường
          say('  Đọc lại sau khi xoay bị lỗi (' + (e.message || e) + ') → dùng kết quả lần 1, bỏ vùng xe.', 'warn');
          stripRegions(res.json); res.extracted = toExtracted(res.json);   // tọa độ lần 1 thuộc ảnh chưa xoay → không dùng
        }
      }
    }
    return { ...res, front: f, back: b, rotated };
  }

  // Kiểm tra 1 key còn sống không (gọi 1 câu ngắn, không schema) — thử trên model CHÍNH
  async function testKey(id) {
    const k = await dbGet(ST_KEYS, id);
    if (!k) throw new Error('Không tìm thấy key');
    const st = await loadSettings();
    try {
      await requestOnce(k, st.model, { contents: [{ role: 'user', parts: [{ text: 'Trả lời đúng 1 từ: OK' }] }] }, 30000);
      await recordKeyResult(k, null, st.model);
      return { ok: true, message: 'Key hoạt động tốt (' + st.model + ')' };
    } catch (e) {
      if (e instanceof GeminiError) await recordKeyResult(k, e, st.model);
      // 503/404 là lỗi của MODEL: Google đã chấp nhận key nên không báo "key hỏng"
      if (e.kind === 'overload') return { ok: true, message: `Key không bị từ chối, nhưng ${st.model} đang quá tải (${e.httpStatus || 503}) — khi quét hệ thống tự chuyển model dự phòng.`, kind: e.kind };
      if (e.kind === 'nomodel') return { ok: false, message: `Key không bị từ chối, nhưng model "${st.model}" không tồn tại/không hỗ trợ — sửa tên model trong Cài đặt.`, kind: e.kind };
      return { ok: false, message: e.message, kind: e.kind };
    }
  }

  /* ---------------------------- 7. UI: CÀI ĐẶT (KEY + THÔNG SỐ) ---------------------------- */
  const maskKey = (k) => k.length > 10 ? k.slice(0, 4) + '…' + k.slice(-4) : '••••';

  function keyStatusChip(k) {
    const now = Date.now();
    if (k.status === 'invalid') return '<span class="scan-chip scan-chip-err" title="' + escapeHtml(k.lastError) + '">❌ Không hợp lệ</span>';
    if (!k.enabled) return '<span class="scan-chip scan-chip-off">⏸ Tắt</span>';
    const qs = keyQuotaBlockedSec(k, now);   // hết quota (429) trên mọi model trong chuỗi
    if (qs) return '<span class="scan-chip scan-chip-warn" title="' + escapeHtml(k.lastError) + '">⏳ Hết quota mọi model ' + (qs >= 60 ? Math.ceil(qs / 60) + ' phút' : qs + 's') + '</span>';
    if ((k.cooldownUntil || 0) > now) {
      const s = Math.ceil((k.cooldownUntil - now) / 1000);
      return '<span class="scan-chip scan-chip-warn" title="' + escapeHtml(k.lastError) + '">⏳ Cooldown ' + (s >= 60 ? Math.ceil(s / 60) + ' phút' : s + 's') + '</span>';
    }
    return '<span class="scan-chip scan-chip-ok">✅ Sẵn sàng</span>';
  }

  async function renderKeyList() {
    const box = $('#geminiKeyList');
    if (!box) return;
    let keys = [];
    try { keys = await listKeys(); } catch (e) {
      box.innerHTML = '<div class="error-text">Không đọc được IndexedDB: ' + escapeHtml(e.message) + '</div>';
      return;
    }
    if (!keys.length) {
      box.innerHTML = '<div class="hint">Chưa có key nào. Thêm ít nhất 1 key Gemini để dùng tính năng Quét phiếu.</div>';
    } else {
      box.innerHTML = keys.map(k => `
        <div class="scan-key-row" data-id="${k.id}">
          <label class="chk-inline" title="Bật/tắt key này"><input type="checkbox" data-act="toggle" ${k.enabled ? 'checked' : ''}></label>
          <b class="scan-key-label">${escapeHtml(k.label)}</b>
          <code>${escapeHtml(maskKey(k.key))}</code>
          ${keyStatusChip(k)}
          <span class="scan-key-actions">
            <button type="button" class="btn btn-ghost btn-sm" data-act="test">Kiểm tra</button>
            ${k.status === 'invalid' || k.cooldownUntil > Date.now() || hasQuotaCooldown(k) ? '<button type="button" class="btn btn-ghost btn-sm" data-act="reset" title="Xóa cooldown / trạng thái lỗi">↺ Reset</button>' : ''}
            <button type="button" class="btn btn-ghost btn-sm" data-act="del">🗑️</button>
          </span>
        </div>`).join('');
    }
    updateScanKeySummary(keys);
    renderModelStatus(keys);
  }

  function updateScanKeySummary(keys) {
    const el = $('#scanKeySummary');
    if (!el) return;
    const now = Date.now();
    const ok = keys.filter(k => k.enabled && k.status !== 'invalid' && (k.cooldownUntil || 0) <= now && !keyQuotaBlockedSec(k, now)).length;
    const usable = keys.filter(k => k.enabled && k.status !== 'invalid').length;
    el.textContent = keys.length
      ? `Gemini: ${ok} key sẵn sàng / ${usable} đang bật / ${keys.length} tổng`
      : 'Gemini: chưa có key — mở ⚙️ Cài đặt để thêm';
    el.className = 'badge ' + (ok ? 'scan-badge-ok' : 'scan-badge-bad');
  }

  /* ---- Khối UI Model dự phòng + bảng trạng thái ----
     Nếu index.html chưa có #geminiFallback / #geminiModelStatus thì tự chèn ngay dưới ô #geminiModel
     (không cần sửa HTML). Muốn tự bố trí: thêm sẵn 2 phần tử có id đó vào index.html, code sẽ dùng lại. */
  function ensureModelUi() {
    const modelEl = $('#geminiModel');
    if (!modelEl || $('#geminiModelExtra')) return;
    const wrap = document.createElement('div');
    wrap.id = 'geminiModelExtra';
    wrap.style.cssText = 'flex-basis:100%;grid-column:1/-1;width:100%;margin:8px 0';
    wrap.innerHTML = ($('#geminiFallback') ? '' : `
      <label for="geminiFallback" style="display:block;font-weight:600;margin-bottom:4px">Model dự phòng <span class="hint" style="font-weight:400">(thử lần lượt khi model chính bị 503 quá tải / 429 hết quota; cách nhau bằng dấu phẩy)</span></label>
      <input type="text" id="geminiFallback" style="width:100%" autocomplete="off" spellcheck="false" placeholder="${DEFAULT_FALLBACK_MODELS.join(', ')}">`) +
      ($('#geminiModelStatus') ? '' : `<div id="geminiModelStatus" style="margin-top:8px"></div>`) + `
      <div style="margin-top:6px;display:flex;gap:6px;flex-wrap:wrap">
        <button type="button" class="btn btn-ghost btn-sm" id="btnGeminiModelDefault" title="Đặt lại model chính + dự phòng về mặc định">↺ Model mặc định</button>
        <button type="button" class="btn btn-ghost btn-sm" id="btnGeminiModelReset" title="Xóa cooldown/đánh dấu lỗi của các model">↺ Xóa cooldown model</button>
      </div>`;
    const anchor = modelEl.closest('label') || modelEl.closest('.form-group, .field, .form-row') || modelEl;
    anchor.insertAdjacentElement('afterend', wrap);
  }

  const fmtSec = (s) => s >= 60 ? Math.ceil(s / 60) + ' phút' : s + 's';
  // Bảng: thứ tự model, vai trò (chính/dự phòng), trạng thái, model đang dùng
  async function renderModelStatus(keysIn) {
    const box = $('#geminiModelStatus');
    if (!box) return;
    let st, keys;
    try { st = await loadSettings(); keys = keysIn || await listKeys(); } catch (e) { return; }
    const now = Date.now(), chain = modelChain(st);
    const usable = keys.filter(k => k.enabled && k.status !== 'invalid');
    const rows = chain.map((m, i) => {
      let state, cls;
      if (isModelDead(m, now)) { state = '❌ Không tồn tại/không hỗ trợ (tạm bỏ qua)'; cls = 'scan-chip-err'; }
      else if (modelCoolUntil(m, now)) { state = '⏳ Quá tải (503) — nghỉ ' + fmtSec(Math.ceil((modelCoolUntil(m, now) - now) / 1000)); cls = 'scan-chip-warn'; }
      else if (usable.length && usable.every(k => quotaUntil(k, m, now))) { state = '⏳ Hết quota (mọi key)'; cls = 'scan-chip-warn'; }
      else if (!usable.length) { state = '⏸ Chưa có key dùng được'; cls = 'scan-chip-off'; }
      else { state = '✅ Sẵn sàng'; cls = 'scan-chip-ok'; }
      return { m, role: i === 0 ? 'Chính' : 'Dự phòng ' + i, state, cls, ready: cls === 'scan-chip-ok' };
    });
    const cur = rows.find(r => r.ready);   // model sẽ được dùng cho lần gọi kế tiếp
    box.innerHTML = '<div style="font-weight:600;margin-bottom:4px">Thứ tự model khi quét</div>' + rows.map(r => `
      <div class="scan-key-row">
        <b class="scan-key-label" style="min-width:110px">${r.role}</b>
        <code>${escapeHtml(r.m)}</code>
        <span class="scan-chip ${r.cls}">${r.state}</span>
        ${cur && cur.m === r.m ? '<span class="scan-chip scan-chip-ok">▶ ĐANG DÙNG</span>' : ''}
      </div>`).join('') +
      (cur ? '' : '<div class="hint">Hiện chưa model nào sẵn sàng — hệ thống sẽ tự chờ rồi thử lại khi quét.</div>') +
      (_lastUsed ? `<div class="hint">Lần gọi thành công gần nhất: <b>${escapeHtml(_lastUsed.model)}</b>${_lastUsed.fallback ? ' (đã dùng model DỰ PHÒNG)' : ''} bằng "${escapeHtml(_lastUsed.keyLabel)}"</div>` : '');
  }

  /* ---- A1: tự chia trang thành nhóm phiếu (1 file PDF có thể chứa nhiều phiếu hoặc 1 phiếu nhiều trang) ---- */
  async function makeThumbForSegment(page) {
    /*PV2-A*/
    try {
      let blob = null;
      if (page && page.blob instanceof Blob) blob = page.blob;
      else if (page && page.base64) {
        const bstr = atob(page.base64);
        const arr = new Uint8Array(bstr.length);
        for (let i = 0; i < bstr.length; i++) arr[i] = bstr.charCodeAt(i);
        blob = new Blob([arr], { type: page.mime || 'image/jpeg' });
      }
      if (!blob) return null;
      const bmp = await createImageBitmap(blob);
      const maxSide = 512;
      const scale = Math.min(1, maxSide / Math.max(bmp.width, bmp.height));
      const w = Math.max(1, Math.round(bmp.width * scale));
      const h = Math.max(1, Math.round(bmp.height * scale));
      const cv = document.createElement('canvas');
      cv.width = w; cv.height = h;
      const ctx = cv.getContext('2d');
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h);
      ctx.drawImage(bmp, 0, 0, w, h);
      if (bmp.close) bmp.close();
      const outBlob = await new Promise(function (res) { cv.toBlob(res, 'image/jpeg', 0.5); });
      cv.width = cv.height = 0;
      if (!outBlob) return null;
      const buf = await outBlob.arrayBuffer();
      const u8 = new Uint8Array(buf);
      let bin = '';
      const CH = 0x8000;
      for (let i = 0; i < u8.length; i += CH) bin += String.fromCharCode.apply(null, u8.subarray(i, i + CH));
      return { mime: 'image/jpeg', base64: btoa(bin) };
    } catch (e) { return null; }
  }

  async function autoSegmentPages(pages) {
    /*PV2-A*/
    pages = pages || [];
    const n = pages.length;
    if (!n) return { groups: [] };
    if (n === 1) return { groups: [{ startPage: 1, endPage: 1 }] };
    const fallback = function () {   /*NM:R2-1*/ // không chia được → KHÔNG cắt từng trang; gom 1 phiếu (≤12 trang) hoặc 2 trang/tờ, kèm cờ uncertain
      if (n <= 12) return { groups: [{ startPage: 1, endPage: n }], uncertain: true };
      const gs = [];
      for (let i = 1; i <= n; i += 2) gs.push({ startPage: i, endPage: Math.min(n, i + 1) });
      return { groups: gs, uncertain: true };
    };

    let thumbs;
    try { thumbs = await Promise.all(pages.map(function (p) { return makeThumbForSegment(p); })); }
    catch (e) { return fallback(); }
    if (!thumbs || thumbs.some(function (t) { return !t; })) return fallback();

    const SEGMENT_PROMPT = [
      'Bạn nhận ' + n + ' ảnh thu nhỏ (theo thứ tự trang) của một file scan — có thể là NHIỀU phiếu trong 1 PDF, hoặc 1 phiếu nhiều trang. Nhiệm vụ: chia các trang thành NHÓM, mỗi nhóm = 1 phiếu.',
      '',
      'QUY TẮC:',
      '- 1 trang BẮT ĐẦU phiếu mới khi có: tiêu đề in sẵn ("BẢN CAM KẾT", "BIÊN BẢN LÀM VIỆC", "CỘNG HÒA XÃ HỘI…"), khối thông tin chủ hộ/chủ xe (họ tên, CCCD), hoặc bố cục đầu phiếu rõ ràng.',
      '- 1 trang là TRANG NỐI TIẾP (cùng phiếu với trang trước) khi: tiếp tục bảng danh sách xe (chỉ có STT + biển số + tình trạng + dấu X, KHÔNG có tiêu đề), hoặc chỉ có phần cuối cam kết/chữ ký/ngày tháng.',
      '- Biên bản nhiều mặt (mặt 1 thông tin, mặt 2 danh sách, mặt 3 chữ ký…): gộp vào CÙNG 1 phiếu.',
      '- Danh sách dài (nhiều trang cùng 1 bảng): gộp vào CÙNG 1 phiếu cho tới khi có tiêu đề/khối chủ hộ MỚI.',
      '- Trả groups: mỗi phần tử có startPage và endPage (1-based, chỉ số trang trong ảnh đã gửi), không chồng lấn, phủ HẾT các trang từ 1..' + n + '.'
    ].join('\n');

    const parts = [{ text: SEGMENT_PROMPT }];
    thumbs.forEach(function (t, i) {
      parts.push({ text: 'TRANG ' + (i + 1) + ':' });
      parts.push({ inlineData: { mimeType: t.mime, data: t.base64 } });
    });

    const schema = {
      type: 'OBJECT',
      properties: {
        groups: {
          type: 'ARRAY',
          items: {
            type: 'OBJECT',
            properties: {
              startPage: { type: 'INTEGER' },
              endPage: { type: 'INTEGER' }
            },
            required: ['startPage', 'endPage']
          }
        }
      },
      required: ['groups']
    };

    try {
      const r = await geminiGenerate({ parts: parts, schema: schema });   /*QP:Q2-3*/ // KHÔNG dùng priority 'low': hàm này chạy bên trong hàng đợi của người dùng → sẽ treo vô hạn
      const j = parseJsonLoose(r.text);
      const raw = Array.isArray(j.groups) ? j.groups : [];
      const cleaned = [];
      for (let gi = 0; gi < raw.length; gi++) {
        const g = raw[gi];
        let s = Math.round(Number(g && g.startPage) || 0);
        let e = Math.round(Number(g && g.endPage) || 0);
        if (s < 1) s = 1;
        if (e > n) e = n;
        if (s <= n && e >= s) cleaned.push({ startPage: s, endPage: e });
      }
      cleaned.sort(function (a, b) { return a.startPage - b.startPage; });
      const filled = [];
      let cur = 1;
      for (let ci = 0; ci < cleaned.length; ci++) {
        const g = cleaned[ci];
        while (cur < g.startPage) { filled.push({ startPage: cur, endPage: cur }); cur++; }
        if (g.startPage < cur) g.startPage = cur;
        if (g.endPage < g.startPage) g.endPage = g.startPage;
        if (g.endPage > n) g.endPage = n;
        filled.push(g);
        cur = g.endPage + 1;
      }
      while (cur <= n) { filled.push({ startPage: cur, endPage: cur }); cur++; }
      if (!filled.length) return fallback();
      return { groups: filled };
    } catch (e) {
      return fallback();
    }
  }

  async function fillScanSettingsForm() {
    /*PV2-A*/
    ensureModelUi();
    const st = await loadSettings();
    $('#geminiModel').value = st.model;
    if ($('#geminiFallback')) $('#geminiFallback').value = st.fallbackModels.join(', ');
    $('#geminiTimeout').value = st.timeoutSec;
    $('#geminiMaxWait').value = st.maxWaitRounds;
    // PPS auto mode (ID MỚI, không đụng ID cũ '#scanPagesPerSheet')
    const autoEl = $('#scanPpsAuto');
    const ppsEl = $('#scanPagesPerSheet');
    if (autoEl && ppsEl) {
      const isAuto = (st.pagesPerSheet == null) || (st.pagesPerSheet === 'auto') || (st.pagesPerSheet === '');
      autoEl.checked = isAuto;
      ppsEl.value = isAuto ? 2 : String(parseInt(st.pagesPerSheet, 10) || 2);
      ppsEl.disabled = isAuto;
    }
    renderKeyList();
  }

  function bindSettingsUI() {
    ensureModelUi();
    // Mở Cài đặt -> nạp form key (app.js đã tự mở modal ở listener của nó)
    $('#btnSettings').addEventListener('click', fillScanSettingsForm);

    $('#btnAddGeminiKey').addEventListener('click', async () => {
      const labelEl = $('#geminiKeyLabel'), keyEl = $('#geminiKeyValue');
      const key = keyEl.value.trim();
      if (!key) { toast('Hãy dán API key Gemini.', true); return; }
      const keys = await listKeys();
      if (keys.some(k => k.key === key)) { toast('Key này đã có trong danh sách.', true); return; }
      await addKey(labelEl.value.trim() || ('Key' + (keys.length + 1)), key);
      labelEl.value = ''; keyEl.value = '';
      toast('Đã thêm key.');
      renderKeyList();
    });

    $('#geminiKeyList').addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-act]');
      if (!btn || btn.type === 'checkbox') return;
      const id = btn.closest('.scan-key-row').dataset.id;
      const act = btn.dataset.act;
      if (act === 'del') {
        if (!confirm('Xóa key này?')) return;
        await removeKey(id); renderKeyList();
      } else if (act === 'reset') {
        await patchKey(id, { status: 'ok', errorCount: 0, cooldownUntil: 0, lastError: '', quotaCooldowns: {} });
      } else if (act === 'test') {
        btn.disabled = true; btn.textContent = 'Đang thử…';
        const r = await testKey(id);
        toast((r.ok ? '✅ ' : '❌ ') + r.message, !r.ok);
        renderKeyList();
      }
    });
    $('#geminiKeyList').addEventListener('change', async (e) => {
      if (e.target.dataset.act !== 'toggle') return;
      await patchKey(e.target.closest('.scan-key-row').dataset.id, { enabled: e.target.checked });
    });

    // Thông số: lưu ngay khi đổi
    const saveParams = async () => {
      /*PV2-A*/
      const st = await loadSettings();
      st.model = normalizeModelList($('#geminiModel').value)[0] || DEFAULT_MODEL;
      if ($('#geminiFallback')) st.fallbackModels = normalizeModelList($('#geminiFallback').value).filter(m => m !== st.model);
      st.timeoutSec = Math.max(10, parseInt($('#geminiTimeout').value, 10) || DEFAULT_SETTINGS.timeoutSec);
      st.maxWaitRounds = Math.max(0, parseInt($('#geminiMaxWait').value, 10) || 0);
      const autoEl = $('#scanPpsAuto'), ppsEl = $('#scanPagesPerSheet');
      if (autoEl && ppsEl) {
        if (autoEl.checked) st.pagesPerSheet = 'auto';
        else st.pagesPerSheet = clampPps(parseInt(ppsEl.value, 10) || 2);
      }
      await saveSettings(st);
      await fillScanSettingsForm();
    };
    ['#geminiModel', '#geminiFallback', '#geminiTimeout', '#geminiMaxWait'].forEach(sel => { const el = $(sel); if (el) el.addEventListener('change', saveParams); });
    // Auto PPS: click checkbox bật/tắt input số; đổi số cũng lưu
    const autoEl = $('#scanPpsAuto'), ppsEl = $('#scanPagesPerSheet');
    if (autoEl) {
      autoEl.addEventListener('change', async () => {
        if (ppsEl) { ppsEl.disabled = autoEl.checked; }
        await saveParams();
      });
    }
    if (ppsEl) ppsEl.addEventListener('change', saveParams);
    const btnDef = $('#btnGeminiModelDefault'), btnRst = $('#btnGeminiModelReset');
    if (btnDef) btnDef.addEventListener('click', async () => {
      const st = await loadSettings();
      st.model = DEFAULT_MODEL; st.fallbackModels = [...DEFAULT_FALLBACK_MODELS];
      await saveSettings(st); await fillScanSettingsForm(); toast('Đã đặt lại model mặc định + dự phòng.');
    });
    if (btnRst) btnRst.addEventListener('click', () => { resetModelState(); renderModelStatus(); toast('Đã xóa cooldown model.'); });
    // Đếm ngược cooldown trên bảng trạng thái khi đang mở Cài đặt
    setInterval(() => { const m = $('#settingsModal'); if (m && !m.classList.contains('hidden')) renderModelStatus(); }, 2000);

    // Làm tươi trạng thái cooldown khi vòng xoay đổi key
    _onKeysChanged = () => {
      if (!$('#settingsModal').classList.contains('hidden') || !$('#scanModal').classList.contains('hidden')) renderKeyList();
    };
  }

  /* ---------------------------- 8. HÀNG ĐỢI UPLOAD (TUẦN TỰ) ---------------------------- */
  /* Mô hình:
       entry = 1 "nguồn" người dùng upload: 1 file PDF, hoặc 1 nhóm ảnh upload cùng lần.
       job   = 1 TỜ vật lý (1–2 trang/ảnh) = 1 lần gọi Gemini.
     Xử lý TUẦN TỰ tuyệt đối: hết tờ này mới sang tờ kế, hết file này mới sang file kế.
     PDF chỉ được MỞ khi tới lượt (expandEntry) và ĐÓNG ngay khi xong file -> không
     giữ nhiều file lớn trong RAM. */
  const Q = { entries: [], running: false, paused: false, aborts: new Set(), seq: 0, jobNo: 0 };   // aborts: AbortController của mọi tờ đang chạy (nút Dừng hủy hết)

  /* ---- LƯU TIẾN ĐỘ HÀNG ĐỢI (để sự cố / tắt máy giữa chừng thì lần sau chạy tiếp, không phải upload lại) ----
     Mỗi entry lưu 2 bản ghi trong store scanQueue:
       • «meta»  (nhẹ):  { id, kind:'meta', seq, type, name, pps, status, total, jobState:[{s,e,scanId}], createdAt }
                          jobState[i] = trạng thái tờ thứ i: 'done' | 'dup' | 'error' (tờ chưa xong thì không ghi / 'wait')
                          -> ghi lại SAU MỖI TỜ (chỉ vài KB).
       • «files» (nặng): { id: '<id>:files', kind:'files', files:[File…] }  -> chỉ ghi 1 lần lúc upload.
     Entry xong hẳn (mọi tờ done/dup) thì XÓA cả 2 bản ghi để giải phóng dung lượng. Entry còn tờ lỗi thì GIỮ file để «Thử lại tờ lỗi». */
  const QUEUE_PAUSE_KEY = 'vehicleScanQueueUserPausedV1';   // người dùng chủ động bấm Tạm dừng/Dừng -> mở lại web KHÔNG tự chạy
  const getUserPaused = () => { try { return localStorage.getItem(QUEUE_PAUSE_KEY) === '1'; } catch (e) { return false; } };
  const setUserPaused = (v) => { try { if (v) localStorage.setItem(QUEUE_PAUSE_KEY, '1'); else localStorage.removeItem(QUEUE_PAUSE_KEY); } catch (e) { /* bỏ qua */ } };

  // Trạng thái từng tờ của entry (từ job đang chạy trong RAM, hoặc từ bản đã lưu nếu entry chưa được mở)
  function entryJobState(e) {
    if (e.jobs) return e.jobs.map(j => ({ s: j.status === 'run' ? 'wait' : j.status, e: j.error || '', scanId: j.scanId || null }));
    return e.savedState || [];
  }
  // Ghi trạng thái (nhẹ). Lỗi ghi (đầy ổ...) chỉ cảnh báo, KHÔNG làm hỏng hàng đợi đang chạy.
  async function saveEntryMeta(e) {
    if (!e || !e.dbId) return;
    try {
      const jobState = entryJobState(e);
      await dbPut(ST_QUEUE, { id: e.dbId, kind: 'meta', seq: e.order, type: e.type, name: e.name, pps: e.pps != null ? e.pps : 'auto', segGroups: e.segGroups || null, pageFrom: e.pageFrom || 0, pageTo: e.pageTo || 0, status: e.status === 'run' ? 'wait' : e.status,
        total: e.jobs ? e.jobs.length : (e.total || 0), jobState, logicVer: e.logicVer || 0, createdAt: e.createdAt || Date.now(), priority: Number(e.priority) || 0 /*AI2:P1-1*/ });
    } catch (x) { console.warn('[scan] không lưu được tiến độ hàng đợi', x); }
  }
  // Ghi file gốc (nặng) 1 lần khi upload. Trả true nếu thành công.
  async function saveEntryFiles(e) {
    try { await dbPut(ST_QUEUE, { id: e.dbId + ':files', kind: 'files', files: e.files }); return true; }
    catch (x) { console.warn('[scan] không lưu được file hàng đợi', x); toast('Không lưu được file vào bộ nhớ trình duyệt (đầy ổ?) — hàng đợi vẫn chạy nhưng sẽ KHÔNG tự chạy tiếp nếu bị gián đoạn.', true); return false; }
  }
  // Xóa entry khỏi DB (khi xong hẳn / người dùng xóa hàng đợi)
  async function deleteEntryRecords(e) {
    if (!e || !e.dbId) return;
    try { await dbDelete(ST_QUEUE, e.dbId); await dbDelete(ST_QUEUE, e.dbId + ':files'); } catch (x) { console.warn('[scan] dọn hàng đợi lỗi', x); }
  }

  const allJobs = () => Q.entries.flatMap(e => e.jobs || []);
  const platesText = (job) => (job.extracted && job.extracted.bienSo.length) ? job.extracted.bienSo.join(', ') : '';

  function logLine(msg, level) {
    const el = $('#scanLog');
    const line = document.createElement('div');
    line.className = 'scan-log-' + (level || 'info');
    line.textContent = `[${new Date().toLocaleTimeString('vi-VN')}] ${msg}`;
    el.appendChild(line);
    while (el.childNodes.length > 500) el.removeChild(el.firstChild); // giữ log gọn khi chạy hàng nghìn tờ
    el.scrollTop = el.scrollHeight;
    $('#scanStatusText').textContent = msg;
  }

  const dbgLog = logLine;   // log chung; processJob có bản riêng gắn thêm số tờ [#n] vì các tờ chạy đan xen

  /* ---- Semaphore giới hạn số tờ render/nén ảnh cùng lúc (canvas + base64 rất tốn RAM/CPU; Gemini là điểm nghẽn thật nên 2 là đủ để luôn có ảnh sẵn) ---- */
  const _render = { active: 0, waiters: [] };
  async function withRenderSlot(fn, limit) {
    while (_render.active >= limit) await new Promise(r => _render.waiters.push(r));
    _render.active++;
    try { return await fn(); }
    finally { _render.active--; const w = _render.waiters.shift(); if (w) w(); }
  }

  /* ---- Khóa theo hash ảnh: 2 tờ GIỐNG HỆT nhau chạy song song sẽ không cùng gọi Gemini — tờ sau chờ tờ trước xong rồi mới kiểm tra trùng ---- */
  const _hashLocks = new Map();
  async function acquireHash(hash) {
    while (_hashLocks.has(hash)) await _hashLocks.get(hash);
    let release; const p = new Promise(r => { release = r; });
    _hashLocks.set(hash, p);
    return () => { if (_hashLocks.get(hash) === p) _hashLocks.delete(hash); release(); };
  }

  // Tìm bản ghi scan đã xong có cùng hash ảnh mặt 1 (chống quét trùng)
  async function findDoneByHash(hash, pagesHash) {
    /*NM:P5-1*/ // pagesHash (tuỳ chọn): có thì ưu tiên đúng bộ trang; phiếu cũ thiếu pagesHash vẫn dùng như trước
    const all = ((await tx(ST_SCANS, 'readonly', os => os.index('frontHash').getAll(hash))) || []).filter(r => r.status === 'done' && !r.isTest);
    if (!pagesHash) return all[0] || null;
    return all.find(r => r.pagesHash === pagesHash) || all.find(r => !r.pagesHash) || null;
  }

  /* ---- ĐỐI SÁNH (Sprint 2: chỉ khớp EXACT biển số đã chuẩn hóa) ----
     CCCD / chủ xe / tình trạng: Sprint 3. Biển gần đúng KHÔNG được gán nhầm:
     không có trong DS -> đánh dấu "phiếu lạ". */
  function buildDsIndex() {
    const idx = new Map();
    const rows = (typeof state !== 'undefined' && state.rawData) ? state.rawData : [];
    for (const r of rows) {
      const k = normalizeBienSo(r.bienSo);
      if (!k) continue;
      if (!idx.has(k)) idx.set(k, []);
      idx.get(k).push(r);
    }
    return idx;
  }
  function matchPlates(plates, idx) {
    if (!idx.size) return null; // chưa tải danh sách xe -> không đối sánh
    return plates.map(p => ({ bienSo: p, found: idx.has(p), rows: (idx.get(p) || []).length }));
  }

  /* ---- Mở rộng 1 entry thành các job (tờ) ---- */
  /* ---- A5: kiểm tra đủ STT/trạng thái, quét bổ sung đúng STT thiếu, gộp biển số trùng ---- */
  function buildVerifyPrompt(missStt, doc) {
    /*PV2-A*/
    const plates = (doc.vehicles || []).map(function (v) { return v && v.plate; }).filter(Boolean).slice(0, 30).join(', ');
    const lines = [
      'Bạn là công cụ OCR. Đây là TOÀN BỘ các trang của MỘT phiếu/danh sách. Hãy đọc CHÍNH XÁC các dòng có STT sau: ' + missStt.join(', ') + '.',
      '',
      'QUY TẮC:',
      '- Đọc đúng dòng ứng với STT trong danh sách trên. Tìm trên TẤT CẢ các trang được gửi (trang sau không có tiêu đề bảng vẫn là hàng của cùng bảng).',
      '- Với mỗi dòng trả: stt, plate, loaiXe, soKhung, soMay, statusRaw, statusCode, note, checkMark, page.',
      '- statusRaw = NGUYÊN VĂN chữ viết tay/ô tích mô tả tình trạng của DÒNG XE đó. statusCode theo bộ: con_su_dung | ban_khong_ro | ban_chua_sang_ten | ban_phe_lieu | hu_hong | mat | giai_the | khong_con_o_dia_phuong | khong_tham_gia_dao_tao | khac | khong_xac_dinh.',
      '- QUY TẮC ƯU TIÊN: có cụm "không rõ người sử dụng/người mua" hoặc viết tắt (ko rõ, kg rõ, k0 rõ, khg rõ, kh0 rõ, xo rõ, không biết) → ban_khong_ro, THẮNG mọi cụm "đã bán/chưa sang tên". "Chưa sang tên" chỉ khi rõ đã bán/mua và có tên người mua cụ thể.',
      '- checkMark = true nếu DÒNG XE đó có dấu X ở cột Ghi chú.',
      '- KHÔNG BỊA số khung/số máy; trống → "".',
      '- page = số trang trong file (1-based).',
      '- Biển số trùng ở nhiều STT vẫn trả riêng từng STT.'
    ];
    if (plates) lines.push('Gợi ý biển số đã biết (để đối chiếu, không bắt buộc): ' + plates + '.');
    lines.push('Trả JSON đúng schema.');
    return lines.join('\n');
  }

  async function verifyAndFillMissing(doc, pages, opts) {
    /*PV2-A*/
    opts = opts || {};
    const maxRounds = opts.maxRounds || 2;
    const onStatus = opts.onStatus || function () {};
    const CHUNK = 6;
    if (!doc) return doc;
    pages = pages || [];
    doc.vehicles = Array.isArray(doc.vehicles) ? doc.vehicles : [];

    function collectStt() {
      const m = new Map();
      doc.vehicles.forEach(function (v) { if (v && (v.stt || v.stt === 0)) m.set(String(v.stt), v); });
      return m;
    }

    let round = 0;
    while (round < maxRounds) {
      round++;
      const have = collectStt();
      const target = Math.max(0, Number(doc.lastStt) || 0, Number(doc.declaredTotal) || 0);
      const missingByStt = [];
      for (let i = 1; i <= target; i++) if (!have.has(String(i))) missingByStt.push(i);
      const needsFill = [];
      doc.vehicles.forEach(function (v) {
        if (!v) return;
        if (v.stt && !v.plate) needsFill.push(v.stt);
        else if (v.stt && !v.statusCode && !v.statusRaw) needsFill.push(v.stt);
      });
      const missStt = Array.from(new Set(missingByStt.concat(needsFill))).sort(function (a, b) { return a - b; });
      doc.missingStt = missStt;
      if (!missStt.length || !pages.length) break;

      onStatus('Xác minh: thiếu ' + missStt.length + ' STT [' + missStt.slice(0, 10).join(',') + (missStt.length > 10 ? '…' : '') + '] → quét bổ sung (vòng ' + round + '/' + maxRounds + ')', 'warn');

      const chunks = [];
      for (let i = 0; i < pages.length; i += CHUNK) chunks.push(pages.slice(i, i + CHUNK));
      let added = 0, updated = 0;

      const schema = {
        type: 'OBJECT',
        properties: {
          vehicles: {
            type: 'ARRAY',
            items: {
              type: 'OBJECT',
              properties: {
                stt: { type: 'INTEGER' },
                plate: { type: 'STRING' },
                loaiXe: { type: 'STRING' },
                soKhung: { type: 'STRING' },
                soMay: { type: 'STRING' },
                statusRaw: { type: 'STRING' },
                statusCode: { type: 'STRING' },
                note: { type: 'STRING' },
                checkMark: { type: 'BOOLEAN' },
                page: { type: 'INTEGER' }
              },
              required: ['stt']
            }
          }
        },
        required: ['vehicles']
      };

      try {
        for (let ci = 0; ci < chunks.length; ci++) {
          const chunk = chunks[ci];
          const parts = [{ text: buildVerifyPrompt(missStt, doc) }];
          chunk.forEach(function (p, i) {
            parts.push({ text: 'TRANG ' + (ci * CHUNK + i + 1) + ':' });
            parts.push({ inlineData: { mimeType: p.mime, data: p.base64 } });
          });
          const r = await geminiGenerate({ parts: parts, schema: schema, onStatus: onStatus, priority: opts.priority });   /*QP:Q2-3*/
          const j = parseJsonLoose(r.text);
          const found = Array.isArray(j.vehicles) ? j.vehicles : [];
          const byStt = collectStt();
          for (let fi = 0; fi < found.length; fi++) {
            const nv = found[fi];
            if (!nv || !nv.stt) continue;
            const existing = byStt.get(String(nv.stt));
            if (existing) {
              if (!existing.plate && nv.plate) { existing.plate = nv.plate; updated++; }
              if (!existing.loaiXe && nv.loaiXe) existing.loaiXe = nv.loaiXe;
              if (!existing.soKhung && nv.soKhung) existing.soKhung = nv.soKhung;
              if (!existing.soMay && nv.soMay) existing.soMay = nv.soMay;
              if (!existing.statusCode && nv.statusCode) { existing.statusCode = nv.statusCode; updated++; }
              if (!existing.statusRaw && nv.statusRaw) existing.statusRaw = nv.statusRaw;
              if (!existing.note && nv.note) existing.note = nv.note;
              if (nv.checkMark && !existing.checkMark) existing.checkMark = true;
            } else {
              doc.vehicles.push({
                stt: nv.stt,
                page: nv.page || 1,
                plate: nv.plate || '',
                loaiXe: nv.loaiXe || '',
                soKhung: nv.soKhung || '',
                soMay: nv.soMay || '',
                statusRaw: nv.statusRaw || '',
                statusCode: nv.statusCode || 'khong_xac_dinh',
                note: nv.note || '',
                checkMark: !!nv.checkMark,
                dupOf: null,
                source: 'scan',
                conf: 0.7
              });
              added++;
            }
          }
        }
        if (added || updated) onStatus('  ✓ Bổ sung ' + added + ' STT mới, cập nhật ' + updated + ' trường thiếu.');
        else onStatus('  ⚠ Không tìm thấy thêm thông tin cho các STT thiếu.', 'warn');
      } catch (e) {
        onStatus('  Lỗi quét bổ sung: ' + (e.message || e), 'warn');
        break;
      }
    }

    // Gộp biển số trùng trong cùng phiếu: đánh dấu dupOf (không xóa hàng)
    const byPlate = new Map();
    doc.vehicles.forEach(function (v) {
      if (!v || !v.plate) return;
      const k = normalizeBienSo(v.plate);
      if (!k) return;
      if (!byPlate.has(k)) byPlate.set(k, []);
      byPlate.get(k).push(v);
    });
    byPlate.forEach(function (list) {
      if (list.length <= 1) return;
      const first = list[0];
      for (let i = 1; i < list.length; i++) if (!list[i].dupOf) list[i].dupOf = first.stt;
    });

    const have = collectStt();
    const target = Math.max(0, Number(doc.lastStt) || 0, Number(doc.declaredTotal) || 0);
    doc.missingStt = target > 0 ? Array.from({ length: target }, function (_, i) { return i + 1; }).filter(function (i) { return !have.has(String(i)); }) : [];
    /*NM:P3-6*/ // (a) cờ «trùng biển trong phiếu» cho cả dòng gốc lẫn dòng lặp; (b) «ô thiếu»: STT vẫn thiếu → dòng giữ chỗ nghi vấn, không bỏ
    byPlate.forEach(function (list) {
      if (list.length <= 1) return;
      list.forEach(function (v) { v.flags = Array.from(new Set((v.flags || []).concat('trung_bien_trong_phieu'))); });
    });
    doc.vehicles.forEach(function (v) { if (v && v.placeholder && v.plate) { v.placeholder = false; v.flags = (v.flags || []).filter(function (f) { return f !== 'o_thieu'; }); } });
    const pgOf = function (s) { let best = 0; doc.vehicles.forEach(function (v) { if (v && Number(v.stt) < s && Number(v.stt) > best) best = Number(v.stt); }); const pv = doc.vehicles.find(function (v) { return v && Number(v.stt) === best; }); return (pv && pv.page) || 1; };
    if (doc.missingStt.length && doc.missingStt.length <= 200) {
      doc.missingStt.forEach(function (s) {
        if (doc.vehicles.some(function (v) { return v && Number(v.stt) === s; })) return;
        doc.vehicles.push({ stt: s, page: pgOf(s), plate: '', plateRaw: '', loaiXe: '', soKhung: '', soMay: '', statusRaw: '', statusCode: 'khong_xac_dinh', note: 'Ô THIẾU: STT ' + s + ' chưa đọc được', checkMark: false, dupOf: null, source: 'scan', conf: 0.2, flags: ['o_thieu'], placeholder: true });
      });
    }
    doc.missingStt = Array.from(new Set(doc.missingStt.concat(doc.vehicles.filter(function (v) { return v && v.placeholder && !v.plate; }).map(function (v) { return Number(v.stt); })))).sort(function (a, b) { return a - b; });
    doc.complete = doc.missingStt.length === 0;
    return doc;
  }

  async function expandEntry(entry) {
    /*PV2-A*/
    const st = await loadSettings();
    const pps = clampPps(entry.pps != null ? entry.pps : st.pagesPerSheet);
    entry.pps = pps;
    entry.jobs = [];
    const mk = (label, pagesDesc, render, pageCount) => {
      const job = { id: ++Q.jobNo, entry, label, pagesDesc, render, pageCount: pageCount || 2, status: 'wait', error: '', extracted: null, json: null, match: null, scanId: null };
      entry.jobs.push(job);
      return job;
    };

    if (entry.type === 'pdf') {
      dbgLog('Đang mở PDF "' + entry.name + '" (' + (entry.files[0].size / 1048576).toFixed(1) + 'MB)…');
      entry.getDoc = () => entry.doc ? Promise.resolve(entry.doc)
        : (entry.docP || (entry.docP = openPdf(entry.files[0]).then(d => (entry.doc = d), e => { entry.docP = null; throw e; })));
      const doc = await entry.getDoc();
      const n = doc.numPages;
      const from = Math.max(1, parseInt(entry.pageFrom, 10) || 1);
      if (from > n) throw new Error('PDF "' + entry.name + '" chỉ có ' + n + ' trang, không thể quét từ trang ' + from + '.');
      const to = Math.min(n, Math.max(from, parseInt(entry.pageTo, 10) || n));

      let groups = null;
      const hintN = (() => { const m = /_(\d{1,3})_?m[aặ]t/i.exec(entry.name || ''); return m ? parseInt(m[1], 10) : 0; })();   /*NM:P2-2*/
      entry.hintFromName = hintN || 0;
      entry.segUncertain = false;   /*NM:R2-4*/
      if (pps === 'auto' && hintN > 1 && hintN === (to - from + 1)) {
        groups = [{ startPage: 1, endPage: hintN }]; entry.segGroups = { from: from, to: to, g: groups };
        dbgLog('Tên file gợi ý ' + hintN + ' mặt = đúng số trang PDF → gom 1 phiếu, bỏ bước chia nhóm.', 'ok');
      } else if (pps === 'auto') {
        if (entry.segGroups && entry.segGroups.from === from && entry.segGroups.to === to && Array.isArray(entry.segGroups.g) && entry.segGroups.g.length) {
          groups = entry.segGroups.g; dbgLog('Dùng lại cách chia nhóm đã lưu (' + groups.length + ' phiếu).');
        } else try {
          const lowPages = await Promise.all(
            Array.from({ length: to - from + 1 }, (_, i) => renderPdfPage(doc, from + i, 800, entry.name, MAX_IMG_BYTES))
          );
          const seg = await autoSegmentPages(lowPages);
          groups = seg && seg.groups && seg.groups.length ? seg.groups : null;
          entry.segUncertain = !!(seg && seg.uncertain);   /*NM:R2-2*/
          if (entry.segUncertain) dbgLog('Không chia được nhóm phiếu tự động → gom tạm, đánh dấu «cần người xem».', 'warn');
          if (groups && !entry.segUncertain) entry.segGroups = { from: from, to: to, g: groups };   // không lưu cache cách chia chưa chắc
        } catch (e) {
          dbgLog('autoSegment lỗi: ' + (e.message || e), 'warn');
        }
      }

      if (groups && groups.length) {
        for (let gi = 0; gi < groups.length; gi++) {
          const g = groups[gi];
          const nums = [];
          for (let k = from + g.startPage - 1; k <= from + g.endPage - 1 && k <= to; k++) nums.push(k);
          if (!nums.length) continue;
          const label = nums.length > 1 ? 'tr.' + nums[0] + '-' + nums[nums.length - 1] : 'tr.' + nums[0];
          const pcount = nums.length;
          mk(entry.name, label, async (maxEdge, maxBytes) => {
            const d = await entry.getDoc();
            return Promise.all(nums.map(no => renderPdfPage(d, no, maxEdge, entry.name, maxBytes)));
          }, pcount);
        }
        dbgLog('PDF "' + entry.name + '": auto chia ' + entry.jobs.length + ' phiếu (tổng ' + (to - from + 1) + ' trang).', 'ok');
      } else {
        const ppsNum = pps === 'auto' ? 2 : pps;
        dbgLog('PDF "' + entry.name + '": auto lỗi/không khả dụng → chế độ cố định ' + ppsNum + ' trang/tờ.');
        for (let i = from; i <= to; i += ppsNum) {
          const nums = [];
          for (let k = i; k < i + ppsNum && k <= to; k++) nums.push(k);
          const label = nums.length > 1 ? 'tr.' + nums[0] + '-' + nums[nums.length - 1] : 'tr.' + nums[0];
          const pcount = nums.length;
          mk(entry.name, label, async (maxEdge, maxBytes) => {
            const d = await entry.getDoc();
            return Promise.all(nums.map(no => renderPdfPage(d, no, maxEdge, entry.name, maxBytes)));
          }, pcount);
        }
        dbgLog('PDF "' + entry.name + '": quét trang ' + from + '–' + to + ' (tổng ' + n + ') → ' + entry.jobs.length + ' tờ (' + ppsNum + ' trang/tờ).', 'ok');
      }
    } else {
      const files = entry.files;
      let groups = null;
      if (pps === 'auto') {
        dbgLog('Chế độ TỰ ĐỘNG: đang render thử ' + files.length + ' ảnh để chia nhóm…');
        try {
          const lowPages = await Promise.all(files.map(f => prepareImageFile(f, 800, MAX_IMG_BYTES)));
          const seg = await autoSegmentPages(lowPages);
          groups = seg && seg.groups && seg.groups.length ? seg.groups : null;
          entry.segUncertain = !!(seg && seg.uncertain);   /*NM:R2-3*/
        } catch (e) {
          dbgLog('autoSegment lỗi: ' + (e.message || e), 'warn');
        }
      }

      if (groups && groups.length) {
        for (let gi = 0; gi < groups.length; gi++) {
          const g = groups[gi];
          const grp = files.slice(g.startPage - 1, g.endPage);
          if (!grp.length) continue;
          const pcount = grp.length;
          mk(grp.map(f => f.name).join(' + '), pcount > 1 ? 'ảnh ' + g.startPage + '-' + g.endPage : 'ảnh ' + g.startPage,
            (maxEdge, maxBytes) => Promise.all(grp.map(f => prepareImageFile(f, maxEdge, maxBytes))), pcount);
        }
        dbgLog(files.length + ' ảnh → auto chia ' + entry.jobs.length + ' phiếu.', 'ok');
      } else {
        const ppsNum = pps === 'auto' ? 2 : pps;
        for (let i = 0; i < files.length; i += ppsNum) {
          const grp = files.slice(i, i + ppsNum);
          const pcount = grp.length;
          mk(grp.map(f => f.name).join(' + '), grp.length > 1 ? 'ảnh ' + (i + 1) + '-' + (i + grp.length) : 'ảnh ' + (i + 1),
            (maxEdge, maxBytes) => Promise.all(grp.map(f => prepareImageFile(f, maxEdge, maxBytes))), pcount);
        }
        dbgLog(files.length + ' ảnh → ' + entry.jobs.length + ' tờ (' + ppsNum + ' ảnh/tờ).', 'ok');
      }
    }
    await applySavedState(entry);
    entry.jobs.forEach(j => renderJobRow(j));
    await saveEntryMeta(entry);   // ghi lại số tờ + cách chia tờ ngay khi mở file
    updateAll();
  }

  // Áp trạng thái đã lưu từ lần chạy trước: tờ 'done'/'dup' -> đánh dấu xong, đọc lại kết quả hiển thị từ DB (KHÔNG quét lại).
  // Tờ 'error' giữ nguyên lỗi (bấm «Thử lại tờ lỗi» để chạy lại). Số tờ khác với bản đã lưu -> bỏ qua trạng thái cũ (file/cách chia khác).
  async function applySavedState(entry) {
    const saved = entry.savedState;
    if (!saved || !saved.length) return;
    if (saved.length !== entry.jobs.length) { dbgLog(`"${entry.name}": số tờ khác bản lưu (${saved.length} ≠ ${entry.jobs.length}) → bỏ qua trạng thái cũ, dựa vào kiểm tra trùng ảnh.`, 'warn'); entry.savedState = null; return; }
    let skipped = 0;
    for (let i = 0; i < saved.length; i++) {
      const s = saved[i], job = entry.jobs[i];
      if (s.s === 'done' || s.s === 'dup') {
        job.status = s.s; job.scanId = s.scanId || null; skipped++;
        if (job.scanId) { try { const r = await dbGet(ST_SCANS, job.scanId); if (r) { job.extracted = r.extracted || null; job.match = r.match || null; } } catch (x) { /* chỉ để hiển thị */ } }
      } else if (s.s === 'error') { job.status = 'error'; job.error = s.e || 'Lỗi từ lần chạy trước'; if (s.scanId) job.prevScanId = s.scanId; }
      else if (s.scanId) {
        // Tờ đang quét dở khi sập: nếu bản ghi đã 'done' (sập đúng lúc chưa kịp ghi tiến độ) -> coi như xong, KHÔNG quét lại (kể cả khi tắt «bỏ qua trùng»)
        try {
          const r = await dbGet(ST_SCANS, s.scanId);
          if (r && r.status === 'done' && !r.isTest) { job.status = 'done'; job.scanId = r.id; job.extracted = r.extracted || null; job.match = r.match || null; skipped++; }
          else job.prevScanId = s.scanId;
        } catch (x) { /* bỏ qua */ }
      }
    }
    entry.savedState = null;
    if (skipped) dbgLog(`Khôi phục "${entry.name}": ${skipped}/${saved.length} tờ đã xong từ lần trước → bỏ qua, chạy tiếp phần còn lại.`, 'ok');
  }

  /* ---- PREFETCH: render/nén ảnh tờ KẾ TIẾP ngay khi tờ hiện tại bắt đầu chờ Gemini ----
     Trước đây: render xong mới gọi Gemini, Gemini xong mới render tờ sau -> CPU và mạng thay phiên chờ nhau.
     Nay chỉ trước 1 tờ (RAM không phình), Gemini vẫn gọi tuần tự từng tờ. Lỗi render giữ trong promise, nổi lên đúng tờ đó khi tới lượt. */
  function prefetchRender(job) {
    if (!job || job.status !== 'wait' || job._pre) return;
    job._pre = (async () => { const st = await loadSettings(); return withRenderSlot(() => job.render(st.maxEdgePx, pageBytesCap(job.pageCount || 2)), st.renderConcurrency); })();
    job._pre.catch(() => {});   // tránh unhandledrejection; lỗi thật được await lại trong processJob
  }
  const nextWaitJob = (job) => { const js = job.entry.jobs || [], i = js.indexOf(job); return js.slice(i + 1).find(j => j.status === 'wait') || null; };

  /* ---- Xử lý 1 tờ: render/nén -> (bỏ qua nếu trùng) -> lưu DB -> Gemini -> đối sánh -> lưu ---- */
  async function processJob(job, dsIdx) {
    job.status = 'run'; job.error = '';
    renderJobRow(job); updateAll();
    const dbgLog = (m, l) => logLine(`[#${job.id}] ${m}`, l);   // gắn số tờ vào log vì nhiều tờ chạy đan xen
    const ctrl = new AbortController(); Q.aborts.add(ctrl); job._ctrl = ctrl; /*AI2:P1-4*/
    let releaseHash = null;
    let rec = null;
    try {
      const st = await loadSettings();
      const known = allJobs().length;
      const pos = allJobs().indexOf(job) + 1;
      dbgLog(`Tờ ${pos}/${known} — ${job.label} (${job.pagesDesc}): chuẩn bị ảnh…`);
      // Render/nén ảnh của tờ này diễn ra trong lúc các tờ khác đang chờ Gemini trả lời (đường ống) — nhưng chỉ tối đa renderConcurrency tờ cùng lúc
      const pre = job._pre; job._pre = null;   // dùng bản đã render trước (nếu có)
      /*PV2-A*/
      const pageCount = job.pageCount || (Array.isArray(job.render.pages) ? job.render.pages : 2);
      const pages = await (pre || withRenderSlot(() => job.render(st.maxEdgePx, pageBytesCap(pageCount)), st.renderConcurrency));
      if (!Q.paused && (Q.conc || 1) <= 1) prefetchRender(nextWaitJob(job));
      const front = pages[0], back = pages[1] || null, extras = pages.slice(2);
      dbgLog(`  mặt 1: ${Math.round(front.blob.size / 1024)}KB` + (back ? `, mặt 2: ${Math.round(back.blob.size / 1024)}KB` : ' (không có mặt 2)') + (extras.length ? `, +${extras.length} mặt phụ` : ''));
      const hash = await sha256Hex(front.blob);
      const pageHashes = []; for (const p of pages) pageHashes.push((await sha256Hex(p.blob)) || '');   /*NM:P5-2*/
      const pagesHash = await sha256Hex(new Blob([pageHashes.join('|')]));
      let mergeInto = null;   /*QP:Q2-4*/
      if (st.skipDuplicates && hash) {
        releaseHash = await acquireHash(hash);   // chờ nếu 1 tờ cùng hash đang được quét — xong rồi mới kiểm tra trùng
        const ex = await findDoneByHash(hash, pagesHash);
        if (ex) {
          const exN = (ex.frontBlob ? 1 : 0) + (ex.backBlob ? 1 : 0) + (ex.extraBlobs || []).filter(x => x && x.blob).length;
          if (exN < pages.length) {   // phiếu cũ chỉ lưu ít mặt hơn lần này → KHÔNG coi là trùng: quét lại đủ mặt rồi ghép vào CHÍNH phiếu cũ
            mergeInto = ex;
            dbgLog(`  phiếu cũ chỉ có ${exN} mặt, lần này ${pages.length} mặt → quét đủ rồi ghép vào phiếu cũ (giữ dữ liệu đã chỉnh).`, 'warn');
          } else {
            job.status = 'dup'; job.scanId = ex.id; job.extracted = ex.extracted; job.match = ex.match || null;
            dbgLog(`  tờ trùng với bản đã quét → bỏ qua.`, 'warn');
            if (ex.extracted) emit('sheetDone', { scanId: ex.id, extracted: ex.extracted, label: `${job.entry.name} · ${job.pagesDesc}` });
            return;
          }
        }
      }
      if (mergeInto) {
        const resM = await analyzeSheet({ front, back, extras, pages, onStatus: dbgLog, signal: ctrl.signal });
        if (!window.ScanReview || !ScanReview.rescanMerge) throw new Error('Thiếu ScanReview.rescanMerge');
        const outM = await ScanReview.rescanMerge(mergeInto.id, resM, {
          extraBlobs: pages.slice(2).map(p => ({ blob: p.blob, mime: p.mime })),
          backBlob: back ? back.blob : null, backMime: back ? back.mime : '', pagesDesc: job.pagesDesc, pageCount: pages.length });
        try { const rm = await dbGet(ST_SCANS, mergeInto.id); if (rm) { rm.pagesHash = pagesHash; rm.pageHashes = pageHashes; rm.pageCount = pages.length; await dbPut(ST_SCANS, rm); } } catch (x) { /* bỏ qua */ }   /*NM:P5-4*/
        job.scanId = mergeInto.id; job.extracted = resM.extracted; job.json = resM.json; job.match = matchPlates(resM.extracted.bienSo, dsIdx); job.status = 'done';
        dbgLog(`  ✔ Đã ghép vào phiếu cũ: ${outM.vehicles} xe · +${outM.added} xe mới · ${outM.changed} ô đổi · ${outM.proposals} đề xuất chờ xem.`, 'ok');
        return;
      }
      rec = {
        id: uid(), timestamp: Date.now(), source: 'batch', isTest: false,
        fileName: job.entry.name, pagesDesc: job.pagesDesc,
        frontBlob: front.blob, frontMime: front.mime, backBlob: back ? back.blob : null, backMime: back ? back.mime : null,
        extraBlobs: extras.map(p => ({ blob: p.blob, mime: p.mime })),
        frontHash: hash, pagesHash, pageHashes, pageCount: pages.length, backBlank: false, status: 'analyzing', matchedBienSo: [],   /*NM:P5-3*/
        pages: pages.length, layout: { auto: (job.entry.pps === 'auto'), conf: (job.entry.hintFromName && job.entry.hintFromName === pages.length) ? 0.95 : 0.7, pages: pages.length, pagesDesc: job.pagesDesc, hintFromName: job.entry.hintFromName || 0 },   /*NM:P2-1*/
      };
      job.scanId = rec.id;
      if (job.prevScanId && job.prevScanId !== rec.id) { try { const o = await dbGet(ST_SCANS, job.prevScanId); if (o && o.status !== 'done') await dbDelete(ST_SCANS, o.id); } catch (x) { /* bỏ qua */ } job.prevScanId = null; }   // bản dở / lỗi của lần trước: bỏ, tránh rác + bản ghi đôi
      await dbPut(ST_SCANS, rec);
      await saveEntryMeta(job.entry);   // ghi scanId của tờ đang quét: nếu sập sau khi quét xong, lần sau nhận ra tờ này đã xong
      const res = await analyzeSheet({ front, back, extras, pages, onStatus: dbgLog, signal: ctrl.signal });
      const match = matchPlates(res.extracted.bienSo, dsIdx);
      if (res.rotated && (res.rotated.front || res.rotated.back)) {   // lưu ảnh ĐÃ xoay đúng chiều (hash giữ nguyên của bản gốc để chống quét trùng)
        rec.frontBlob = res.front.blob; rec.frontMime = res.front.mime;
        if (res.back) { rec.backBlob = res.back.blob; rec.backMime = res.back.mime; }
        rec.rotated = res.rotated;
      }
      Object.assign(rec, {
        status: 'done', rotChecked: true,   // Gemini đã báo hướng ảnh lúc quét (scan-rotate.js không cần tự nhận hướng lại)
        geminiRaw: res.geminiRaw, model: res.meta.model, keyLabel: res.meta.keyLabel,
        extracted: res.extracted, backBlank: back ? !res.extracted.backHasContent : false,
        matchedBienSo: match ? match.filter(m => m.found).map(m => m.bienSo) : [], match,
        logicVer: 2,
      });
      { /*NM:P2-3*/ // rec.layout theo HỢP ĐỒNG: pages[{n,roles}], tablePages; kiểm chéo STT liên tục + gợi ý số trang trong tên file. Mâu thuẫn → conf thấp + «cần người xem» (không đoán)
        const vs = Array.isArray(res.extracted.vehicles) ? res.extracted.vehicles : [], n = pages.length, issues = [];
        const tp = Array.from(new Set(vs.map(v => Number(v.page) || 1))).sort((a, b) => a - b);
        const lastTable = tp.length ? tp[tp.length - 1] : 0, roles = [];
        for (let p = 1; p <= n; p++) { const r = []; if (p === 1) r.push('dau_phieu'); if (tp.includes(p)) r.push('bang_xe'); if (p === n && n > 1) r.push('chu_ky'); if (!r.length) r.push(p > lastTable ? 'dieu_khoan' : 'trang'); roles.push({ n: p, roles: r }); }
        const maxByPage = new Map(), minByPage = new Map();
        vs.forEach(v => { const pg = Number(v.page) || 1, s = Number(v.stt); if (!Number.isFinite(s) || s <= 0) return; maxByPage.set(pg, Math.max(maxByPage.get(pg) || 0, s)); minByPage.set(pg, Math.min(minByPage.get(pg) || 1e9, s)); });
        let prevMax = 0;
        tp.forEach(pg => { const mn = minByPage.get(pg), mx = maxByPage.get(pg); if (mn == null) return; if (prevMax && mn > prevMax + 1) issues.push('STT nhảy cóc ở trang ' + pg + ' (trang trước kết thúc ' + prevMax + ', trang này bắt đầu ' + mn + ')'); if (prevMax && mn <= prevMax - 3) issues.push('STT trang ' + pg + ' lùi về ' + mn + ' (< ' + prevMax + ')'); prevMax = Math.max(prevMax, mx); });
        const hint = job.entry.hintFromName || 0;
        if (hint && hint !== n) issues.push('Tên file gợi ý ' + hint + ' mặt nhưng phiếu có ' + n + ' trang');
        if (job.entry.segUncertain) issues.push('Chia nhóm trang tự động thất bại — đã gom tạm, cần người xem');   /*NM:R2-5*/
        rec.layout = Object.assign({}, rec.layout, { conf: issues.length ? 0.4 : (hint && hint === n ? 0.95 : 0.7), pages: roles, tablePages: tp, hintFromName: hint, inferred: true, issues });
        if (issues.length) { const d0 = res.extracted.docs && res.extracted.docs[0]; if (d0) d0.complete = false; dbgLog('  ⚠ Bố cục chưa chắc chắn: ' + issues.join('; '), 'warn'); }
      }
      await dbPut(ST_SCANS, rec);
      job.entry.logicVer = 2;
      job.extracted = res.extracted; job.json = res.json; job.match = match; job.status = 'done';
      // Báo cho màn so sánh tạo mục cho từng xe trên phiếu (không chặn hàng đợi quét)
      emit('sheetDone', { scanId: rec.id, extracted: res.extracted, label: `${job.entry.name} · ${job.pagesDesc}` });
      const tt = res.extracted.tinhTrang.map(t => TINH_TRANG_LABEL[t] || t).join(' / ');
      dbgLog(`  ✔ ${platesText(job) || '(không đọc được biển số)'} — ${tt || '—'}` + (match ? ` — ${match.filter(m => m.found).length}/${match.length} biển khớp DS` : ' — chưa tải DS xe'), 'ok');
    } catch (e) {
      if (job.entry && job.entry.removed) {   /*AI2:P1-5*/ // file đã bị xoá khỏi hàng đợi: huỷ êm, bỏ bản ghi dở, KHÔNG tạm dừng hàng đợi
        if (rec) { try { await dbDelete(ST_SCANS, rec.id); } catch (x) { /* bỏ qua */ } }
        job.status = 'error'; job.error = 'Đã xoá file khỏi hàng đợi';
        return;
      }
      const kind = e && e.kind;
      if (rec) { rec.status = (kind === 'quota' || kind === 'nokey' || kind === 'nomodel' || kind === 'cancelled') ? 'pending' : 'error'; rec.error = e.message; try { await dbPut(ST_SCANS, rec); } catch (x) { /* bỏ qua */ } }
      if (kind === 'quota' || kind === 'nokey' || kind === 'nomodel' || kind === 'cancelled') {
        // Lỗi KHÔNG phải do tờ giấy -> giữ tờ ở trạng thái chờ và TẠM DỪNG hàng đợi (tránh đốt hết cả lốc vào lỗi).
        job.status = 'wait'; job.error = e.message; Q.paused = true;
        dbgLog(kind === 'cancelled' ? 'Đã dừng tờ hiện tại.' : `Tạm dừng hàng đợi: ${e.message}`, 'warn');
      } else {
        job.status = 'error'; job.error = (e && e.message) || String(e);
        dbgLog(`  ✘ Lỗi tờ ${job.label} (${job.pagesDesc}) [${kind || 'unknown'}]: ${job.error}`, 'error');
        if (e && e.raw) $('#scanJsonRaw').textContent = String(e.raw);
      }
    } finally {
      Q.aborts.delete(ctrl);
      if (releaseHash) releaseHash();
      renderJobRow(job); updateAll();
      // Lưu tiến độ NGAY sau mỗi tờ. Nếu sập đúng giữa lúc ghi, lần sau tờ này chạy lại và bị chặn bởi kiểm tra trùng hash ảnh (không tạo bản ghi đôi).
      await saveEntryMeta(job.entry);
    }
  }

  /* ---- Vòng chạy chính ---- */
  // Bọc khóa liên tab: nhiều tab cùng trình duyệt dùng chung IndexedDB nên CHỈ 1 tab được chạy hàng đợi (tránh quét đôi cùng 1 file).
  async function runQueue(silent) {
    if (Q.running) return;
    if (!(navigator.locks && navigator.locks.request)) { await runQueueInner(); return; }
    let ran = false;
    await navigator.locks.request('scanQueueRun', { ifAvailable: true }, async (lock) => {
      if (!lock) return;
      ran = true;
      await cleanStaleAnalyzing();   // có khóa = không tab nào khác đang quét -> mọi bản ghi 'analyzing' đều là phần dở dang của lần sập trước
      await runQueueInner();
    });
    if (!ran && silent !== true) toast('Một tab khác đang chạy hàng đợi quét — hãy dùng tab đó.', true);
  }
  // Xóa bản ghi quét dở dang (status 'analyzing') do sập giữa chừng: chưa có kết quả, tờ đó sẽ được quét lại từ file gốc
  async function cleanStaleAnalyzing() {
    try {
      const stale = (await tx(ST_SCANS, 'readonly', os => os.index('status').getAllKeys('analyzing'))) || [];
      for (const id of stale) await dbDelete(ST_SCANS, id);
      if (stale.length) dbgLog(`Dọn ${stale.length} bản ghi quét dở dang của lần trước (sẽ quét lại).`, 'warn');
    } catch (x) { console.warn('[scan] dọn bản ghi dở lỗi', x); }
  }
  // Số tờ chạy đồng thời: cài đặt > 0 thì dùng đúng số đó; 0 = TỰ ĐỘNG = số key đang dùng được + 1 (tối đa maxConcurrency)
  async function resolveConcurrency() {
    const st = await loadSettings();
    if (st.concurrency > 0) return st.concurrency;
    const now = Date.now();
    const ok = (await listKeys()).filter(k => k.enabled && k.status !== 'invalid' && (k.cooldownUntil || 0) <= now && !keyQuotaBlockedSec(k, now)).length;
    return Math.max(1, Math.min(st.maxConcurrency, ok + 1));
  }
  /*AI2:P1-6*/ // Ưu tiên theo FILE (entry.priority, mặc định 0; lớn hơn = chạy trước; bằng nhau = theo thứ tự thêm). Đổi ưu tiên giữa chừng chỉ có tác dụng từ tờ kế tiếp.
  const entryPrio = (e) => Number(e && e.priority) || 0;
  const entryRunnable = (e) => !e.removed && !(Q.finished && Q.finished.has(e)) && e.status !== 'done' && e.status !== 'error' && !(e.status === 'partial' && !e.jobs);
  function pickNextEntry() {
    let best = null;
    for (const e of Q.entries) if (entryRunnable(e) && (!best || entryPrio(e) > entryPrio(best))) best = e;
    return best;
  }
  const higherPriorityWaiting = (cur) => Q.entries.some(e => e !== cur && entryRunnable(e) && entryPrio(e) > entryPrio(cur));
  async function runQueueInner() {
    if (Q.running) return;
    Q.running = true; Q.paused = false; Q.finished = new Set(); updateAll();
    const dsIdx = buildDsIndex();
    if (!dsIdx.size) dbgLog('⚠️ Chưa tải danh sách xe từ Google Sheet — chỉ OCR, chưa đối sánh được.', 'warn');
    try {
      for (;;) {   /*AI2:P1-7*/ // mỗi vòng chọn lại file theo ưu tiên (entry 'done'/'error'/'partial' chưa mở đã bị loại trong entryRunnable)
        if (Q.paused) break;
        const entry = pickNextEntry();
        if (!entry) break;
        if (entry.persisting) await entry.persisting;   // đợi lưu file xong (tránh dọn nhầm / ghi chồng)
        if (entry.removed) continue;
        entry.status = 'run'; renderEntryRow(entry);
        try {
          if (!entry.jobs) await expandEntry(entry);
        } catch (e) {
          if (entry.removed) continue;
          entry.status = 'error'; entry.error = e.message; renderEntryRow(entry);
          dbgLog(`Không mở được "${entry.name}": ${e.message}`, 'error');
          continue; // file hỏng -> sang file kế (entryRunnable loại entry 'error')
        }
        if (entry.removed) { if (entry.doc) { try { entry.doc.destroy(); } catch (x) { /* bỏ qua */ } entry.doc = null; } continue; }
        // CHẠY SONG SONG có kiểm soát: N «worker» cùng lấy tờ kế tiếp của file này. Số request thật sự tới Gemini vẫn bị
        // geminiGenerate chặn lại (mỗi key tối đa perKeyParallel request, nghỉ keyMinGapMs giữa 2 request, giãn cách globalStaggerMs),
        // nên tăng N không làm tăng tốc độ bắn request quá mức — chỉ giúp mọi key luôn có việc để làm.
        const waiting = entry.jobs.filter(j => j.status === 'wait').length;
        const conc = Math.max(1, Math.min(await resolveConcurrency(), waiting));
        Q.conc = conc;
        if (conc > 1) dbgLog(`⚡ Chạy song song ${conc} tờ cùng lúc (xoay key, có giới hạn tốc độ).`, 'ok');
        let cursor = 0;
        const worker = async () => {
          while (!Q.paused && !entry.removed && !higherPriorityWaiting(entry)) {   /*AI2:P1-8*/ // file khác được ưu tiên cao hơn → không lấy tờ mới (tờ đang chạy vẫn xong)
            let job = null;
            while (cursor < entry.jobs.length) { const j = entry.jobs[cursor++]; if (j.status === 'wait') { job = j; break; } }
            if (!job) return;
            try { await processJob(job, dsIdx); }
            catch (e) { console.warn('[scan] worker lỗi ngoài dự kiến', e); }   // processJob đã tự bắt lỗi; chốt chặn để 1 tờ hỏng không giết cả đàn
          }
        };
        await Promise.all(Array.from({ length: conc }, (_, i) => (async () => { if (i) await sleep(i * 400); await worker(); })()));   // khởi động so le
        if (entry.removed) { if (entry.doc) { try { entry.doc.destroy(); } catch (x) { /* bỏ qua */ } entry.doc = null; } continue; }   /*AI2:P1-9*/
        const pending = entry.jobs.some(j => j.status === 'wait' || j.status === 'run');
        if (pending && !Q.paused && entry.jobs.some(j => j.status === 'wait')) {   // bị file ưu tiên cao hơn chen vào: trả file này về hàng chờ, còn tờ nào chạy tiếp sau
          entry.status = 'wait'; renderEntryRow(entry); await saveEntryMeta(entry); continue;
        }
        if (!Q.paused) Q.finished.add(entry);   // mỗi file chỉ xử lý 1 lượt trong 1 lần chạy (tránh lặp vô hạn)
        if (!pending) {
          entry.status = entry.jobs.some(j => j.status === 'error') ? 'partial' : 'done';
          // Giải phóng PDF khỏi RAM ngay khi xong file
          if (entry.doc) { try { entry.doc.destroy(); } catch (x) { /* bỏ qua */ } entry.doc = null; }
          // Xong hẳn (mọi tờ done/dup) -> xóa file + trạng thái đã lưu để giải phóng dung lượng. Còn tờ lỗi -> giữ để «Thử lại tờ lỗi» sau khi mở lại web.
          if (entry.status === 'done') { await deleteEntryRecords(entry); entry.dbId = null; } else await saveEntryMeta(entry);
        }
        renderEntryRow(entry);
      }
    } finally {
      Q.running = false;
      updateAll();
      const left = allJobs().some(j => j.status === 'wait') || Q.entries.some(e => !e.jobs && e.status !== 'error');
      dbgLog(Q.paused ? 'Hàng đợi đang tạm dừng.' : (left ? 'Dừng.' : '🏁 Hoàn tất toàn bộ hàng đợi.'), left || Q.paused ? 'warn' : 'ok');
      // Xong hẳn -> báo để mở bước SO SÁNH & XÁC NHẬN (chưa ghi gì lên Sheet cho đến khi người dùng bấm Áp dụng)
      if (!Q.paused && !left) emit('queueFinished', { jobs: allJobs().length });
    }
  }

  /* ---- QUẢN LÝ FILE TRONG HÀNG ĐỢI: xoá / ưu tiên (đơn lẻ + hàng loạt) ---- */
  /*AI2:P1-13*/
  const getStore = () => (typeof ScanStore !== 'undefined' ? ScanStore : window.ScanStore) || null;
  const getReview = () => (typeof ScanReview !== 'undefined' ? ScanReview : window.ScanReview) || null;

  // Các phiếu ĐÃ QUÉT XONG từ chính file này (không gồm tờ «trùng» trỏ về phiếu của file khác, không gồm phiếu cũ được ghép vào)
  async function entryScanIds(e) {
    const ids = [];
    const src = e.jobs ? e.jobs.filter(j => j.status === 'done' && j.scanId).map(j => j.scanId)
      : (e.savedState || []).filter(s => s && s.s === 'done' && s.scanId).map(s => s.scanId);
    for (const id of src) {
      try {
        const r = await dbGet(ST_SCANS, id);
        if (r && r.source === 'batch' && r.fileName === e.name && (r.timestamp || 0) >= (e.createdAt || 0) - 2000 && !ids.includes(id)) ids.push(id);
      } catch (x) { /* bỏ qua */ }
    }
    return ids;
  }

  // Hộp thoại 2 lựa chọn rõ ràng. Trả 'queue' | 'scans' | null (huỷ)
  function askRemoveMode(list, nScans, running) {
    return new Promise(res => {
      const ov = document.createElement('div');
      ov.style.cssText = 'position:fixed;inset:0;z-index:100000;background:rgba(0,0,0,.45);display:flex;align-items:center;justify-content:center;padding:16px';
      const names = list.slice(0, 6).map(e => '• ' + escapeHtml(e.name)).join('<br>') + (list.length > 6 ? `<br>… và ${list.length - 6} file nữa` : '');
      ov.innerHTML = `<div style="background:#fff;color:#111;max-width:540px;width:100%;border-radius:10px;padding:16px;box-shadow:0 8px 30px rgba(0,0,0,.35);font-size:14px;line-height:1.5">
        <div style="font-weight:700;margin-bottom:6px">🗑 Xoá ${list.length} file khỏi hàng đợi quét?</div>
        <div style="margin-bottom:8px">${names}</div>
        ${running ? '<div style="margin-bottom:8px">⏳ Có tờ đang xử lý — sẽ được huỷ an toàn (không để tờ treo).</div>' : ''}
        <div style="margin-bottom:10px">Đã có <b>${nScans}</b> phiếu quét xong từ ${list.length > 1 ? 'các file này' : 'file này'}. Dữ liệu xe đã ghi lên Google Sheet sẽ <b>không</b> bị đụng tới.</div>
        <div style="display:flex;flex-direction:column;gap:8px">
          <button type="button" data-m="queue" class="btn btn-secondary">(a) Chỉ xoá khỏi hàng đợi — GIỮ ${nScans} phiếu đã quét</button>
          ${nScans ? `<button type="button" data-m="scans" class="btn btn-secondary" style="border-color:#c0392b;color:#c0392b">(b) Xoá luôn ${nScans} phiếu đã quét từ ${list.length > 1 ? 'các file này' : 'file này'}</button>` : ''}
          <button type="button" data-m="" class="btn btn-ghost">Huỷ</button>
        </div></div>`;
      ov.addEventListener('click', (ev) => {
        const b = ev.target.closest('button[data-m]');
        if (!b && ev.target !== ov) return;
        ov.remove(); res(b ? (b.dataset.m || null) : null);
      });
      document.body.appendChild(ov);
    });
  }

  async function removeEntries(list) {
    list = (list || []).filter(e => e && !e.removed);
    if (!list.length) return;
    let n0 = 0;
    for (const e of list) n0 += (await entryScanIds(e)).length;
    const running = list.some(e => e.jobs && e.jobs.some(j => j.status === 'run'));
    const mode = await askRemoveMode(list, n0, running);
    if (!mode) return;
    if (mode === 'scans' && !confirm(`XÁC NHẬN: xoá vĩnh viễn ${n0} phiếu đã quét (ảnh + mục so sánh, cả bản Drive nếu có)?\nKhông thể hoàn lại. Dữ liệu xe trên Google Sheet vẫn giữ nguyên.`)) return;
    let delOk = 0, delFail = 0, failMsg = '';
    for (const e of list) {
      e.removed = true;   // báo cho worker/runQueueInner bỏ qua file này ngay
      for (const j of (e.jobs || [])) if (j.status === 'run' && j._ctrl) { try { j._ctrl.abort('user'); } catch (x) { /* bỏ qua */ } }
      const t0 = Date.now();
      while (e.jobs && e.jobs.some(j => j.status === 'run') && Date.now() - t0 < 60000) await sleep(150);   // chờ tờ đang chạy huỷ xong
      const ids = mode === 'scans' ? await entryScanIds(e) : [];
      if (e.doc) { try { e.doc.destroy(); } catch (x) { /* bỏ qua */ } e.doc = null; }
      if (e.persisting) { try { await e.persisting; } catch (x) { /* bỏ qua */ } }
      await deleteEntryRecords(e); e.dbId = null;   // bản ghi hàng đợi + file gốc trong IndexedDB
      for (const j of (e.jobs || [])) { const r = document.getElementById('scan-job-' + j.id); if (r) r.remove(); }
      if (e.rowEl) e.rowEl.remove();
      Q.entries = Q.entries.filter(x => x !== e);
      if (Q.finished) Q.finished.delete(e);
      const SS = getStore(), SR = getReview();
      for (const id of ids) {
        try {
          if (SS && SS.removeScan) await SS.removeScan(id);
          else if (SR && SR.purgeScanLocal) await SR.purgeScanLocal(id);
          else throw new Error('Thiếu ScanStore.removeScan / ScanReview.purgeScanLocal');
          delOk++;
        } catch (x) { delFail++; failMsg = (x && x.message) || String(x); }
      }
      dbgLog(`🗑 Đã xoá file "${e.name}" khỏi hàng đợi` + (mode === 'scans' ? ` (xoá ${ids.length} phiếu đã quét)` : ' (giữ các phiếu đã quét)'), 'warn');
    }
    updateAll(); refreshScanCount();
    toast(mode === 'scans' ? `Đã xoá ${list.length} file + ${delOk} phiếu` + (delFail ? `; ${delFail} phiếu xoá lỗi: ${failMsg}` : '') + '.' : `Đã xoá ${list.length} file khỏi hàng đợi (giữ các phiếu đã quét).`, !!delFail);
  }

  // dir = +1 ưu tiên (lên đầu) · -1 hạ (xuống cuối). Lưu bền qua saveEntryMeta; chỉ ảnh hưởng tờ kế tiếp.
  async function setPriority(list, dir) {
    list = (list || []).filter(e => e && !e.removed);
    if (!list.length) return;
    const others = Q.entries.filter(x => !x.removed && !list.includes(x));
    const base = others.length ? others.map(entryPrio) : [0];
    for (const e of list) e.priority = dir > 0 ? Math.max(entryPrio(e), Math.max(...base) + 1) : Math.min(entryPrio(e), Math.min(...base) - 1);
    for (const e of list) { renderEntryRow(e); if (e.dbId) await saveEntryMeta(e); }
    reorderQueueRows(); updateAll();
    if (Q.running) dbgLog('Đổi ưu tiên: áp dụng từ tờ kế tiếp (tờ đang gọi Gemini vẫn chạy xong).', 'ok');
  }

  function reorderQueueRows() {
    const body = $('#scanQueueBody'); if (!body) return;
    const sorted = Q.entries.map((e, i) => ({ e, i })).sort((a, b) => entryPrio(b.e) - entryPrio(a.e) || a.i - b.i).map(x => x.e);
    for (const e of sorted) {
      const rows = [e.rowEl, ...(e.jobs || []).map(j => document.getElementById('scan-job-' + j.id))].filter(Boolean);
      rows.forEach(r => body.appendChild(r));
    }
  }

  function bindQueueManage() {
    const body = $('#scanQueueBody'); if (!body || body.dataset.qManage) return;
    body.dataset.qManage = '1';
    if (!$('#scanQueueTools')) {
      const bar = document.createElement('div'); bar.id = 'scanQueueTools'; bar.className = 'hint'; bar.style.cssText = 'margin:6px 0;display:flex;flex-wrap:wrap;gap:6px;align-items:center';
      bar.innerHTML = `<label><input type="checkbox" id="scanQSelAll"> Chọn tất cả file</label>
        <button type="button" class="btn btn-ghost btn-sm" id="btnScanQDel">🗑 Xoá file đã chọn</button>
        <button type="button" class="btn btn-ghost btn-sm" id="btnScanQUp">⬆ Ưu tiên chạy trước</button>
        <button type="button" class="btn btn-ghost btn-sm" id="btnScanQDown">⬇ Hạ ưu tiên</button>`;
      (body.closest('table') || body).insertAdjacentElement('beforebegin', bar);
    }
    const sel = () => Q.entries.filter(e => e.sel && !e.removed);
    const find = (el) => Q.entries.find(x => x.id === parseInt(el.dataset.eid, 10));
    body.addEventListener('click', (ev) => {
      const b = ev.target.closest('[data-q-act]'); if (!b) return;
      ev.stopPropagation();
      const e = find(b); if (!e) return;
      const act = b.dataset.qAct;
      if (act === 'del') removeEntries([e]); else setPriority([e], act === 'up' ? 1 : -1);
    });
    body.addEventListener('change', (ev) => { const c = ev.target.closest('[data-q-sel]'); if (!c) return; const e = find(c); if (e) e.sel = c.checked; });
    $('#scanQSelAll').addEventListener('change', (ev) => { Q.entries.forEach(e => { e.sel = ev.target.checked; renderEntryRow(e); }); });
    $('#btnScanQDel').addEventListener('click', () => { const l = sel(); if (!l.length) { toast('Chưa chọn file nào.', true); return; } removeEntries(l); });
    $('#btnScanQUp').addEventListener('click', () => { const l = sel(); if (!l.length) { toast('Chưa chọn file nào.', true); return; } setPriority(l, 1); });
    $('#btnScanQDown').addEventListener('click', () => { const l = sel(); if (!l.length) { toast('Chưa chọn file nào.', true); return; } setPriority(l, -1); });
  }

  /* ---- Thêm file vào hàng đợi ---- */
  function addFiles(fileList) {
    const files = Array.from(fileList || []);
    const pdfs = files.filter(isPdfFile);
    const imgs = files.filter(f => !isPdfFile(f) && isImageFile(f)).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    const bad = files.filter(f => !isPdfFile(f) && !isImageFile(f));
    const ppsNow = ($('#scanPpsAuto') && $('#scanPpsAuto').checked) ? 'auto' : clampPps($('#scanPagesPerSheet').value);   /*QP:Q2-6*/
    const readPg = (sel) => {
      /*PV2-A*/
      const autoEl = $('#scanPpsAuto');
      if (autoEl && autoEl.checked && sel === '#scanPagesPerSheet') return 'auto';
      const v = parseInt(($(sel) || {}).value, 10);
      return Number.isFinite(v) && v > 0 ? v : 0;
    };
    const pageFrom = readPg('#scanPageFrom'), pageTo = readPg('#scanPageTo');
    if (pdfs.length && pageFrom && pageTo && pageFrom > pageTo) { toast(`Khoảng trang không hợp lệ: từ trang ${pageFrom} lớn hơn đến trang ${pageTo}.`, true); return; }
    if (bad.length) toast(`Bỏ qua ${bad.length} file không hỗ trợ: ${bad.slice(0, 3).map(f => f.name).join(', ')}`, true);
    const mk = (type, name, fs) => {
      const e = { id: ++Q.seq, dbId: uid(), order: Date.now() + Q.seq / 1000, createdAt: Date.now(), type, name, files: fs, status: 'wait', jobs: null, doc: null, error: '', pps: ppsNow, savedState: null, priority: 0 /*AI2:P1-3*/ };
      if (type === 'pdf') { e.pageFrom = pageFrom; e.pageTo = pageTo; }
      Q.entries.push(e);
      renderEntryRow(e);
      // Lưu file gốc + trạng thái vào IndexedDB (chạy ngầm). runQueue sẽ chờ e.persisting trước khi xử lý entry này.
      e.persisting = saveEntryFiles(e).then(ok => { if (ok) return saveEntryMeta(e); e.dbId = null; }).finally(() => { e.persisting = null; });
    };
    pdfs.forEach(f => mk('pdf', f.name, [f]));
    if (imgs.length) mk('img', imgs.length === 1 ? imgs[0].name : `${imgs.length} ảnh (${imgs[0].name} …)`, imgs);
    if (pdfs.length || imgs.length) dbgLog(`Đã thêm ${pdfs.length} PDF + ${imgs.length} ảnh vào hàng đợi.`);
    updateAll();
  }

  /* ---- Hiển thị ---- */
  const STATUS_LABEL = { wait: 'Chờ', run: '⏳ Đang xử lý', done: '✅ Xong', dup: '♻️ Trùng — bỏ qua', error: '❌ Lỗi' };

  function ensureRow(id, entry, isFile) {
    let tr = document.getElementById(id);
    if (tr) return tr;
    tr = document.createElement('tr');
    tr.id = id;
    if (isFile) tr.className = 'scan-row-file';
    const body = $('#scanQueueBody');
    // Chèn ngay SAU hàng cuối của entry (để tờ của file nào nằm dưới file đó)
    const anchor = isFile ? null : (entry.tail || entry.rowEl);
    if (anchor && anchor.nextSibling) body.insertBefore(tr, anchor.nextSibling); else body.appendChild(tr);
    if (isFile) entry.rowEl = tr;
    entry.tail = tr;
    return tr;
  }
  function renderEntryRow(e) {
    if (e.removed) return;   /*AI2:P1-11*/
    const tr = ensureRow('scan-entry-' + e.id, e, true);
    const n = e.jobs ? e.jobs.length : (e.total || null);
    // Entry khôi phục chưa mở lại: hiện số tờ đã xong từ lần trước (đọc từ trạng thái đã lưu)
    const doneSaved = (!e.jobs && e.savedState) ? e.savedState.filter(s => s.s === 'done' || s.s === 'dup').length : 0;
    const errSaved = (!e.jobs && e.savedState) ? e.savedState.filter(s => s.s === 'error').length : 0;
    const st = { wait: 'Chờ xử lý' + (doneSaved ? ` (đã xong ${doneSaved} tờ từ lần trước — sẽ chạy tiếp)` : (e.restored ? ' (khôi phục từ lần trước)' : '')), run: '⏳ Đang mở/xử lý', done: '✅ Hoàn tất', partial: '⚠️ Xong (có tờ lỗi' + (errSaved ? ': ' + errSaved : '') + (doneSaved ? ', ' + doneSaved + ' tờ đã xong' : '') + ') — bấm «Thử lại tờ lỗi»', error: '❌ Không mở được' }[e.status] || e.status;
    const rng = (e.type === 'pdf' && (e.pageFrom || e.pageTo)) ? ` · trang ${e.pageFrom || 1}–${e.pageTo || 'cuối'}` : '';
    const fcs = (e.pps && e.pps !== 2) ? ` · ${e.pps} mặt/phiếu` : '';
    const pr = entryPrio(e), prTxt = pr > 0 ? ' · <b class="scan-prio-hi">⭐ ưu tiên' + (pr > 1 ? ' ' + pr : '') + '</b>' : (pr < 0 ? ' · <span class="scan-prio-lo">↓ thấp</span>' : '');   /*AI2:P1-10*/
    const acts = `<span class="scan-q-acts" style="float:right;white-space:nowrap"><button type="button" class="btn btn-ghost btn-sm" data-q-act="up" data-eid="${e.id}" title="Ưu tiên chạy trước">⬆ Ưu tiên chạy trước</button> <button type="button" class="btn btn-ghost btn-sm" data-q-act="down" data-eid="${e.id}" title="Hạ ưu tiên">⬇ Hạ ưu tiên</button> <button type="button" class="btn btn-ghost btn-sm" data-q-act="del" data-eid="${e.id}" title="Xoá file này khỏi hàng đợi">🗑 Xoá file này</button></span>`;
    tr.innerHTML = `<td colspan="6"><input type="checkbox" data-q-sel data-eid="${e.id}" ${e.sel ? 'checked' : ''} title="Chọn để xoá / ưu tiên hàng loạt"> ${acts}${e.type === 'pdf' ? '📄' : '🖼️'} <b>${escapeHtml(e.name)}</b>${rng}${fcs}${prTxt}${n != null ? ` · ${n} tờ` : ''} — ${st}${e.error ? ' · ' + escapeHtml(e.error) : ''}</td>`;
  }
  function renderJobRow(job) {
    if (job.entry && job.entry.removed) return;   /*AI2:P1-12*/
    const tr = ensureRow('scan-job-' + job.id, job.entry, false);
    tr.className = 'scan-row-' + job.status;
    const x = job.extracted;
    const plates = x ? x.bienSo.map(p => {
      const m = job.match && job.match.find(mm => mm.bienSo === p);
      const cls = !job.match ? '' : (m && m.found ? 'ok' : 'miss');
      return `<span class="scan-plate ${cls}" title="${!job.match ? 'Chưa tải DS xe' : (cls === 'ok' ? 'Khớp danh sách xe' : 'KHÔNG có trong DS — phiếu lạ / cần bổ sung')}">${escapeHtml(p)}</span>`;
    }).join(' ') : '';
    const tt = x ? x.tinhTrang.map(t => TINH_TRANG_LABEL[t] || t).join(' / ') : '';
    const err = job.error ? ` title="${escapeHtml(job.error)}"` : '';
    tr.dataset.job = job.id;
    tr.innerHTML = `<td>${job.id}</td><td>${escapeHtml(job.label)}<div class="hint">${escapeHtml(job.pagesDesc)}</div></td>
      <td>${plates || '<span class="hint">—</span>'}</td><td>${x ? escapeHtml(x.chuHo) : ''}</td><td>${escapeHtml(tt)}</td>
      <td${err}>${STATUS_LABEL[job.status]}${job.status === 'error' || (job.status === 'wait' && job.error) ? '<div class="hint">' + escapeHtml(job.error.slice(0, 80)) + '</div>' : ''}</td>`;
  }

  function updateAll() {
    const jobs = allJobs();
    const cnt = (s) => jobs.filter(j => j.status === s).length;
    const done = cnt('done'), dup = cnt('dup'), err = cnt('error');
    const finished = done + dup + err;
    // Entry khôi phục từ lần trước chưa mở lại: tờ lỗi đã lưu vẫn phải bấm «Thử lại tờ lỗi» được
    const savedErr = Q.entries.reduce((n, e) => n + (!e.jobs && e.savedState ? e.savedState.filter(x => x.s === 'error').length : 0), 0);
    const unopened = Q.entries.filter(e => !e.jobs && e.status !== 'error').length;
    // Thanh tiến độ (chỉ biết tổng số tờ của các file đã mở)
    $('#scanProgressBar').style.width = (jobs.length ? Math.round(finished / jobs.length * 100) : 0) + '%';
    $('#scanProgressText').textContent = jobs.length || unopened
      ? `${finished}/${jobs.length} tờ` + (unopened ? ` · còn ${unopened} file chưa mở` : '') + (Q.running ? (Q.paused ? ' · đang dừng sau tờ này…' : ' · đang chạy') : (Q.paused ? ' · tạm dừng' : ''))
      : 'Chưa có file trong hàng đợi';
    // Báo cáo tổng
    let khop = 0, miss = 0;
    for (const j of jobs) if (j.match) for (const m of j.match) (m.found ? khop++ : miss++);
    $('#scanSummary').innerHTML = `Xong <b>${done}</b> · trùng <b>${dup}</b> · lỗi <b class="${err ? 'scan-bad' : ''}">${err}</b> · biển khớp DS <b>${khop}</b> · phiếu lạ (chưa có trong DS) <b class="${miss ? 'scan-warn' : ''}">${miss}</b>`;
    // Nút
    const hasWork = jobs.some(j => j.status === 'wait') || unopened > 0;
    $('#btnScanStart').disabled = Q.running || !hasWork;
    $('#btnScanStart').textContent = (finished || Q.paused) ? '▶ Tiếp tục' : '▶ Bắt đầu';
    $('#btnScanPause').disabled = !Q.running || Q.paused;
    $('#btnScanStop').disabled = !Q.running;
    $('#btnScanRetry').disabled = Q.running || !(err || savedErr);
    $('#btnScanClearQueue').disabled = Q.running || !Q.entries.length;
    // Chip trạng thái trên thanh đầu trang: đóng cửa sổ Quét phiếu vẫn thấy tiến độ, bấm để mở lại.
    const chip = $('#scanBgChip');
    if (chip) {
      const show = Q.running || Q.paused;
      chip.classList.toggle('hidden', !show);
      if (show) chip.textContent = `📷 Đang quét ${finished}/${jobs.length || '?'}${Q.paused ? ' (tạm dừng)' : ''}`;
    }
  }

  function showJobJson(jobId) {
    const job = allJobs().find(j => j.id === jobId);
    if (!job) return;
    $('#scanJsonRaw').textContent = job.json ? JSON.stringify(job.json, null, 2) : (job.extracted ? JSON.stringify(job.extracted, null, 2) : (job.error || '(chưa có dữ liệu)'));
  }

  async function refreshScanCount() {
    try { $('#scanDbCount').textContent = (await dbCount(ST_SCANS)) + ' bản ghi scan trong DB'; }
    catch (e) { $('#scanDbCount').textContent = 'DB lỗi: ' + e.message; }
  }

  function bindScanUI() {
    $('#btnScan').addEventListener('click', async () => {
      openModal('scanModal');
      const st = await loadSettings();
      { /*QP:Q2-7*/ // đồng bộ ô tick «Tự động» và ô chọn số mặt theo cài đặt đã lưu (trước đây gán 'auto' vào <select> → rỗng)
        const autoEl = $('#scanPpsAuto'), ppsEl = $('#scanPagesPerSheet'), cp = clampPps(st.pagesPerSheet), isAuto = cp === 'auto';
        if (autoEl) autoEl.checked = isAuto;
        if (ppsEl) {
          const v = String(isAuto ? 2 : cp);
          if (![...ppsEl.options].some(o => o.value === v)) ppsEl.add(new Option(v + ' mặt / phiếu', v));
          ppsEl.value = v; ppsEl.disabled = isAuto;
        }
      }
      $('#chkScanSkipDup').checked = !!st.skipDuplicates;
      renderKeyList(); refreshScanCount(); updateAll();
    });
    $('#scanOpenSettings').addEventListener('click', () => { closeModal('scanModal'); $('#btnSettings').click(); });

    // Chọn file + kéo thả
    $('#scanFiles').addEventListener('change', (e) => { addFiles(e.target.files); e.target.value = ''; });
    const drop = $('#scanDrop');
    ['dragenter', 'dragover'].forEach(ev => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('drag'); }));
    ['dragleave', 'drop'].forEach(ev => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove('drag'); }));
    drop.addEventListener('drop', (e) => addFiles(e.dataTransfer.files));

    // Tuỳ chọn (lưu ngay)
    $('#scanPagesPerSheet').addEventListener('change', async (e) => {
      const st = await loadSettings(); st.pagesPerSheet = clampPps(e.target.value); await saveSettings(st);
      toast('Áp dụng cho file thêm vào hàng đợi từ giờ (file đã thêm giữ nguyên số mặt/phiếu và khoảng trang).');
    });
    $('#chkScanSkipDup').addEventListener('change', async (e) => {
      const st = await loadSettings(); st.skipDuplicates = e.target.checked; await saveSettings(st);
    });

    // Điều khiển hàng đợi
    // Người dùng chủ động bấm Bắt đầu/Tiếp tục -> xóa cờ «đã tạm dừng» (mở lại web sẽ tự chạy tiếp); bấm Tạm dừng/Dừng -> đặt cờ (mở lại web KHÔNG tự chạy)
    $('#btnScanStart').addEventListener('click', () => { setUserPaused(false); runQueue(); });
    $('#btnScanPause').addEventListener('click', () => { setUserPaused(true); Q.paused = true; dbgLog('Sẽ tạm dừng sau khi xong tờ đang xử lý.', 'warn'); updateAll(); });
    $('#btnScanStop').addEventListener('click', () => { setUserPaused(true); Q.paused = true; for (const c of [...Q.aborts]) { try { c.abort('user'); } catch (x) { /* bỏ qua */ } } });   // hủy MỌI tờ đang chạy (Q.abort cũ không còn tồn tại)
    $('#btnScanRetry').addEventListener('click', () => {
      // Đưa các tờ lỗi về trạng thái chờ rồi chạy lại
      for (const j of allJobs()) if (j.status === 'error') { j.status = 'wait'; j.error = ''; renderJobRow(j); }
      for (const e of Q.entries) {
        if (!e.jobs && e.savedState) e.savedState.forEach(x => { if (x.s === 'error') { x.s = 'wait'; x.e = ''; } });   // entry chưa mở: đưa tờ lỗi đã lưu về chờ
        if (e.status === 'partial') { e.status = 'wait'; renderEntryRow(e); if (e.dbId) saveEntryMeta(e); }
      }
      setUserPaused(false); runQueue();
    });
    $('#btnScanClearQueue').addEventListener('click', async () => {
      if (!confirm('Xóa hàng đợi hiện tại? (Phiếu đã quét xong trong DB vẫn giữ nguyên; file chưa quét xong sẽ bị bỏ — phải upload lại nếu cần)')) return;
      Q.entries.forEach(e => { if (e.doc) { try { e.doc.destroy(); } catch (x) { /* bỏ qua */ } } });
      for (const e of Q.entries) await deleteEntryRecords(e);   // xóa cả file + tiến độ đã lưu, để lần mở sau không khôi phục lại
      Q.entries = []; Q.paused = false; setUserPaused(false); $('#scanQueueBody').innerHTML = ''; updateAll();
    });

    $('#scanQueueBody').addEventListener('click', (e) => {
      const tr = e.target.closest('tr[data-job]');
      if (tr) showJobJson(parseInt(tr.dataset.job, 10));
    });
    $('#btnScanCopyJson').addEventListener('click', () => {
      const t = $('#scanJsonRaw').textContent;
      if (!t) return;
      navigator.clipboard.writeText(t).then(() => toast('Đã copy JSON.'), () => toast('Không copy được.', true));
    });
    $('#btnScanClearLog').addEventListener('click', () => { $('#scanLog').innerHTML = ''; });
    $('#btnScanDeleteTests').addEventListener('click', async () => {
      if (!confirm('Xóa các bản ghi scan thử từ Sprint 1 (isTest) trong DB?')) return;
      const all = await dbGetAll(ST_SCANS);
      for (const r of all) if (r.isTest) await dbDelete(ST_SCANS, r.id);
      toast('Đã xóa dữ liệu thử.'); refreshScanCount();
    });
    bindQueueManage();   /*AI2:P1-14*/
    // Cảnh báo khi đang chạy mà đóng tab
    window.addEventListener('beforeunload', (e) => { if (Q.running) { e.preventDefault(); e.returnValue = ''; } });
  }

  /* ---------------------------- 8b. KHÔI PHỤC HÀNG ĐỢI + TỰ CHẠY TIẾP ---------------------------- */
  const AUTO_BACKOFF_MS = 5 * 60000;   // hàng đợi tự dừng do hết quota/không key: 5 phút sau mới tự thử lại (tránh gọi liên tục)
  const AUTO_WAIT_DS_MS = 90000;       // chờ tối đa 90s cho danh sách xe (Google Sheet) tải xong để đối sánh biển số; quá hạn vẫn chạy (chỉ OCR)
  const bootAt = Date.now();
  let autoBlockedUntil = 0;

  // Đọc lại các entry đã lưu (file + trạng thái từng tờ) và dựng lại hàng đợi trên giao diện. Dọn bản ghi mồ côi (thiếu file hoặc thiếu trạng thái).
  async function restoreQueue() {
    let all = [];
    try { all = (await dbGetAll(ST_QUEUE)) || []; } catch (x) { console.warn('[scan] không đọc được hàng đợi đã lưu', x); return 0; }
    const metas = all.filter(r => r.kind === 'meta'), filesBy = new Map(all.filter(r => r.kind === 'files').map(r => [r.id, r.files]));
    for (const r of all) {   // mồ côi: file không có meta, hoặc meta không có file -> không dùng được, xóa
      const base = r.kind === 'files' ? r.id.replace(/:files$/, '') : r.id;
      if (r.kind === 'files' ? !metas.some(m => m.id === base) : !(filesBy.get(r.id + ':files') || []).length) { try { await dbDelete(ST_QUEUE, r.id); } catch (x) { /* bỏ qua */ } }
    }
    let nEntries = 0, nLeft = 0;
    for (const m of metas.sort((a, b) => (a.seq || 0) - (b.seq || 0))) {
      const files = filesBy.get(m.id + ':files'); if (!files || !files.length) continue;
      const st = m.jobState || [], left = m.total ? st.filter(s => s.s === 'wait' || !s.s).length + Math.max(0, m.total - st.length) : -1;   // -1: chưa mở file, chưa biết số tờ
      const e = { id: ++Q.seq, dbId: m.id, order: m.seq, createdAt: m.createdAt, type: m.type, name: m.name, files, jobs: null, doc: null, error: '', pps: m.pps || 0, segGroups: m.segGroups || null, pageFrom: m.pageFrom || 0, pageTo: m.pageTo || 0,
        savedState: st, total: m.total || 0, priority: Number(m.priority) || 0 /*AI2:P1-2*/, status: (m.status === 'error' || m.status === 'partial') ? m.status : 'wait', restored: true };
      Q.entries.push(e); renderEntryRow(e); nEntries++; nLeft += left < 0 ? 1 : left;
    }
    if (nEntries) { dbgLog(`♻️ Khôi phục hàng đợi quét từ lần trước: ${nEntries} file${nLeft ? ', còn việc dang dở' : ''}.`, 'ok'); updateAll(); }
    return nEntries;
  }

  // Có việc để chạy tiếp không? (entry chưa xong, không phải lỗi/đã xong có tờ lỗi)
  const hasResumableWork = () => Q.entries.some(e => e.status === 'wait' || (e.jobs && e.jobs.some(j => j.status === 'wait')));

  // Tự chạy tiếp khi ĐỦ ĐIỀU KIỆN: có việc dang dở · người dùng không chủ động tạm dừng · có mạng · có key Gemini dùng được · danh sách xe đã tải (hoặc đã chờ đủ lâu)
  async function maybeAutoResume() {
    try {
      if (Q.running || getUserPaused() || !hasResumableWork() || Date.now() < autoBlockedUntil) return;
      if (navigator.onLine === false) return;
      const keys = await listKeys();
      if (!keys.some(k => k.enabled && k.status !== 'invalid')) return;
      const dsReady = typeof state !== 'undefined' && state.rawData && state.rawData.length;
      if (!dsReady && Date.now() - bootAt < AUTO_WAIT_DS_MS) return;
      dbgLog('▶ Tự chạy tiếp hàng đợi quét còn dang dở…', 'ok');
      await runQueue(true);
      if (Q.paused && !getUserPaused()) autoBlockedUntil = Date.now() + AUTO_BACKOFF_MS;   // tự dừng do hết quota/key -> nghỉ rồi mới thử lại
    } catch (x) { console.warn('[scan] tự chạy tiếp lỗi', x); }
  }

  /* ---------------------------- 9. KHỞI TẠO ---------------------------- */
  function init() {
    bindSettingsUI();
    bindScanUI();
    renderKeyList();
    updateAll();
    // Khôi phục hàng đợi dang dở từ lần trước rồi tự chạy tiếp khi đủ điều kiện (mở web / có mạng lại / quay lại tab / định kỳ 30 giây)
    restoreQueue().then(() => maybeAutoResume());
    window.addEventListener('online', () => { autoBlockedUntil = 0; maybeAutoResume(); });
    document.addEventListener('visibilitychange', () => { if (!document.hidden) maybeAutoResume(); });
    setInterval(maybeAutoResume, 30000);
    // Xin trình duyệt giữ dữ liệu bền vững (tránh bị dọn khi đầy ổ đĩa) — ảnh scan là dữ liệu quan trọng.
    if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  }
  init();

  // API công khai cho Sprint 3+ (đối sánh đầy đủ, xem phiếu theo xe...)
  return {
    db: { openDb, tx, dbGetAll, dbGet, dbPut, dbDelete, dbCount, ST_SCANS, ST_KEYS, ST_ITEMS, ST_LINKS, ST_QUEUE },
    on, emit, yieldToUi,
    keys: { listKeys, addKey, patchKey, removeKey, testKey, refreshUi: () => { renderKeyList(); notifyKeysChanged(); } },   // refreshUi: scan-store.js gọi sau khi nhập key từ kho khóa
    settings: { loadSettings, saveSettings, modelChain, DEFAULT_MODEL, DEFAULT_FALLBACK_MODELS },
    models: { resetState: resetModelState, renderStatus: renderModelStatus },
    prepareImageFile, openPdf, renderPdfPage, analyzeSheet, geminiGenerate, normalizeBienSo, normalizeCccd, sha256Hex, uid,
    TINH_TRANG_LABEL,
    autoSegmentPages, pageBytesCap, MAX_IMG_BYTES,   /*QP:Q5-0*/ // dùng cho scan-audit.js
    isBusy: () => !!Q.running,   // hàng đợi quét của người dùng đang chạy? (AI kiểm lại dùng để nhường)
  };
})();