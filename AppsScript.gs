/**
 * ============================================================================
 *  AppsScript.gs — Backend đồng bộ 2 chiều cho "Quản lý Phương tiện & Bản cam kết"
 * ============================================================================
 *  CÁCH DÙNG:
 *  1. Mở Google Sheet chứa dữ liệu xe.
 *  2. Menu: Tiện ích mở rộng (Extensions) → Apps Script.
 *  3. Xoá hết code mẫu (myFunction...) và dán TOÀN BỘ nội dung file này vào.
 *  4. Sửa hằng số SHEET_NAME bên dưới cho đúng tên tab (sheet) chứa dữ liệu.
 *  5. Bấm "Triển khai" (Deploy) → "Triển khai mới" (New deployment).
 *     - Loại (Select type): Ứng dụng web (Web app)
 *     - Thực thi với quyền của (Execute as): Tôi (Me)
 *     - Người có quyền truy cập (Who has access): Bất kỳ ai (Anyone)
 *  6. Bấm Deploy, cấp quyền (Authorize) khi được hỏi.
 *  7. Copy URL dạng: https://script.google.com/macros/s/XXXXXXXXXXXX/exec
 *  8. Dán URL đó vào ô "Apps Script Web App URL" trong ứng dụng web.
 *
 *  LƯU Ý:
 *  - Mỗi khi bạn sửa code này, phải "Quản lý phiên bản triển khai" (Manage
 *    deployments) → Edit → chọn "New version" rồi Deploy lại để URL cập nhật
 *    logic mới (URL /exec giữ nguyên).
 *  - Dòng đầu tiên (Row 1) của sheet PHẢI là tiêu đề cột đúng như trong ứng
 *    dụng, ví dụ: STT | Mã ID | MOTO_ID | Số khung | Số máy | Biển số | ...
 * ============================================================================
 */

const SHEET_NAME = 'Tong hop';          // Đổi tên tab chứa dữ liệu xe cho đúng
const SETTINGS_SHEET_NAME = 'Settings'; // Tab lưu mẫu Bản cam kết (tự tạo nếu chưa có)

/* --------------------------- ĐIỂM VÀO (ENTRY POINTS) --------------------------- */

function doGet(e) {
  try {
    const action = (e && e.parameter && e.parameter.action) || 'read';
    // Báo cáo C08: đọc nguyên 1 sheet theo tên (vd 'DL PC08 do'). Chỉ đọc, không ghi.
    if (action === 'readSheet') return c08ReadSheetResponse_(e.parameter.sheet);
    if (action === 'read') return readData_();
    if (action === 'settings') return readSettings_();
    // ĐƯỜNG GHI DỰ PHÒNG QUA GET: web gửi ?action=updateRow&data=<JSON>. doGet là hàm DUY NHẤT nên không bị doPost trùng tên che mất.
    if (action === 'updateRow' || action === 'appendRow' || action === 'saveSettings' || action === 'urPing' || action === 'readRow') {
      if (typeof ur_handleGet_ === 'function') return jsonResponse_(ur_handleGet_(e.parameter));   // bản mới (AppsScript_UpdateRow.gs bản 10)
      const body = JSON.parse((e.parameter && e.parameter.data) || '{}');                          // chưa có file mới: dùng hàm cũ ngay trong file này
      if (action === 'updateRow') return updateRow_(body);
      if (action === 'appendRow') return appendRow_(body);
      if (action === 'saveSettings') return saveSettings_(body);
      if (action === 'readRow') return jsonResponse_({ ok: false, error: 'Unknown GET action: readRow' });   // chưa có AppsScript_UpdateRow.gs mới: web tự đọc cả Sheet
      return jsonResponse_({ ok: true, urVersion: 0 });
    }
    return jsonResponse_({ ok: false, error: 'Unknown GET action: ' + action });
  } catch (err) {
    return jsonResponse_({ ok: false, error: String(err) });
  }
}

/* ĐÃ ĐỔI TÊN: doPost duy nhất nay nằm ở AppsScript_UpdateRow.gs (dự án chỉ được có 1 doPost). Hàm này giữ lại làm dự phòng. */
function doPostOld1_(e) {
  try {
    const body = JSON.parse((e && e.postData && e.postData.contents) || '{}');
    const action = body.action;
    // Các action của phần Quét phiếu (scanPut, scanOrphanUpsert, scanOrphanDelete...)
    const sr = scanDispatch_(body);
    if (sr) return jsonResponse_(sr);
    if (action === 'updateRow') return updateRow_(body);
    if (action === 'saveSettings') return saveSettings_(body);
    if (action === 'appendRow') return appendRow_(body);
    return jsonResponse_({ ok: false, error: 'Unknown POST action: ' + action });
  } catch (err) {
    return jsonResponse_({ ok: false, error: String(err) });
  }
}

/* --------------------------------- ĐỌC DỮ LIỆU --------------------------------- */

function readData_() {
  const sh = getDataSheet_();
  const values = sh.getDataRange().getValues();
  if (!values.length) return jsonResponse_({ ok: true, headers: [], rows: [] });
  const headers = values.shift();
  return jsonResponse_({ ok: true, headers: headers, rows: values });
}

/* --------------------------------- GHI DỮ LIỆU --------------------------------- */

/**
 * body: {
 *   matchHeader: 'Mã ID',      // tên cột dùng để tìm đúng dòng
 *   matchValue: 'ABC123',      // giá trị cần khớp trong cột đó
 *   updates: { 'Trạng thái xe': 'Còn sử dụng', 'Ghi Chú': '...' }
 * }
 * Nếu cột trong "updates" chưa tồn tại trên Sheet, hàm sẽ TỰ ĐỘNG thêm cột mới
 * (ví dụ cột "Ngày xuất cam kết" dùng để đánh dấu đã xuất Bản cam kết).
 */
function updateRow_(body) {
  const sh = getDataSheet_();
  const range = sh.getDataRange();
  const values = range.getValues();
  const headers = values[0];

  const matchIdx = headers.indexOf(body.matchHeader);
  if (matchIdx === -1) {
    return jsonResponse_({ ok: false, error: 'Không tìm thấy cột khớp trên Sheet: ' + body.matchHeader });
  }

  let rowIndex = -1;
  for (let i = 1; i < values.length; i++) {
    if (String(values[i][matchIdx]).trim() === String(body.matchValue).trim()) { rowIndex = i; break; }
  }
  if (rowIndex === -1) {
    return jsonResponse_({ ok: false, error: 'Không tìm thấy dòng khớp giá trị: ' + body.matchValue });
  }

  const updates = body.updates || {};
  // ---- Cột AV «Trạng thái xe chưa kiểm» luôn nằm ĐÚNG cột AV (số 48) ----
  const AV_HEADER = 'Trạng thái xe chưa kiểm', AV_COL = 48;
  const warns = [];
  if (Object.prototype.hasOwnProperty.call(updates, AV_HEADER)) {
    const at = headers.indexOf(AV_HEADER);
    if (at === -1) {
      const cur = String(headers[AV_COL - 1] == null ? '' : headers[AV_COL - 1]).trim();
      // AV1 đang là tiêu đề KHÁC -> không ghi đè, báo lỗi rõ để web hiện cho người dùng
      if (cur) return jsonResponse_({ ok: false, error: 'Ô AV1 đang là tiêu đề khác («' + cur + '») — không ghi đè. Đổi/xóa tiêu đề đó rồi thử lại.' });
      if (sh.getMaxColumns() < AV_COL) sh.insertColumnsAfter(sh.getMaxColumns(), AV_COL - sh.getMaxColumns());
      sh.getRange(1, AV_COL).setValue(AV_HEADER);
      while (headers.length < AV_COL) headers.push('');
      headers[AV_COL - 1] = AV_HEADER;
    } else if (at !== AV_COL - 1) {
      warns.push('Cột «' + AV_HEADER + '» đang ở cột số ' + (at + 1) + ', không phải AV — vẫn ghi vào cột đó.');
    }
  }
  Object.keys(updates).forEach(function (colName) {
    let colIdx = headers.indexOf(colName);
    if (colIdx === -1) {
      // Cột chưa có trên Sheet -> tự thêm cột mới ở cuối.
      colIdx = headers.length;
      sh.getRange(1, colIdx + 1).setValue(colName);
      headers.push(colName);
    }
    sh.getRange(rowIndex + 1, colIdx + 1).setValue(updates[colName]);
  });

  return jsonResponse_({ ok: true, rowIndex: rowIndex + 1, warning: warns.join('; ') });
}

/** Thêm 1 dòng mới vào cuối Sheet. body: { row: { 'Biển số': '...', ... } } */
function appendRow_(body) {
  const sh = getDataSheet_();
  const headers = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
  const rowData = body.row || {};
  const newRow = headers.map(function (h) { return rowData[h] != null ? rowData[h] : ''; });
  sh.appendRow(newRow);
  return jsonResponse_({ ok: true });
}

/* --------------------------------- CÀI ĐẶT MẪU --------------------------------- */

function readSettings_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sh = ss.getSheetByName(SETTINGS_SHEET_NAME);
  if (!sh) return jsonResponse_({ ok: true, template: null });
  const val = sh.getRange('A1').getValue();
  return jsonResponse_({ ok: true, template: val || null });
}

function saveSettings_(body) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(SETTINGS_SHEET_NAME);
  if (!sh) sh = ss.insertSheet(SETTINGS_SHEET_NAME);
  sh.getRange('A1').setValue(JSON.stringify(body.template || {}));
  return jsonResponse_({ ok: true });
}

/* ------------------------------------ TIỆN ÍCH ---------------------------------- */

function getDataSheet_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const sh = ss.getSheetByName(SHEET_NAME);
  if (!sh) throw new Error('Không tìm thấy tab tên "' + SHEET_NAME + '". Kiểm tra lại hằng số SHEET_NAME.');
  return sh;
}

function jsonResponse_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

/* =========================================================================
   AppsScript_C08Patch.gs — thêm action «readSheet» cho báo cáo C08.
   Cho phép web đọc NGUYÊN 1 sheet bất kỳ theo tên (dùng để đọc "DL PC08 do").
   Chỉ ĐỌC, không ghi gì. Web tự dò dòng tiêu đề + ghép cột nên không cần sửa gì thêm.

   CÁCH GẮN (1 lần):
   1) Dán toàn bộ file này vào cuối dự án Apps Script (không trùng tên hàm nào đang có).
   2) Trong hàm doGet(e) HIỆN CÓ, thêm 1 dòng ĐẦU TIÊN (trước khi xử lý action 'read'):
        if (e && e.parameter && e.parameter.action === 'readSheet') return c08ReadSheetResponse_(e.parameter.sheet);
   3) Triển khai → Quản lý bản triển khai → ✏️ → Phiên bản mới → Triển khai.
   ========================================================================= */

// Chuẩn hoá tên sheet để tìm "gần đúng" (bỏ dấu, viết thường, bỏ khoảng trắng thừa):
// "DL PC08 do" khớp cả "DL PC08 đỏ", "dl pc08 do ".
function c08NormName_(s) {
  return String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/đ/g, 'd').replace(/Đ/g, 'D').toLowerCase().replace(/\s+/g, ' ').trim();
}

// Trả về ContentService JSON: { ok:true, values:[[...],...] } hoặc { ok:false, error }.
// values = toàn bộ vùng dữ liệu, dạng chữ hiển thị (giữ nguyên số 0 đầu của CCCD, số khung...).
function c08ReadSheetResponse_(sheetName) {
  var out;
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var sh = ss.getSheetByName(sheetName);
    if (!sh) {
      var want = c08NormName_(sheetName);
      var all = ss.getSheets();
      for (var i = 0; i < all.length; i++) { if (c08NormName_(all[i].getName()) === want) { sh = all[i]; break; } }
    }
    out = sh ? { ok: true, sheet: sh.getName(), values: sh.getDataRange().getDisplayValues() }
             : { ok: false, error: 'Không thấy sheet: ' + sheetName };
  } catch (err) {
    out = { ok: false, error: String(err) };
  }
  return ContentService.createTextOutput(JSON.stringify(out)).setMimeType(ContentService.MimeType.JSON);
}