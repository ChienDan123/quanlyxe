/* =========================================================================
   QUẢN LÝ PHƯƠNG TIỆN & BẢN CAM KẾT — app.js
   - Kết nối Google Sheet 2 chiều qua Apps Script Web App (đọc + ghi),
     hoặc chế độ CSV công khai (chỉ đọc) làm phương án dự phòng.
   - Bộ lọc cascade multi-select, bảng dữ liệu có phân trang.
   - Panel chi tiết chủ xe với 4 mục đối chiếu (CCCD trùng, tên trùng,
     tên gần đúng - fuzzy, số khung/số máy gần đúng - fuzzy).
   - Tạo Bản cam kết (in/PDF + tải Word), mẫu nội dung có thể tuỳ chỉnh
     và lưu lại (localStorage + đồng bộ Sheet nếu có Apps Script).
   ========================================================================= */

/* ---------------------------- 1. CẤU HÌNH CỘT ---------------------------- */
const FIELD_MAP = [
  { key: 'stt',          header: 'STT' },
  { key: 'maId',         header: 'Mã ID' },
  { key: 'motoId',       header: 'MOTO_ID' },
  { key: 'soKhung',      header: 'Số khung' },
  { key: 'soMay',        header: 'Số máy' },
  { key: 'bienSo',       header: 'Biển số' },
  { key: 'mauBien',      header: 'Màu biển' },
  { key: 'nhanHieu',     header: 'Nhãn hiệu' },
  { key: 'loaiXe',       header: 'Loại xe' },
  { key: 'chuXe',        header: 'Chủ phương tiện' },
  { key: 'cccd',         header: 'Số CCCD/MST' },
  { key: 'diaChi',       header: 'Địa chỉ đăng ký' },
  { key: 'phuongXaMoi',  header: 'Phường/Xã mới (2026)' },
  { key: 'ngayDangKy',   header: 'Ngày đăng ký' },
  { key: 'trangThaiDK',  header: 'Trạng thái ĐK' },
  { key: 'trangThaiXe',  header: 'Trạng thái xe' },
  { key: 'ngayDkDau',    header: 'Ngày ĐK đầu' },
  { key: 'maDiemDK',     header: 'Mã điểm ĐK' },
  { key: 'tenDiemDK',    header: 'Tên điểm ĐK' },
  { key: 'donViQuanLy',  header: 'Đơn vị quản lý' },
  { key: 'soDienThoai',  header: 'Số điện thoại' },
  { key: 'ghiChu',       header: 'Ghi Chú' },
  // Yêu cầu mới: trường "Tình trạng cam kết" nằm GIỮA "Ghi chú" và "Người thực
  // hiện" trên giao diện. Chưa từng có trên Sheet -> updateRow_() trong
  // AppsScript.gs sẽ TỰ ĐỘNG tạo cột mới ở cuối (giống cơ chế đã có sẵn cho
  // "Ghi Chú" / "Người thực hiện"), rơi đúng vào cột Z theo đúng yêu cầu.
  { key: 'tinhTrangCamKet', header: 'Tình trạng cam kết' },
  // Yêu cầu #5: cột "Người thực hiện" — ai đang phụ trách/đã xử lý hồ sơ này.
  // Nếu cột này chưa có trên Sheet, updateRow_() trong AppsScript.gs sẽ TỰ ĐỘNG
  // tạo cột mới (giống hệt cơ chế đã có sẵn cho "Ghi Chú"), không cần sửa Apps Script.
  { key: 'nguoiThucHien', header: 'Người thực hiện' },
  // Module Quét phiếu (scan-review.js): 3 cột mới, TỰ TẠO trên Sheet nếu chưa có (giống các cột trên).
  //  - Phiếu scan: xe này đã có phiếu (nguồn + mã phiếu)
  //  - Kiểm phiếu: 'Đã kiểm' | 'Chưa kiểm'
  //  - Kết quả đối chiếu phiếu: khớp / đã bán chưa sang tên / mất cắp / cần kiểm...
  { key: 'phieuScan',    header: 'Phiếu scan' },
  { key: 'kiemPhieu',    header: 'Kiểm phiếu' },
  { key: 'ketQuaPhieu',  header: 'Kết quả đối chiếu phiếu' },
  { key: 'nguoiKiemPhieu', header: 'Người kiểm phiếu' },   // cột AQ — CHỈ dùng cho màn đối chiếu phiếu scan; tách riêng với «Người thực hiện» (cột AA, Chi tiết chủ phương tiện / bảng chính)
  // Cột AV (số 48): trạng thái kiểm của xe (do scan-review-av.js tính). Apps Script đặt đúng vị trí AV.
  { key: 'trangThaiXeChuaKiem', header: 'Trạng thái xe chưa kiểm' },
];
// Danh sách lựa chọn cho trường "Tình trạng cam kết" (giữa Ghi chú và Người
// thực hiện) — dùng chung cho mọi nơi hiển thị/sửa trường này.
const COMMITMENT_OPTIONS = [
  'Đã ký cam kết', 'Đã lập biên bản hướng dẫn', 'Chưa thu thập',
];
// Giá trị "Tình trạng cam kết" dùng cho bộ lọc "Loại bỏ đã ký cam kết".
const COMMITMENT_SIGNED_VALUE = COMMITMENT_OPTIONS[0];
// Cột dùng để khớp dòng khi ghi ngược về Sheet, theo thứ tự ưu tiên.
const MATCH_KEY_PRIORITY = ['maId', 'motoId', 'bienSo'];
// Tên cột trên Sheet dùng để đánh dấu đã xuất bản cam kết (tự tạo nếu Sheet chưa có).
const EXPORT_FLAG_HEADER = 'Ngày xuất cam kết';
// Cột "Y" trên Sheet (đếm A=cột 0, B=cột 1... nên Y là cột thứ 25, index 24)
// chứa thông tin quan hệ gia đình, dạng: "Cùng gia đình với: <CCCD>|<CCCD>...".
// Không phụ thuộc tên tiêu đề cột: nếu không tìm thấy cột nào có tên chứa
// "gia đình", hệ thống sẽ tự lấy đúng cột theo VỊ TRÍ (cột Y) làm phương án dự phòng.
const FAMILY_COLUMN_INDEX = 24;

// Thêm bộ lọc "Người thực hiện" ở trang chủ: cho phép lọc theo từng người cụ
// thể (kết hợp được nhiều người cùng lúc, giống các bộ lọc khác), kèm tuỳ
// chọn đặc biệt "Chưa có ai thực hiện" (xem UNASSIGNED_FILTER_VALUE bên dưới).
// Bỏ trống bộ lọc (không tick ai) mặc định đã có nghĩa là "Tất cả".
const FILTER_FIELDS = ['bienSo', 'cccd', 'chuXe', 'diaChi', 'trangThaiXe', 'nguoiThucHien', 'chuyenDe'];
const FILTER_LABELS = {
  bienSo: 'Biển số', cccd: 'Số CCCD/MST', chuXe: 'Chủ phương tiện',
  diaChi: 'Địa chỉ / Phường-Xã', trangThaiXe: 'Trạng thái xe',
  nguoiThucHien: 'Người thực hiện', chuyenDe: 'Chuyên đề'
};
// Lọc theo «Chuyên đề»: lấy từ CỘT G (index 6) của sheet «Tong hop». Ưu tiên nhận cột theo TÊN
// (tiêu đề bắt đầu bằng «Chuyên đề…»); không thấy tên thì lấy đúng theo VỊ TRÍ cột G
// (chỉ khi cột G chưa phải một cột hệ thống đã biết) — cùng cách làm với cột «gia đình» (cột Y).
// Trường này CHỈ có ở khối «Lọc theo», không có ở khối «Loại trừ» (xem FILTER_FIELDS_NO_EXCLUDE).
const CHUYENDE_COLUMN_INDEX = 6;
const FILTER_FIELDS_NO_EXCLUDE = ['chuyenDe'];
// Một ô Chuyên đề có thể ghi nhiều chuyên đề, ngăn cách bằng xuống dòng / dấu ; / dấu |.
const CHUYENDE_SPLIT_RE = /[\n;|]+/;
// Giá trị "giả" đại diện cho các dòng CHƯA gán Người thực hiện, dùng trong bộ
// lọc "Người thực hiện" ở trang chủ (không phải giá trị thật trong dữ liệu).
const UNASSIGNED_FILTER_VALUE = '__chua_thuc_hien__';
const UNASSIGNED_FILTER_LABEL = 'Chưa có ai thực hiện';

// Yêu cầu (Cách khớp khi tìm địa chỉ): địa chỉ thường có nhiều cấp ngăn cách
// bởi dấu phẩy (thôn, xã...), có nơi thiếu cấp thôn (VD "Tam Thái, Phú Ninh").
// Chỉ còn 2 CÁCH KHỚP (đã bỏ "Đúng cụm" / "Đúng hoàn toàn" vì gây nhầm lẫn):
//   - "contains": chứa chuỗi ở bất kỳ đâu trong địa chỉ (linh hoạt, mặc định cũ).
//   - "starts_with": CHỈ khớp khi CẢ địa chỉ bắt đầu đúng bằng chuỗi đã gõ
//     (VD gõ "Tam Thái" khớp "Tam Thái, Phú Ninh" nhưng KHÔNG khớp "Khánh
//     Thịnh, Tam Thái, Phú Ninh" vì chuỗi đó không nằm ở đầu địa chỉ).
// Cho phép người dùng CHỦ ĐỘNG chọn 1 trong 2 cách khớp, chỉ áp dụng riêng cho
// ô tìm/lọc của trường "Địa chỉ / Phường-Xã" — không ảnh hưởng các trường khác.
const ADDR_MATCH_MODES = [
  { key: 'contains', label: 'Chứa chuỗi (linh hoạt)', placeholder: 'Gõ để tìm...' },
  { key: 'starts_with', label: 'Bắt đầu bằng', placeholder: 'Gõ đúng phần đầu địa chỉ, VD: Tam Thái' },
];
const ADDR_MATCH_MODE_DEFAULT = 'contains';

// Yêu cầu 2A: danh sách cột cho phép chọn làm tiêu chí sắp xếp (kết hợp nhiều
// tiêu chí cùng lúc). "type: name" -> chỉ so sánh theo TÊN (từ cuối), bỏ qua
// họ và chữ lót. "type: number" -> so sánh dạng số (VD số lượng xe cùng chủ).
const SORT_FIELDS = [
  { key: 'chuXe',       label: 'Tên (chủ phương tiện)', type: 'name' },
  { key: 'bienSo',      label: 'Biển số',               type: 'text' },
  { key: 'soKhung',     label: 'Số khung',               type: 'text' },
  { key: 'soMay',       label: 'Số máy',                 type: 'text' },
  { key: 'nhanHieu',    label: 'Nhãn hiệu',              type: 'text' },
  { key: 'loaiXe',      label: 'Loại xe',                type: 'text' },
  { key: 'diaChi',      label: 'Địa chỉ đăng ký',        type: 'text' },
  { key: 'phuongXaMoi', label: 'Phường/Xã mới',          type: 'text' },
  { key: 'trangThaiXe', label: 'Trạng thái xe',          type: 'text' },
  { key: 'ngayDangKy',  label: 'Ngày đăng ký',           type: 'text' },
  { key: 'soDienThoai', label: 'Số điện thoại',          type: 'text' },
  { key: 'nguoiThucHien', label: 'Người thực hiện',      type: 'text' },
  { key: 'soLuongXe',   label: 'Số lượng xe cùng chủ',   type: 'number' },
  // Mới: 2 tiêu chí sắp xếp bổ sung theo yêu cầu.
  { key: 'cccd',        label: 'CCCD/MST',               type: 'text' },
  { key: 'giaDinh',     label: 'Người cùng gia đình',    type: 'text' },
];

// Yêu cầu #2: danh sách Trạng thái dùng chung cho MỌI nơi cho phép sửa trạng
// thái (ô chọn trên từng dòng ở bảng chính, bảng mini trong panel chi tiết...).
// Mục "Cập nhật hàng loạt" và "Cập nhật cho riêng xe này" (đã có sẵn trong
// index.html) giữ nguyên danh sách tĩnh của chúng để không phá vỡ giao diện cũ.
// Danh sách CHUẨN lấy từ status-norm.js (nhóm chuẩn + «Chưa rõ / Khác»); không còn dựng từ các giá trị đã gặp.
const STATUS_OPTIONS = (typeof StatusNorm !== 'undefined' ? StatusNorm.standardLabels() : [
  'Còn sử dụng', 'Bán không rõ người sử dụng', 'Đã bán phế liệu' , 'Hỏng, đang quản lý' , 'Đã liên hệ', 'Đã xác minh',
  'Chưa liên hệ được', 'Cần xác minh thêm', 'Đã thực hiện thu hồi', 'Đã hoàn thành sang tên',
]);
// Trạng thái được coi là "cần liên hệ lại" cho bộ lọc ở Yêu cầu #6.
const RECONTACT_STATUS = 'Chưa liên hệ được';

// Trạng thái xe do người dùng BỔ SUNG (vd. từ màn So sánh phiếu khi phiếu ghi tình trạng chưa có trong danh sách).
// Lưu cục bộ và nạp lại vào STATUS_OPTIONS mỗi lần mở trang -> ô chọn «Trạng thái xe» ở bảng chính có luôn lựa chọn mới.
const CUSTOM_STATUS_KEY = 'vehicleCustomStatusV1';
function addStatusOption(name) {
  const clean = String(name || '').trim().replace(/\s+/g, ' ');
  if (!clean) return null;
  const same = STATUS_OPTIONS.find(o => o.toLowerCase() === clean.toLowerCase());
  if (same) return same;                                   // đã có (không phân biệt hoa/thường) -> dùng lại bản chuẩn
  // KHÔNG tạo nhóm mới ngầm: nhận ra được nhóm chuẩn thì trả nhãn chuẩn; còn lại trả null (thêm nhóm: nút «Thêm nhóm trạng thái»).
  if (typeof StatusNorm !== 'undefined') { const n = StatusNorm.normalizeStatus(clean); return (n.standard && !n.ambiguous) ? n.label : null; }
  STATUS_OPTIONS.push(clean);
  try {
    const saved = JSON.parse(localStorage.getItem(CUSTOM_STATUS_KEY) || '[]');
    saved.push(clean); localStorage.setItem(CUSTOM_STATUS_KEY, JSON.stringify(saved));
    notifyDataChanged();
  } catch (e) { /* không lưu được thì chỉ có hiệu lực trong phiên này */ }
  return clean;
}
// Dọn biến thể cũ đã bị tự thêm: sao lưu sang khoá _backup rồi xoá, không nạp lại vào danh sách chọn.
try { const _old = localStorage.getItem(CUSTOM_STATUS_KEY); if (_old) { localStorage.setItem(CUSTOM_STATUS_KEY + '_backup', _old); localStorage.removeItem(CUSTOM_STATUS_KEY); } } catch (e) { /* bỏ qua */ }

const NOTES_KEY = 'vehicleNotesV1';
const LAST_URL_KEY = 'vehicleLastSheetCsvUrl';
const GAS_URL_KEY = 'vehicleGasUrl';
// URL Apps Script Web App mặc định — tự động dùng khi mở trang lần đầu / trên
// thiết bị chưa từng kết nối, KHÔNG cần bấm "Kết nối Google Sheet".
// Vẫn có thể đổi URL khác bất cứ lúc nào qua nút "Kết nối Google Sheet".
const DEFAULT_GAS_URL = 'https://script.google.com/macros/s/AKfycbyRbBYByqGMQoLGrKBK2CMZSrDvBbw2epgMjKzMNmUNAsCYZg58gb-Ia47S31R4vCoBPw/exec';
const MODE_KEY = 'vehicleConnectMode'; // 'gas' | 'csv'
const TEMPLATE_KEY = 'vehicleCommitmentTemplateV1';
// Lưu các trường hợp đã được người dùng "Xác nhận xe đúng" ở Mục III, để xe đó
// được coi là thuộc về chủ xe đang xem (chuyển hiển thị lên Mục I) mà KHÔNG
// làm thay đổi Số CCCD/MST gốc đã lưu của chính xe đó.
const CONFIRMED_OWNER_KEY = 'vehicleConfirmedOwnerV1';
// Yêu cầu #5: danh sách "Người thực hiện" — lưu cục bộ trên trình duyệt, cho
// phép thêm người mới và người mới sẽ xuất hiện lại ở các lần mở sau.
const ASSIGNEE_LIST_KEY = 'vehicleAssigneeListV1';
const DEFAULT_ASSIGNEES = ['Nhơn', 'Tiến', 'Tuấn', 'Thuận', 'Thi'];
// Giá trị đặc biệt trong <select> Người thực hiện dùng để mở hộp thoại thêm mới.
const ASSIGNEE_ADD_NEW_VALUE = '__add_new__';
// Yêu cầu (Lưu dữ liệu cục bộ + lọc): key lưu bộ lọc/sắp xếp đang chọn trên
// localStorage (nhẹ, chỉ vài trăm byte -> dùng localStorage là đủ, không cần
// IndexedDB). Dữ liệu XE (nặng, có thể hàng trăm nghìn dòng) dùng IndexedDB —
// xem FILTER_STATE_KEY và IDB_* bên dưới.
const FILTER_STATE_KEY = 'vehicleFilterStateV1';

const DEFAULT_TEMPLATE = {
  kinhGui: 'Kính gửi: Công an xã Chiên Đàn',
  diaDanh: '.......',
  mucI:
`Tôi đã bán/chuyển nhượng/cho/tặng (chuyển quyền sở hữu) các phương tiện có biển số nêu trên cho người khác.
Hiện nay tôi không xác định được thông tin (họ tên, địa chỉ, số điện thoại) của người đã mua hoặc người đang quản lý, sử dụng phương tiện nêu trên.
Tôi xin cam kết kể từ thời điểm chuyển quyền sở hữu phương tiện nêu trên, tôi không còn quyền liên quan đến việc quản lý, sử dụng phương tiện; Đề nghị cơ quan Công an cập nhật trạng thái xe trên hệ thống đăng ký, quản lý phương tiện theo quy định.`,
  mucII:
`Tôi xin xác nhận các các xe có biển số:.....................đã bị hư hỏng không còn hoạt động/bị mất.
Tôi đã được Công an xã hướng dẫn và cam kết sẽ làm thủ tục thu hồi biển số, đăng ký xe theo quy định.`,
  mucIII:
`Tôi xin xác nhận phương tiện nêu trên hiện vẫn thuộc quyền sở hữu và do tôi trực tiếp quản lý, sử dụng; chưa thực hiện việc bán, chuyển nhượng, cho, tặng phương tiện cho bất kỳ tổ chức, cá nhân nào khác.
Tôi cam kết tiếp tục quản lý, sử dụng phương tiện đúng quy định của pháp luật về giao thông đường bộ và các quy định có liên quan.
Trường hợp sau này có thay đổi về tình trạng sở hữu, sử dụng phương tiện (bán, chuyển nhượng, cho, tặng, hư hỏng không còn sử dụng, bị mất...), tôi cam kết sẽ chủ động thông báo và thực hiện đầy đủ thủ tục đăng ký sang tên hoặc thu hồi đăng ký, biển số xe theo đúng quy định của pháp luật.`,
 
   camDoan: 'Tôi cam đoan những nội dung kê khai, cam kết nêu trên là hoàn toàn đúng sự thật. Nếu có nội dung nào không đúng sự thật, tôi xin hoàn toàn chịu trách nhiệm trước pháp luật.'
};

/* ---------------------------- 2. STATE TOÀN CỤC --------------------------- */
const state = {
  rawData: [],
  filters: Object.fromEntries(FILTER_FIELDS.map(f => [f, new Set()])),
  msUI: Object.fromEntries(FILTER_FIELDS.map(f => [f, { search: '', open: false }])),
  // LOẠI TRỪ (exclude): kết quả cuối = (các điều kiện "Lọc theo") TRỪ (các điều
  // kiện loại trừ). Mỗi trường lọc có 1 tập giá trị loại trừ + 1 công tắc bật/tắt.
  excludes: Object.fromEntries(FILTER_FIELDS.map(f => [f, new Set()])),
  excludeOn: Object.fromEntries(FILTER_FIELDS.map(f => [f, true])),
  msUIExclude: Object.fromEntries(FILTER_FIELDS.map(f => [f, { search: '', open: false }])),
  // Yêu cầu (Cách khớp khi tìm địa chỉ): xem ADDR_MATCH_MODES ở trên. Được lưu
  // lại cùng bộ nhớ bộ lọc (xem persistFilterState/restoreFilterState).
  addrMatchMode: ADDR_MATCH_MODE_DEFAULT,
  page: 1,
  pageSize: 50,
  exportSelected: new Set(),
  // Các xe được tích chọn TRONG panel Chi tiết chủ xe (Mục I-V). Chúng được
  // "ghim" để không bị pruneSelectionToRows() tự bỏ chọn khi chúng nằm ngoài
  // bộ lọc trang chủ — chỉ có hiệu lực khi panel còn mở (xem releaseDetailPins()).
  detailPinnedSelection: new Set(),
  lastCsvUrl: null,
  gasUrl: null,
  mode: null, // 'gas' | 'csv'
  commitmentDocs: [],
  template: loadTemplate(),
  // Yêu cầu 2A: danh sách tiêu chí sắp xếp kết hợp, thứ tự = độ ưu tiên.
  // Mỗi phần tử: { field: 'chuXe', dir: 'asc' | 'desc' }.
  sortCriteria: [],
  // Yêu cầu 2B + Yêu cầu #6: các bộ lọc bổ sung (tích chọn).
  // excludeDone / excludeRecontact MẶC ĐỊNH BẬT (true) theo đúng yêu cầu: khi
  // mở trang, tự động loại người "đã thực hiện" và người "cần liên hệ lại".
  extraFilters: { hasPhone: false, multiVehicle: false, excludeDone: true, excludeRecontact: true, excludeSigned: false },
  // Yêu cầu (Lọc nhanh theo Địa bàn cũ): null = không lọc (hiện đầy đủ), hoặc
  // 1 trong các key của QUICK_DIA_BAN_OPTIONS ('tam_dan' | 'tam_thai' | 'phu_thinh').
  quickDiaBan: null,
  // Lọc theo DANH SÁCH BIỂN SỐ dán từ Excel: raw = nội dung đã dán (để hiện lại / lưu lại),
  // keys = tập biển số đã chuẩn hoá (c08IdKey), labels = key -> biển số như người dùng dán.
  plateFilter: { raw: '', keys: new Set(), labels: new Map() },
  // Cache số lượng xe theo từng chủ xe (tính theo CCCD hiệu lực, có tính cả
  // các xe đã được "Xác nhận xe đúng"). Được tính lại mỗi khi dữ liệu thay đổi.
  ownerVehicleCounts: new Map(),
  // Yêu cầu (Đánh dấu đã in): Set các khoá xe (xem rowPrintKey) đã đánh dấu
  // "Đã in" — khởi tạo ngay từ localStorage để còn nguyên qua các lần tải lại.
  printedMarks: loadPrintedMarks(),
};

/* ---------------------------- 3. TIỆN ÍCH CHUNG ---------------------------- */
function $(sel, root = document) { return root.querySelector(sel); }
function $all(sel, root = document) { return Array.from(root.querySelectorAll(sel)); }

function normalizeHeader(s) {
  return (s || '').toString().normalize('NFC').trim().toLowerCase().replace(/\s+/g, ' ');
}
function normalizeName(s) {
  return (s || '').toString().trim().toLowerCase().replace(/\s+/g, ' ');
}
function stripDiacritics(s) {
  return (s || '').toString().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd').replace(/Đ/g, 'D').toLowerCase().trim().replace(/\s+/g, ' ');
}

/* ---- Lọc nhanh theo Địa bàn cũ -------------------------------------------
   Dữ liệu địa chỉ thực tế viết rất đa dạng: "Tam Đàn", "Tam đàn", "T.Đàn",
   "T Đàn", "TĐàn"... Sau khi bỏ dấu + viết thường (stripDiacritics), các biến
   thể trên đều quy về dạng gần giống nhau, nên mỗi địa bàn được nhận diện
   bằng 1 regex duy nhất: tên đầy đủ ("tam") HOẶC chữ viết tắt ("t"), theo sau
   là dấu chấm/khoảng trắng tuỳ ý, rồi đến phần tên riêng ("dan", "thai",...).
   \b (word boundary) ở đầu/cuối đảm bảo không khớp nhầm vào giữa 1 từ khác
   (VD: "phat dan" sẽ KHÔNG bị coi là khớp "t dan" vì "t" ở giữa từ "phat").
   Phú Thịnh: theo yêu cầu, "Tam Vinh" thuộc địa bàn Phú Thịnh cũ nên được
   gộp luôn vào cùng 1 lựa chọn lọc. */
const QUICK_DIA_BAN_OPTIONS = [
  { key: 'tam_dan', label: 'Tam Đàn', patterns: [/\bt(?:am)?\.?\s*dan\b/] },
  { key: 'tam_thai', label: 'Tam Thái', patterns: [/\bt(?:am)?\.?\s*thai\b/] },
  {
    key: 'phu_thinh', label: 'Phú Thịnh',
    patterns: [/\bp(?:hu)?\.?\s*thinh\b/, /\bt(?:am)?\.?\s*vinh\b/],
  },
];
// Kiểm tra 1 dòng xe có thuộc địa bàn cũ `key` hay không — so khớp trên cả
// "Địa chỉ đăng ký" (địa chỉ gốc, ghi theo địa bàn cũ) lẫn "Phường/Xã mới"
// (đề phòng trường hợp dữ liệu ghi tên địa bàn cũ vào cột này).
function rowMatchesQuickDiaBan(row, key) {
  const opt = QUICK_DIA_BAN_OPTIONS.find(o => o.key === key);
  if (!opt) return true;
  const haystack = stripDiacritics(`${row.diaChi || ''} ${row.phuongXaMoi || ''}`);
  return opt.patterns.some(re => re.test(haystack));
}

function uniq(arr) { return Array.from(new Set(arr.filter(v => v && v.trim() !== ''))); }


// TỐI ƯU HIỆU NĂNG (cập nhật hàng loạt nhiều xe): chạy các tác vụ bất đồng bộ
// (VD: ghi từng dòng về Google Sheet) với SỐ LƯỢNG ĐỒNG THỜI GIỚI HẠN thay vì
// hoàn toàn tuần tự (await từng cái một, rất chậm khi có nhiều request mạng)
// hoặc hoàn toàn song song không giới hạn (dễ làm quá tải Apps Script Web App
// vốn xử lý từng request một cách khá chậm). `limit` ~ 6 là mức cân bằng tốt.
async function runWithConcurrencyLimit(items, limit, worker) {
  const results = new Array(items.length);
  let nextIndex = 0;
  async function runner() {
    while (true) {
      const i = nextIndex++;
      if (i >= items.length) return;
      results[i] = await worker(items[i], i);
    }
  }
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, runner);
  await Promise.all(workers);
  return results;
}

/* ---- Yêu cầu #6: "đã thực hiện" / "cần liên hệ lại" ------------------------
   Quy ước (có thể điều chỉnh nếu nghiệp vụ thực tế khác):
   - "Đã thực hiện": hồ sơ ĐÃ được gán một "Người thực hiện" cụ thể (đã có
     người phụ trách xử lý xong/đang xử lý), dùng để ẩn bớt các hồ sơ không
     cần theo dõi lại nữa.
   - "Cần liên hệ lại": Trạng thái xe đang là "Chưa liên hệ được".            */
function isRowDone(row) {
  return !!((row.nguoiThucHien || '').trim());
}
function isRowSigned(row) {
  return normalizeName(row.tinhTrangCamKet) === normalizeName(COMMITMENT_SIGNED_VALUE);
}
function isRowNeedRecontact(row) {
  return normalizeName(row.trangThaiXe) === normalizeName(RECONTACT_STATUS);
}

// Khoảng cách Levenshtein — dùng cho fuzzy match tên / số khung / số máy.
function levenshtein(a, b) {
  a = a || ''; b = b || '';
  const m = a.length, n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  let prev = new Array(n + 1);
  let cur = new Array(n + 1);
  for (let j = 0; j <= n; j++) prev[j] = j;
  for (let i = 1; i <= m; i++) {
    cur[0] = i;
    for (let j = 1; j <= n; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
    }
    [prev, cur] = [cur, prev];
  }
  return prev[n];
}

function toast(msg, isError = false) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.remove('hidden');
  el.classList.toggle('error', isError);
  clearTimeout(toast._t);
  toast._t = setTimeout(() => el.classList.add('hidden'), 3200);
}

function openModal(id) { $('#' + id).classList.remove('hidden'); }
function closeModal(id) { $('#' + id).classList.add('hidden'); }

// true nếu đang ở chế độ đọc + GHI 2 chiều (Apps Script) — dùng chung cho các
// tính năng ghi ngược mới (xác nhận chủ xe, cập nhật hàng loạt...).
function isWriteConnected() { return state.mode === 'gas' && !!state.gasUrl; }

// Tách chuỗi cột "gia đình" dạng "Cùng gia đình với: 123|456" thành mảng số CCCD.
function parseFamilyIds(str) {
  if (!str) return [];
  const idx = str.indexOf(':');
  const listPart = idx >= 0 ? str.slice(idx + 1) : str;
  return listPart.split('|').map(s => s.trim()).filter(Boolean);
}

document.addEventListener('click', (e) => {
  const closeBtn = e.target.closest('[data-close]');
  if (closeBtn) closeModal(closeBtn.dataset.close);
  if (e.target.classList.contains('modal-overlay')) e.target.classList.add('hidden');
  if ($('#detailOverlay').classList.contains('hidden')) releaseDetailPins();
});

function escapeHtml(s) {
  return (s || '').toString()
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/* ---- 3b. Phân biệt "click để xem chi tiết" và "kéo chuột để bôi đen/copy" -
   Trước đây, mọi click lên 1 dòng xe (bảng chính hoặc bảng mini trong panel
   chi tiết) đều mở panel Chi tiết ngay lập tức — kể cả khi người dùng chỉ
   đang RÊ CHUỘT để BÔI ĐEN copy biển số / họ tên / địa chỉ... Sự kiện `click`
   vẫn nổ ra ngay sau khi thả chuột (mouseup), nên vừa bôi đen xong là bị
   "nhảy" sang panel chi tiết, mất luôn vùng chọn.
   Giải pháp: ghi lại toạ độ chuột lúc `mousedown` (dùng chung cho toàn trang
   qua 1 listener duy nhất), rồi khi `click` xảy ra, chỉ coi là "click xem chi
   tiết" nếu (1) chuột KHÔNG di chuyển đáng kể giữa mousedown và click, VÀ
   (2) hiện KHÔNG có vùng văn bản nào đang được bôi đen (window.getSelection()
   rỗng). Nếu người dùng rê chuột để chọn chữ (hoặc double/triple-click chọn
   nhanh 1 từ/1 dòng), điều kiện trên sẽ không thoả -> không mở panel, cho
   phép Ctrl+C copy bình thường; còn 1 click đơn thuần (không kéo) vẫn mở
   panel chi tiết như cũ. */
let _rowMouseDownPos = null;
document.addEventListener('mousedown', (e) => {
  _rowMouseDownPos = { x: e.clientX, y: e.clientY };
});
const ROW_DRAG_THRESHOLD_PX = 5;
function isTextSelectOrDragClick(e) {
  const selection = window.getSelection();
  const hasTextSelection = !!(selection && selection.toString().trim().length > 0);
  const dragged = !!(_rowMouseDownPos && (
    Math.abs(e.clientX - _rowMouseDownPos.x) > ROW_DRAG_THRESHOLD_PX ||
    Math.abs(e.clientY - _rowMouseDownPos.y) > ROW_DRAG_THRESHOLD_PX
  ));
  return hasTextSelection || dragged;
}

/* ---------------------------- 4. KẾT NỐI GOOGLE SHEET ---------------------- */

/* ---- 4a. Tab UI của modal kết nối ---- */
$('#connectTabs').addEventListener('click', (e) => {
  const btn = e.target.closest('.tab-btn');
  if (!btn) return;
  $all('.tab-btn', $('#connectTabs')).forEach(b => b.classList.toggle('active', b === btn));
  $all('.tab-pane').forEach(p => p.classList.toggle('hidden', p.dataset.pane !== btn.dataset.tab));
});

$('#btnConnect').addEventListener('click', () => {
  $('#gasUrlInput').value = localStorage.getItem(GAS_URL_KEY) || DEFAULT_GAS_URL;
  $('#sheetUrlInput').value = localStorage.getItem(LAST_URL_KEY) || '';
  const preferGas = (localStorage.getItem(MODE_KEY) || 'gas') === 'gas';
  $all('.tab-btn', $('#connectTabs')).forEach(b => b.classList.toggle('active', (b.dataset.tab === 'gas') === preferGas));
  $all('.tab-pane').forEach(p => p.classList.toggle('hidden', (p.dataset.pane === 'gas') !== preferGas));
  openModal('connectModal');
});

$('#btnDoConnect').addEventListener('click', () => {
  const activeTab = $('.tab-btn.active', $('#connectTabs')).dataset.tab;
  if (activeTab === 'gas') {
    const url = $('#gasUrlInput').value.trim();
    const errEl = $('#gasError');
    errEl.classList.add('hidden');
    if (!url) { errEl.textContent = 'Vui lòng nhập URL Apps Script Web App.'; errEl.classList.remove('hidden'); return; }
    connectViaAppsScript(url);
  } else {
    const url = $('#sheetUrlInput').value.trim();
    const gid = $('#sheetGidInput').value.trim();
    const errEl = $('#connectError');
    errEl.classList.add('hidden');
    if (!url) { errEl.textContent = 'Vui lòng nhập URL.'; errEl.classList.remove('hidden'); return; }
    const csvUrl = buildCsvUrl(url, gid);
    connectViaCsv(csvUrl);
  }
});

$('#btnReload').addEventListener('click', () => {
  if (state.mode === 'gas' && state.gasUrl) { connectViaAppsScript(state.gasUrl, { silent: true }); return; }
  if (state.mode === 'csv' && state.lastCsvUrl) { connectViaCsv(state.lastCsvUrl, { silent: true }); return; }
  toast('Chưa kết nối Google Sheet nào.', true);
});

function updateModeBadge() {
  const el = $('#modeBadge');
  if (!state.mode) { el.classList.add('hidden'); return; }
  el.classList.remove('hidden');
  if (state.mode === 'gas') {
    el.textContent = '🔄 Đồng bộ 2 chiều (Apps Script)';
    el.className = 'badge badge-mode mode-gas';
  } else {
    el.textContent = '👁️ Chỉ đọc (CSV)';
    el.className = 'badge badge-mode mode-csv';
  }
}

/* ---- 4b. Chế độ CSV (chỉ đọc) ---- */
function buildCsvUrl(rawUrl, gid) {
  let url = (rawUrl || '').trim();
  if (!url) return null;

  if (/output=csv/i.test(url) || /\.csv($|\?)/i.test(url)) {
    if (gid && !/[?&]gid=/i.test(url)) {
      url += (url.includes('?') ? '&' : '?') + 'gid=' + encodeURIComponent(gid);
    }
    return url;
  }

  const pubMatch = url.match(/\/spreadsheets\/d\/e\/([^/]+)\//);
  if (pubMatch) {
    const pubId = pubMatch[1];
    let out = `https://docs.google.com/spreadsheets/d/e/${pubId}/pub?output=csv`;
    if (gid) out += '&gid=' + encodeURIComponent(gid);
    return out;
  }

  const idMatch = url.match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/);
  if (idMatch) {
    const sheetId = idMatch[1];
    let effectiveGid = gid;
    if (!effectiveGid) {
      const gidMatch = url.match(/[?#&]gid=([0-9]+)/);
      if (gidMatch) effectiveGid = gidMatch[1];
    }
    let out = `https://docs.google.com/spreadsheets/d/${sheetId}/export?format=csv`;
    if (effectiveGid) out += '&gid=' + encodeURIComponent(effectiveGid);
    return out;
  }

  return url;
}

function connectViaCsv(csvUrl, { silent = false } = {}) {
  if (!csvUrl) return;
  const errEl = $('#connectError');
  errEl.classList.add('hidden');
  Papa.parse(csvUrl, {
    download: true,
    header: true,
    skipEmptyLines: true,
    complete: (results) => {
      if (!results.data || !results.data.length) {
        const msg = 'Không đọc được dữ liệu (sheet trống hoặc URL không đúng / chưa công khai).';
        if (!silent) { errEl.textContent = msg; errEl.classList.remove('hidden'); }
        toast(msg, true);
        return;
      }
      processRows(results.data);
      state.lastCsvUrl = csvUrl;
      state.mode = 'csv';
      state.gasUrl = null;
      localStorage.setItem(LAST_URL_KEY, csvUrl);
      localStorage.setItem(MODE_KEY, 'csv');
      updateModeBadge();
      closeModal('connectModal');
      toast(`Đã tải ${state.rawData.length} bản ghi từ Google Sheet (chỉ đọc).`);
    },
    error: (err) => {
      const msg = 'Lỗi tải dữ liệu: ' + (err && err.message ? err.message : 'không xác định') +
        '. Kiểm tra sheet đã "Xuất bản lên web" hoặc chia sẻ "Bất kỳ ai có link" chưa.';
      if (!silent) { errEl.textContent = msg; errEl.classList.remove('hidden'); }
      toast('Lỗi tải dữ liệu từ Google Sheet.', true);
    }
  });
}

/* ---- 4c. Chế độ Apps Script (đọc + ghi) ---- */
// Ghi lên Apps Script có 2 TẦNG DỰ PHÒNG (sửa dứt điểm lỗi «Action không hỗ trợ: updateRow»):
//   Tầng 1 — POST tới URL chính, rồi URL kho lưu phiếu (ScanSync.storeUrl) nếu URL chính báo «action chưa hỗ trợ».
//   Tầng 2 — nếu CẢ HAI đều báo «action chưa hỗ trợ» (thường do dự án còn nhiều hàm doPost trùng tên nên lệnh bị che mất),
//            ghi qua GET: ?action=updateRow&data=<JSON>. doGet chỉ có 1 hàm duy nhất ở Code.gs nên không bị che.
// Nhớ URL nào đã biết là «POST không nhận updateRow» (10 phút) để khỏi tốn 2 request thừa cho từng thay đổi.
const WRITE_VIA_GET = new Set(['updateRow', 'appendRow', 'saveSettings', 'urPing', 'readRow']);
const GET_URL_MAX = 6000;                  // giới hạn an toàn độ dài URL; vượt thì tách payload theo từng cột
const POST_BROKEN_MS = 10 * 60 * 1000;
const _postBrokenAt = new Map();           // url -> thời điểm gần nhất thấy POST báo «action chưa hỗ trợ»
const isUnsupportedActionMsg = (m) => /unknown (post |get )?action|action không hỗ trợ|không hỗ trợ:/i.test(String(m || ''));

// Gửi 1 payload ghi qua GET. Payload quá dài (updateRow nhiều cột) -> tách thành nhiều request, mỗi request 1 phần các cột
// (an toàn vì updateRow chỉ ghi đúng các cột được gửi, không xóa cột khác).
async function gasWriteViaGet(url, payload) {
  const build = (p) => url + (url.includes('?') ? '&' : '?') + 'action=' + encodeURIComponent(p.action) + '&data=' + encodeURIComponent(JSON.stringify(p));
  const send = async (p) => (await fetch(build(p), { method: 'GET' })).json();
  if (build(payload).length <= GET_URL_MAX) return send(payload);
  if (payload.action !== 'updateRow' || !payload.updates) return { ok: false, error: 'Dữ liệu quá dài để gửi qua đường dự phòng (GET).' };
  let last = { ok: true };
  for (const h of Object.keys(payload.updates)) {                       // mỗi cột 1 request
    const one = Object.assign({}, payload, { updates: { [h]: payload.updates[h] } });
    if (build(one).length > GET_URL_MAX) return { ok: false, error: `Giá trị cột «${h}» quá dài (đường dự phòng GET) — cần Apps Script nhận POST: làm theo hướng dẫn Deploy.` };
    last = await send(one);
    if (!last || last.ok === false) return last;
  }
  return last;
}

async function gasWriteRequest(payload) {
  const urls = [state.gasUrl];
  try { const alt = window.ScanSync && ScanSync.storeUrl && ScanSync.storeUrl(); if (alt && alt !== state.gasUrl) urls.push(alt); } catch (e) { /* bỏ qua */ }
  let last, allUnsupported = true;
  for (const u of urls) {
    if (!u) continue;
    // URL này vừa báo POST không nhận action -> bỏ qua POST, coi như «unsupported» luôn
    const t0 = _postBrokenAt.get(u);
    if (t0 && Date.now() - t0 < POST_BROKEN_MS && WRITE_VIA_GET.has(payload && payload.action)) { last = { ok: false, error: 'Unknown POST action: ' + payload.action }; continue; }
    try {
      const r = await gasRequest(u, payload);
      if (r && r.ok !== false) { _postBrokenAt.delete(u); return r; }
      last = r;
      if (!isUnsupportedActionMsg(r && r.error)) return r;              // lỗi khác (không phải «action chưa hỗ trợ») -> trả nguyên, KHÔNG đổi URL / đường
      _postBrokenAt.set(u, Date.now());
    } catch (e) { last = { ok: false, error: String((e && e.message) || e) }; allUnsupported = false; }
  }
  // Tầng 2: GET dự phòng cho các action ghi Sheet
  if (allUnsupported && payload && WRITE_VIA_GET.has(payload.action)) {
    for (const u of urls) {
      if (!u) continue;
      try {
        const r = await gasWriteViaGet(u, payload);
        if (r && r.ok !== false) { console.info('[sync] đã ghi qua đường GET dự phòng (doPost chưa nhận ' + payload.action + ')'); return r; }
        if (r && !isUnsupportedActionMsg(r.error)) return r;            // GET tới được nhưng lỗi nghiệp vụ (thiếu cột, không thấy dòng…) -> báo đúng lỗi đó
        last = r;
      } catch (e) { last = { ok: false, error: String((e && e.message) || e) }; }
    }
  }
  return last;
}

async function gasRequest(url, payload) {
  // payload = null  -> GET (đọc dữ liệu)
  // payload = {...} -> POST dạng text/plain để Apps Script không cần xử lý CORS preflight.
  if (!payload) {
    const res = await fetch(url + (url.includes('?') ? '&' : '?') + 'action=read', { method: 'GET' });
    return res.json();
  }
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify(payload)
  });
  return res.json();
}

async function connectViaAppsScript(url, { silent = false, quiet = false } = {}) {
  const errEl = $('#gasError');
  if (errEl) errEl.classList.add('hidden');
  try {
    if (!silent && !quiet) toast('Đang kết nối Apps Script...');
    const data = await gasRequest(url, null);
    if (!data || data.ok === false) {
      throw new Error((data && data.error) || 'Phản hồi không hợp lệ từ Apps Script.');
    }
    const rows = rowsFromHeaderArray(data.headers, data.rows);
    if (!rows.length) {
      const msg = 'Không có dữ liệu trong Sheet, hoặc sai SHEET_NAME trong Apps Script.';
      if (!silent) { errEl.textContent = msg; errEl.classList.remove('hidden'); }
      if (!quiet) toast(msg, true);
      return;
    }
    processRows(rows);
    _bgSig = sigOfSheet(data);
    state.gasUrl = url;
    state.mode = 'gas';
    state.lastCsvUrl = null;
    localStorage.setItem(GAS_URL_KEY, url);
    localStorage.setItem(MODE_KEY, 'gas');
    updateModeBadge();
    closeModal('connectModal');
    if (!quiet) toast(`Đã tải ${state.rawData.length} bản ghi (đồng bộ 2 chiều đang bật).`);
    // Đồng bộ mẫu Bản cam kết từ Sheet nếu có, và Sheet chưa có mẫu cục bộ mới hơn.
    trySyncTemplateFromSheet(url);
    // Yêu cầu #5: nếu phiên trước còn để lại các thay đổi CHƯA kịp đồng bộ lên
    // Sheet (đóng trình duyệt/mất mạng giữa chừng), thử gửi tiếp NGAY khi vừa
    // kết nối lại được — không phải chờ người dùng sửa thêm 1 dòng mới thì mới
    // kích hoạt hàng đợi.
    processSyncQueue();
  } catch (err) {
    console.error(err);
    const msg = 'Lỗi kết nối Apps Script: ' + err.message +
      '. Kiểm tra đã Deploy "Ứng dụng web" với quyền truy cập "Bất kỳ ai" chưa, và URL kết thúc bằng /exec.';
    if (!silent && errEl) { errEl.textContent = msg; errEl.classList.remove('hidden'); }
    if (!quiet) toast('Không kết nối được Apps Script.', true);
  }
}

function rowsFromHeaderArray(headers, rows) {
  if (!headers || !rows) return [];
  return rows.map(r => {
    const obj = {};
    headers.forEach((h, i) => { obj[h] = r[i] != null ? String(r[i]) : ''; });
    return obj;
  }).filter(r => Object.values(r).some(v => v && v.trim() !== ''));
}

// Xác định cột (header gốc trên Sheet) dùng để khớp dòng khi ghi ngược.
function matchKeyForRow(row) {
  for (const key of MATCH_KEY_PRIORITY) {
    const f = FIELD_MAP.find(f => f.key === key);
    if (f && row[key]) return { header: f.header, value: row[key] };
  }
  return null;
}

// Đưa 1 thay đổi của dòng `row` vào hàng đợi đồng bộ NGẦM (không await, không
// chặn UI) — dùng chung cho MỌI nơi cần ghi ngược Sheet theo mô hình local-first:
// lưu local trước, đồng bộ sau. Nếu dòng thiếu khoá khớp (Mã ID/MOTO_ID/Biển
// số), báo cho người dùng biết thay đổi này chỉ nằm ở local, không tự đồng bộ
// lên Sheet được (nhưng KHÔNG mất dữ liệu — vẫn còn trong IndexedDB).
// Cho phép XẾP HÀNG thay đổi ngay cả khi chưa kết nối xong (mở trang đang hiện dữ liệu cache, hoặc mất mạng lúc mở): hàng đợi được lưu bền
// (IndexedDB) và tự gửi khi kết nối được. TRƯỚC ĐÂY điều kiện là isWriteConnected() nên mọi sửa đổi trong khoảng đó bị BỎ khỏi hàng đợi,
// rồi lần tải Sheet kế tiếp ghi đè mất. Chỉ chế độ CSV (chủ động chọn chỉ đọc) mới không xếp hàng.
function queueWritesAllowed() {
  return isWriteConnected() || (state.mode !== 'csv' && (localStorage.getItem(MODE_KEY) || 'gas') === 'gas');
}
function enqueueRowSync(row, updatesByHeader, oldByHeader) {
  if (!queueWritesAllowed()) return;
  const mk = matchKeyForRow(row);
  if (!mk) {
    toast('Đã lưu cục bộ, nhưng dòng này thiếu Mã ID/MOTO_ID/Biển số nên không tự đồng bộ lên Sheet được.', true);
    return;
  }
  enqueueSync(mk.header, mk.value, updatesByHeader, row._rowId);
  // Gắn «giá trị cũ cần có trên Sheet» vào tác vụ vừa xếp/gộp (mỗi cột giữ giá trị cũ nhất)
  const SG = window.SheetGuard;
  if (SG && oldByHeader && Object.keys(oldByHeader).length) {
    for (let i = syncQueue.length - 1; i >= 0; i--) {
      const job = syncQueue[i];
      if (job === syncCurrentJob) continue;
      if (job.matchHeader === mk.header && job.matchValue === mk.value) {
        job.expect = SG.mergeExpect(job.expect, oldByHeader);
        persistSyncQueue();
        break;
      }
    }
  }
}

// Ghi một hoặc nhiều trường của 1 dòng ngược về Google Sheet (yêu cầu chế độ 'gas').
// LƯU Ý: hàm này gọi mạng TRỰC TIẾP (await) — chỉ còn dùng cho các thao tác cần
// biết ngay kết quả thành/bại (hiện không còn nơi nào gọi theo kiểu chặn UI
// nữa, mọi luồng cập nhật dữ liệu chính đều qua enqueueRowSync() ở trên).
async function updateRowOnSheet(row, updatesByHeader) {
  if (state.mode !== 'gas' || !state.gasUrl) {
    return { ok: false, error: 'Chưa kết nối chế độ Apps Script (2 chiều).' };
  }
  const mk = matchKeyForRow(row);
  if (!mk) return { ok: false, error: 'Dòng này thiếu Mã ID / MOTO_ID / Biển số để khớp khi ghi.' };
  try {
    const res = await gasWriteRequest({
      action: 'updateRow',
      matchHeader: mk.header,
      matchValue: mk.value,
      updates: updatesByHeader
    });
    return res;
  } catch (err) {
    return { ok: false, error: String(err) };
  }
}

/* ---- 4d. LƯU CỤC BỘ (IndexedDB) + HÀNG ĐỢI ĐỒNG BỘ NGẦM ------------------
   Mục tiêu (3 yêu cầu lớn của tính năng này):
   1) Lưu toàn bộ dữ liệu xe xuống máy (IndexedDB — phù hợp dữ liệu lớn, hạn
      mức lưu trữ cao hơn nhiều so với localStorage) để mở lại trang là có
      ngay dữ liệu, không phải chờ tải lại từ server.
   2) Mọi thay đổi (trạng thái, ghi chú, người thực hiện, xác nhận xe...) được
      áp dụng NGAY vào bộ nhớ + lưu cục bộ trước, việc ghi lên Google Sheet
      được đẩy vào 1 HÀNG ĐỢI, xử lý NGẦM phía sau — không chờ, không chặn
      thao tác tiếp theo của người dùng. Hàng đợi cũng được lưu IndexedDB nên
      nếu mạng lỗi / đóng trình duyệt giữa chừng, lần mở sau sẽ tự thử lại.
   ------------------------------------------------------------------------- */
const IDB_DB_NAME = 'vehicleAppCacheV1';
const IDB_STORE_NAME = 'kv';
const IDB_KEY_RAW_DATA = 'rawData';
const IDB_KEY_SYNC_QUEUE = 'syncQueue';

let _idbPromise = null;
function openIdb() {
  if (_idbPromise) return _idbPromise;
  _idbPromise = new Promise((resolve) => {
    if (!('indexedDB' in window)) { resolve(null); return; } // trình duyệt không hỗ trợ -> bỏ qua cache, app vẫn chạy bình thường
    let req;
    try { req = indexedDB.open(IDB_DB_NAME, 1); } catch (e) { resolve(null); return; }
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(IDB_STORE_NAME)) db.createObjectStore(IDB_STORE_NAME);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => resolve(null); // lỗi mở DB (VD chế độ ẩn danh chặn) -> coi như không có cache
  });
  return _idbPromise;
}
// Lưu ý: IndexedDB lưu trực tiếp object/array (structured clone) — KHÔNG cần
// JSON.stringify/parse như localStorage, nên nhanh hơn nhiều với mảng lớn.
async function idbGet(key) {
  const db = await openIdb();
  if (!db) return undefined;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE_NAME, 'readonly');
      const req = tx.objectStore(IDB_STORE_NAME).get(key);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(undefined);
    } catch (e) { resolve(undefined); }
  });
}
async function idbSet(key, value) {
  const db = await openIdb();
  if (!db) return false;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE_NAME, 'readwrite');
      tx.objectStore(IDB_STORE_NAME).put(value, key);
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
    } catch (e) { resolve(false); }
  });
}

// Ghi toàn bộ `state.rawData` (đã bao gồm mọi chỉnh sửa cục bộ mới nhất) xuống
// IndexedDB. Chạy NỀN (không await ở nơi gọi) + DEBOUNCE nhẹ (400ms) để gộp
// nhiều thay đổi liên tiếp (VD: cập nhật hàng loạt nhiều xe) thành 1 lần ghi
// duy nhất, tránh ghi ổ đĩa lặp lại liên tục gây tốn tài nguyên với dữ liệu lớn.
let _persistRawDataTimer = null;
function persistRawDataToCache() {
  clearTimeout(_persistRawDataTimer);
  _persistRawDataTimer = setTimeout(() => {
    idbSet(IDB_KEY_RAW_DATA, state.rawData).catch(() => {});
  }, 400);
}

/* ---- Hàng đợi đồng bộ ngầm lên Google Sheet ------------------------------ */
let syncQueue = [];
let syncQueueLoaded = false;
let syncInFlight = false;
let syncCurrentJob = null;   // tác vụ ĐANG được gửi (không gộp thêm thay đổi vào nó; không cho bỏ/thử lại giữa chừng)
let syncRetryTimer = null;
// Yêu cầu #5 (thử lại khi lỗi/rớt mạng): dùng BACKOFF TĂNG DẦN thay vì cố định
// 15s — thử lại nhanh (5s) cho các lỗi tạm thời, giãn dần tối đa 2 phút nếu
// lỗi lặp lại nhiều lần liên tiếp (tránh spam request khi mất mạng lâu), rồi
// reset về mức nhanh nhất ngay khi có 1 lần đồng bộ thành công.
const SYNC_RETRY_BASE_MS = 5000;
const SYNC_RETRY_MAX_MS = 120000;
let syncRetryAttempt = 0;

async function ensureSyncQueueLoaded() {
  if (syncQueueLoaded) return;
  syncQueueLoaded = true;
  const saved = await idbGet(IDB_KEY_SYNC_QUEUE);
  // Gộp (không ghi đè): tác vụ đã được thêm vào hàng đợi trong lúc đang nạp từ IndexedDB không bị mất
  const mem = syncQueue, memIds = new Set(mem.map(j => j.id));
  syncQueue = (Array.isArray(saved) ? saved : []).filter(j => !memIds.has(j.id)).concat(mem);   // cùng id thì bản trong bộ nhớ (mới hơn) thắng
}
function persistSyncQueue() {
  return idbSet(IDB_KEY_SYNC_QUEUE, syncQueue).catch(() => {});
}

// Thêm 1 tác vụ ghi ngược lên Sheet vào hàng đợi rồi kích hoạt xử lý NỀN ngay
// (không await — hàm gọi hàm này có thể trả về/kết thúc ngay lập tức).
//
// TỐI ƯU (Yêu cầu #4 — "chỉ đồng bộ những dòng thực sự có thay đổi"): nếu dòng
// này ĐÃ có sẵn 1 tác vụ CHƯA GỬI (chưa xử lý) trong hàng đợi, GỘP các trường
// thay đổi mới vào tác vụ đó thay vì tạo thêm 1 tác vụ mới — vừa giảm số lần
// gọi Apps Script khi người dùng sửa liên tiếp nhiều trường/nhiều lần trên
// cùng 1 xe, vừa tránh 2 request cùng ghi 1 dòng chồng chéo nhau. Tác vụ đang
// ở đầu hàng đợi và ĐANG được gửi đi (syncInFlight) thì KHÔNG gộp vào (để
// không đổi nội dung 1 request đã bay đi), mà tạo tác vụ mới nối tiếp sau nó.
var syncUndoScopes = new Map();   // rowId -> các cặp {from, to} đang được hoàn tác / làm lại
function emitSyncEvent(detail) {
  try { if (typeof window !== 'undefined' && window.dispatchEvent && typeof CustomEvent === 'function') window.dispatchEvent(new CustomEvent('qlx:sync', { detail })); } catch (_) { /* nhật ký lỗi không được chặn đồng bộ */ }
}
function enqueueSync(matchHeader, matchValue, updatesByHeader, rowId) {
  const SJ = (typeof window !== 'undefined' && window.SyncJournal) || null;
  for (let i = syncQueue.length - 1; i >= 0; i--) {
    const job = syncQueue[i];
    if (job === syncCurrentJob) continue; // tác vụ đang gửi dở thì không đổi nội dung
    if (job.matchHeader === matchHeader && job.matchValue === matchValue) {
      let cancelled = [];
      if (SJ) cancelled = SJ.mergeJob(job, updatesByHeader, syncUndoScopes.get(rowId) || null).cancelled;
      else Object.assign(job.updates, updatesByHeader);
      job.rowId = rowId;
      // Người dùng vừa sửa lại chính xe này: có thể đã sửa đúng chỗ gây lỗi -> mở khóa để thử gửi lại ngay
      if (job.blocked) { job.blocked = false; job.attempts = 0; }
      if (!Object.keys(job.updates).length) syncQueue.splice(i, 1);   // đã hoàn tác hết -> không còn gì để gửi
      persistSyncQueue();
      updateSyncStatusBadge();
      if (cancelled.length) emitSyncEvent({ kind: 'cancelled', rowId, cells: cancelled });
      emitSyncEvent({ kind: 'queued' });
      processSyncQueue();
      return;
    }
  }
  const fresh = {
    id: 'sync_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8),
    rowId, matchHeader, matchValue, updates: Object.assign({}, updatesByHeader),
    attempts: 0, createdAt: Date.now(),
  };
  if (SJ) SJ.initJob(fresh);
  syncQueue.push(fresh);
  persistSyncQueue();
  updateSyncStatusBadge();
  emitSyncEvent({ kind: 'queued' });
  processSyncQueue(); // fire-and-forget, chạy nền
}

// Xử lý hàng đợi TUẦN TỰ (không song song) để giữ đúng thứ tự ghi khi cùng 1
// dòng bị sửa nhiều lần liên tiếp. Nếu 1 tác vụ lỗi, DỪNG lại và hẹn thử lại
// sau ít giây thay vì thử liên tục làm nghẽn — nhẹ nhàng báo qua badge trạng
// thái, không hiện popup lỗi gây khó chịu cho người dùng. KHÔNG BAO GIỜ xoá
// tác vụ lỗi khỏi hàng đợi (chỉ xoá khi ghi THÀNH CÔNG) -> không mất dữ liệu
// người dùng đã nhập dù mất mạng/lỗi bao lâu đi nữa, hễ có mạng lại là tự ghi tiếp.
async function processSyncQueue() {
  if (syncInFlight) return;
  syncInFlight = true;   // chiếm «khóa» NGAY (đồng bộ): nhiều lần gọi liên tiếp (vd. cập nhật hàng loạt) không còn cùng chạy song song và gửi trùng
  try { await ensureSyncQueueLoaded(); } catch (e) { /* hàng đợi rỗng, đi tiếp */ }
  if (!nextRunnableSyncJob() || !isWriteConnected()) { syncInFlight = false; updateSyncStatusBadge(); return; }   // rỗng, hoặc chỉ còn tác vụ đang chờ người dùng xử lý
  // navigator.onLine=false là tín hiệu chắc chắn KHÔNG có mạng -> khỏi thử,
  // để dành cho listener 'online' bên dưới kích hoạt lại ngay khi có mạng.
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    syncInFlight = false;
    scheduleSyncRetry();
    updateSyncStatusBadge();
    return;
  }
  updateSyncStatusBadge();
  const hadQueueBefore = syncQueue.length > 0;
  try {
    let job;
    while (isWriteConnected() && (job = nextRunnableSyncJob())) {
      syncCurrentJob = job;
      updateSyncStatusBadge();
      try {
        // Đọc lại Sheet thật: ô đã bị người khác/máy khác đổi so với giá trị app biết -> DỪNG, hỏi người dùng (không tự ghi đè)
        const gd = await guardJobAgainstSheet(job);
        if (!gd.ok) {
          job.attempts = (job.attempts || 0) + 1;
          job.lastError = gd.message; job.lastErrorAt = Date.now();
          job.errCode = 'sheet_changed'; job.conflicts = gd.conflicts; job.blocked = true;
          await persistSyncQueue();
          emitSyncEvent({ kind: 'conflict', job: { id: job.id, rowId: job.rowId, conflicts: gd.conflicts } });
          continue;
        }
        const res = await gasWriteRequest({
          action: 'updateRow', matchHeader: job.matchHeader, matchValue: job.matchValue, updates: job.updates,
        });
        if (!res || res.ok === false) throw new Error((res && res.error) || 'Phản hồi không hợp lệ từ Apps Script.');
        const at = syncQueue.indexOf(job); if (at >= 0) syncQueue.splice(at, 1);   // chỉ xoá khi ghi THÀNH CÔNG
        emitSyncEvent({ kind: 'written', job: { rowId: job.rowId, updates: { ...job.updates } } });
        await persistSyncQueue();
        syncRetryAttempt = 0; // thành công -> reset backoff về mức nhanh nhất cho lần lỗi sau (nếu có)
      } catch (err) {
        job.attempts = (job.attempts || 0) + 1;
        job.lastError = String((err && err.message) || err);
        job.lastErrorAt = Date.now();
        // PHÂN LOẠI LỖI (sync-issues.js): 'retry' = lỗi tạm -> tự thử lại; 'user' = cần người dùng xử lý (sai quyền, thiếu cột, chưa Deploy…)
        const cls = classifySyncError(job.lastError, job.attempts);
        job.errCode = cls.code;
        if (cls.kind === 'user') {
          job.blocked = true;              // dừng tự thử lại tác vụ này, chờ người dùng bấm «Thử lại» / «Bỏ» trong bảng chi tiết
          await persistSyncQueue();
          continue;                        // KHÔNG chặn các thay đổi khác phía sau (trước đây 1 lỗi vĩnh viễn làm kẹt cả hàng đợi)
        }
        job.blocked = false;
        await persistSyncQueue();
        scheduleSyncRetry();
        break; // lỗi tạm (mạng/429/503…): dừng vòng lặp, giữ nguyên thứ tự, thử lại sau theo backoff
      } finally { syncCurrentJob = null; }
    }
  } finally {
    syncInFlight = false;
    // Hàng đợi vừa rỗng hẳn (không còn lỗi treo) -> báo "đã đồng bộ xong" rồi tự ẩn.
    if (hadQueueBefore && !syncQueue.length) flashSyncDone();
    updateSyncStatusBadge();
  }
}
// Đọc lại Google Sheet THẬT và so với giá trị cũ app đã lưu cho tác vụ (job.expect). Lỗi đọc thì KHÔNG chặn (mạng lỗi đã có backoff).
let _sheetSnap = { at: 0, data: null };
let _readRowUnsupported = false;   // Apps Script bản cũ chưa có «readRow»: từ nay đọc cả Sheet (đặt lại khi tải lại trang)
if (typeof window !== 'undefined' && window.addEventListener) {
  window.addEventListener('qlx:sync', (e) => { if (e && e.detail && e.detail.kind === 'written') _sheetSnap = { at: 0, data: null }; });   // vừa ghi -> snapshot cũ không còn đúng
}
async function guardJobAgainstSheet(job) {
  const SG = window.SheetGuard;
  if (!SG || job.forceOverwrite || !job.expect || !Object.keys(job.expect).length) return { ok: true };
  const c = SG.cfg();
  if (!c.enabled) return { ok: true };
  // Ưu tiên action «readRow» (chỉ đọc đúng 1 dòng, tìm dòng giống updateRow); Apps Script bản cũ chưa có thì đọc cả Sheet như trước
  let r = null;
  if (!_readRowUnsupported) {
    try {
      const rr = await gasWriteRequest({ action: 'readRow', matchHeader: job.matchHeader, matchValue: job.matchValue, columns: SG.columnsOf(job) });
      if (rr && rr.ok !== false && rr.values && typeof rr.values === 'object') r = SG.checkRow(job, rr.values);
      else if (rr && rr.ok === false && /row not found|column not found|không tìm thấy/i.test(String(rr.error || ''))) return { ok: true };   // không thấy dòng: để updateRow báo lỗi đúng như cũ
      else _readRowUnsupported = true;   // phản hồi cũ (Unknown action / không có values)
    } catch (e) { return { ok: true, unread: true }; }   // không đọc được → không chặn (mất mạng đã có backoff)
  }
  if (!r) {
    try {
      if (!_sheetSnap.data || Date.now() - _sheetSnap.at > c.cacheMs) _sheetSnap = { at: Date.now(), data: await gasRequest(state.gasUrl, null) };
    } catch (e) { return { ok: true, unread: true }; }
    r = SG.checkJob(job, _sheetSnap.data);
  }
  if (r.status !== 'conflict') return { ok: true };
  return { ok: false, conflicts: r.conflicts, message: SG.describe(r.conflicts) };
}
function scheduleSyncRetry() {
  if (syncRetryTimer) return;
  const delay = Math.min(SYNC_RETRY_MAX_MS, SYNC_RETRY_BASE_MS * Math.pow(2, syncRetryAttempt));
  syncRetryAttempt++;
  syncRetryTimer = setTimeout(() => {
    syncRetryTimer = null;
    processSyncQueue();
  }, delay);
}
// Badge nhỏ báo trạng thái đồng bộ ngầm (cạnh badge chế độ kết nối) — chỉ hiện
// khi có việc đang chờ/đang chạy, ẩn hẳn khi hàng đợi rỗng để không gây rối mắt.
function updateSyncStatusBadge() {
  const el = $('#syncStatusBadge');
  setTimeout(notifySyncIssues, 0);   // bảng chi tiết lỗi (nếu đang mở) vẽ lại cho khớp
  if (!el) return;
  if (!syncQueue.length) { el.classList.add('hidden'); return; }
  el.classList.remove('hidden');
  const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
  const blocked = syncQueue.filter(j => j.blocked).length;                       // cần người dùng xử lý
  const retrying = syncQueue.filter(j => !j.blocked && j.attempts > 0).length;   // lỗi tạm, đang tự thử lại
  if (offline) {
    el.textContent = `📴 Mất mạng — ${syncQueue.length} thay đổi sẽ tự đồng bộ khi có mạng lại (bấm để xem)`;
    el.className = 'badge badge-mode sync-error';
  } else if (blocked) {
    el.textContent = `⚠️ ${blocked} thay đổi cần bạn xử lý` + (retrying ? ` · ⏳ ${retrying} đang tự thử lại` : '') + ' — bấm để xem lỗi & cách khắc phục';
    el.className = 'badge badge-mode sync-error sync-needs-user';
  } else if (syncInFlight) {
    el.textContent = `🔄 Đang đồng bộ ngầm (${syncQueue.length})...`;
    el.className = 'badge badge-mode mode-gas';
  } else if (retrying) {
    el.textContent = `⏳ ${syncQueue.length} thay đổi lỗi — đang chờ thử lại tự động (bấm để xem chi tiết)`;
    el.className = 'badge badge-mode sync-error';
  } else {
    el.textContent = `⏳ ${syncQueue.length} thay đổi chờ đồng bộ`;
    el.className = 'badge badge-mode mode-csv';
  }
}

// Tác vụ kế tiếp được phép gửi: bỏ qua các tác vụ đang chờ người dùng xử lý (job.blocked)
function nextRunnableSyncJob() { return syncQueue.find(j => !j.blocked) || null; }
// Phân loại lỗi do sync-issues.js đảm nhiệm; thiếu file đó thì coi mọi lỗi là lỗi tạm (hành vi cũ)
function classifySyncError(msg, attempts) {
  try { if (window.SyncIssues) return window.SyncIssues.classify(msg, attempts); } catch (e) { /* bỏ qua */ }
  return { kind: 'retry', code: 'unknown' };
}
function notifySyncIssues() { try { if (window.SyncIssues) window.SyncIssues.onQueueChange(); } catch (e) { /* bỏ qua */ } }
// Cửa vào cho bảng chi tiết lỗi (sync-issues.js): đọc danh sách + thử lại / bỏ từng tác vụ. KHÔNG cho đụng tác vụ đang gửi dở.
window.SyncQueueAPI = {
  list: () => syncQueue.map(j => ({ ...j, updates: { ...(j.updates || {}) }, current: j === syncCurrentJob })),
  retry(id) {
    const j = syncQueue.find(x => x.id === id); if (!j || j === syncCurrentJob) return false;
    j.blocked = false; j.attempts = 0; persistSyncQueue();
    syncRetryAttempt = 0; if (syncRetryTimer) { clearTimeout(syncRetryTimer); syncRetryTimer = null; }
    updateSyncStatusBadge(); processSyncQueue(); return true;
  },
  retryAll() {
    syncQueue.forEach(j => { if (j !== syncCurrentJob) { j.blocked = false; j.attempts = 0; } });
    persistSyncQueue(); syncRetryAttempt = 0; if (syncRetryTimer) { clearTimeout(syncRetryTimer); syncRetryTimer = null; }
    updateSyncStatusBadge(); processSyncQueue();
  },
  forceWrite(id) {   // người dùng chọn «ghi đè Sheet»: bỏ kiểm giá trị cũ cho tác vụ này rồi gửi
    const j = syncQueue.find(x => x.id === id); if (!j || j === syncCurrentJob) return false;
    j.forceOverwrite = true; j.blocked = false; j.attempts = 0; j.conflicts = null;
    persistSyncQueue(); updateSyncStatusBadge(); processSyncQueue(); return true;
  },
  drop(id) {   // bỏ thay đổi khỏi hàng đợi (giá trị cục bộ giữ nguyên, chỉ không lên Sheet nữa)
    const j = syncQueue.find(x => x.id === id); if (!j || j === syncCurrentJob) return false;
    syncQueue.splice(syncQueue.indexOf(j), 1); persistSyncQueue(); updateSyncStatusBadge();
    emitSyncEvent({ kind: 'dropped', job: { id: j.id, rowId: j.rowId, createdAt: j.createdAt, updates: { ...j.updates } } });
    return true;
  },
  // Hoàn tác / làm lại 1 dòng: trong lúc chạy write(), giá trị còn chờ gửi mà bị đảo sẽ được HUỶ khỏi hàng đợi
  async cancelByRow(rowId, pairs, write) {
    syncUndoScopes.set(rowId, pairs || []);
    try { return await write(); } finally { syncUndoScopes.delete(rowId); }
  },
};
// Nhấp nháy "✅ Đã đồng bộ xong" trong vài giây khi hàng đợi vừa được xử lý
// hết sạch — cho người dùng biết chắc mọi thứ đã lên Sheet, đúng yêu cầu có
// trạng thái rõ ràng cho cả 3 pha (đang đồng bộ / đang chờ thử lại / đã xong).
function flashSyncDone() {
  const el = $('#syncStatusBadge');
  if (!el) return;
  el.classList.remove('hidden');
  el.textContent = '✅ Đã đồng bộ xong';
  el.className = 'badge badge-mode sync-done';
  setTimeout(() => { if (!syncQueue.length) el.classList.add('hidden'); }, 2500);
}

// Yêu cầu #5: khi trình duyệt báo có mạng lại (sự kiện 'online'), thử đồng bộ
// ngay lập tức thay vì chờ hết thời gian backoff hiện tại -> trải nghiệm mượt
// hơn nhiều so với chỉ dựa vào hẹn giờ cố định.
if (typeof window !== 'undefined') {
  window.addEventListener('online', () => {
    syncRetryAttempt = 0;
    if (syncRetryTimer) { clearTimeout(syncRetryTimer); syncRetryTimer = null; }
    processSyncQueue();
    updateSyncStatusBadge();
  });
  window.addEventListener('offline', updateSyncStatusBadge);
  // Cảnh báo nếu người dùng đóng tab/trình duyệt khi còn thay đổi CHƯA kịp
  // đồng bộ lên Sheet — dữ liệu vẫn AN TOÀN (đã lưu IndexedDB, lần sau mở lại
  // sẽ tự tiếp tục đồng bộ), nhưng vẫn nên nhắc để người dùng yên tâm chờ thêm
  // chút nếu mạng đang chập chờn.
  window.addEventListener('beforeunload', (e) => {
    if (syncQueue.length) {
      e.preventDefault();
      e.returnValue = '';
    }
  });
}

// Sau khi tải dữ liệu MỚI từ server (kết nối lại / tự làm mới ngầm), áp lại
// các thay đổi ĐANG CHỜ trong hàng đợi lên trên dữ liệu vừa tải — tránh tình
// huống dữ liệu mới từ Sheet (còn giá trị CŨ vì chưa kịp nhận thay đổi) đè mất
// thay đổi người dùng vừa thao tác nhưng chưa kịp đồng bộ xong.
function reapplyPendingSyncToRawData() {
  if (!syncQueueLoaded || !syncQueue.length) return;
  syncQueue.forEach(job => {
    const matchField = FIELD_MAP.find(f => f.header === job.matchHeader);
    if (!matchField) return;
    const row = state.rawData.find(r => (r[matchField.key] || '') === job.matchValue);
    if (!row) return;
    Object.keys(job.updates || {}).forEach(header => {
      const f = FIELD_MAP.find(f => f.header === header);
      if (f) row[f.key] = job.updates[header];
    });
  });
}

/* ---- Lưu / khôi phục trạng thái bộ lọc + sắp xếp -------------------------
   Lưu trên localStorage (dữ liệu nhỏ, chỉ danh sách lựa chọn) để khi mở lại
   trang (kể cả sau khi tắt hẳn trình duyệt), các bộ lọc đang chọn (Địa chỉ,
   Trạng thái, Người thực hiện, Lọc nhanh địa bàn cũ, Lọc bổ sung, Sắp xếp...)
   được khôi phục nguyên trạng, không phải lọc lại từ đầu. */
function persistFilterState() {
  try {
    const data = {
      filters: Object.fromEntries(FILTER_FIELDS.map(f => [f, Array.from(state.filters[f] || [])])),
      excludes: Object.fromEntries(FILTER_FIELDS.map(f => [f, Array.from(state.excludes[f] || [])])),
      excludeOn: { ...state.excludeOn },
      extraFilters: { ...state.extraFilters },
      quickDiaBan: state.quickDiaBan,
      plateFilterRaw: state.plateFilter.raw,
      sortCriteria: state.sortCriteria,
      addrMatchMode: state.addrMatchMode,
    };
    localStorage.setItem(FILTER_STATE_KEY, JSON.stringify(data));
  } catch (e) { /* localStorage đầy/bị chặn -> bỏ qua, không ảnh hưởng chức năng chính */ }
}
function restoreFilterState() {
  try {
    const raw = localStorage.getItem(FILTER_STATE_KEY);
    if (!raw) return;
    const data = JSON.parse(raw);
    if (data && data.filters) {
      FILTER_FIELDS.forEach(f => {
        state.filters[f] = new Set(Array.isArray(data.filters[f]) ? data.filters[f] : []);
      });
    }
    if (data && data.excludes) {
      FILTER_FIELDS.forEach(f => {
        state.excludes[f] = new Set(Array.isArray(data.excludes[f]) ? data.excludes[f] : []);
        state.excludeOn[f] = !data.excludeOn || data.excludeOn[f] !== false;
      });
    }
    if (data && data.extraFilters) Object.assign(state.extraFilters, data.extraFilters);
    if (data && typeof data.quickDiaBan !== 'undefined') state.quickDiaBan = data.quickDiaBan;
    if (data && typeof data.plateFilterRaw === 'string') setPlateFilter(data.plateFilterRaw);
    if (data && Array.isArray(data.sortCriteria)) state.sortCriteria = data.sortCriteria;
    if (data && ADDR_MATCH_MODES.some(m => m.key === data.addrMatchMode)) state.addrMatchMode = data.addrMatchMode;
  } catch (e) { /* dữ liệu lưu bị hỏng -> bỏ qua, dùng mặc định */ }
}

/* ---------------------------- 5. XỬ LÝ DỮ LIỆU ĐỌC VÀO ---------------------- */
function processRows(rows, opts) {
  // keepView (làm mới ngầm): nhớ các xe đang tick chọn theo KHÓA ỔN ĐỊNH (rowPrintKey) vì _rowId chỉ là số thứ tự dòng, đổi khi Sheet thêm/xóa dòng
  const keepView = !!(opts && opts.keepView);
  const keepPage = state.page;
  const keepSel = keepView ? new Set(state.rawData.filter(r => state.exportSelected.has(r._rowId)).map(rowPrintKey)) : null;
  const sampleHeaders = Object.keys(rows[0] || {});
  const headerToKey = {};
  sampleHeaders.forEach(h => {
    const norm = normalizeHeader(h);
    const match = FIELD_MAP.find(f => normalizeHeader(f.header) === norm);
    if (match) headerToKey[h] = match.key;
  });
  // Module Quét phiếu: khớp 4 cột «Người sử dụng xe - Họ tên / Địa chỉ / Số CCCD / Số điện thoại» (AH–AK, sheet «Tong hop») theo tiêu đề thực tế
  // khi tên cột lệch nhẹ (hàm do scan-review.js định nghĩa; chưa nạp thì bỏ qua — cột khớp đúng tên vẫn tự nhận bình thường).
  if (typeof window.resolveUserColumns === 'function') window.resolveUserColumns(sampleHeaders, headerToKey);

  // Xác định cột "gia đình" (cột Y): ưu tiên tìm theo tên cột có chứa "gia đình",
  // nếu không thấy thì lấy đúng theo VỊ TRÍ cột Y (index 24) làm phương án dự phòng.
  let familyHeaderKey = sampleHeaders.find(h => stripDiacritics(h).includes('gia dinh'));
  if (!familyHeaderKey && sampleHeaders[FAMILY_COLUMN_INDEX]) familyHeaderKey = sampleHeaders[FAMILY_COLUMN_INDEX];

  // Lưu DANH SÁCH TIÊU ĐỀ CỘT THẬT đang có trên Google Sheet — màn «So sánh phiếu → Thêm thông tin mới» chỉ cho tìm & chọn trong danh sách này
  // (không cho gõ tên cột mới để tạo cột tùy ý). Nhớ thêm ở localStorage để còn dùng được khi dữ liệu nạp từ bộ nhớ đệm.
  // Cột «Chuyên đề» (cột G): theo tên trước, không thấy thì theo vị trí G nếu cột G chưa là cột hệ thống đã biết.
  let chuyenDeHeaderKey = sampleHeaders.find(h => stripDiacritics(h).startsWith('chuyen de'));
  if (!chuyenDeHeaderKey) {
    const g = sampleHeaders[CHUYENDE_COLUMN_INDEX];
    if (g && String(g).trim() && !headerToKey[g]) chuyenDeHeaderKey = g;
  }

  state.sheetHeaders = sampleHeaders.filter(h => String(h || '').trim());
  try { if (state.sheetHeaders.length) localStorage.setItem('qlxSheetHeaders', JSON.stringify(state.sheetHeaders)); } catch (e) { /* bỏ qua */ }

  state.rawData = rows.map((r, i) => {
    const obj = { _rowId: 'r' + i };
    FIELD_MAP.forEach(f => { obj[f.key] = ''; });
    Object.keys(r).forEach(h => {
      const key = headerToKey[h];
      if (key) obj[key] = (r[h] || '').toString().trim();
      else {
        // Cột hệ thống chưa nhận ra: giữ lại giá trị (chỉ khi có dữ liệu) để hiển thị «Sheet đang là …» cho trường được chọn thêm
        const t = (r[h] == null ? '' : r[h]).toString().trim();
        if (t) (obj._extra || (obj._extra = {}))[h] = t;
      }
    });
    obj.giaDinh = familyHeaderKey ? (r[familyHeaderKey] || '').toString().trim() : '';
    obj.chuyenDe = chuyenDeHeaderKey ? (r[chuyenDeHeaderKey] || '').toString().trim() : '';
    return obj;
  }).filter(r => r.bienSo || r.soKhung || r.chuXe || r.cccd);

  // Yêu cầu (lưu trước, đồng bộ ngầm sau): dữ liệu mới tải từ server có thể
  // chưa kịp phản ánh các thay đổi người dùng vừa thao tác nhưng còn đang chờ
  // trong hàng đợi đồng bộ ngầm -> áp lại các thay đổi đó NGAY trên dữ liệu
  // vừa tải, để không bị "trồi ngược" về giá trị cũ trên giao diện.
  reapplyPendingSyncToRawData();
  cleanupLeadingZeroCccdTraces();       // gỡ dấu vết «sửa CCCD» giả do Excel bỏ số 0 đầu (dữ liệu cũ)
  normalizeAllCccdFromConfirmNotes();   // chuẩn hoá Số CCCD/MST theo ghi chú «Đã xác nhận thuộc về…»

  state.filters = Object.fromEntries(FILTER_FIELDS.map(f => [f, new Set()]));
  state.excludes = Object.fromEntries(FILTER_FIELDS.map(f => [f, new Set()]));
  state.excludeOn = Object.fromEntries(FILTER_FIELDS.map(f => [f, true]));
  // Yêu cầu (Lưu trạng thái bộ lọc đã chọn): khôi phục lại đúng các bộ lọc /
  // sắp xếp / lọc nhanh địa bàn cũ mà người dùng đã chọn ở phiên trước, thay vì
  // luôn bắt đầu từ danh sách trống mỗi lần tải dữ liệu (kể cả khi tải ngầm).
  restoreFilterState();
  if (keepView) {
    state.exportSelected = new Set(state.rawData.filter(r => keepSel.has(rowPrintKey(r))).map(r => r._rowId));
    state.page = keepPage;                                    // renderTable tự kẹp lại nếu vượt số trang
  } else { state.exportSelected = new Set(); state.page = 1; }
  computeOwnerVehicleCounts();
  refreshAll();
  // Yêu cầu (Lưu dữ liệu cục bộ): lưu ngay dữ liệu vừa xử lý xong xuống
  // IndexedDB để lần mở trang sau có ngay dữ liệu mà không cần chờ mạng.
  persistRawDataToCache();
}

/* ---------------------------- 6. BỘ LỌC CASCADE ---------------------------- */
// Giá trị của 1 dòng có nằm trong tập `set` của trường `key` không? Dùng CHUNG
// cho "Lọc theo" (giữ lại) và "Loại trừ" (loại bỏ) để 2 bên luôn khớp cùng quy tắc:
//  - diaChi: khớp địa chỉ gốc HOẶC phường/xã mới;
//  - nguoiThucHien: dòng chưa gán người được quy về UNASSIGNED_FILTER_VALUE.
// Danh sách chuyên đề của 1 dòng (cột G «Tong hop»). Dòng nạp từ bộ nhớ đệm IndexedDB của phiên cũ chưa có
// thuộc tính chuyenDe -> tạm lấy từ cột lạ (_extra) cho tới khi dữ liệu mới tải về từ server.
function rowChuyenDeValues(row) {
  const raw = row.chuyenDe !== undefined ? row.chuyenDe : c08ExtraValue(row, ['chuyen de']);
  return (raw || '').toString().split(CHUYENDE_SPLIT_RE).map(v => v.trim().replace(/\s+/g, ' ')).filter(Boolean);
}
function rowValueInSet(row, key, set) {
  if (key === 'chuyenDe') return rowChuyenDeValues(row).some(v => set.has(v));   // chọn nhiều = HOẶC
  if (key === 'trangThaiXe' && typeof StatusNorm !== 'undefined') { const g = StatusNorm.groupLabelOf(row.trangThaiXe); return (!!g && set.has(g)) || set.has(row.trangThaiXe); }   // lọc theo NHÓM chuẩn (vẫn khớp lựa chọn cũ đã nhớ)
  if (key === 'diaChi') return set.has(row.diaChi) || set.has(row.phuongXaMoi);
  if (key === 'nguoiThucHien') return set.has((row.nguoiThucHien || '').trim() || UNASSIGNED_FILTER_VALUE);
  return set.has(row[key]);
}

// Kết quả = (các điều kiện "Lọc theo") TRỪ (các điều kiện "Loại trừ" đang bật).
//  - skipIncludeField: bỏ qua điều kiện "Lọc theo" của trường này (dùng cho cascade).
//  - skipExcludeField: bỏ qua điều kiện "Loại trừ" của trường này (dùng cho cascade).
// Nếu 1 giá trị vừa được lọc vừa bị loại trừ thì LOẠI TRỪ thắng.
function getFiltered(skipIncludeField, skipExcludeField) {
  return state.rawData.filter(row => {
    for (const key of FILTER_FIELDS) {
      if (key === skipIncludeField) continue;
      const set = state.filters[key];
      if (!set || set.size === 0) continue;
      if (!rowValueInSet(row, key, set)) return false;
    }
    for (const key of FILTER_FIELDS) {
      if (key === skipExcludeField) continue;
      const set = state.excludes[key];
      if (!state.excludeOn[key] || !set || set.size === 0) continue;
      if (rowValueInSet(row, key, set)) return false;
    }
    // Yêu cầu 2B: bộ lọc bổ sung — chỉ giữ người có SĐT / người có nhiều xe.
    if (state.extraFilters.hasPhone && !(row.soDienThoai || '').trim()) return false;
    if (state.extraFilters.multiVehicle) {
      const count = state.ownerVehicleCounts.get(getEffectiveOwnerKey(row)) || 0;
      if (count < 2) return false;
    }
    // Yêu cầu #6: mặc định (và khi tích chọn) loại bỏ người "đã thực hiện" /
    // người "cần liên hệ lại" khỏi danh sách. NHƯNG nếu người dùng đang chủ
    // động lọc theo Người thực hiện cụ thể (bộ lọc mới), bỏ qua "Loại bỏ đã
    // thực hiện" — nếu không 2 bộ lọc sẽ triệt tiêu lẫn nhau (lọc ra người đã
    // gán rồi lại tự ẩn hết người đã gán).
    const hasAssigneeFilter = state.filters.nguoiThucHien && state.filters.nguoiThucHien.size > 0;
    if (state.extraFilters.excludeDone && !hasAssigneeFilter && isRowDone(row)) return false;
    if (state.extraFilters.excludeRecontact && isRowNeedRecontact(row)) return false;
    // Bộ lọc mới: ẩn các xe đã có Tình trạng cam kết = "Đã ký cam kết".
    if (state.extraFilters.excludeSigned && isRowSigned(row)) return false;
    // Yêu cầu (Lọc nhanh theo Địa bàn cũ): kết hợp AND với các bộ lọc khác.
    if (state.quickDiaBan && !rowMatchesQuickDiaBan(row, state.quickDiaBan)) return false;
    // Lọc theo danh sách biển số dán từ Excel (AND với các bộ lọc khác).
    if (state.plateFilter.keys.size && !state.plateFilter.keys.has(plateKeyOfRow(row))) return false;
    // Module Quét phiếu: lọc xe đã có phiếu scan / Đã kiểm / Chưa kiểm (window.ScanHooks do scan-review.js cung cấp).
    if (window.ScanHooks && !window.ScanHooks.rowPassesFilter(row)) return false;
    return true;
  });
}

// kind = 'include' (mặc định): các giá trị còn lại sau khi áp các điều kiện khác (cascade).
// kind = 'exclude': các giá trị của những dòng đã qua "Lọc theo" + các loại trừ của
// trường KHÁC — để thấy đúng những gì có thể loại trừ; luôn kèm các giá trị đang
// bị loại trừ để người dùng còn bỏ tick được.
function getOptionsFor(field, kind = 'include') {
  const list = kind === 'exclude' ? collectOptions(field, getFiltered(null, field)) : collectOptions(field, getFiltered(field));
  if (kind !== 'exclude') return list;
  const merged = new Set(list);
  state.excludes[field].forEach(v => merged.add(v));
  const names = Array.from(merged).filter(v => v !== UNASSIGNED_FILTER_VALUE).sort((a, b) => a.localeCompare(b, 'vi'));
  return merged.has(UNASSIGNED_FILTER_VALUE) ? [...names, UNASSIGNED_FILTER_VALUE] : names;
}

function collectOptions(field, data) {
  const set = new Set();
  // Bộ lọc "Người thực hiện": liệt kê đủ mọi người đang có trong danh sách
  // "Người thực hiện" (kể cả người vừa được thêm mới nhưng chưa gán cho xe
  // nào), CỘNG với các dòng chưa gán ai (tuỳ chọn "Chưa có ai thực hiện").
  if (field === 'nguoiThucHien') {
    let hasUnassigned = false;
    data.forEach(row => {
      const v = (row.nguoiThucHien || '').trim();
      if (v) set.add(v); else hasUnassigned = true;
    });
    loadAssigneeList().forEach(a => set.add(a));
    const names = Array.from(set).sort((a, b) => a.localeCompare(b, 'vi'));
    return hasUnassigned ? [...names, UNASSIGNED_FILTER_VALUE] : names;
  }
  data.forEach(row => {
    if (field === 'chuyenDe') {
      rowChuyenDeValues(row).forEach(v => set.add(v));
    } else if (field === 'diaChi') {
      if (row.diaChi) set.add(row.diaChi);
      if (row.phuongXaMoi) set.add(row.phuongXaMoi);
    } else if (field === 'trangThaiXe' && typeof StatusNorm !== 'undefined') {
      const g = StatusNorm.groupLabelOf(row[field]); if (g) set.add(g);
    } else if (row[field]) {
      set.add(row[field]);
    }
  });
  return Array.from(set).sort((a, b) => a.localeCompare(b, 'vi'));
}

// Nhãn hiển thị cho 1 giá trị trong bộ lọc — chỉ khác giá trị thật đối với
// tuỳ chọn đặc biệt "Chưa có ai thực hiện" (giá trị thật là UNASSIGNED_FILTER_VALUE).
function filterOptionLabel(field, value) {
  if (field === 'nguoiThucHien' && value === UNASSIGNED_FILTER_VALUE) return UNASSIGNED_FILTER_LABEL;
  if (field === 'trangThaiXe' && typeof StatusNorm !== 'undefined') return value + ' (' + StatusNorm.groupCount(state.rawData, value) + ')';   // đếm số xe cạnh mỗi nhóm
  return value;
}

// So khớp 1 giá trị tuỳ chọn trong ô tìm/lọc với chuỗi đang gõ (đã lowercase +
// trim sẵn). Riêng trường 'diaChi' áp dụng đúng "Cách khớp" người dùng đang
// chọn (state.addrMatchMode); các trường lọc khác giữ nguyên kiểu "chứa
// chuỗi" như trước giờ (không đổi hành vi).
function optionMatchesSearch(field, label, searchLower) {
  const text = (label || '').toString().toLowerCase();
  if (!searchLower) return true;
  if (field !== 'diaChi') return text.includes(searchLower);
  const mode = state.addrMatchMode;
  if (mode === 'starts_with') {
    // "Bắt đầu bằng": CHỈ khớp khi cả địa chỉ bắt đầu đúng bằng chuỗi đã gõ.
    // Không khớp theo từng cụm (thôn/xã...) nữa — trước đây có kiểm tra thêm
    // "1 trong các cụm giữa dấu phẩy bắt đầu bằng chuỗi gõ" khiến gõ "Tam Thái"
    // vẫn khớp nhầm "Khánh Thịnh, Tam Thái, Phú Ninh" (giống hệt "Chứa chuỗi").
    return text.trim().startsWith(searchLower);
  }
  return text.includes(searchLower); // 'contains' (mặc định, như hành vi cũ)
}

/* ---------------------------- 6b. SẮP XẾP KẾT HỢP NHIỀU TIÊU CHÍ ------------ */
// Bỏ các hậu tố hay bị dính vào cuối họ tên khi nhập liệu (năm sinh...), để
// không làm sai lệch việc xác định đâu là "Tên" thật sự (từ cuối cùng).
// Nhận diện các dạng: "TRẦN QUỐC NAM - 1980", "TRẦN QUỐC NAM 1980",
// "TRẦN QUỐC NAM-1980"... (dấu gạch nối tuỳ chọn, có/không có khoảng trắng).
function stripNameSuffix(raw) {
  let s = (raw || '').toString().trim();
  s = s.replace(/\s*[-–—]?\s*\d{4}\s*$/, '');
  return s.trim();
}

// Tách họ tên phục vụ SẮP XẾP: đã loại bỏ hậu tố (năm sinh...) trước khi tách,
// dùng lại splitNameParts() (họ = từ đầu, tên = từ cuối, chữ lót = ở giữa).
function splitNameForSort(raw) {
  const cleaned = stripNameSuffix(raw);
  return splitNameParts(cleaned) || { ho: '', ten: '', dem: '' };
}

// Yêu cầu 2A: khi sắp xếp theo "Tên" (chủ phương tiện), phải hiểu đúng TÊN là
// từ cuối cùng trong họ tên (VD "NAM" trong "TRẦN QUỐC NAM - 1980"), và sắp
// xếp theo thứ tự ưu tiên: Tên -> chữ lót -> Họ (nếu Tên trùng nhau thì so
// tiếp chữ lót, nếu chữ lót cũng trùng thì so tiếp Họ).
function compareNameCascade(rawA, rawB) {
  const pa = splitNameForSort(rawA);
  const pb = splitNameForSort(rawB);
  const cmpTen = (pa.ten || '').localeCompare(pb.ten || '', 'vi', { sensitivity: 'base' });
  if (cmpTen !== 0) return cmpTen;
  const cmpDem = (pa.dem || '').localeCompare(pb.dem || '', 'vi', { sensitivity: 'base' });
  if (cmpDem !== 0) return cmpDem;
  return (pa.ho || '').localeCompare(pb.ho || '', 'vi', { sensitivity: 'base' });
}

// Lấy giá trị dùng để so sánh khi sắp xếp cho 1 dòng theo 1 trường cụ thể.
// (Trường 'chuXe' được xử lý riêng bằng compareNameCascade() ở dưới, không
// qua hàm này, vì cần so sánh theo 3 cấp Tên -> chữ lót -> Họ.)
function getSortValue(row, field) {
  if (field === 'soLuongXe') {
    return state.ownerVehicleCounts.get(getEffectiveOwnerKey(row)) || 0;
  }
  return (row[field] || '').toString().trim();
}

// So sánh 2 dòng dữ liệu theo TOÀN BỘ danh sách tiêu chí đã chọn (state.sortCriteria),
// theo đúng thứ tự ưu tiên (tiêu chí đầu tiên quyết định trước, các tiêu chí sau
// chỉ dùng để "phân giải" khi tiêu chí trước bằng nhau).
// Nếu người dùng chưa chọn tiêu chí nào nhưng đang bật lọc "nhiều xe", mặc định
// sắp xếp theo số lượng xe giảm dần (nhiều -> ít) như yêu cầu 2B.
function compareBySortCriteria(a, b) {
  const criteria = state.sortCriteria.length
    ? state.sortCriteria
    : (state.extraFilters.multiVehicle ? [{ field: 'soLuongXe', dir: 'desc' }] : []);
  for (const { field, dir } of criteria) {
    const fieldDef = SORT_FIELDS.find(f => f.key === field);
    let cmp;
    if (field === 'chuXe') {
      // Yêu cầu 2A: Tên -> chữ lót -> Họ (xem compareNameCascade()).
      cmp = compareNameCascade(a[field], b[field]);
    } else if (fieldDef && fieldDef.type === 'number') {
      const va = getSortValue(a, field), vb = getSortValue(b, field);
      cmp = (Number(va) || 0) - (Number(vb) || 0);
    } else {
      const va = getSortValue(a, field), vb = getSortValue(b, field);
      cmp = va.toString().localeCompare(vb.toString(), 'vi', { sensitivity: 'base' });
    }
    if (cmp !== 0) return dir === 'desc' ? -cmp : cmp;
  }
  return 0;
}

// Khi đã chọn nhiều hơn số này VÀ ô lọc đang KHÔNG mở, gom các chip lại thành
// 1 chip tóm tắt "N giá trị đã chọn" cho gọn, thay vì liệt kê hết ra (từng gây
// vỡ giao diện khi chọn hàng chục/hàng trăm giá trị).
const MS_COLLAPSE_THRESHOLD = 3;

// Ô chọn nhiều dùng chung cho 2 khối: "Lọc theo" (#filterBar) và "Loại trừ"
// (#excludeBar). msContext() trả về đúng bộ state + vùng DOM theo `kind`; luôn
// gọi lúc cần (không cache) vì state.filters/excludes bị gán lại khi tải dữ liệu.
function msContext(kind) {
  return kind === 'exclude'
    ? { root: '#excludeBar', sets: state.excludes, ui: state.msUIExclude }
    : { root: '#filterBar', sets: state.filters, ui: state.msUI };
}
function msControlEl(field, kind) {
  return $(`${msContext(kind).root} .ms-control[data-field="${field}"]`);
}

function renderMultiSelect(field, kind = 'include') {
  const container = msControlEl(field, kind);
  if (!container) return;
  const ctx = msContext(kind);
  const ui = ctx.ui[field];
  const selected = ctx.sets[field];
  const allOptions = getOptionsFor(field, kind);
  const searchLower = ui.search.trim().toLowerCase();
  const visibleOptions = searchLower
    ? allOptions.filter(o => optionMatchesSearch(field, filterOptionLabel(field, o), searchLower))
    : allOptions;

  // Gọn: khi không đang thao tác (đóng dropdown) và chọn nhiều -> chỉ hiện 1 chip tóm tắt.
  // Đầy đủ: khi đang mở dropdown để chỉnh sửa -> liệt kê hết (có scroll riêng, không đẩy vỡ trang).
  const isCollapsed = !ui.open && selected.size > MS_COLLAPSE_THRESHOLD;

  const chipsHtml = isCollapsed
    ? `<span class="ms-chip ms-chip-summary" data-role="ms-summary" title="Bấm để xem/chỉnh sửa danh sách đã chọn">
         ✓ Đã chọn ${selected.size} giá trị
         <span class="x" data-clear-all="1" title="Bỏ chọn tất cả">✕</span>
       </span>`
    : Array.from(selected).map(v => `
    <span class="ms-chip" data-value="${escapeHtml(v)}">
      ${escapeHtml(filterOptionLabel(field, v))}<span class="x" data-remove="${escapeHtml(v)}">✕</span>
    </span>`).join('');

  let dropdownHtml = '';
  if (ui.open) {
    const allSelectedVisible = visibleOptions.length > 0 && visibleOptions.every(o => selected.has(o));
    let optsHtml = '';
    if (visibleOptions.length === 0) {
      optsHtml = `<div class="ms-empty">Không tìm thấy giá trị phù hợp</div>`;
    } else {
      optsHtml = `<div class="ms-option all-option" data-toggle-all="1">
          <input type="checkbox" ${allSelectedVisible ? 'checked' : ''}> Chọn tất cả (${visibleOptions.length})
        </div>` +
        visibleOptions.slice(0, 300).map(o => `
          <div class="ms-option" data-value="${escapeHtml(o)}">
            <input type="checkbox" ${selected.has(o) ? 'checked' : ''}> ${escapeHtml(filterOptionLabel(field, o))}
          </div>`).join('');
    }
    dropdownHtml = `<div class="ms-dropdown">${optsHtml}</div>`;
  }

  // Yêu cầu (Cách khớp khi tìm địa chỉ): gợi ý ngay trong ô nhập cách gõ đúng
  // với chế độ khớp đang chọn (chỉ khác với trường 'diaChi').
  const placeholderText = field === 'diaChi'
    ? ((ADDR_MATCH_MODES.find(m => m.key === state.addrMatchMode) || {}).placeholder || 'Gõ để tìm...')
    : (kind === 'exclude' ? 'Gõ để tìm giá trị cần loại trừ...' : 'Gõ để tìm...');

  container.innerHTML = `
    <div class="ms-input-box ${ui.open ? 'ms-input-box-expanded' : ''}">
      ${chipsHtml}
      <input type="text" placeholder="${escapeHtml(placeholderText)}" value="${escapeHtml(ui.search)}" data-role="ms-search">
    </div>
    ${dropdownHtml}
  `;
}

function refreshFilterUIs() {
  FILTER_FIELDS.forEach(f => { renderMultiSelect(f, 'include'); renderMultiSelect(f, 'exclude'); });
  // Yêu cầu (Cách khớp khi tìm địa chỉ): đồng bộ lại <select> hiển thị đúng
  // chế độ đang lưu trong state (kể cả sau khi restoreFilterState() vừa nạp
  // lại từ localStorage lúc tải dữ liệu). Có 2 ô chọn (Lọc theo + Loại trừ).
  $all('.addr-match-select').forEach(el => { el.value = state.addrMatchMode; });
  renderExcludeStatus();
  renderPlateFilter();
}

const filterBar = $('#filterBar');
const excludeBar = $('#excludeBar');

/* ---- Khối "Loại trừ": dựng ô cho từng trường lọc + trạng thái bật/tắt ---- */
function buildExcludeBar() {
  const wrap = $('#excludeFields');
  if (!wrap) return;
  wrap.innerHTML = FILTER_FIELDS.filter(f => !FILTER_FIELDS_NO_EXCLUDE.includes(f)).map(f => `
    <div class="filter-field exclude-field" data-field="${f}">
      <label class="ex-toggle" title="Bật/tắt điều kiện loại trừ này (giữ nguyên các giá trị đã chọn)">
        <input type="checkbox" data-ex-toggle="${f}"> <span>Loại trừ ${escapeHtml(FILTER_LABELS[f])}</span>
      </label>
      ${f === 'diaChi' ? `<div class="addr-match-row">
        <label class="addr-match-label">Cách khớp</label>
        <select class="addr-match-select" id="addrMatchModeExclude" title="Chọn cách so khớp khi gõ tìm địa chỉ/phường-xã">
          ${ADDR_MATCH_MODES.map(m => `<option value="${m.key}">${escapeHtml(m.label)}</option>`).join('')}
        </select>
      </div>` : ''}
      <div class="ms-control${f === 'diaChi' ? ' ms-control-resizable' : ''}" data-field="${f}"></div>
    </div>`).join('');
}

// Đồng bộ công tắc bật/tắt, kiểu hiển thị "đang tắt" và dòng tóm tắt số loại trừ.
function renderExcludeStatus() {
  let activeValues = 0, activeFields = 0;
  FILTER_FIELDS.forEach(f => {
    const on = state.excludeOn[f];
    const n = state.excludes[f].size;
    const field = $(`#excludeBar .exclude-field[data-field="${f}"]`);
    if (field) {
      field.classList.toggle('ex-off', !on);
      field.classList.toggle('ex-has-values', n > 0);
      const chk = field.querySelector('[data-ex-toggle]');
      if (chk) chk.checked = on;
    }
    if (on && n > 0) { activeValues += n; activeFields += 1; }
  });
  const sum = $('#excludeSummary');
  if (sum) sum.textContent = activeValues
    ? `Đang loại trừ ${activeValues} giá trị ở ${activeFields} trường`
    : 'Chưa loại trừ gì';
  const clearBtn = $('#btnClearExcludes');
  if (clearBtn) clearBtn.disabled = FILTER_FIELDS.every(f => state.excludes[f].size === 0);
}

// Đổi "Cách khớp" địa chỉ ở BẤT KỲ ô nào (Lọc theo / Loại trừ): dùng chung 1
// chế độ, lưu lại và vẽ lại 2 ô địa chỉ. KHÔNG cần renderTable() vì chế độ khớp
// chỉ ảnh hưởng việc TÌM/CHỌN giá trị, không đổi các lựa chọn đã chọn.
document.addEventListener('change', (e) => {
  const sel = e.target.closest && e.target.closest('.addr-match-select');
  if (!sel) return;
  state.addrMatchMode = ADDR_MATCH_MODES.some(m => m.key === sel.value) ? sel.value : ADDR_MATCH_MODE_DEFAULT;
  persistFilterState();
  $all('.addr-match-select').forEach(el => { el.value = state.addrMatchMode; });
  renderMultiSelect('diaChi', 'include');
  renderMultiSelect('diaChi', 'exclude');
});

/* ---- Sự kiện ô chọn nhiều: gắn cho cả "Lọc theo" và "Loại trừ" ---- */
function bindMultiSelectEvents(rootEl, kind) {
  const fieldOf = (el) => el.closest('.ms-control').dataset.field;

  rootEl.addEventListener('focusin', (e) => {
    const input = e.target.closest('[data-role="ms-search"]');
    if (!input) return;
    const field = fieldOf(input);
    if (msContext(kind).ui[field].open) return; // đã mở sẵn -> khỏi render lại, tránh mất focus khi đang gõ
    msContext(kind).ui[field].open = true;
    refreshFilterUIs();
    // refreshFilterUIs() thay mới toàn bộ DOM của các ô lọc nên ô input vừa
    // focus bị thay bằng <input> mới và MẤT FOCUS -> phải focus lại đúng ô mới.
    const newInput = msControlEl(field, kind).querySelector('[data-role="ms-search"]');
    if (newInput) newInput.focus();
  });
  rootEl.addEventListener('input', (e) => {
    const input = e.target.closest('[data-role="ms-search"]');
    if (!input) return;
    const field = fieldOf(input);
    const ui = msContext(kind).ui[field];
    ui.search = input.value;
    ui.open = true;
    renderMultiSelect(field, kind);
    const newInput = msControlEl(field, kind).querySelector('[data-role="ms-search"]');
    if (newInput) { newInput.focus(); newInput.selectionStart = newInput.selectionEnd = newInput.value.length; }
  });
  rootEl.addEventListener('keydown', (e) => {
    const input = e.target.closest('[data-role="ms-search"]');
    if (!input || e.key !== 'Enter') return;
    e.preventDefault();
    const field = fieldOf(input);
    const ctx = msContext(kind);
    const search = ctx.ui[field].search.trim().toLowerCase();
    if (!search) return;
    const matches = getOptionsFor(field, kind).filter(o => optionMatchesSearch(field, filterOptionLabel(field, o), search));
    matches.forEach(m => ctx.sets[field].add(m));
    ctx.ui[field].search = '';
    state.page = 1;
    refreshFilterUIs();
    renderTable();
  });
  rootEl.addEventListener('click', (e) => {
    const clearAllBtn = e.target.closest('[data-clear-all]');
    const removeBtn = e.target.closest('[data-remove]');
    const option = e.target.closest('.ms-option');
    const control = e.target.closest('.ms-control');
    if (!control) return;
    const field = control.dataset.field;
    const ctx = msContext(kind);
    const set = ctx.sets[field];

    if (clearAllBtn) {
      e.stopPropagation();
      set.clear();
      state.page = 1;
      refreshFilterUIs(); renderTable();
      return;
    }
    const summaryChip = e.target.closest('[data-role="ms-summary"]');
    if (summaryChip) {
      const input = control.querySelector('[data-role="ms-search"]');
      if (input) input.focus();
      return;
    }
    if (removeBtn) {
      set.delete(removeBtn.dataset.remove);
      state.page = 1;
      refreshFilterUIs(); renderTable();
      return;
    }
    if (option) {
      if (option.dataset.toggleAll) {
        const toggleAllSearchLower = ctx.ui[field].search.trim().toLowerCase();
        const visible = getOptionsFor(field, kind).filter(o => optionMatchesSearch(field, filterOptionLabel(field, o), toggleAllSearchLower));
        const allSelected = visible.every(o => set.has(o));
        if (allSelected) visible.forEach(o => set.delete(o));
        else visible.forEach(o => set.add(o));
      } else {
        const val = option.dataset.value;
        if (set.has(val)) set.delete(val);
        else set.add(val);
      }
      state.page = 1;
      refreshFilterUIs(); renderTable();
    }
  });
}
bindMultiSelectEvents(filterBar, 'include');
if (excludeBar) {
  buildExcludeBar();
  bindMultiSelectEvents(excludeBar, 'exclude');

  // Bật/tắt từng điều kiện loại trừ (giữ nguyên các giá trị đã chọn).
  excludeBar.addEventListener('change', (e) => {
    const chk = e.target.closest('[data-ex-toggle]');
    if (!chk) return;
    state.excludeOn[chk.dataset.exToggle] = chk.checked;
    state.page = 1;
    refreshFilterUIs(); renderTable();
  });
  // Xóa riêng các điều kiện loại trừ (không đụng tới "Lọc theo").
  $('#btnClearExcludes').addEventListener('click', () => {
    FILTER_FIELDS.forEach(f => { state.excludes[f].clear(); state.excludeOn[f] = true; state.msUIExclude[f].search = ''; });
    state.page = 1;
    refreshFilterUIs(); renderTable();
  });
}
// Bấm ra ngoài ô nào thì đóng dropdown của ô đó (cả "Lọc theo" lẫn "Loại trừ").
document.addEventListener('click', (e) => {
  ['include', 'exclude'].forEach(kind => {
    FILTER_FIELDS.forEach(field => {
      const control = msControlEl(field, kind);
      const ui = msContext(kind).ui[field];
      if (control && !control.contains(e.target) && ui.open) {
        ui.open = false;
        renderMultiSelect(field, kind);
      }
    });
  });
});
$('#btnClearFilters').addEventListener('click', () => {
  FILTER_FIELDS.forEach(f => { state.filters[f].clear(); state.msUI[f].search = ''; });
  // "Xóa bộ lọc" cũng xóa luôn các điều kiện Loại trừ và bật lại công tắc của chúng.
  FILTER_FIELDS.forEach(f => { state.excludes[f].clear(); state.excludeOn[f] = true; state.msUIExclude[f].search = ''; });
  // Yêu cầu 2B: "Xóa bộ lọc" cũng bỏ tích 2 bộ lọc bổ sung (SĐT / nhiều xe).
  state.extraFilters.hasPhone = false;
  state.extraFilters.multiVehicle = false;
  // Yêu cầu #6: đưa 2 bộ lọc "đã thực hiện" / "cần liên hệ lại" về đúng trạng
  // thái mặc định của trang (BẬT — tự động loại khỏi danh sách), thay vì tắt hẳn.
  state.extraFilters.excludeDone = true;
  state.extraFilters.excludeRecontact = true;
  state.extraFilters.excludeSigned = false;
  // Yêu cầu (Lọc nhanh theo Địa bàn cũ): "Xóa bộ lọc" cũng bỏ chọn địa bàn cũ.
  state.quickDiaBan = null;
  updateQuickDiaBanButtonsUI();
  clearPlateFilter();   // "Xóa bộ lọc" cũng bỏ danh sách biển số đã dán
  renderSortBar();
  state.page = 1;
  // FIX BUG: trước đây xóa bộ lọc không reset trạng thái đã chọn xe (checkbox),
  // khiến các dòng đã chọn từ trước vẫn hiện "đã chọn" nhưng không bấm bỏ chọn
  // được nữa (do state cũ không khớp với dòng dữ liệu hiển thị lại sau khi lọc
  // thay đổi). Nay chủ động reset hoàn toàn danh sách xe đã chọn để xuất.
  state.exportSelected.clear();
  state.detailPinnedSelection.clear();
  refreshFilterUIs(); renderTable();
});

/* ------------------- 6b-2. LỌC NHANH THEO ĐỊA BÀN CŨ ----------------------- */
// Nhóm nút bấm 1 lần để lọc nhanh theo địa bàn cũ (Tam Đàn / Tam Thái / Phú
// Thịnh — Phú Thịnh gộp luôn "Tam Vinh"), kết hợp AND được với mọi bộ lọc
// khác đang có (bộ lọc "Địa chỉ", "Trạng thái xe"...). Hoạt động như nhóm nút
// chọn 1 (radio): bấm vào nút đang chọn sẽ BỎ CHỌN (quay lại danh sách đầy đủ).
function updateQuickDiaBanButtonsUI() {
  $all('[data-quick-diaban]').forEach(btn => {
    btn.classList.toggle('active', state.quickDiaBan === btn.dataset.quickDiaban);
  });
}
const quickDiaBanWrap = $('#quickDiaBanWrap');
if (quickDiaBanWrap) {
  quickDiaBanWrap.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-quick-diaban]');
    if (!btn) return;
    const key = btn.dataset.quickDiaban;
    state.quickDiaBan = (state.quickDiaBan === key) ? null : key;
    state.page = 1;
    updateQuickDiaBanButtonsUI();
    renderTable();
  });
}

/* ------------------- 6b-3. LỌC THEO DANH SÁCH BIỂN SỐ DÁN TỪ EXCEL ---------- */
// Người dùng copy 1 cột biển số từ Excel rồi dán vào ô #plateFilterInput. Nội dung được tách theo
// xuống dòng / tab / dấu , ; (Excel copy cột = mỗi ô 1 dòng), mỗi mục chuẩn hoá bằng c08IdKey()
// (bỏ khoảng trắng, "-", ".", viết hoa) nên "92A-123.45", "92a 12345", "92A12345" đều khớp nhau.
// Dòng tiêu đề (VD "Biển số") hoặc mục không giống biển số (thiếu chữ hoặc số) tự bị bỏ qua.
// Mục có khoảng trắng bên trong chỉ được tách nhỏ khi MỌI phần đều trông như 1 biển số đầy đủ
// (VD "92A-12345 92B-23456"); còn "92A 12345" vẫn được hiểu là 1 biển số.
const plateKeyCache = new WeakMap();
function plateKeyOfRow(row) {
  const src = row.bienSo;
  let c = plateKeyCache.get(row);
  if (!c || c.src !== src) { c = { src, key: c08IdKey(src) }; plateKeyCache.set(row, c); }
  return c.key;
}
function looksLikePlateKey(k) { return k.length >= 4 && /\d/.test(k) && /[A-Z]/.test(k); }
function parsePlateList(raw) {
  const labels = new Map();
  const add = (text) => {
    const k = c08IdKey(text);
    if (looksLikePlateKey(k) && !labels.has(k)) labels.set(k, text.trim());
  };
  String(raw || '').split(/[\r\n\t,;]+/).forEach(tok => {
    const t = tok.trim().replace(/^"+|"+$/g, '');
    if (!t) return;
    const pieces = t.split(/\s+/);
    if (pieces.length > 1 && pieces.every(p => c08IdKey(p).length >= 6 && looksLikePlateKey(c08IdKey(p)))) pieces.forEach(add);
    else add(t);
  });
  return labels;
}
function setPlateFilter(raw) {
  const labels = parsePlateList(raw);
  state.plateFilter = { raw: String(raw || ''), keys: new Set(labels.keys()), labels };
}
function clearPlateFilter() {
  setPlateFilter('');
  const ta = $('#plateFilterInput');
  if (ta) ta.value = '';
}
// Vẽ lại dòng trạng thái + nút xóa (KHÔNG ghi đè ô nhập khi người dùng đang gõ/dán trong đó).
function renderPlateFilter() {
  const wrap = $('#plateFilterWrap');
  if (!wrap) return;
  const pf = state.plateFilter;
  const ta = $('#plateFilterInput'), status = $('#plateFilterStatus'), btn = $('#btnClearPlateFilter');
  if (ta && document.activeElement !== ta && ta.value !== pf.raw) ta.value = pf.raw;
  if (btn) btn.disabled = !pf.raw.trim();
  wrap.classList.toggle('has-values', pf.keys.size > 0);
  if (!status) return;
  status.title = '';
  status.classList.remove('warn');
  if (!pf.raw.trim()) { status.textContent = 'Chưa dán danh sách.'; return; }
  if (!pf.keys.size) {
    status.textContent = 'Không nhận diện được biển số nào trong nội dung đã dán.';
    status.classList.add('warn');
    return;
  }
  const found = new Set(); let matched = 0;
  state.rawData.forEach(r => { const k = plateKeyOfRow(r); if (pf.keys.has(k)) { found.add(k); matched++; } });
  const missing = Array.from(pf.keys).filter(k => !found.has(k));
  const shown = getFiltered(null).length;   // đã gồm cả các bộ lọc/loại trừ khác đang bật
  let text = `Nhận diện ${pf.keys.size} biển số · khớp ${matched} xe`;
  if (shown < matched) text += ` · đang hiện ${shown} (còn lại bị ẩn bởi bộ lọc/loại trừ khác)`;
  if (missing.length) {
    text += ` · ${missing.length} biển không có trong dữ liệu`;
    status.title = 'Không tìm thấy: ' + missing.slice(0, 30).map(k => pf.labels.get(k) || k).join(', ') + (missing.length > 30 ? ', …' : '');
  }
  status.textContent = text;
  if (missing.length || shown < matched) status.classList.add('warn');
}
(function bindPlateFilter() {
  const ta = $('#plateFilterInput');
  if (!ta) return;
  let timer = null;
  const apply = () => { setPlateFilter(ta.value); state.page = 1; refreshFilterUIs(); renderTable(); };
  // Dán / gõ / sửa -> áp dụng tự động sau 300ms (gộp nhiều lần gõ liên tiếp; dán danh sách lớn vẫn mượt).
  ta.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(apply, 300); });
  const btn = $('#btnClearPlateFilter');
  if (btn) btn.addEventListener('click', () => {
    clearTimeout(timer);
    clearPlateFilter();
    state.page = 1; refreshFilterUIs(); renderTable();
  });
})();

/* ------------------- 6c. THANH SẮP XẾP + LỌC BỔ SUNG + XUẤT EXCEL --------- */
// Yêu cầu 2A: vẽ danh sách tiêu chí sắp xếp đang chọn (kéo thêm được nhiều
// tiêu chí, mỗi tiêu chí có thể chọn cột + hướng tăng/giảm dần).
function renderSortBar() {
  const list = $('#sortCriteriaList');
  if (!list) return; // phòng trường hợp HTML chưa có (an toàn khi tái sử dụng script)
  if (!state.sortCriteria.length) {
    list.innerHTML = `<p class="hint" style="margin:2px 0 6px;">Chưa chọn tiêu chí nào — bấm "+ Thêm tiêu chí" bên dưới. Có thể thêm nhiều tiêu chí, tiêu chí phía trên được ưu tiên trước.</p>`;
  } else {
    list.innerHTML = state.sortCriteria.map((c, idx) => `
      <div class="sort-criteria-row" data-idx="${idx}">
        <span class="sort-order-badge">${idx + 1}</span>
        <select class="sort-field-select" data-idx="${idx}">
          ${SORT_FIELDS.map(f => `<option value="${f.key}" ${f.key === c.field ? 'selected' : ''}>${escapeHtml(f.label)}</option>`).join('')}
        </select>
        <select class="sort-dir-select" data-idx="${idx}">
          <option value="asc" ${c.dir !== 'desc' ? 'selected' : ''}>Tăng dần (A→Z)</option>
          <option value="desc" ${c.dir === 'desc' ? 'selected' : ''}>Giảm dần (Z→A)</option>
        </select>
        <button type="button" class="btn btn-ghost btn-sm sort-remove-btn" data-idx="${idx}" title="Xóa tiêu chí này">✕</button>
      </div>`).join('');
  }
  const chkPhone = $('#chkHasPhone');
  const chkMulti = $('#chkMultiVehicle');
  const chkDone = $('#chkExcludeDone');
  const chkRecontact = $('#chkExcludeRecontact');
  const chkSigned = $('#chkExcludeSigned');
  if (chkPhone) chkPhone.checked = state.extraFilters.hasPhone;
  if (chkMulti) chkMulti.checked = state.extraFilters.multiVehicle;
  if (chkDone) chkDone.checked = state.extraFilters.excludeDone;
  if (chkRecontact) chkRecontact.checked = state.extraFilters.excludeRecontact;
  if (chkSigned) chkSigned.checked = state.extraFilters.excludeSigned;
}

const sortBarEl = $('#sortBar');
if (sortBarEl) {
  $('#btnAddSortCriteria').addEventListener('click', () => {
    // Ưu tiên gợi ý cột chưa được dùng làm tiêu chí, để khuyến khích kết hợp
    // nhiều tiêu chí khác nhau (VD: tên + địa chỉ + số lượng xe cùng gia đình).
    const usedFields = new Set(state.sortCriteria.map(c => c.field));
    const nextField = SORT_FIELDS.find(f => !usedFields.has(f.key)) || SORT_FIELDS[0];
    state.sortCriteria.push({ field: nextField.key, dir: 'asc' });
    renderSortBar();
    renderTable();
  });

  $('#sortCriteriaList').addEventListener('change', (e) => {
    const idx = parseInt(e.target.dataset.idx, 10);
    if (Number.isNaN(idx) || !state.sortCriteria[idx]) return;
    if (e.target.classList.contains('sort-field-select')) state.sortCriteria[idx].field = e.target.value;
    if (e.target.classList.contains('sort-dir-select')) state.sortCriteria[idx].dir = e.target.value;
    renderTable();
  });

  $('#sortCriteriaList').addEventListener('click', (e) => {
    const btn = e.target.closest('.sort-remove-btn');
    if (!btn) return;
    state.sortCriteria.splice(parseInt(btn.dataset.idx, 10), 1);
    renderSortBar();
    renderTable();
  });

  $('#btnClearSort').addEventListener('click', () => {
    state.sortCriteria = [];
    renderSortBar();
    renderTable();
  });

  $('#chkHasPhone').addEventListener('change', (e) => {
    state.extraFilters.hasPhone = e.target.checked;
    state.page = 1;
    renderTable();
  });
  $('#chkMultiVehicle').addEventListener('change', (e) => {
    state.extraFilters.multiVehicle = e.target.checked;
    state.page = 1;
    renderTable();
  });
  // Yêu cầu #6: 2 bộ lọc bổ sung mới — loại bỏ "đã thực hiện" / "cần liên hệ lại".
  const chkExcludeDoneEl = $('#chkExcludeDone');
  if (chkExcludeDoneEl) chkExcludeDoneEl.addEventListener('change', (e) => {
    state.extraFilters.excludeDone = e.target.checked;
    state.page = 1;
    renderTable();
  });
  const chkExcludeRecontactEl = $('#chkExcludeRecontact');
  if (chkExcludeRecontactEl) chkExcludeRecontactEl.addEventListener('change', (e) => {
    state.extraFilters.excludeRecontact = e.target.checked;
    state.page = 1;
    renderTable();
  });

  const chkExcludeSignedEl = $('#chkExcludeSigned');
  if (chkExcludeSignedEl) chkExcludeSignedEl.addEventListener('change', (e) => {
    state.extraFilters.excludeSigned = e.target.checked;
    state.page = 1;
    renderTable();
  });

  /* ---- Xuất file .xlsx theo đúng dữ liệu đã lọc + đã sắp xếp (để in) ---- */
  // Thư viện SheetJS (xlsx) được tải "lười" (chỉ khi bấm xuất) qua CDN, tránh
  // phải sửa index.html và giữ trang tải nhanh khi không dùng tới tính năng này.
  let xlsxLibPromise = null;
  function loadXlsxLib() {
    if (window.XLSX) return Promise.resolve(window.XLSX);
    if (xlsxLibPromise) return xlsxLibPromise;
    xlsxLibPromise = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = 'https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js';
      script.onload = () => resolve(window.XLSX);
      script.onerror = () => reject(new Error('Không tải được thư viện xuất Excel (kiểm tra kết nối mạng).'));
      document.head.appendChild(script);
    });
    return xlsxLibPromise;
  }

  const EXPORT_COLUMNS = [
    { header: 'STT', key: 'stt' }, { header: 'Biển số', key: 'bienSo' },
    { header: 'Số khung', key: 'soKhung' }, { header: 'Số máy', key: 'soMay' },
    { header: 'Nhãn hiệu', key: 'nhanHieu' }, { header: 'Loại xe', key: 'loaiXe' },
    { header: 'Chủ phương tiện', key: 'chuXe' }, { header: 'Số CCCD/MST', key: 'cccd' },
    { header: 'Địa chỉ đăng ký', key: 'diaChi' }, { header: 'Phường/Xã mới', key: 'phuongXaMoi' },
    { header: 'Trạng thái xe', key: 'trangThaiXe' }, { header: 'Ngày đăng ký', key: 'ngayDangKy' },
    { header: 'Số điện thoại', key: 'soDienThoai' }, { header: 'Ghi Chú', key: 'ghiChu' },
    { header: 'Người thực hiện', key: 'nguoiThucHien' },
  ];

  $('#btnExportXlsx').addEventListener('click', async () => {
    // Xuất đúng những gì đang thấy trên bảng: đã lọc (kể cả lọc bổ sung) VÀ
    // đã sắp xếp theo đúng thứ tự tiêu chí hiện tại — để in ra là dùng được ngay.
    const rows = getFiltered(null).slice().sort(compareBySortCriteria);
    if (!rows.length) { toast('Không có dòng nào để xuất theo bộ lọc hiện tại.', true); return; }
    // Đồng bộ STT xuất ra với STT đang hiển thị trên bảng: đánh lại liên tục từ 1.
    rows.forEach((row, i) => { row.stt = i + 1; });

    const btn = $('#btnExportXlsx');
    const oldText = btn.textContent;
    btn.disabled = true; btn.textContent = 'Đang xuất...';
    try {
      const XLSX = await loadXlsxLib();
      const aoa = [EXPORT_COLUMNS.map(c => c.header)]
        .concat(rows.map(r => EXPORT_COLUMNS.map(c => r[c.key] || '')));
      const ws = XLSX.utils.aoa_to_sheet(aoa);
      ws['!cols'] = EXPORT_COLUMNS.map(() => ({ wch: 20 }));
      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, 'Danh sách');
      const stamp = new Date().toISOString().slice(0, 10);
      XLSX.writeFile(wb, `DanhSachPhuongTien_${stamp}.xlsx`);
      toast(`Đã xuất ${rows.length} dòng ra file Excel.`);
    } catch (err) {
      toast('Lỗi khi xuất Excel: ' + (err && err.message ? err.message : String(err)), true);
    } finally {
      btn.disabled = false; btn.textContent = oldText;
    }
  });
}

/* ---------------------------- 7b. XUẤT BÁO CÁO C08 ---------------------------
   Báo cáo C08 — hậu kiểm xe 100 ngày (đợt 1). Xuất file .xlsx đúng 22 cột theo
   file mẫu "mẫu báo cáo C08.xlsx" (tiêu đề nền xanh đậm 1F497D, chữ trắng đậm,
   Times New Roman 10, có viền). Luồng: nút "Xuất báo cáo C08" -> hộp thoại chọn
   PHẠM VI (đang lọc / đã tích chọn / toàn bộ) + ĐƠN VỊ RÀ SOÁT mặc định -> tải file.

   NGUỒN DỮ LIỆU = 2 SHEET:
     1) "Tong hop"    : sheet chính đang làm việc (state.rawData) — quyết định DANH SÁCH xe
                        xuất ra và là nguồn ƯU TIÊN cho các cột trùng nhau.
     2) "DL PC08 do"  : sheet bổ sung (đọc qua Apps Script: action=readSheet, xem
                        AppsScript_C08Patch.gs). Ghép với "Tong hop" theo Mã ID -> OTO_ID
                        -> biển số -> số khung; dùng để ĐIỀN CÁC CỘT Tong hop còn trống
                        và các cột chỉ có bên PC08 (thường trú, nơi ở, tạm trú, chuyên đề...).
                        Cột "Kết quả rà soát" của sheet này SAI nên TUYỆT ĐỐI KHÔNG dùng.
   - Không đụng tới nút "Xuất Excel" cũ (EXPORT_COLUMNS / loadXlsxLib ở trên).
   - Cần thư viện có hỗ trợ style ô: dùng "xlsx-js-style" (bản fork tương thích
     API SheetJS). Nếu không tải được thì vẫn xuất được, chỉ mất định dạng màu.  */
const C08_UNIT_KEY = 'c08DefaultUnitV1';   // localStorage: đơn vị rà soát mặc định
const C08_SCOPE_KEY = 'c08ScopeV1';        // localStorage: phạm vi lần trước
// Từ đệm (đã bỏ dấu) được bỏ qua khi xét ghi chú có "chỉ lặp lại nhãn chuẩn" hay không.
const C08_FILLER_WORDS = /\b(da|xe|cong dan|chu|roi|va|la|co|duoc)\b/g;
const C08_RESULT_NOTE_MAX = 160;           // số ký tự tối đa lấy từ Ghi chú vào "Kết quả rà soát"
const C08_PC08_SHEET = 'DL PC08 do';       // tên sheet bổ sung trên Google Sheet

/* ---- Đọc sheet "DL PC08 do" ---- */
// Tên tiêu đề cột của sheet PC08 (đã bỏ dấu, chỉ giữ chữ + số) -> khoá nội bộ.
// KHÔNG có "Kết quả rà soát" ở đây (cố ý, dữ liệu đó không đúng).
const C08_PC_HEADER_ALIASES = {
  // Sheet thật dùng tiêu đề «MÃ XE (*)» (VD CT_MOTO_20N_423146) -> khoá 'maxe' cũng là Mã ID.
  maId: ['maid', 'maxe'], otoId: ['otoid', 'motoid'], soKhung: ['sokhung'], soMay: ['somay'],
  bienSo: ['bienso'], mauBien: ['maubien'], nhanHieu: ['nhanhieu'], loaiXe: ['loaixe'],
  chuXe: ['chuphuongtien', 'chuxe'], cccd: ['socccdmst', 'socccd', 'cccd', 'somst'],
  diaChi: ['diachidangky'], thuongTru: ['diachithuongtru', 'thuongtru'],
  noiO: ['noiohientai', 'noiohiennay'], tamTru: ['diachitamtru', 'tamtru'],
  ngayDangKy: ['ngaydangky'], trangThaiDK: ['trangthaidk', 'trangthaidangky'],
  chuyenDe: ['chuyende'],            // tiêu đề dài -> khớp theo "bắt đầu bằng" (xem c08PcKeyOfHeader)
  ngayDkDau: ['ngaydkdau'], soDienThoai: ['sodienthoai', 'sdt'], donVi: ['donvirasoat'],
};
// Chuẩn hoá tiêu đề: bỏ dấu, bỏ ký tự không phải chữ/số ("Số CCCD/MST" -> "socccdmst").
function c08HeaderKey(h) { return stripDiacritics(h).replace(/[^a-z0-9]/g, ''); }
function c08PcKeyOfHeader(h) {
  const k = c08HeaderKey(h);
  if (!k) return null;
  for (const key of Object.keys(C08_PC_HEADER_ALIASES)) {
    if (C08_PC_HEADER_ALIASES[key].some(a => k === a || (key === 'chuyenDe' && k.startsWith(a)))) return key;
  }
  return null;
}
// Khoá so khớp định danh: chỉ giữ chữ + số, viết hoa ("92B1-123.45" == "92b1 12345").
function c08IdKey(v) { return (v == null ? '' : String(v)).toUpperCase().replace(/[^A-Z0-9]/g, ''); }

// Dựng chỉ mục tra cứu từ dữ liệu thô của sheet PC08 (mảng các dòng, dòng tiêu đề
// có thể không nằm ở dòng 1 nên tự dò trong 15 dòng đầu: dòng nhận ra ≥ 3 cột).
// Trả về { count, byMaId, byOtoId, byBienSo, bySoKhung } (đều là Map).
function c08BuildPcIndex(values) {
  const idx = { count: 0, byMaId: new Map(), byOtoId: new Map(), byBienSo: new Map(), bySoKhung: new Map() };
  if (!Array.isArray(values) || !values.length) return idx;
  let headerRow = -1, colKeys = [];
  for (let i = 0; i < Math.min(values.length, 15); i++) {
    const keys = (values[i] || []).map(c08PcKeyOfHeader);
    if (keys.filter(Boolean).length >= 3) { headerRow = i; colKeys = keys; break; }
  }
  if (headerRow < 0) return idx;
  for (let i = headerRow + 1; i < values.length; i++) {
    const rec = {};
    (values[i] || []).forEach((cell, j) => {
      const key = colKeys[j];
      if (key && rec[key] == null) rec[key] = cell == null ? '' : String(cell).trim();
    });
    if (!Object.values(rec).some(v => v)) continue;
    idx.count++;
    const put = (map, k) => { if (k && !map.has(k)) map.set(k, rec); };   // trùng khoá -> giữ dòng đầu
    put(idx.byMaId, c08IdKey(rec.maId));
    put(idx.byOtoId, c08IdKey(rec.otoId));
    put(idx.byBienSo, c08IdKey(rec.bienSo));
    put(idx.bySoKhung, c08IdKey(rec.soKhung));
  }
  return idx;
}

// Tìm dòng PC08 tương ứng với 1 dòng Tong hop. Thứ tự: mã (Mã ID / MOTO_ID đối chiếu với cả
// cột «Mã xe» lẫn OTO_ID của PC08) -> biển số -> số khung.
function c08FindPc(row, pcIndex) {
  if (!pcIndex || !pcIndex.count) return null;
  const ids = [c08IdKey(row.maId), c08IdKey(row.motoId)].filter(Boolean);
  for (const k of ids) {
    const hit = pcIndex.byMaId.get(k) || pcIndex.byOtoId.get(k);
    if (hit) return hit;
  }
  return pcIndex.byBienSo.get(c08IdKey(row.bienSo))
    || pcIndex.bySoKhung.get(c08IdKey(row.soKhung))
    || null;
}

// Đọc sheet PC08 qua Apps Script. Trả về { index, warning }: không đọc được thì
// index = null và warning là thông báo cho người dùng (vẫn xuất được, chỉ thiếu cột bổ sung).
async function c08FetchPcIndex() {
  if (!isWriteConnected()) {
    return { index: null, warning: 'Đang ở chế độ CSV, không đọc được sheet «' + C08_PC08_SHEET + '» (cần kết nối Apps Script).' };
  }
  try {
    const url = state.gasUrl + (state.gasUrl.includes('?') ? '&' : '?') + 'action=readSheet&sheet=' + encodeURIComponent(C08_PC08_SHEET);
    const data = await (await fetch(url, { method: 'GET' })).json();
    if (!data || data.ok === false) {
      const msg = (data && data.error) || '';
      return { index: null, warning: isUnsupportedActionMsg(msg) || /unknown|không hỗ trợ/i.test(msg)
        ? 'Apps Script chưa có action readSheet — dán thêm AppsScript_C08Patch.gs rồi Deploy lại. Báo cáo chỉ dùng sheet Tong hop.'
        : 'Không đọc được sheet «' + C08_PC08_SHEET + '»: ' + msg };
    }
    const index = c08BuildPcIndex(data.values);
    if (!index.count) return { index: null, warning: 'Sheet «' + C08_PC08_SHEET + '» trống hoặc không nhận ra dòng tiêu đề. Báo cáo chỉ dùng sheet Tong hop.' };
    return { index, warning: '' };
  } catch (e) {
    return { index: null, warning: 'Không đọc được sheet «' + C08_PC08_SHEET + '»: ' + ((e && e.message) || e) };
  }
}

/* ---- Định dạng giá trị từng cột ---- */
// Lấy giá trị Tong hop; nếu trống thì lấy từ PC08.
function c08Pick(tongHop, pc) { return (tongHop || '').toString().trim() ? tongHop : (pc || ''); }

// Loại xe: "MAJESTY-Hai bánh từ 50-175cm3" -> "Hai bánh từ 50-175cm3".
// Bỏ mọi thứ đứng trước dấu '-' ĐẦU TIÊN mà sau nó là CHỮ (nhãn hiệu/tên xe).
// Dấu '-' đứng trước SỐ là của khoảng dung tích ("50-175cm3") nên không bị cắt;
// nhờ vậy "AB-125-Hai bánh từ 50-175cm3" vẫn ra đúng "Hai bánh từ 50-175cm3".
function c08CleanLoaiXe(v) {
  const s = (v || '').toString().trim();
  return s.replace(/^.*?-\s*(?=\p{L})/u, '').trim() || s;
}

// Lấy giá trị từ cột "lạ" của Tong hop (row._extra) theo từ khoá tiêu đề (không dấu).
function c08ExtraValue(row, keywords) {
  const extra = row && row._extra;
  if (!extra) return '';
  for (const h of Object.keys(extra)) {
    const nh = stripDiacritics(h);
    if (keywords.some(k => nh.includes(k))) return extra[h] || '';
  }
  return '';
}

/* ---- Cột "Kết quả rà soát" ----
   Căn cứ DUY NHẤT: Trạng thái xe + Ghi chú + Kết quả đối chiếu phiếu của sheet Tong hop
   (không dùng cột Kết quả rà soát của PC08). Suy ra các cụm chuẩn theo hướng dẫn của mẫu;
   chưa xác định được thì để trống. Bảng quy tắc dưới đây dễ chỉnh khi nghiệp vụ đổi.
   (re chạy trên chuỗi đã bỏ dấu + viết thường.)                                          */
// 1) Theo Trạng thái xe.
const C08_STATUS_RULES = [
  { re: /da thuc hien thu hoi/,        text: () => 'Đã thu hồi trên hệ thống' },
  { re: /da hoan thanh sang ten/,      text: () => 'Công dân đã thực hiện thủ tục sang tên' },
  // Quy tắc 2: "còn sử dụng" (trừ "không còn sử dụng") -> "Còn hoạt động".
  { re: /(?<!khong )con su dung/,        text: () => 'Còn hoạt động' },
  { re: /da ban phe lieu|hong, dang quan ly|ban khong ro nguoi su dung/,
    text: (st) => `Đã cập nhật trạng thái xe (${st})` },
];
// 2) Theo từ khoá trong Ghi chú / Kết quả đối chiếu phiếu (bỏ qua nếu có từ phủ định ngay phía trước).
const C08_KEYWORD_RULES = [
  { re: /cap nhat[^;.]{0,25}ma dinh danh|ma dinh danh[^;.]{0,25}cap nhat/, text: 'Cập nhật mã định danh' },
  // Quy tắc 2: ghi chú / phiếu nhắc "còn sử dụng" (bị phủ định như "không còn sử dụng" thì c08IsNegated loại).
  { re: /con su dung/,                                              text: 'Còn hoạt động' },
  { re: /thu hoi/,                                                  text: 'Đã thu hồi trên hệ thống' },
  { re: /huong dan/,                                                text: 'Đã hướng dẫn công dân' },
  { re: /da (hoan thanh|thuc hien|lam)[^;.]{0,25}sang ten/,         text: 'Công dân đã thực hiện thủ tục sang tên' },
];
// "chưa / không / cần / sẽ / đề nghị / yêu cầu" ngay trước cụm khớp -> chưa làm, không tính.
function c08IsNegated(norm, index) {
  return /\b(chua|khong|can|se|de nghi|yeu cau)\b/.test(norm.slice(Math.max(0, index - 15), index));
}
// Dấu vết tự sinh khi quét phiếu: «Trước cập nhật từ phiếu dd/mm: CCCD=xxxx» (chứa số CCCD cũ).
// Dùng để nhận biết công dân đã được cập nhật mã định danh; KHÔNG chép nguyên văn ra báo cáo.
const C08_TRACE_RE = /Trước cập nhật[^;\n|]*/gi;
const C08_TRACE_DETECT = /truoc cap nhat[^;|]*cccd\s*[=:]/;
function c08StripTrace(text) { return (text || '').toString().normalize('NFC').replace(C08_TRACE_RE, ' ').replace(/AI kiểm lần \d+:[^;\n|·]*/g, ' '); }

// Số CCCD 12 số. Excel hay cắt mất số 0 đầu nên 11 số toàn chữ số cũng được coi là CCCD (thiếu 1 số 0).
// MST (10/13 số) hoặc có chữ -> không phải.
function c08IsCccd12(v) {
  const d = (v || '').toString().replace(/[\s.'`]/g, '');
  return /^\d{12}$/.test(d) || /^\d{11}$/.test(d);
}

// Quy tắc 1: có «Trước cập nhật từ phiếu …: CCCD=…» trong Trạng thái xe / Ghi chú / Kết quả đối chiếu phiếu
// VÀ cột Số CCCD/MST là căn cước 12 số (hoặc 11 số do mất số 0 đầu) -> "Cập nhật mã định danh".
// Kiểm tra trên văn bản GỐC (chưa lọc), vì dấu vết có thể nằm trong đoạn 📷 sẽ bị lọc khỏi Ghi chú.
function c08IsIdentityUpdated(row) {
  const raw = [row.trangThaiXe, row.ghiChu, row.ketQuaPhieu].join(' ; ').normalize('NFC');
  const plain = stripDiacritics(raw);
  if (!C08_TRACE_DETECT.test(plain) || !c08IsCccd12(row.cccd)) return false;
  // Lấy các «CCCD=số cũ» trong dấu vết: chỉ tính là đã cập nhật nếu số cũ KHÁC số hiện tại (bỏ qua chênh lệch số 0 đầu do Excel)
  const olds = [];
  plain.replace(/(?:truoc cap nhat[^:|]*:|;)\s*cccd\s*=\s*([^;|]*)/g, (s0, v) => { olds.push(v); return s0; });
  return olds.length ? olds.some(o => !cccdSameLZ(o, row.cccd)) : true;
}

// Tên người sử dụng / người mua của xe (4 cột «Người sử dụng xe - …» ở Tong hop). Tên khoá nội bộ do
// scan-review.js đặt nên dò linh hoạt: thuộc tính của row HOẶC cột lạ (_extra) có tên chứa
// «người sử dụng»/«người mua» + «tên»/«họ tên» (loại trừ cột địa chỉ, CCCD, SĐT). Giá trị giữ chỗ coi như trống.
const C08_NO_NAME = /^(khong ro|chua (co|ro|biet)|k\.?r|n\/a|-+)$/;
function c08UserName(row) {
  const sources = Object.keys(row).filter(k => k !== '_extra' && k !== '_rowId').map(k => [k, row[k]]);
  Object.keys(row._extra || {}).forEach(h => sources.push([h, row._extra[h]]));
  for (const [k, v] of sources) {
    const nk = stripDiacritics(k).replace(/[^a-z0-9]/g, '');
    if (!/(nguoisudung|nguoimua|nsd)/.test(nk) || !/(ten|name)/.test(nk)) continue;
    if (/(diachi|cccd|dienthoai|sdt|address|phone)/.test(nk)) continue;
    const val = (v == null ? '' : String(v)).trim();
    if (val && !C08_NO_NAME.test(stripDiacritics(val))) return val;
  }
  return '';
}

// Quy tắc 3: phiếu/ghi chú cho biết «bán chưa sang tên».
const C08_SOLD_UNTRANSFERRED = /ban[^;.|]{0,15}chua[^;.|]{0,15}sang ten/;

// Ghi chú sạch: bỏ dấu vết tự sinh «📷Phiếu dd/mm: CCCD, SĐT...» (chỉ là nguồn dữ liệu, có thông tin cá nhân).
function c08CleanNote(text) {
  const cleaned = c08StripTrace(text).replace(/📷[^;\n|]*/g, ' ')
    .split(/[;|]/).map(x => x.trim()).filter(Boolean).join('; ');   // bỏ dấu ';' '|' thừa còn sót sau khi lọc
  return c08Shorten(cleaned, C08_RESULT_NOTE_MAX);
}
// Gọn chuỗi: gộp xuống dòng/khoảng trắng thừa, cắt bớt nếu quá dài.
function c08Shorten(text, max) {
  const s = (text || '').toString().replace(/\s+/g, ' ').trim();
  return s.length > max ? s.slice(0, max - 1).trimEnd() + '…' : s;
}
// Kết quả đối chiếu phiếu chỉ mang tính nhãn chung -> không đưa vào "Ghi chú:".
const C08_TRIVIAL_PHIEU = /^(khop|chua kiem|can kiem|da kiem)\b/;

function c08BuildResult(row) {
  const labels = [];
  const addLabel = (t) => { if (t && !labels.includes(t)) labels.push(t); };

  // 1) Trạng thái xe
  const status = (row.trangThaiXe || '').trim();
  const nStatus = stripDiacritics(status);
  C08_STATUS_RULES.forEach(r => { if (r.re.test(nStatus)) addLabel(r.text(status)); });

  // 2) Ghi chú + Kết quả đối chiếu phiếu -> từ khoá
  const note = c08CleanNote(row.ghiChu);
  const phieu = c08Shorten(c08StripTrace(row.ketQuaPhieu), C08_RESULT_NOTE_MAX);
  const norm = stripDiacritics(note + ' ; ' + phieu);
  const hits = [];   // các cụm đã được quy ra nhãn chuẩn (để biết ghi chú còn nội dung nào khác không)
  C08_KEYWORD_RULES.forEach(r => {
    const m = r.re.exec(norm);
    if (m && !c08IsNegated(norm, m.index)) { addLabel(r.text); hits.push(m[0]); }
  });

  // Quy tắc 1: đã cập nhật mã định danh (dấu vết «Trước cập nhật từ phiếu…: CCCD=…» + CCCD 12 số).
  if (c08IsIdentityUpdated(row)) addLabel('Cập nhật mã định danh');

  // Quy tắc 3: «bán chưa sang tên» mà CHƯA có tên người sử dụng/người mua -> "Bán không rõ người sử dụng".
  //   (Nếu Trạng thái xe đã là «Bán không rõ người sử dụng» thì quy tắc theo trạng thái ở trên đã xử lý.)
  let soldUnknown = false;
  if (C08_SOLD_UNTRANSFERRED.test(norm) && !/ban khong ro/.test(nStatus) && !c08UserName(row)) {
    addLabel('Bán không rõ người sử dụng');
    soldUnknown = true;
  }

  // 4) Nội dung cần ghi chú ngoài phần trạng thái -> "Ghi chú: ..."
  //    Nếu Ghi chú đã được quy ra cụm chuẩn ở bước 2 thì không chép lại nguyên văn (tránh lặp).
  //    Chỉ bỏ ghi chú khi sau khi trừ các cụm đã quy nhãn không còn nội dung nào khác;
  //    còn ý khác (vd «còn sử dụng, chủ đi làm xa») thì giữ nguyên để không mất thông tin.
  const extra = [];
  let rest = stripDiacritics(note);                                  // phần ghi chú còn lại sau khi bỏ các cụm đã quy nhãn
  hits.forEach(h => { rest = rest.split(h).join(' '); });
  rest = rest.replace(/[^a-z0-9 ]/g, ' ').replace(C08_FILLER_WORDS, ' ').replace(/\s+/g, ' ').trim();
  const noteRedundant = hits.length > 0 && !rest;                    // chỉ lặp lại nhãn -> không chép lại
  if (note && !noteRedundant) extra.push(note);
  //    Phiếu đã được quy ra nhãn «Bán không rõ người sử dụng» thì không chép lại.
  if (phieu && !soldUnknown && !C08_TRIVIAL_PHIEU.test(stripDiacritics(phieu))) extra.push('Đối chiếu phiếu: ' + phieu);
  if (extra.length) labels.push('Ghi chú: ' + extra.join(' | '));

  return labels.join('; ');   // chưa xác định được -> chuỗi rỗng (để trống)
}

// "Đơn vị rà soát": Người thực hiện -> Người kiểm phiếu -> cột «Đơn vị rà soát» của PC08
// -> giá trị mặc định. Bật "ghi đè" thì mọi dòng dùng giá trị mặc định.
function c08BuildUnit(row, ctx) {
  if (ctx.forceUnit && ctx.defaultUnit) return ctx.defaultUnit;
  return (row.nguoiThucHien || '').trim() || (row.nguoiKiemPhieu || '').trim()
    || (ctx.pc && ctx.pc.donVi) || ctx.defaultUnit || '';
}

// 22 cột theo đúng thứ tự + tiêu đề của file mẫu C08.
//  - get(row, ctx): ctx = { stt, pc (dòng PC08 khớp hoặc null), defaultUnit, forceUnit }.
//  - Cột trùng giữa 2 sheet: Tong hop trước, trống thì lấy PC08 (c08Pick).
//  - Cột chỉ PC08 có: PC08 trước, rồi cột lạ của Tong hop. Không có -> '' (để trống).
const C08_COLUMNS = [
  { header: 'STT',                get: (r, c) => c.stt, width: 6, center: true },
  { header: 'Mã ID',              get: (r, c) => c08Pick(r.maId, c.pc && c.pc.maId), width: 14 },
  { header: 'OTO_ID',             get: (r, c) => c08Pick(r.motoId, c.pc && c.pc.otoId), width: 14 },   // Tong hop đặt tên cột là MOTO_ID
  { header: 'Số khung',           get: (r, c) => c08Pick(r.soKhung, c.pc && c.pc.soKhung), width: 22 },
  { header: 'Số máy',             get: (r, c) => c08Pick(r.soMay, c.pc && c.pc.soMay), width: 18 },
  { header: 'Biển số',            get: (r, c) => c08Pick(r.bienSo, c.pc && c.pc.bienSo), width: 12 },
  { header: 'Màu biển',           get: (r, c) => c08Pick(r.mauBien, c.pc && c.pc.mauBien), width: 9 },
  { header: 'Nhãn hiệu',          get: (r, c) => c08Pick(r.nhanHieu, c.pc && c.pc.nhanHieu), width: 14 },
  { header: 'Loại xe',            get: (r, c) => c08CleanLoaiXe(c08Pick(r.loaiXe, c.pc && c.pc.loaiXe)), width: 20 },
  { header: 'Chủ phương tiện',    get: (r, c) => c08Pick(r.chuXe, c.pc && c.pc.chuXe), width: 24 },
  { header: 'Số CCCD/MST',        get: (r, c) => c08Pick(r.cccd, c.pc && c.pc.cccd), width: 15 },
  { header: 'Địa chỉ đăng ký',    get: (r, c) => c08Pick(r.diaChi, c.pc && c.pc.diaChi), width: 34 },
  { header: 'Địa chỉ thường trú', get: (r, c) => (c.pc && c.pc.thuongTru) || c08ExtraValue(r, ['thuong tru']), width: 30 },
  { header: 'Nơi ở hiện tại',     get: (r, c) => (c.pc && c.pc.noiO) || c08ExtraValue(r, ['noi o hien tai', 'noi o hien nay']), width: 30 },
  { header: 'Địa chỉ tạm trú',    get: (r, c) => (c.pc && c.pc.tamTru) || c08ExtraValue(r, ['tam tru']), width: 30 },
  { header: 'Ngày đăng ký',       get: (r, c) => c08Pick(r.ngayDangKy, c.pc && c.pc.ngayDangKy), width: 12, center: true },
  { header: 'Trạng thái ĐK',      get: (r, c) => c08Pick(r.trangThaiDK, c.pc && c.pc.trangThaiDK), width: 14 },
  { header: 'Chuyên đề (Mã định danh/ xe hết niên hạn/ xe 2 chu kỳ chưa kiểm định/ ô tô nhãn hiệu lạ 20 năm/ mô tô nhãn hiện lạ 20 năm)',
    get: (r, c) => (c.pc && c.pc.chuyenDe) || c08ExtraValue(r, ['chuyen de']), width: 28 },
  { header: 'Ngày ĐK đầu',        get: (r, c) => c08Pick(r.ngayDkDau, c.pc && c.pc.ngayDkDau), width: 12, center: true },
  { header: 'Số điện thoại',      get: (r, c) => c08Pick(r.soDienThoai, c.pc && c.pc.soDienThoai), width: 14 },
  { header: 'Kết quả rà soát (đã cập nhật mã định danh/đã thu hồi trên hệ thống/ đã cập nhật trạng thái xe/ đã hướng dẫn công dân/ công dân đã thực hiện thủ tục sang tên,…)',
    get: (r) => c08BuildResult(r), width: 50 },
  { header: 'Đơn vị rà soát',     get: (r, c) => c08BuildUnit(r, c), width: 18 },
];

// Lấy danh sách xe theo phạm vi: 'filtered' | 'selected' | 'all'.
//  - filtered: đúng như bảng chính (đã lọc + loại trừ + sắp xếp), không sửa row.stt.
function c08GetRows(scope) {
  if (scope === 'all') return state.rawData.slice();
  if (scope === 'selected') {
    return state.rawData.filter(r => state.exportSelected.has(r._rowId)).sort(compareBySortCriteria);
  }
  return getFiltered(null).slice().sort(compareBySortCriteria);
}

// Dựng mảng-của-mảng (header + dữ liệu); STT tự đánh từ 1. opts.pcIndex = chỉ mục sheet PC08 (hoặc null).
function c08BuildAoa(rows, opts) {
  const aoa = [C08_COLUMNS.map(c => c.header)];
  rows.forEach((row, i) => {
    const ctx = { stt: i + 1, pc: c08FindPc(row, opts.pcIndex), defaultUnit: opts.defaultUnit, forceUnit: opts.forceUnit };
    aoa.push(C08_COLUMNS.map(c => {
      const v = c.get(row, ctx);
      return v == null ? '' : v;   // giữ nguyên số (STT) / chuỗi (CCCD, số khung...) để không mất số 0 đầu
    }));
  });
  return aoa;
}

// Tải thư viện xlsx (lười, chỉ khi bấm xuất). Ưu tiên bản có hỗ trợ style ô
// (xlsx-js-style, tương thích API SheetJS); thất bại -> dùng SheetJS thường
// (không có màu) thay vì báo lỗi, để vẫn xuất được file.
// (loadXlsxLib của nút "Xuất Excel" nằm trong hàm cục bộ nên không gọi lại được.)
const C08_LIB_STYLE_URL = 'https://cdn.jsdelivr.net/npm/xlsx-js-style@1.2.0/dist/xlsx.bundle.js';
const C08_LIB_PLAIN_URL = 'https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js';
function c08LoadScript(url) {
  return new Promise((resolve) => {
    const s = document.createElement('script');
    s.src = url;
    s.onload = () => resolve(true);
    s.onerror = () => resolve(false);
    document.head.appendChild(s);
  });
}
let c08LibPromise = null;
// Trả về { XLSX, styled } hoặc null nếu không tải được thư viện nào.
function c08LoadLib() {
  if (c08LibPromise) return c08LibPromise;
  c08LibPromise = (async () => {
    if (window.__xlsxStyleReady) return { XLSX: window.XLSX, styled: true };
    if (await c08LoadScript(C08_LIB_STYLE_URL) && window.XLSX) {
      window.__xlsxStyleReady = true;   // bản fork ghi đè window.XLSX nhưng vẫn tương thích nút "Xuất Excel" cũ
      return { XLSX: window.XLSX, styled: true };
    }
    if (window.XLSX || (await c08LoadScript(C08_LIB_PLAIN_URL) && window.XLSX)) return { XLSX: window.XLSX, styled: false };
    return null;
  })();
  // Lỗi mạng -> cho phép thử lại ở lần bấm sau.
  c08LibPromise.then(r => { if (!r) c08LibPromise = null; });
  return c08LibPromise;
}

// Tạo workbook C08 có định dạng như mẫu. `styled` = false nếu chỉ có SheetJS thường.
function c08BuildWorkbook(XLSX, aoa, styled) {
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  ws['!cols'] = C08_COLUMNS.map(c => ({ wch: c.width }));
  ws['!rows'] = [{ hpt: 110 }];                       // dòng tiêu đề cao để chứa 2 tiêu đề dài
  const lastRow = aoa.length - 1;
  ws['!autofilter'] = { ref: XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: lastRow, c: C08_COLUMNS.length - 1 } }) };
  if (styled) {
    const thin = { style: 'thin', color: { rgb: '000000' } };
    const border = { top: thin, bottom: thin, left: thin, right: thin };
    const headStyle = {
      font: { name: 'Times New Roman', sz: 10, bold: true, color: { rgb: 'FFFFFF' } },
      fill: { patternType: 'solid', fgColor: { rgb: '1F497D' } },
      alignment: { horizontal: 'center', vertical: 'center', wrapText: true },
      border,
    };
    for (let r = 0; r <= lastRow; r++) {
      for (let c = 0; c < C08_COLUMNS.length; c++) {
        const addr = XLSX.utils.encode_cell({ r, c });
        if (!ws[addr]) ws[addr] = { t: 's', v: '' };   // ô trống vẫn có viền
        ws[addr].s = r === 0 ? headStyle : {
          font: { name: 'Times New Roman', sz: 10 },
          alignment: { horizontal: C08_COLUMNS[c].center ? 'center' : 'left', vertical: 'top', wrapText: true },
          border,
        };
      }
    }
  }
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, ws, 'Sheet1');   // đúng tên sheet của file mẫu
  return wb;
}

// Thực hiện xuất: lấy dòng theo phạm vi -> dựng workbook -> tải về.
async function exportC08(scope, opts) {
  const rows = c08GetRows(scope);
  if (!rows.length) { toast('Không có dòng nào để xuất báo cáo C08 theo phạm vi đã chọn.', true); return false; }
  // Đọc thêm sheet "DL PC08 do"; lỗi thì vẫn xuất (chỉ Tong hop) và báo rõ lý do.
  const pc = await c08FetchPcIndex();
  opts = Object.assign({}, opts, { pcIndex: pc.index });
  const lib = await c08LoadLib();
  if (!lib) { toast('Không tải được thư viện xuất Excel (kiểm tra kết nối mạng).', true); return false; }
  const { XLSX, styled } = lib;
  const wb = c08BuildWorkbook(XLSX, c08BuildAoa(rows, opts), styled);
  const stamp = new Date().toISOString().slice(0, 10);
  XLSX.writeFile(wb, `BaoCao_C08_HauKiemXe100Ngay_Dot1_${stamp}.xlsx`);
  toast(`Đã xuất báo cáo C08: ${rows.length} dòng` + (pc.index ? ` (ghép sheet «${C08_PC08_SHEET}»).` : '.')
    + (styled ? '' : ' Không có định dạng màu do không tải được thư viện style.')
    + (pc.warning ? ' ⚠ ' + pc.warning : ''), !!pc.warning);
  return true;
}

/* ---- Giao diện: nút + hộp thoại chọn phạm vi / đơn vị rà soát ---- */
function c08ReadScope() {
  const el = document.querySelector('input[name="c08Scope"]:checked');
  return el ? el.value : 'filtered';
}
function openC08Modal() {
  // Cập nhật số lượng từng phạm vi mỗi lần mở (bộ lọc / lựa chọn có thể đã đổi).
  const nFiltered = getFiltered(null).length;
  const nSelected = state.rawData.filter(r => state.exportSelected.has(r._rowId)).length;
  $('#c08CntFiltered').textContent = nFiltered;
  $('#c08CntSelected').textContent = nSelected;
  $('#c08CntAll').textContent = state.rawData.length;
  $('input[name="c08Scope"][value="selected"]').disabled = nSelected === 0;
  let scope = 'filtered';
  try { scope = localStorage.getItem(C08_SCOPE_KEY) || 'filtered'; } catch (e) { /* bỏ qua */ }
  if (scope === 'selected' && nSelected === 0) scope = 'filtered';
  const radio = $(`input[name="c08Scope"][value="${scope}"]`) || $('input[name="c08Scope"][value="filtered"]');
  radio.checked = true;
  try { $('#c08Unit').value = localStorage.getItem(C08_UNIT_KEY) || ''; } catch (e) { /* bỏ qua */ }
  openModal('c08Modal');
}
const btnExportC08 = $('#btnExportC08');
if (btnExportC08) btnExportC08.addEventListener('click', () => {
  if (!state.rawData.length) { toast('Chưa có dữ liệu để xuất báo cáo C08.', true); return; }
  openC08Modal();
});
const btnDoExportC08 = $('#btnDoExportC08');
if (btnDoExportC08) btnDoExportC08.addEventListener('click', async () => {
  const scope = c08ReadScope();
  const defaultUnit = ($('#c08Unit').value || '').trim();
  const forceUnit = $('#c08ForceUnit').checked;
  try { localStorage.setItem(C08_SCOPE_KEY, scope); localStorage.setItem(C08_UNIT_KEY, defaultUnit); } catch (e) { /* bỏ qua */ }
  const oldText = btnDoExportC08.textContent;
  btnDoExportC08.disabled = true; btnDoExportC08.textContent = 'Đang xuất...';
  try {
    if (await exportC08(scope, { defaultUnit, forceUnit })) closeModal('c08Modal');
  } catch (err) {
    toast('Lỗi khi xuất báo cáo C08: ' + (err && err.message ? err.message : String(err)), true);
  } finally {
    btnDoExportC08.disabled = false; btnDoExportC08.textContent = oldText;
  }
});


/* ---------------------------- 7c. XUẤT TRANG IN ----------------------------
   Nút "Xuất trang in" -> hộp thoại chọn cột + khổ giấy -> dựng 1 trang in riêng
   trong iframe ẩn rồi gọi hộp thoại in của trình duyệt (in giấy hoặc Lưu PDF).
   - Dữ liệu in = đúng danh sách đang thấy: getFiltered(null) + compareBySortCriteria
     (giống bảng chính và Xuất Excel), STT đánh lại từ 1 theo danh sách đó.
   - Lựa chọn cột + khổ giấy lưu vào localStorage (PRINT_SETTINGS_KEY).
   - Dùng iframe riêng nên KHÔNG đụng tới CSS @media print của Bản cam kết.       */
const PRINT_SETTINGS_KEY = 'vehiclePrintSettingsV1';
// Yêu cầu (Đánh dấu đã in): lưu danh sách các xe đã được đánh dấu "Đã in"
// (chỉ ở trình duyệt này, không đồng bộ Sheet) để có thể LOẠI TRỪ khi in lần
// sau -> dễ xác định phần chưa in. Khoá nhận diện 1 xe theo thứ tự ưu tiên
// giống MATCH_KEY_PRIORITY (mã ID/MOTO_ID/biển số), dự phòng số khung rồi
// đến CCCD+biển số, để vẫn ổn định qua các lần tải lại dữ liệu.
const PRINTED_MARKS_KEY = 'vehiclePrintedMarksV1';
function rowPrintKey(row) {
  for (const k of MATCH_KEY_PRIORITY) { if (row[k] && String(row[k]).trim()) return k + ':' + String(row[k]).trim(); }
  if (row.soKhung && row.soKhung.trim()) return 'soKhung:' + row.soKhung.trim();
  return 'cb:' + (row.cccd || '').trim() + '|' + (row.bienSo || '').trim();
}
function loadPrintedMarks() {
  try {
    const raw = localStorage.getItem(PRINTED_MARKS_KEY);
    const arr = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(arr) ? arr : []);
  } catch (e) { return new Set(); }
}
function savePrintedMarks() {
  try { localStorage.setItem(PRINTED_MARKS_KEY, JSON.stringify(Array.from(state.printedMarks))); }
  catch (e) { /* localStorage đầy/bị chặn -> bỏ qua */ }
  notifyDataChanged();
}
function isRowPrinted(row) { return state.printedMarks.has(rowPrintKey(row)); }
function markRowsPrinted(rows, printed) {
  rows.forEach(r => {
    const k = rowPrintKey(r);
    if (printed) state.printedMarks.add(k); else state.printedMarks.delete(k);
  });
  savePrintedMarks();
}

// nowrap: cột ngắn (biển số, số khung, CCCD, ngày, SĐT...) ưu tiên KHÔNG xuống
//   dòng để dễ đọc/đối chiếu; các cột dài (địa chỉ, ghi chú...) được xuống dòng.
// weight: độ rộng ước lượng (số ký tự) — chỉ dùng để tự chọn A4 ngang/dọc.
const PRINT_COLUMNS = [
  { key: 'stt',           header: 'STT',             locked: true, nowrap: true, weight: 4, align: 'center' },
  { key: 'bienSo',        header: 'Biển số',         nowrap: true, weight: 11, bold: true },
  { key: 'soKhung',       header: 'Số khung',        nowrap: true, weight: 18 },
  { key: 'soMay',         header: 'Số máy',          nowrap: true, weight: 14 },
  { key: 'nhanHieu',      header: 'Nhãn hiệu',       weight: 10 },
  { key: 'loaiXe',        header: 'Loại xe',         weight: 12 },
  { key: 'chuXe',         header: 'Chủ phương tiện', weight: 20 },
  { key: 'cccd',          header: 'Số CCCD/MST',     nowrap: true, weight: 13 },
  { key: 'diaChi',        header: 'Địa chỉ đăng ký', weight: 34 },
  { key: 'phuongXaMoi',   header: 'Phường/Xã mới',   weight: 16 },
  { key: 'trangThaiXe',   header: 'Trạng thái xe',   weight: 14 },
  { key: 'ngayDangKy',    header: 'Ngày đăng ký',    nowrap: true, weight: 10 },
  { key: 'soDienThoai',   header: 'Số điện thoại',   nowrap: true, weight: 11 },
  { key: 'ghiChu',        header: 'Ghi chú',         weight: 24 },
  { key: 'nguoiThucHien', header: 'Người thực hiện', weight: 11 },
];
const PRINT_DEFAULT_COLUMNS = ['stt', 'bienSo', 'chuXe', 'cccd', 'diaChi', 'soDienThoai', 'trangThaiXe', 'ghiChu'];
// Tổng weight <= ngưỡng này thì chế độ "Tự động" chọn A4 dọc, lớn hơn thì A4 ngang.
const PRINT_PORTRAIT_MAX_WEIGHT = 95;
// Cỡ chữ trên trang in: thử từ MAX xuống MIN (bước STEP) cho tới khi bảng vừa khổ giấy.
const PRINT_FONT_MAX_PT = 10;
const PRINT_FONT_MIN_PT = 7.5;
const PRINT_FONT_STEP_PT = 0.25;
const PRINT_PAGE_MARGIN_MM = 8;
// Danh sách quá dài (dễ treo trình duyệt/ra hàng trăm trang) -> hỏi xác nhận trước.
const PRINT_CONFIRM_ROWS = 2000;

// Yêu cầu (Nâng cấp chức năng In): thêm các tuỳ chọn lọc/mở rộng danh sách in,
// lưu chung với lựa chọn cột/khổ giấy (localStorage) để lần sau không phải
// chọn lại. excludePrinted: loại các dòng đã đánh dấu "Đã in". autoMark: sau
// khi in xong, tự động đánh dấu các dòng vừa in là "Đã in". expandSameCccd /
// expandSameNameOldId: xem expandPrintRows() bên dưới.
const PRINT_EXTRA_DEFAULTS = {
  excludePrinted: false,
  autoMarkPrinted: true,
  expandSameCccd: false,
  expandSameNameOldId: false,
};
function loadPrintSettings() {
  const fallback = { columns: PRINT_DEFAULT_COLUMNS.slice(), orientation: 'auto', ...PRINT_EXTRA_DEFAULTS };
  try {
    const raw = localStorage.getItem(PRINT_SETTINGS_KEY);
    if (!raw) return fallback;
    const data = JSON.parse(raw) || {};
    const known = new Set(PRINT_COLUMNS.map(c => c.key));
    const cols = Array.isArray(data.columns) ? data.columns.filter(k => known.has(k)) : [];
    const orientation = ['auto', 'landscape', 'portrait'].includes(data.orientation) ? data.orientation : 'auto';
    const extras = {};
    Object.keys(PRINT_EXTRA_DEFAULTS).forEach(k => {
      extras[k] = typeof data[k] === 'boolean' ? data[k] : PRINT_EXTRA_DEFAULTS[k];
    });
    // Dữ liệu lưu hỏng / không còn cột nào hợp lệ -> dùng cột mặc định.
    if (!cols.some(k => k !== 'stt')) return { columns: fallback.columns, orientation, ...extras };
    return { columns: cols, orientation, ...extras };
  } catch (e) { return fallback; }
}
function savePrintSettings(s) {
  try { localStorage.setItem(PRINT_SETTINGS_KEY, JSON.stringify(s)); } catch (e) { /* localStorage đầy/bị chặn -> bỏ qua */ }
}

// Danh sách cột thực sự sẽ in (đúng thứ tự cột trên bảng; STT luôn có).
function getPrintColumns(settings) {
  return PRINT_COLUMNS.filter(c => c.locked || settings.columns.includes(c.key));
}
function resolvePrintOrientation(cols, pref) {
  if (pref === 'landscape' || pref === 'portrait') return pref;
  const total = cols.reduce((sum, c) => sum + c.weight, 0);
  return total > PRINT_PORTRAIT_MAX_WEIGHT ? 'landscape' : 'portrait';
}

/* ---- Ghi chú người cùng gia đình / cùng chủ khi in -------------------------
   Quan hệ gia đình lấy từ cột Y (row.giaDinh = "Cùng gia đình với: CCCD|CCCD").
   Coi quan hệ là 2 chiều: A ghi B, hoặc B ghi A đều tính. Chỉ dẫn chiếu tới
   những người CÓ MẶT trong danh sách in (vì STT chỉ có nghĩa trong danh sách
   này). Trả về Map<_rowId, chuỗi ghi chú>.

   Logic (theo yêu cầu điều chỉnh):
   1) Cùng 1 người (cùng số CCCD, nhiều xe) không còn bị bỏ qua hoàn toàn như
      trước: nếu người đó có > 1 xe trong danh sách in, luôn ghi chú NGẮN GỌN
      "công dân có x xe cần rà soát" (không liệt kê chi tiết STT — vì đó vẫn
      chỉ là 1 người, không phải người khác trong gia đình).
   2) Ghi chú CHI TIẾT "có người trong gia đình tại STT …" chỉ dùng cho người
      KHÁC (khác số CCCD) được xác định qua cột "Người cùng gia đình". Nếu các
      dòng của "người chính" (cùng CCCD với dòng đang xét) đã được xếp GẦN
      NHAU và liền kề với dòng của người thân đó rồi (dễ nhận ra bằng mắt khi
      in ra), thì KHÔNG cần ghi chú chi tiết cho người thân đó nữa — chỉ ghi
      chi tiết khi họ KHÔNG nằm liền kề (xe/dòng của người thân nằm tách rời,
      cần dẫn chiếu STT để dễ tìm).                                          */
function buildPrintFamilyNotes(rows) {
  const listed = new Map(); // cccd -> { name, stts: [STT trong danh sách in] }
  rows.forEach((r, i) => {
    const c = (r.cccd || '').trim();
    if (!c) return;
    let e = listed.get(c);
    if (!e) { e = { name: (r.chuXe || '').trim(), stts: [] }; listed.set(c, e); }
    e.stts.push(i + 1);
  });
  // Chiều ngược: nếu dòng B (trong danh sách) ghi CCCD của A thì A cũng "có người gia đình" là B.
  const reverse = new Map(); // cccd của A -> Set cccd của các B ghi A vào cột gia đình
  rows.forEach(r => {
    const c = (r.cccd || '').trim();
    if (!c) return;
    parseFamilyIds(r.giaDinh).forEach(id => {
      if (!reverse.has(id)) reverse.set(id, new Set());
      reverse.get(id).add(c);
    });
  });

  // 1 dãy STT được coi là "đã xếp gần nhau" nếu, sau khi sắp xếp, nó tạo thành
  // 1 khối LIỀN MẠCH không có khoảng hở (VD [3,4,5] -> gần nhau; [3,7] -> không).
  function isAdjacentBlock(sttArr) {
    if (sttArr.length <= 1) return true;
    const sorted = [...sttArr].sort((a, b) => a - b);
    return sorted[sorted.length - 1] - sorted[0] + 1 === sorted.length;
  }

  const notes = new Map();
  rows.forEach((r, idx) => {
    const own = (r.cccd || '').trim();
    const parts = [];

    // (1) Cùng 1 người, nhiều xe -> ghi chú ngắn gọn "công dân có x xe cần rà soát".
    const selfEntry = own ? listed.get(own) : null;
    const selfCount = selfEntry ? selfEntry.stts.length : 1;
    if (selfCount > 1) parts.push(`công dân có ${selfCount} xe cần rà soát`);

    // (2) Người khác cùng gia đình (khác CCCD).
    const ids = new Set(parseFamilyIds(r.giaDinh));
    if (own && reverse.has(own)) reverse.get(own).forEach(id => ids.add(id));
    if (own) ids.delete(own); // (1) đã xử lý riêng, không tính là "người trong gia đình"
    const members = [];
    ids.forEach(id => { const e = listed.get(id); if (e) members.push(e); });

    if (members.length) {
      // Chỉ giữ lại chi tiết cho những người thân mà xe/dòng của họ CHƯA nằm
      // liền kề với (các) dòng của người chính đang được ghi chú -> nếu đã
      // liền kề (dễ thấy) thì bỏ, khỏi ghi chú chi tiết trùng lặp không cần thiết.
      const selfStts = selfEntry ? selfEntry.stts : [idx + 1];
      const needDetail = members.filter(m => !isAdjacentBlock([...selfStts, ...m.stts]));
      if (needDetail.length) {
        needDetail.sort((a, b) => a.stts[0] - b.stts[0]);
        const detailParts = needDetail.map(m => {
          const shown = m.stts.slice(0, 4).join(', ') + (m.stts.length > 4 ? ', …' : '');
          return `STT ${shown} ${m.name}`.trim();
        });
        parts.push('có người trong gia đình tại ' + detailParts.join('; '));
      }
    }

    if (parts.length) notes.set(r._rowId, parts.join('; '));
  });
  return notes;
}

// Tách "địa chỉ đăng ký" (row.diaChi, dạng "Thôn, Xã cũ" hoặc chỉ "Xã cũ" khi
// thiếu cấp thôn) thành { thon, xa }: xã = cụm CUỐI CÙNG (giữa các dấu phẩy),
// thôn = cụm ĐẦU TIÊN nếu địa chỉ có từ 2 cụm trở lên, ngược lại để trống.
function splitDiaChiThonXa(diaChi) {
  const segs = (diaChi || '').split(',').map(s => s.trim()).filter(Boolean);
  if (!segs.length) return { thon: '', xa: '' };
  return { thon: segs.length > 1 ? segs[0] : '', xa: segs[segs.length - 1] };
}

/* ---- Mở rộng danh sách in để "in theo thôn" / "in lẻ từng người" ----------
   Yêu cầu: khi in, cho phép CHỌN THÊM (tự động bổ sung vào danh sách đang in)
   các trường hợp liên quan sau đây, tìm trên TOÀN BỘ dữ liệu (không chỉ đang
   lọc) và kể cả những dòng đã đánh dấu "Đã in":
     a) Cùng số CCCD (từ 9 ký tự trở lên) — tức là chắc chắn cùng 1 người, dù
        dòng đó có đang bị bộ lọc hiện tại loại ra hay không.
     b) Cùng xã (cũ) nhưng khác thôn, trùng tên, và số CMND/CCCD của dòng KHÁC
        THÔN đó có độ dài <= 9 ký tự (số CMND cũ) — đây là dấu hiệu 1 người có
        thể bị ghi trùng ở 2 thôn khác nhau do dữ liệu cũ, cần rà soát gần
        người trùng tên.
   Trả về mảng dòng mới (rows gốc + các dòng mở rộng, đã loại trùng), CHƯA sắp
   xếp lại (gọi compareBySortCriteria bên ngoài nếu cần).                     */
function expandPrintRows(baseRows, opts) {
  const result = baseRows.slice();
  const seen = new Set(result.map(r => r._rowId));
  const addRow = (r) => { if (!seen.has(r._rowId)) { seen.add(r._rowId); result.push(r); } };

  if (opts.expandSameCccd) {
    const cccds = new Set();
    baseRows.forEach(r => { const c = (r.cccd || '').trim(); if (c.length >= 9) cccds.add(c); });
    if (cccds.size) {
      state.rawData.forEach(r => {
        const c = (r.cccd || '').trim();
        if (c.length >= 9 && cccds.has(c)) addRow(r);
      });
    }
  }

  if (opts.expandSameNameOldId) {
    // Lấy nền từ danh sách hiện có (kể cả những dòng vừa được mở rộng ở bước
    // trên) để 1 người vừa được thêm vào cũng được dùng làm "gốc" để tìm tiếp.
    const bases = result.map(r => ({ row: r, name: normalizeName(r.chuXe), addr: splitDiaChiThonXa(r.diaChi) }))
      .filter(b => b.name && b.addr.xa);
    if (bases.length) {
      state.rawData.forEach(r => {
        const c = (r.cccd || '').trim();
        if (!c || c.length > 9) return; // chỉ bắt số CMND cũ (<=9 ký tự)
        const name = normalizeName(r.chuXe);
        const addr = splitDiaChiThonXa(r.diaChi);
        if (!name || !addr.xa) return;
        const match = bases.some(b => b.name === name && b.addr.xa === addr.xa && b.addr.thon !== addr.thon);
        if (match) addRow(r);
      });
    }
  }

  return result;
}

/* ---- Dựng tài liệu HTML của trang in ---------------------------------------
   Bố trí: lề 8mm, bảng rộng 100% khổ giấy, lưới mảnh + dòng chẵn tô xám nhạt,
   dòng tiêu đề bảng lặp lại ở mỗi trang, mỗi dòng không bị cắt đôi giữa 2 trang.
   Script nhúng trong tài liệu tự thu nhỏ chữ (từ 10pt xuống tối thiểu 7,5pt)
   cho tới khi bảng vừa bề ngang khổ giấy, rồi gọi window.print().            */
function buildPrintDocument(rows, cols, orientation, notes) {
  const landscape = orientation === 'landscape';
  const paperW = landscape ? 297 : 210;
  const margin = PRINT_PAGE_MARGIN_MM;

  const theadHtml = cols.map(c =>
    `<th class="${c.align === 'center' ? 'ctr' : ''}">${escapeHtml(c.header)}</th>`).join('');

  const tbodyHtml = rows.map((r, i) => {
    const tds = cols.map(c => {
      let inner;
      if (c.key === 'stt') {
        inner = String(i + 1); // STT đánh lại từ 1 theo danh sách đang lọc + sắp xếp
      } else if (c.key === 'chuXe') {
        inner = `<span class="nm">${escapeHtml(r.chuXe)}</span>`;
        const note = notes.get(r._rowId);
        if (note) inner += `<div class="fam">↳ ${escapeHtml(note)}</div>`;
      } else {
        inner = escapeHtml(r[c.key]);
      }
      const cls = [c.nowrap ? 'nw' : '', c.align === 'center' ? 'ctr' : '', c.bold ? 'b' : ''].filter(Boolean).join(' ');
      return `<td class="${cls}">${inner}</td>`;
    }).join('');
    return `<tr>${tds}</tr>`;
  }).join('');

  const stamp = new Date().toLocaleString('vi-VN');
  const css = `
@page{size:A4 ${landscape ? 'landscape' : 'portrait'};margin:${margin}mm;
  @bottom-right{content:"Trang " counter(page) " / " counter(pages);font:7.5pt Arial,sans-serif;color:#555;}}
*{box-sizing:border-box;}
:root{--fs:${PRINT_FONT_MAX_PT}pt;}
html,body{margin:0;padding:0;background:#fff;}
body{font-family:'Segoe UI',Roboto,Arial,'Helvetica Neue',sans-serif;color:#000;font-size:var(--fs);line-height:1.22;
  -webkit-print-color-adjust:exact;print-color-adjust:exact;}
.sheet{width:${paperW - 2 * margin}mm;}
@media print{.sheet{width:auto;}}
.head{display:flex;justify-content:space-between;align-items:baseline;gap:8px;margin:0 0 1.5mm;}
.head .t{font-size:11pt;font-weight:700;letter-spacing:.02em;}
.head .m{font-size:8pt;color:#333;}
table{border-collapse:collapse;width:100%;}
th,td{border:.4pt solid #666;padding:.8mm 1.3mm;text-align:left;vertical-align:top;overflow-wrap:break-word;}
th{background:#e3e3e3;font-weight:700;vertical-align:middle;}
thead{display:table-header-group;}
tr{break-inside:avoid;page-break-inside:avoid;}
tbody tr:nth-child(even) td{background:#f3f3f3;}
.ctr{text-align:center;}
td.nw{white-space:nowrap;}
td.b,.nm{font-weight:600;}
.fam{font-size:.85em;font-style:italic;color:#222;margin-top:.3mm;line-height:1.15;}
body.force-wrap td.nw{white-space:normal;overflow-wrap:anywhere;}`;

  // Script tự thu nhỏ chữ + in. Tìm cỡ chữ lớn nhất còn vừa bề ngang bằng tìm nhị phân.
  const script = `
(function(){
  var MAX=${PRINT_FONT_MAX_PT}, MIN=${PRINT_FONT_MIN_PT}, STEP=${PRINT_FONT_STEP_PT};
  var root=document.documentElement, sheet=document.querySelector('.sheet'), table=document.querySelector('table');
  function setPt(p){ root.style.setProperty('--fs', p+'pt'); }
  function fits(){ return Math.max(table.getBoundingClientRect().width, sheet.scrollWidth) <= sheet.clientWidth + 1; }
  function fitAt(n){ setPt(MAX - n*STEP); return fits(); }
  function shrink(){
    var N=Math.round((MAX-MIN)/STEP);
    if (fitAt(0)) return true;
    if (!fitAt(N)) return false;
    var lo=0, hi=N;
    while (hi-lo>1){ var mid=(lo+hi)>>1; if (fitAt(mid)) hi=mid; else lo=mid; }
    setPt(MAX - hi*STEP);
    return true;
  }
  function go(){
    if (!shrink()){
      document.body.classList.add('force-wrap');
      if (!shrink()) setPt(MIN);
    }
    window.addEventListener('afterprint', function(){
      try { parent.postMessage({type:'vehicle-print-done'}, '*'); } catch(e){}
    });
    setTimeout(function(){ window.focus(); window.print(); }, 60);
  }
  window.addEventListener('load', function(){
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(go); else go();
  });
})();`;

  return `<!DOCTYPE html><html lang="vi"><head><meta charset="utf-8"><title>Danh sách phương tiện</title>
<style>${css}</style></head><body>
<div class="sheet">
<div class="head"><span class="t">DANH SÁCH PHƯƠNG TIỆN</span><span class="m">Tổng ${rows.length} dòng · In lúc ${escapeHtml(stamp)}</span></div>
<table><thead><tr>${theadHtml}</tr></thead><tbody>${tbodyHtml}</tbody></table>
</div>
<script>${script}<\/script>
</body></html>`;
}

// Dựng + in: tạo iframe ẩn (kích thước = khổ giấy để đo bề ngang chính xác).
function runPrintList(rows, settings) {
  const cols = getPrintColumns(settings);
  const orientation = resolvePrintOrientation(cols, settings.orientation);
  const html = buildPrintDocument(rows, cols, orientation, buildPrintFamilyNotes(rows));

  const old = document.getElementById('printFrame');
  if (old) old.remove();
  const iframe = document.createElement('iframe');
  iframe.id = 'printFrame';
  iframe.setAttribute('aria-hidden', 'true');
  const w = orientation === 'landscape' ? 297 : 210;
  const h = orientation === 'landscape' ? 210 : 297;
  iframe.style.cssText = `position:fixed;left:-99999px;top:0;border:0;width:${w}mm;height:${h}mm;`;
  const onMsg = (ev) => {
    if (ev.source !== iframe.contentWindow || !ev.data || ev.data.type !== 'vehicle-print-done') return;
    window.removeEventListener('message', onMsg);
    setTimeout(() => iframe.remove(), 1000);
  };
  window.addEventListener('message', onMsg);
  iframe.srcdoc = html;
  document.body.appendChild(iframe);
}

/* ---- Giao diện hộp thoại ---- */
let printRowCountAtOpen = 0;

function readPrintSettingsFromModal() {
  const columns = $all('#printColumnList input[data-key]').filter(i => i.checked).map(i => i.dataset.key);
  const get = (id, fallback) => { const el = $(id); return el ? el.checked : fallback; };
  return {
    columns,
    orientation: $('#printOrientation').value,
    excludePrinted: get('#chkPrintExcludePrinted', PRINT_EXTRA_DEFAULTS.excludePrinted),
    autoMarkPrinted: get('#chkPrintAutoMark', PRINT_EXTRA_DEFAULTS.autoMarkPrinted),
    expandSameCccd: get('#chkPrintExpandSameCccd', PRINT_EXTRA_DEFAULTS.expandSameCccd),
    expandSameNameOldId: get('#chkPrintExpandSameNameOldId', PRINT_EXTRA_DEFAULTS.expandSameNameOldId),
  };
}
// Tính danh sách dòng SẼ IN theo đúng luật: lọc + sắp xếp hiện tại (giống bảng
// chính) -> loại "Đã in" nếu bật -> mở rộng theo CCCD/tên trùng nếu bật (mở
// rộng LUÔN lấy trên toàn bộ dữ liệu, kể cả dòng đã đánh dấu "Đã in").
function computePrintRows(settings) {
  let rows = getFiltered(null).slice().sort(compareBySortCriteria);
  if (settings.excludePrinted) rows = rows.filter(r => !isRowPrinted(r));
  const beforeExpand = rows.length;
  if (settings.expandSameCccd || settings.expandSameNameOldId) {
    rows = expandPrintRows(rows, settings).sort(compareBySortCriteria);
  }
  return { rows, addedByExpand: rows.length - beforeExpand };
}
function renderPrintModal() {
  const s = loadPrintSettings();
  $('#printColumnList').innerHTML = PRINT_COLUMNS.map(c => {
    const on = c.locked || s.columns.includes(c.key);
    return `<label class="print-col-item ${on ? 'checked' : ''} ${c.locked ? 'locked' : ''}">
      <input type="checkbox" data-key="${c.key}" ${on ? 'checked' : ''} ${c.locked ? 'disabled' : ''}>
      <span>${escapeHtml(c.header)}</span></label>`;
  }).join('');
  $('#printOrientation').value = s.orientation;
  const setChk = (id, val) => { const el = $(id); if (el) el.checked = !!val; };
  setChk('#chkPrintExcludePrinted', s.excludePrinted);
  setChk('#chkPrintAutoMark', s.autoMarkPrinted);
  setChk('#chkPrintExpandSameCccd', s.expandSameCccd);
  setChk('#chkPrintExpandSameNameOldId', s.expandSameNameOldId);
  printRowCountAtOpen = getFiltered(null).length;
  updatePrintSummary();
}
function updatePrintSummary() {
  $all('#printColumnList .print-col-item').forEach(l => {
    l.classList.toggle('checked', l.querySelector('input').checked);
  });
  const s = readPrintSettingsFromModal();
  const el = $('#printSummary');
  if (!s.columns.some(k => k !== 'stt')) {
    el.innerHTML = '<span class="warn">Chưa chọn cột nào — hãy chọn ít nhất 1 cột để in.</span>';
    return;
  }
  const cols = getPrintColumns(s);
  const ori = resolvePrintOrientation(cols, s.orientation);
  const { rows, addedByExpand } = computePrintRows(s);
  let html = `Sẽ in <b>${rows.length}</b> dòng · <b>${cols.length}</b> cột · A4 <b>${ori === 'landscape' ? 'ngang' : 'dọc'}</b>${s.orientation === 'auto' ? ' (tự chọn)' : ''}`;
  if (s.excludePrinted) {
    html += `<div class="note">Đã loại các dòng đã đánh dấu "Đã in" (còn lại: phần chưa in, trong tổng ${printRowCountAtOpen} dòng theo bộ lọc hiện tại).</div>`;
  }
  if (addedByExpand > 0) {
    html += `<div class="note">Đã tự động thêm <b>${addedByExpand}</b> dòng liên quan (cùng CCCD / cùng xã khác thôn trùng tên), kể cả dòng đã in.</div>`;
  }
  if (!s.columns.includes('chuXe')) {
    html += '<div class="note">Cột "Chủ phương tiện" đang tắt nên sẽ không hiện ghi chú người cùng gia đình.</div>';
  }
  el.innerHTML = html;
}
// Lưu ngay khi người dùng đổi lựa chọn (chỉ lưu khi còn ít nhất 1 cột, tránh lưu trạng thái rỗng).
function persistPrintSettingsFromModal() {
  const s = readPrintSettingsFromModal();
  if (s.columns.some(k => k !== 'stt')) savePrintSettings(s);
  updatePrintSummary();
}

$('#btnPrintList').addEventListener('click', () => {
  renderPrintModal();
  openModal('printModal');
});
$('#printColumnList').addEventListener('change', persistPrintSettingsFromModal);
$('#printOrientation').addEventListener('change', persistPrintSettingsFromModal);
['#chkPrintExcludePrinted', '#chkPrintAutoMark', '#chkPrintExpandSameCccd', '#chkPrintExpandSameNameOldId'].forEach(id => {
  const el = $(id);
  if (el) el.addEventListener('change', persistPrintSettingsFromModal);
});
function setAllPrintColumns(keys) {
  $all('#printColumnList input[data-key]').forEach(i => { if (!i.disabled) i.checked = keys.includes(i.dataset.key); });
  persistPrintSettingsFromModal();
}
$('#btnPrintColsAll').addEventListener('click', () => setAllPrintColumns(PRINT_COLUMNS.map(c => c.key)));
$('#btnPrintColsNone').addEventListener('click', () => setAllPrintColumns([]));
$('#btnPrintColsDefault').addEventListener('click', () => setAllPrintColumns(PRINT_DEFAULT_COLUMNS));

$('#btnDoPrintList').addEventListener('click', () => {
  const s = readPrintSettingsFromModal();
  if (!s.columns.some(k => k !== 'stt')) { toast('Vui lòng chọn ít nhất 1 cột để in.', true); return; }
  savePrintSettings(s);
  const { rows } = computePrintRows(s);
  if (!rows.length) { toast('Không có dòng nào để in theo bộ lọc/tuỳ chọn hiện tại.', true); return; }
  if (rows.length > PRINT_CONFIRM_ROWS &&
      !window.confirm(`Danh sách có ${rows.length} dòng, in có thể ra rất nhiều trang và mất thời gian chuẩn bị. Vẫn tiếp tục?`)) return;
  toast(`Đang chuẩn bị trang in (${rows.length} dòng)...`);
  // Yêu cầu (Đánh dấu đã in): đánh dấu NGAY khi bắt đầu in (nếu bật tuỳ chọn),
  // để không phụ thuộc việc trình duyệt có báo "in xong" hay không.
  if (s.autoMarkPrinted) { markRowsPrinted(rows, true); renderTable(); }
  runPrintList(rows, s);
});

/* ---------------------------- 7. BẢNG DỮ LIỆU ------------------------------ */
$('#pageSizeSelect').addEventListener('change', (e) => {
  state.pageSize = parseInt(e.target.value, 10);
  state.page = 1;
  renderTable();
});

function updateRecordCount() {
  $('#recordCount').textContent = `${state.rawData.length} bản ghi`;
}

// SỬA LỖI (Yêu cầu #2): khi bộ lọc thay đổi, các xe ĐÃ CHỌN trước đó nhưng
// không còn nằm trong kết quả lọc hiện tại phải được TỰ ĐỘNG BỎ CHỌN — nếu
// không, chúng vẫn bị tính là "đã chọn" (ảnh hưởng số đếm, xuất Excel, tạo
// Bản cam kết, cập nhật hàng loạt...) dù người dùng không còn thấy chúng đâu
// trên danh sách để bỏ chọn thủ công. Hàm này chỉ giữ lại trong exportSelected
// những rowId thực sự có trong `visibleRows` (kết quả lọc hiện tại, CHƯA phân
// trang — tức là "còn thấy được nếu chuyển trang", chỉ loại bỏ khi bộ lọc thực
// sự đã thay đổi). Trả về true nếu có thay đổi (để nơi gọi biết mà vẽ lại nơi
// khác nếu cần, ví dụ panel chi tiết).
function pruneSelectionToRows(visibleRows) {
  const visibleIds = new Set(visibleRows.map(r => r._rowId));
  let changed = false;
  state.exportSelected.forEach(id => {
    // Xe được tích trong panel Chi tiết (đang mở) luôn được giữ lại, dù nằm
    // ngoài bộ lọc trang chủ — để Bản cam kết xuất đúng các xe đã chọn.
    if (state.detailPinnedSelection.has(id)) return;
    if (!visibleIds.has(id)) { state.exportSelected.delete(id); changed = true; }
  });
  return changed;
}

// Gọi khi panel Chi tiết đóng: bỏ ghim, rồi áp lại quy tắc "tự bỏ chọn xe không
// còn nằm trong bộ lọc" để không còn xe chọn ẩn mà người dùng không thấy.
function releaseDetailPins() {
  if (!state.detailPinnedSelection.size) return;
  state.detailPinnedSelection.clear();
  renderTable();
}

function renderTable() {
  // SỬA LỖI: trước đây persistFilterState() chỉ được gọi khi đổi "Cách khớp"
  // địa chỉ, nên các lựa chọn bộ lọc / tiêu chí sắp xếp / lọc bổ sung / lọc
  // nhanh địa bàn KHÔNG hề được lưu lại như mô tả ở persistFilterState().
  // renderTable() luôn được gọi lại ngay sau MỌI thay đổi liên quan (chọn giá
  // trị lọc, thêm/sửa/xoá tiêu chí sắp xếp, tick lọc bổ sung, lọc nhanh địa
  // bàn...), nên đây là 1 điểm duy nhất, an toàn để luôn lưu trạng thái mới nhất.
  persistFilterState();
  const filtered = getFiltered(null);
  // Yêu cầu 2A/2B: áp dụng sắp xếp (kết hợp nhiều tiêu chí) sau khi đã lọc,
  // trước khi phân trang, để thứ tự hiển thị và thứ tự xuất Excel khớp nhau.
  filtered.sort(compareBySortCriteria);
  // Yêu cầu: STT luôn chạy liên tục từ 1 theo ĐÚNG danh sách đang hiển thị
  // (sau khi đã lọc + sắp xếp) — không dùng lại STT gốc từ dữ liệu thô nữa.
  filtered.forEach((row, i) => { row.stt = i + 1; });
  // Yêu cầu #2: tự động bỏ chọn các xe không còn nằm trong bộ lọc hiện tại
  // (xem giải thích ở pruneSelectionToRows() phía trên).
  pruneSelectionToRows(filtered);
  $('#filteredCount').textContent = `${filtered.length} / ${state.rawData.length} dòng`;

  const totalPages = Math.max(1, Math.ceil(filtered.length / state.pageSize));
  if (state.page > totalPages) state.page = totalPages;
  const start = (state.page - 1) * state.pageSize;
  const pageRows = filtered.slice(start, start + state.pageSize);

  const tbody = $('#tableBody');
  if (!pageRows.length) {
    tbody.innerHTML = `<tr><td colspan="17" class="empty-state">Không có dòng nào khớp bộ lọc.</td></tr>`;
  } else {
    tbody.innerHTML = pageRows.map(row => `
      <tr data-rowid="${row._rowId}" class="${state.exportSelected.has(row._rowId) ? 'selected-row' : ''} ${isRowPrinted(row) ? 'row-printed' : ''}" ${isRowPrinted(row) ? 'title="Đã đánh dấu: Đã in"' : ''}>
        <td class="col-chk"><input type="checkbox" data-role="row-chk" ${state.exportSelected.has(row._rowId) ? 'checked' : ''}></td>
        <td>${escapeHtml(row.stt)}</td>
        <td class="sticky-col col-sticky-bienso">${escapeHtml(row.bienSo)} ${isRowPrinted(row) ? '<span class="printed-badge" title="Đã in">🖨️</span>' : ''}${window.ScanHooks ? window.ScanHooks.badgeHtml(row) : ''}</td>
        <td>${escapeHtml(row.soKhung)}</td>
        <td>${escapeHtml(row.soMay)}</td>
        <td>${escapeHtml(row.nhanHieu)}</td>
        <td>${escapeHtml(row.loaiXe)}</td>
        <td class="sticky-col col-sticky-chuxe">${escapeHtml(row.chuXe)}</td>
        <td>${escapeHtml(row.cccd)}</td>
        <td>${escapeHtml(row.diaChi)}</td>
        <td>${escapeHtml(row.phuongXaMoi)}</td>
        <td>${buildRowStatusSelectHtml(row)}</td>
        <td>${escapeHtml(row.ngayDangKy)}</td>
        <td>${escapeHtml(row.soDienThoai)}</td>
        <td>${buildRowNoteInputHtml(row)}</td>
        <td>${buildRowCommitmentSelectHtml(row)}</td>
        <td>${buildRowAssigneeSelectHtml(row)}</td>
      </tr>
    `).join('');
  }

  renderPagination(totalPages, filtered.length);
  updateSelectedCount();
  updateSelectAllPageCheckbox(pageRows);
  setupMainHScrollSync();
}

// Yêu cầu (thanh trượt ngang dính cố định dưới chân trang): thanh
// #mainHScrollTrack dùng chung 1 <input type="range"> đồng bộ 2 chiều với
// thanh cuộn ngang GỐC của .table-wrap — luôn hiện rõ (position:sticky) dù
// danh sách xe rất dài, thay vì phải kéo xuống tận đáy bảng mới thấy được
// thanh cuộn ngang mặc định của trình duyệt.
function setupMainHScrollSync() {
  const track = $('#mainHScrollTrack');
  const range = $('#mainHScrollRange');
  const wrap = $('.table-wrap');
  if (!track || !range || !wrap) return;
  const maxScroll = Math.max(0, wrap.scrollWidth - wrap.clientWidth);
  if (maxScroll <= 2) { track.classList.add('hidden'); return; }
  track.classList.remove('hidden');
  range.max = String(maxScroll);
  range.value = String(wrap.scrollLeft || 0);

  let syncing = false;
  range.oninput = () => {
    if (syncing) return;
    syncing = true;
    wrap.scrollLeft = Number(range.value);
    syncing = false;
  };
  wrap.onscroll = () => {
    if (syncing) return;
    syncing = true;
    range.value = String(wrap.scrollLeft);
    syncing = false;
  };
}
window.addEventListener('resize', () => { if (typeof renderTable === 'function') setupMainHScrollSync(); });

function renderPagination(totalPages, totalRows) {
  const el = $('#pagination');
  if (totalPages <= 1) { el.innerHTML = ''; return; }
  const cur = state.page;
  const buttons = [];
  buttons.push(`<button data-page="${cur - 1}" ${cur === 1 ? 'disabled' : ''}>‹</button>`);
  const windowSize = 2;
  for (let p = 1; p <= totalPages; p++) {
    if (p === 1 || p === totalPages || (p >= cur - windowSize && p <= cur + windowSize)) {
      buttons.push(`<button data-page="${p}" class="${p === cur ? 'active' : ''}">${p}</button>`);
    } else if (p === cur - windowSize - 1 || p === cur + windowSize + 1) {
      buttons.push(`<span style="padding:6px 2px;">…</span>`);
    }
  }
  buttons.push(`<button data-page="${cur + 1}" ${cur === totalPages ? 'disabled' : ''}>›</button>`);
  el.innerHTML = buttons.join('');
}
$('#pagination').addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-page]');
  if (!btn || btn.disabled) return;
  state.page = parseInt(btn.dataset.page, 10);
  renderTable();
});

function updateSelectedCount() {
  $('#selectedCount').textContent = `${state.exportSelected.size} xe đã chọn để xuất`;
  const bulkBtn = $('#btnBulkUpdate');
  if (bulkBtn) bulkBtn.disabled = state.exportSelected.size === 0;
  // Yêu cầu #2: nút "Bỏ chọn tất cả" chỉ bật khi đang có ít nhất 1 xe được chọn.
  const deselectBtn = $('#btnDeselectAll');
  if (deselectBtn) deselectBtn.disabled = state.exportSelected.size === 0;
  // Yêu cầu (Đánh dấu đã in): 2 nút đánh dấu/bỏ đánh dấu cũng chỉ bật khi có
  // ít nhất 1 xe đang được chọn (dùng chung cơ chế chọn (checkbox) sẵn có).
  const markBtn = $('#btnMarkPrinted');
  if (markBtn) markBtn.disabled = state.exportSelected.size === 0;
  const unmarkBtn = $('#btnUnmarkPrinted');
  if (unmarkBtn) unmarkBtn.disabled = state.exportSelected.size === 0;
}

// Yêu cầu (Đánh dấu đã in): đánh dấu/bỏ đánh dấu "Đã in" cho các xe đang được
// tích chọn (checkbox) ở bảng chính — áp dụng trên MỌI trang/bộ lọc, giống
// hệt phạm vi của "Bỏ chọn tất cả" / "Cập nhật hàng loạt".
function selectedRowsForMarking() {
  return state.rawData.filter(r => state.exportSelected.has(r._rowId));
}
$('#btnMarkPrinted').addEventListener('click', () => {
  const rows = selectedRowsForMarking();
  if (!rows.length) return;
  markRowsPrinted(rows, true);
  toast(`Đã đánh dấu "Đã in" cho ${rows.length} xe.`);
});
$('#btnUnmarkPrinted').addEventListener('click', () => {
  const rows = selectedRowsForMarking();
  if (!rows.length) return;
  markRowsPrinted(rows, false);
  toast(`Đã bỏ đánh dấu "Đã in" cho ${rows.length} xe.`);
});

// Yêu cầu #2: "Bỏ chọn tất cả" ở trang chủ — xoá TOÀN BỘ lựa chọn hiện tại
// (trên mọi trang / không chỉ trang đang xem), vì selectedCount vốn cũng đang
// đếm theo toàn bộ state.exportSelected (không giới hạn theo trang).
$('#btnDeselectAll').addEventListener('click', () => {
  if (!state.exportSelected.size) return;
  state.exportSelected.clear();
  state.detailPinnedSelection.clear();
  renderTable();
  // Nếu panel chi tiết đang mở, vẽ lại để đồng bộ checkbox trong các bảng mini.
  if (currentDetailRow && !$('#detailOverlay').classList.contains('hidden')) {
    renderDetailPanelFor(currentDetailRow);
  }
  toast('Đã bỏ chọn tất cả.');
});
function updateSelectAllPageCheckbox(pageRows) {
  const chk = $('#chkSelectAllPage');
  if (!pageRows.length) { chk.checked = false; chk.indeterminate = false; return; }
  const allChecked = pageRows.every(r => state.exportSelected.has(r._rowId));
  const anyChecked = pageRows.some(r => state.exportSelected.has(r._rowId));
  chk.checked = allChecked;
  chk.indeterminate = anyChecked && !allChecked;
}
$('#chkSelectAllPage').addEventListener('change', (e) => {
  const filtered = getFiltered(null);
  const start = (state.page - 1) * state.pageSize;
  const pageRows = filtered.slice(start, start + state.pageSize);
  if (e.target.checked) pageRows.forEach(r => state.exportSelected.add(r._rowId));
  else pageRows.forEach(r => state.exportSelected.delete(r._rowId));
  renderTable();
});

$('#tableBody').addEventListener('click', (e) => {
  const tr = e.target.closest('tr[data-rowid]');
  if (!tr) return;
  const rowId = tr.dataset.rowid;
  if (e.target.closest('[data-role="row-chk"]')) {
    if (state.exportSelected.has(rowId)) state.exportSelected.delete(rowId);
    else state.exportSelected.add(rowId);
    renderTable();
    return;
  }
  // Yêu cầu #2: bấm vào ô Ghi chú / chọn Trạng thái / chọn Người thực hiện
  // ngay trên dòng KHÔNG được mở panel Chi tiết (chỉ để nhập liệu tại chỗ).
  if (e.target.closest('[data-role="row-status-select"], [data-role="row-note-input"], [data-role="row-commitment-select"], [data-role="row-assignee-select"]')) {
    return;
  }
  // Yêu cầu (bôi đen để copy thông tin dòng xe): nếu đây là thao tác kéo
  // chuột để chọn chữ (hoặc đang có vùng bôi đen), KHÔNG mở panel chi tiết —
  // xem giải thích chi tiết ở isTextSelectOrDragClick().
  if (isTextSelectOrDragClick(e)) return;
  openDetailPanel(rowId);
});

// Yêu cầu #2: xử lý thay đổi Trạng thái / Ghi chú / Người thực hiện nhập trực
// tiếp trên từng dòng ở bảng chính. Dùng "change" (không phải "input") để chỉ
// lưu khi người dùng đã gõ xong (rời khỏi ô / bấm Enter), tránh ghi liên tục.
$('#tableBody').addEventListener('change', async (e) => {
  const statusSelect = e.target.closest('[data-role="row-status-select"]');
  const noteInput = e.target.closest('[data-role="row-note-input"]');
  const commitmentSelect = e.target.closest('[data-role="row-commitment-select"]');
  const assigneeSelect = e.target.closest('[data-role="row-assignee-select"]');
  if (!statusSelect && !noteInput && !commitmentSelect && !assigneeSelect) return;

  const rowId = (statusSelect || noteInput || commitmentSelect || assigneeSelect).dataset.rowid;
  const row = state.rawData.find(r => r._rowId === rowId);
  if (!row) return;

  if (statusSelect) {
    await updateSingleRowFields(row, { trangThaiXe: statusSelect.value });
  } else if (noteInput) {
    await updateSingleRowFields(row, { ghiChu: noteInput.value });
  } else if (commitmentSelect) {
    await updateSingleRowFields(row, { tinhTrangCamKet: commitmentSelect.value });
  } else if (assigneeSelect) {
    let value = assigneeSelect.value;
    if (value === ASSIGNEE_ADD_NEW_VALUE) {
      const name = window.prompt('Nhập tên Người thực hiện mới:');
      const added = addAssigneeToList(name);
      if (!added) { renderTable(); return; } // người dùng hủy / để trống -> không đổi gì
      value = added;
    }
    await updateSingleRowFields(row, { nguoiThucHien: value });
  }
  // Vẽ lại bảng: cần thiết vì Trạng thái / Người thực hiện có thể ảnh hưởng
  // tới các bộ lọc "Cần liên hệ lại" / "Loại bỏ đã thực hiện" đang bật.
  renderTable();
});

/* ---------------------------- 7b. CẬP NHẬT HÀNG LOẠT (NHIỀU XE) ------------ */
// Yêu cầu #3: cho phép chọn nhiều xe (checkbox ở bảng chính / panel chi tiết)
// rồi cập nhật Trạng thái xe / Ghi chú / Người thực hiện cùng lúc cho tất cả
// các xe đã chọn.
//
// `bulkUpdateRows` lưu ĐÚNG danh sách xe sẽ bị áp dụng khi bấm "Áp dụng" trong
// modal — mặc định là toàn bộ state.exportSelected (nút "Cập nhật hàng loạt"
// trên thanh công cụ chính), nhưng cũng có thể là một TẬP CON đã chọn, ví dụ
// riêng các xe đã tích trong Mục I của panel chi tiết chủ phương tiện (Yêu cầu
// mới: "Cập nhật hàng loạt trong Mục I"). Dùng chung 1 modal + 1 luồng ghi dữ
// liệu duy nhất để tránh trùng lặp code và giảm rủi ro phát sinh lỗi mới.
let bulkUpdateRows = [];

// Mở modal cập nhật hàng loạt cho đúng danh sách `rows` được truyền vào.
function openBulkUpdateModal(rows) {
  if (!rows.length) { toast('Vui lòng chọn ít nhất 1 xe (checkbox) trước.', true); return; }
  bulkUpdateRows = rows;
  $('#bulkUpdateCount').textContent = rows.length;
  $('#bulkStatusSelect').value = '';
  $('#bulkNoteText').value = '';
  $('#bulkNoteMode').value = 'append';
  if ($('#bulkCommitmentSelect')) $('#bulkCommitmentSelect').value = '';
  // Yêu cầu #5: dựng lại danh sách "Người thực hiện" mỗi lần mở modal (để
  // thấy được cả những người vừa được thêm mới), để trống = giữ nguyên.
  const bulkAssignee = $('#bulkAssigneeSelect');
  if (bulkAssignee) {
    bulkAssignee.innerHTML = [`<option value="">— Giữ nguyên Người thực hiện —</option>`]
      .concat(loadAssigneeList().map(a => `<option value="${escapeHtml(a)}">${escapeHtml(a)}</option>`))
      .concat([`<option value="${ASSIGNEE_ADD_NEW_VALUE}">+ Thêm người mới...</option>`])
      .join('');
    bulkAssignee.value = '';
  }
  openModal('bulkUpdateModal');
}

$('#btnBulkUpdate').addEventListener('click', () => {
  openBulkUpdateModal(state.rawData.filter(r => state.exportSelected.has(r._rowId)));
});

// Yêu cầu #5: chọn "+ Thêm người mới..." ngay trong modal cập nhật hàng loạt.
const bulkAssigneeSelectEl = $('#bulkAssigneeSelect');
if (bulkAssigneeSelectEl) {
  bulkAssigneeSelectEl.addEventListener('change', () => {
    if (bulkAssigneeSelectEl.value !== ASSIGNEE_ADD_NEW_VALUE) return;
    const name = window.prompt('Nhập tên Người thực hiện mới:');
    const added = addAssigneeToList(name);
    if (added) {
      const opt = document.createElement('option');
      opt.value = added; opt.textContent = added;
      bulkAssigneeSelectEl.insertBefore(opt, bulkAssigneeSelectEl.lastElementChild);
      bulkAssigneeSelectEl.value = added;
    } else {
      bulkAssigneeSelectEl.value = '';
    }
  });
}

// LƯU Ý (đã nâng cấp lên mô hình local-first): trước đây khối cập nhật hàng
// loạt bên dưới ghi trực tiếp lên Google Sheet (tuần tự, hoặc sau đó là tối đa
// 6 request đồng thời qua runWithConcurrencyLimit()) và người dùng phải CHỜ
// đến khi tất cả request xong mới thấy modal đóng lại. Nay mọi thay đổi được
// áp dụng NGAY vào bộ nhớ + IndexedDB, còn việc ghi lên Sheet được đẩy vào
// hàng đợi đồng bộ NGẦM (enqueueRowSync) — xem handler '#btnBulkApply' bên
// dưới. runWithConcurrencyLimit() vẫn được giữ lại (không xoá) để không phá vỡ
// nơi khác có thể đang dùng, nhưng không còn cần thiết cho luồng này nữa.

// LOCAL-FIRST (Yêu cầu #2 + #4): áp dụng thay đổi cho TẤT CẢ xe đã chọn NGAY
// LẬP TỨC trong bộ nhớ + IndexedDB (không chờ mạng), rồi đẩy từng dòng THỰC SỰ
// thay đổi vào hàng đợi đồng bộ ngầm. Nhờ vậy modal đóng lại tức thì kể cả khi
// chọn hàng nghìn xe hoặc mạng đang chậm/mất — trước đây phải chờ từng đợt
// request (dù đã giới hạn 6 đồng thời) mới xong, dễ gây cảm giác "đơ" trên máy
// yếu/mobile. runWithConcurrencyLimit() không còn cần dùng ở đây nữa.
$('#btnBulkApply').addEventListener('click', () => {
  const rows = bulkUpdateRows;
  if (!rows.length) { closeModal('bulkUpdateModal'); return; }

  const statusVal = $('#bulkStatusSelect').value;
  const noteVal = $('#bulkNoteText').value.trim();
  const mode = $('#bulkNoteMode').value; // 'append' | 'replace'
  // Trường mới "Tình trạng cam kết" (bỏ trống = giữ nguyên).
  const commitmentEl = $('#bulkCommitmentSelect');
  const commitmentVal = commitmentEl ? commitmentEl.value : '';
  // Yêu cầu #5: cho phép gán "Người thực hiện" hàng loạt (bỏ trống = giữ nguyên).
  const bulkAssigneeEl = $('#bulkAssigneeSelect');
  const assigneeVal = (bulkAssigneeEl && bulkAssigneeEl.value !== ASSIGNEE_ADD_NEW_VALUE) ? bulkAssigneeEl.value : '';
  if (!statusVal && !noteVal && !commitmentVal && !assigneeVal) { toast('Chưa nhập Trạng thái xe, Ghi chú, Tình trạng cam kết hoặc Người thực hiện để cập nhật.', true); return; }

  const writeConnected = isWriteConnected();

  rows.forEach(r => {
    const newGhiChu = noteVal
      ? (mode === 'append' && r.ghiChu ? `${r.ghiChu}; ${noteVal}` : noteVal)
      : r.ghiChu;
    const updates = {};
    if (statusVal) { updates['Trạng thái xe'] = statusVal; r.trangThaiXe = statusVal; }
    if (noteVal) { updates['Ghi Chú'] = newGhiChu; r.ghiChu = newGhiChu; }
    if (commitmentVal) { updates['Tình trạng cam kết'] = commitmentVal; r.tinhTrangCamKet = commitmentVal; }
    if (assigneeVal) { updates['Người thực hiện'] = assigneeVal; r.nguoiThucHien = assigneeVal; }
    // Gộp ghi 1 lần cho toàn bộ lô (persist=false) — xem persistNotesStore() dưới.
    saveNoteFor(getEffectiveOwnerKey(r), { status: r.trangThaiXe, text: r.ghiChu }, false);
    // Chỉ đưa vào hàng đợi đồng bộ những dòng THỰC SỰ có thay đổi ghi lên Sheet.
    if (Object.keys(updates).length) enqueueRowSync(r, updates);
  });

  persistNotesStore();       // ghi ghi-chú-cục-bộ 1 lần duy nhất cho toàn bộ lô
  persistRawDataToCache();   // lưu IndexedDB 1 lần duy nhất cho toàn bộ lô

  bulkUpdateRows = [];
  renderTable();
  // Nếu panel chi tiết đang mở, vẽ lại để phản ánh đúng thay đổi (VD: cập nhật
  // hàng loạt vừa thực hiện từ Mục I của panel).
  if (currentDetailRow && !$('#detailOverlay').classList.contains('hidden')) {
    renderDetailPanelFor(currentDetailRow);
  }
  closeModal('bulkUpdateModal');
  toast(`Đã cập nhật ${rows.length} xe (lưu cục bộ ngay).` + (writeConnected ? ' Đang đồng bộ ngầm lên Google Sheet...' : (queueWritesAllowed() ? ' Sẽ tự gửi lên Google Sheet khi kết nối xong.' : '')));
});

/* ---------------------------- 8. GHI CHÚ / TRẠNG THÁI CỤC BỘ ---------------- */
// TỐI ƯU HIỆU NĂNG (mục "Cải thiện hiệu năng tải/lưu"): loadNotesStore() trước
// đây gọi JSON.parse() từ localStorage MỖI LẦN được gọi — hàm này được gọi rất
// nhiều lần trong 1 thao tác (mỗi dòng xe khi lưu ghi chú, mỗi lần mở panel chi
// tiết...), nên với dữ liệu lớn hoặc cập nhật hàng loạt nhiều xe, việc đọc lại +
// parse JSON liên tục gây chậm rõ rệt. Nay CACHE kết quả trong bộ nhớ (module-
// level), chỉ đọc từ localStorage 1 lần, và cập nhật cache mỗi khi lưu.
let _notesStoreCache = null;
function loadNotesStore() {
  if (_notesStoreCache) return _notesStoreCache;
  try { _notesStoreCache = JSON.parse(localStorage.getItem(NOTES_KEY) || '{}'); }
  catch (e) { _notesStoreCache = {}; }
  return _notesStoreCache;
}
// `persist = false` cho phép gộp nhiều lần sửa (VD: cập nhật hàng loạt nhiều
// xe cùng lúc) thành ĐÚNG 1 LẦN ghi xuống localStorage ở cuối (persistNotesStore()),
// thay vì ghi ổ đĩa lặp lại cho từng xe một — giảm đáng kể thời gian xử lý khi
// cập nhật hàng loạt lúc chưa kết nối Apps Script (chế độ chỉ đọc / CSV).
function saveNoteFor(ownerKey, data, persist = true) {
  const store = loadNotesStore();
  store[ownerKey] = { ...data, updatedAt: new Date().toISOString() };
  if (persist) persistNotesStore();
}
function persistNotesStore() {
  localStorage.setItem(NOTES_KEY, JSON.stringify(_notesStoreCache || {}));
  notifyDataChanged();
}

/* ---- 8a-2. Danh sách "Người thực hiện" (Yêu cầu #5) ----------------------- */
// Cùng lý do tối ưu như loadNotesStore(): hàm này được gọi cho MỖI DÒNG XE khi
// vẽ bảng (buildRowAssigneeSelectHtml) — với hàng trăm dòng/trang, đọc lại
// localStorage + JSON.parse cho từng dòng là lãng phí CPU không cần thiết.
// Cache lại trong bộ nhớ, chỉ tính lại khi danh sách thực sự thay đổi.
let _assigneeListCache = null;
function loadAssigneeList() {
  if (_assigneeListCache) return _assigneeListCache;
  try {
    const raw = JSON.parse(localStorage.getItem(ASSIGNEE_LIST_KEY) || 'null');
    _assigneeListCache = Array.isArray(raw) ? uniq([...DEFAULT_ASSIGNEES, ...raw]) : [...DEFAULT_ASSIGNEES];
  } catch (e) { _assigneeListCache = [...DEFAULT_ASSIGNEES]; }
  return _assigneeListCache;
}
function saveAssigneeList(list) {
  _assigneeListCache = uniq(list);
  localStorage.setItem(ASSIGNEE_LIST_KEY, JSON.stringify(_assigneeListCache));
  notifyDataChanged();
}
// Thêm 1 người thực hiện mới vào danh sách (nếu chưa có) và lưu lại — để lần
// mở trang sau vẫn thấy người này trong danh sách chọn.
function addAssigneeToList(name) {
  const clean = (name || '').trim();
  if (!clean) return null;
  const list = loadAssigneeList();
  if (!list.includes(clean)) { list.push(clean); saveAssigneeList(list); }
  return clean;
}

/* ---- 8a-3. Sinh HTML cho các ô nhập liệu TRÊN TỪNG DÒNG XE (Yêu cầu #2) ---
   Dùng chung cho cả bảng chính (trang chủ) và bảng mini trong panel Chi tiết
   chủ phương tiện. Mọi thay đổi được xử lý qua sự kiện "change" (không phải
   "input") để tránh vẽ lại bảng liên tục khi người dùng đang gõ dở.          */
function buildRowStatusSelectHtml(row) {
  const current = (row.trangThaiXe || '').trim();
  // Nếu giá trị hiện tại không nằm trong danh sách chuẩn (VD do nhập tay khác
  // trên Sheet), vẫn thêm nó vào option đầu để không làm mất dữ liệu hiện có.
  const options = STATUS_OPTIONS.includes(current) || !current ? STATUS_OPTIONS : [current, ...STATUS_OPTIONS];
  const optsHtml = [`<option value="">— Chưa cập nhật —</option>`]
    .concat(options.map(o => `<option value="${escapeHtml(o)}" ${o === current ? 'selected' : ''}>${escapeHtml(o)}</option>`))
    .join('');
  return `<select class="row-inline-select" data-role="row-status-select" data-rowid="${row._rowId}">${optsHtml}</select>`;
}
function buildRowNoteInputHtml(row) {
  return `<input type="text" class="row-inline-input" data-role="row-note-input" data-rowid="${row._rowId}" value="${escapeHtml(row.ghiChu)}" placeholder="Ghi chú...">`;
}
// Trường mới "Tình trạng cam kết" — nằm giữa Ghi chú và Người thực hiện.
function buildRowCommitmentSelectHtml(row) {
  const current = (row.tinhTrangCamKet || '').trim();
  // Nếu dữ liệu cũ có giá trị lạ (không nằm trong COMMITMENT_OPTIONS), vẫn
  // thêm nó vào option đầu để không làm mất dữ liệu hiện có (giống cách làm
  // của buildRowStatusSelectHtml()).
  const options = COMMITMENT_OPTIONS.includes(current) || !current ? COMMITMENT_OPTIONS : [current, ...COMMITMENT_OPTIONS];
  const optsHtml = [`<option value="">— Chưa cập nhật —</option>`]
    .concat(options.map(o => `<option value="${escapeHtml(o)}" ${o === current ? 'selected' : ''}>${escapeHtml(o)}</option>`))
    .join('');
  return `<select class="row-inline-select" data-role="row-commitment-select" data-rowid="${row._rowId}">${optsHtml}</select>`;
}
function buildRowAssigneeSelectHtml(row) {
  const current = (row.nguoiThucHien || '').trim();
  const list = loadAssigneeList();
  const optsHtml = [`<option value="">— Chưa gán —</option>`]
    .concat((list.includes(current) || !current ? list : [current, ...list])
      .map(a => `<option value="${escapeHtml(a)}" ${a === current ? 'selected' : ''}>${escapeHtml(a)}</option>`))
    .concat([`<option value="${ASSIGNEE_ADD_NEW_VALUE}">+ Thêm người mới...</option>`])
    .join('');
  return `<select class="row-inline-select" data-role="row-assignee-select" data-rowid="${row._rowId}">${optsHtml}</select>`;
}

// Ghi 1 hoặc nhiều trường của MỘT dòng xe cụ thể (Trạng thái xe / Ghi Chú /
// Người thực hiện...) — dùng chung cho ô nhập trên từng dòng (bảng chính +
// bảng mini trong panel chi tiết) và mục "Cập nhật... cho riêng xe này".
// `fieldUpdates` dạng { trangThaiXe: '...', ghiChu: '...', nguoiThucHien: '...' }.
// LOCAL-FIRST: áp dụng thay đổi NGAY vào bộ nhớ + lưu xuống IndexedDB TRƯỚC,
// rồi mới đẩy việc ghi lên Google Sheet vào hàng đợi đồng bộ NGẦM phía sau —
// không await mạng, không chặn thao tác tiếp theo của người dùng (Yêu cầu #2).
// Vẫn giữ kiểu `async function` (trả về Promise) để KHÔNG phải sửa các nơi
// đang gọi `await updateSingleRowFields(...)` — hàm chỉ đơn giản resolve ngay.
async function updateSingleRowFields(row, fieldUpdates) {
  const updatesByHeader = {};
  Object.keys(fieldUpdates).forEach(key => {
    const f = FIELD_MAP.find(f => f.key === key);
    if (f) updatesByHeader[f.header] = fieldUpdates[key];
  });

  // 1) Cập nhật ngay trong bộ nhớ (áp dụng cả khi đang ở chế độ chỉ đọc CSV).
  // Chụp giá trị TRƯỚC khi ghi: dùng để kiểm Google Sheet thật còn đúng giá trị này không trước khi ghi đè (sheet-guard.js)
  const _oldByHeader = {};
  Object.keys(fieldUpdates).forEach(key => {
    const f = FIELD_MAP.find(f => f.key === key);
    if (f) _oldByHeader[f.header] = row[key];
  });
  Object.assign(row, fieldUpdates);
  // 2) Lưu ngay xuống IndexedDB (debounce nhẹ bên trong) — không mất dữ liệu
  //    nếu đóng trình duyệt/mất mạng ngay sau khi vừa nhập.
  persistRawDataToCache();
  // 3) Lưu ghi chú cục bộ (localStorage) — dùng cho các đối chiếu chủ xe khác.
  saveNoteFor(getEffectiveOwnerKey(row), { status: row.trangThaiXe, text: row.ghiChu });
  // 4) Đồng bộ NGẦM lên Google Sheet nếu đang kết nối 2 chiều — fire-and-forget,
  //    có hàng đợi lưu bền + tự thử lại (xem enqueueSync/processSyncQueue).
  enqueueRowSync(row, updatesByHeader, _oldByHeader);
  return true;
}

/* ---- 8a. Chuẩn hoá Số CCCD/MST từ ghi chú «Đã xác nhận thuộc về [TÊN] - CCCD [SỐ]» ----------
   Quy tắc ưu tiên số định danh (tìm trong CHÍNH đoạn ghi chú xác nhận):
     1) CCCD 12 số (hoặc 11 số do Excel làm mất số 0 đầu)
     2) CMND 9 số đầu 205 / 206
     3) Giấy tờ khác (CMND cũ 200…, số hộ khẩu…) — chỉ dùng để ĐIỀN VÀO ô còn TRỐNG, không bao giờ đè số đã có.
   Số điện thoại / MST ghi kèm nhãn («SĐT», «MST») bị bỏ qua hoàn toàn. Không bao giờ «hạ cấp» (đang là CCCD 12 số thì không đè bằng CMND).
   Có «dấu vết cục bộ» (prev) để: nếu người dùng tự sửa lại ô CCCD sau đó thì lần tải sau KHÔNG ghi đè lại. */
const CCCD_NORM_KEY = 'vehicleCccdNormV1';
const CCCD_ALLOW_TIER3_FILL = true;   // false = bỏ hẳn nhóm 3 (không điền cả vào ô trống)
let _cccdNormMapCache = null;
function loadCccdNormMap() {
  if (_cccdNormMapCache) return _cccdNormMapCache;
  try { _cccdNormMapCache = JSON.parse(localStorage.getItem(CCCD_NORM_KEY) || '{}') || {}; }
  catch (e) { _cccdNormMapCache = {}; }
  return _cccdNormMapCache;
}
function saveCccdNormMap(map) {
  _cccdNormMapCache = map;
  try { localStorage.setItem(CCCD_NORM_KEY, JSON.stringify(map)); } catch (e) { /* đầy bộ nhớ -> bỏ qua */ }
}
function cccdCompact(v) { return (v == null ? '' : String(v)).replace(/[\s.'`]/g, ''); }
// Excel hay bỏ số 0 đầu của CCCD (012…→12…): 11 số vs 12 số chỉ khác số 0 đầu là CÙNG MỘT SỐ -> KHÔNG phải sửa đổi.
function cccdSameLZ(a, b) {
  const x = cccdCompact(a), y = cccdCompact(b);
  if (!x || !y || !/^\d+$/.test(x) || !/^\d+$/.test(y)) return false;
  const pad = (d) => d.length === 11 ? '0' + d : d;              // 11 số (mất số 0 đầu) -> bù lại 12 số
  return pad(x) === pad(y);
}
// Gỡ dấu vết «đã sửa CCCD» sai trong Ghi chú / Kết quả phiếu của 1 dòng (số cũ chỉ khác số 0 đầu so với Số CCCD/MST hiện tại).
// Trả { note, result, changed }. Chạy lại nhiều lần không đổi gì thêm.
function stripLeadingZeroCccdTrace(note, result, cur) {
  let changed = false;
  const dates = new Set();
  const parts = String(note || '').split('|');
  const kept = [];
  parts.forEach(seg => {
    const m = seg.match(/^(\s*)⏪Trước cập nhật từ phiếu (\d{1,2}\/\d{1,2}):\s*([\s\S]*?)\s*$/);
    if (!m) { kept.push(seg); return; }
    const pairs = m[3].split(';').map(x => x.trim()).filter(Boolean);
    const rest = pairs.filter(pr => {
      const c = pr.match(/^CCCD\s*=\s*(.*)$/i);
      return !(c && cccdSameLZ(c[1], cur));                      // «CCCD=số cũ» trùng số hiện tại (chỉ lệch số 0 đầu) -> bỏ
    });
    if (rest.length === pairs.length) { kept.push(seg); return; }
    changed = true; dates.add(m[2]);
    if (rest.length) kept.push(`${m[1]}⏪Trước cập nhật từ phiếu ${m[2]}: ${rest.join('; ')} `);
  });
  // Dấu nguồn «📷Phiếu dd/mm: CCCD, SĐT» cùng ngày: bỏ nhãn CCCD (giữ các trường khác như SĐT / Cam kết)
  const out = [];
  kept.forEach(seg => {
    const m = seg.match(/^(\s*)📷Phiếu (\d{1,2}\/\d{1,2}):\s*([\s\S]*?)\s*$/);
    if (!m || !dates.has(m[2])) { out.push(seg); return; }
    const labels = m[3].split(',').map(x => x.trim()).filter(Boolean), rest = labels.filter(x => x.toUpperCase() !== 'CCCD');
    if (rest.length === labels.length) { out.push(seg); return; }
    changed = true;
    if (rest.length) out.push(`${m[1]}📷Phiếu ${m[2]}: ${rest.join(', ')} `);
  });
  let n = out.map(x => x.trim()).filter(Boolean).join(' | ');
  // Dạng «CCCD trước khi cập nhật: [số cũ]» mà số cũ ≡ số hiện tại -> khôi phục «CCCD [số]» (thực ra chưa đổi gì)
  n = n.replace(/CCCD trước khi cập nhật:\s*(\d[\d .]*\d)/g, (s0, old) => {
    if (!cccdSameLZ(old, cur)) return s0;
    changed = true; return 'CCCD ' + cccdCompact(cur);
  });
  let r = String(result || '');
  if (changed && /Đã cập nhật từ phiếu:/.test(r)) {             // «Đã cập nhật từ phiếu: CCCD, SĐT» -> bỏ nhãn CCCD
    r = r.replace(/(Đã cập nhật từ phiếu:\s*)([^·]*)/, (s0, h, list) => {
      const labs = list.split(',').map(x => x.trim()).filter(Boolean), rest = labs.filter(x => x.toUpperCase() !== 'CCCD');
      return rest.length ? h + rest.join(', ') + ' ' : '';
    }).replace(/\s*·\s*·\s*/g, ' · ').replace(/^\s*·\s*|\s*·\s*$/g, '').trim();
  }
  return { note: changed ? n : String(note || ''), result: changed ? r : String(result || ''), changed };
}
// Rà TOÀN BỘ dữ liệu đã làm trước đó: gỡ dấu vết «đã sửa CCCD» giả do Excel bỏ số 0 đầu, đồng bộ lại lên Sheet. Trả số xe được sửa.
function cleanupLeadingZeroCccdTraces() {
  const map = loadCccdNormMap(), items = [];
  let mapChanged = false;
  state.rawData.forEach(row => {
    if (!row.cccd) return;
    const mk = map[vehicleKey(row)];
    if (mk && cccdSameLZ(mk.prev, mk.num)) { delete map[vehicleKey(row)]; mapChanged = true; }   // lần «chuẩn hoá» cũ thực ra chỉ lệch số 0
    if (!row.ghiChu) return;
    const r = stripLeadingZeroCccdTrace(row.ghiChu, row.ketQuaPhieu, row.cccd);
    if (!r.changed) return;
    const upd = { 'Ghi Chú': r.note };
    row.ghiChu = r.note;
    if (r.result !== String(row.ketQuaPhieu || '')) { row.ketQuaPhieu = r.result; upd['Kết quả đối chiếu phiếu'] = r.result; }
    items.push({ row, updates: upd });
  });
  if (mapChanged) saveCccdNormMap(map);
  if (!items.length) return 0;
  enqueueRowSyncBulk(items);
  persistRawDataToCache();
  try { toast(`Đã gỡ dấu vết «sửa CCCD» giả (chỉ lệch số 0 đầu) cho ${items.length} xe.`); } catch (e) { /* bỏ qua */ }
  return items.length;
}
// 1 = CCCD (12 số / 11 số) · 2 = CMND 9 số 205|206 · 3 = số khác · 0 = không phải dãy số thuần
function cccdTier(v) {
  const d = cccdCompact(v);
  if (!/^\d+$/.test(d)) return 0;
  if (d.length === 12 || d.length === 11) return 1;
  if (/^20[56]\d{6}$/.test(d)) return 2;
  return 3;
}
// Tìm số định danh tốt nhất trong ghi chú xác nhận. Nhiều lần xác nhận -> lấy lần SAU CÙNG. Trả { num, tier } hoặc null.
function cccdFromConfirmNote(note) {
  if (!note) return null;
  let found = null;
  String(note).normalize('NFC').split(/[;|\n]/).forEach(seg => {
    let s = stripDiacritics(seg);
    if (!/xac nhan.{0,40}thuoc/.test(s)) return;                 // «Đã xác nhận thuộc về…» và các biến thể
    if (/truoc khi cap nhat/.test(s)) return;                    // đã sửa thành «CCCD trước khi cập nhật: [số cũ]» -> số này là số CŨ, không dùng để chuẩn hoá
    s = s.replace(/\b(\d{3})[ .](\d{3})[ .](\d{3})[ .](\d{3})\b/g, '$1$2$3$4')   // 079 123 456 789 -> 079123456789
         .replace(/\b(\d{3})[ .](\d{3})[ .](\d{3})\b/g, '$1$2$3');               // 205 123 456   -> 205123456
    let best = null, prevEnd = 0, m;
    const re = /\d{6,}/g;
    while ((m = re.exec(s))) {
      const label = s.slice(Math.max(prevEnd, m.index - 22), m.index);           // nhãn đứng ngay trước số này
      prevEnd = m.index + m[0].length;
      if (/(sdt|dt\b|dien thoai|\btel\b|phone|\bmst\b|ma so thue)/.test(label)) continue;   // SĐT / MST: không phải giấy tờ cá nhân
      let tier = cccdTier(m[0]);
      if (tier < 3 && /(ho khau|\bhk\b|\bso ho\b)/.test(label)) tier = 3;       // số hộ khẩu (kể cả đủ 9/12 số) -> nhóm 3
      if (!best || tier < best.tier) best = { num: m[0], tier };
    }
    if (best) found = best;
  });
  return found;
}
// Sau khi Số CCCD/MST đã được cập nhật theo số trong ghi chú xác nhận, sửa đoạn ghi chú:
//   «Đã xác nhận thuộc về [TÊN] - CCCD [SỐ]»  ->  «Đã xác nhận thuộc về [TÊN] - CCCD trước khi cập nhật: [SỐ CŨ]»
// - Chỉ sửa trong các đoạn «Đã xác nhận thuộc về…» (đoạn cách nhau bởi ; | xuống dòng), giữ nguyên tên và các đoạn ghi chú khác.
// - Chỉ thay đúng dãy số trùng với Số CCCD/MST mới (`newNum`); SĐT / MST / số khác ghi kèm được giữ nguyên.
// - Số cũ trống -> ghi «(trống)». Chạy lại nhiều lần không đổi gì (đoạn đã sửa được bỏ qua).
const CCCD_NOTE_PREV_LABEL = 'CCCD trước khi cập nhật: ';
function rewriteConfirmNoteForCccdUpdate(note, newNum, prevNum) {
  if (!note || !newNum) return note;
  const target = cccdCompact(newNum);
  const prevTxt = (prevNum == null ? '' : String(prevNum)).trim() || '(trống)';
  let changed = false;
  const parts = String(note).split(/([;|\n])/);                 // giữ nguyên ký tự phân cách
  for (let i = 0; i < parts.length; i += 2) {
    const seg = parts[i], plain = stripDiacritics(seg);
    if (!/xac nhan.{0,40}thuoc/.test(plain) || /truoc khi cap nhat/.test(plain)) continue;
    const re = /\d(?:[\d .]*\d)?/g;
    let m;
    while ((m = re.exec(seg))) {
      if (cccdCompact(m[0]) !== target) continue;
      const before = seg.slice(0, m.index);
      if (/(sđt|sdt|điện thoại|dien thoai|\btel\b|\bmst\b|mã số thuế)\s*[:\-–]?\s*$/i.test(before)) continue;   // số điện thoại / MST: không đụng tới
      const lab = before.match(/(cccd|cmnd|cmtnd|cmt|căn cước(?: công dân)?)\s*(?:\/\s*mst)?\s*[:\-–]?\s*$/i);
      const start = lab ? m.index - lab[0].length : m.index;
      parts[i] = seg.slice(0, start) + CCCD_NOTE_PREV_LABEL + prevTxt + seg.slice(m.index + m[0].length);
      changed = true;
      break;
    }
  }
  return changed ? parts.join('') : note;
}
// Quyết định có cập nhật Số CCCD/MST của `row` hay không. force=true khi người dùng VỪA bấm «Xác nhận đúng».
function planCccdFromConfirmNote(row, force) {
  const f = cccdFromConfirmNote(row.ghiChu);
  if (!f) return null;
  const cur = cccdCompact(row.cccd);
  if (cur === f.num || cccdSameLZ(cur, f.num)) return null;      // đã đúng (kể cả chỉ lệch số 0 đầu do Excel)
  if (f.tier === 3) { if (!CCCD_ALLOW_TIER3_FILL || cur) return null; }   // nhóm 3: chỉ điền ô trống
  else {
    const curRank = !cur ? 9 : (cccdTier(cur) || 8);             // trống 9 · chữ/không phải số 8 · còn lại 1..3
    if (curRank < f.tier) return null;                           // không hạ cấp (CCCD -> CMND)
  }
  if (!force) {
    const mk = loadCccdNormMap()[vehicleKey(row)];
    if (mk && mk.num === f.num && cur !== cccdCompact(mk.prev)) return null;   // người dùng đã tự sửa sau lần chuẩn hoá trước
  }
  return { num: f.num, tier: f.tier, prev: row.cccd || '' };
}
// Gom nhiều dòng vào hàng đợi đồng bộ bằng 1 lần lưu (enqueueSync từng dòng sẽ ghi IndexedDB cả hàng đợi mỗi lần -> chậm khi hàng trăm xe).
function enqueueRowSyncBulk(items) {
  if (!items.length || !queueWritesAllowed()) return;
  const idx = new Map();
  syncQueue.forEach(j => { if (j !== syncCurrentJob) idx.set(j.matchHeader + '\u0001' + j.matchValue, j); });
  items.forEach(it => {
    const mk = matchKeyForRow(it.row);
    if (!mk) return;                                             // thiếu khoá khớp: chỉ lưu cục bộ, không báo từng dòng
    const k = mk.header + '\u0001' + mk.value, job = idx.get(k);
    if (job) {
      Object.assign(job.updates, it.updates); job.rowId = it.row._rowId;
      if (job.blocked) { job.blocked = false; job.attempts = 0; }
    } else {
      const nj = { id: 'sync_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8), rowId: it.row._rowId,
        matchHeader: mk.header, matchValue: mk.value, updates: Object.assign({}, it.updates), attempts: 0, createdAt: Date.now() };
      syncQueue.push(nj); idx.set(k, nj);
    }
  });
  persistSyncQueue(); updateSyncStatusBadge(); processSyncQueue();
}
// Rà TOÀN BỘ dữ liệu đang có (gọi sau mỗi lần tải/đọc cache). Trả về số xe được cập nhật.
function normalizeAllCccdFromConfirmNotes() {
  const map = loadCccdNormMap(), items = [];
  state.rawData.forEach(row => {
    if (!row.ghiChu) return;
    const p = planCccdFromConfirmNote(row, false);
    if (!p) {
      // Dữ liệu ĐÃ chuẩn hoá từ trước (còn dấu vết số cũ trên máy này) mà ghi chú vẫn ở dạng «… - CCCD [SỐ]» -> sửa ghi chú.
      const mk = map[vehicleKey(row)];
      if (mk && mk.num && cccdCompact(row.cccd) === cccdCompact(mk.num)) {
        const fixed = rewriteConfirmNoteForCccdUpdate(row.ghiChu, mk.num, mk.prev);
        if (fixed !== row.ghiChu) { row.ghiChu = fixed; items.push({ row, updates: { 'Ghi Chú': fixed } }); }
      }
      return;
    }
    const fixed = rewriteConfirmNoteForCccdUpdate(row.ghiChu, p.num, p.prev);   // đọc số từ ghi chú TRƯỚC khi sửa (planCccd đã chạy ở trên)
    row.cccd = p.num;
    map[vehicleKey(row)] = { num: p.num, prev: p.prev };
    const upd = { 'Số CCCD/MST': p.num };
    if (fixed !== row.ghiChu) { row.ghiChu = fixed; upd['Ghi Chú'] = fixed; }
    items.push({ row, updates: upd });
  });
  if (!items.length) return 0;
  saveCccdNormMap(map);
  enqueueRowSyncBulk(items);
  persistRawDataToCache();
  try { toast(`Đã chuẩn hoá Số CCCD/MST cho ${items.length} xe theo ghi chú «Đã xác nhận thuộc về…».`); } catch (e) { /* bỏ qua */ }
  return items.length;
}

/* ---- 8b. "Xác nhận xe đúng" (Mục III -> Mục I) --------------------------- */
// map: { [vehicleKey]: { ownerCccd, ownerName, confirmedAt } }
// TỐI ƯU HIỆU NĂNG QUAN TRỌNG NHẤT trong ứng dụng: loadConfirmedOwnerMap() được
// gọi BÊN TRONG getEffectiveOwnerKey(), mà getEffectiveOwnerKey() lại được gọi
// cho TỪNG DÒNG dữ liệu ở nhiều nơi nóng (hot path) — đặc biệt là bên trong
// compareBySortCriteria() (chạy trong hàm so sánh của Array.sort(), tức là
// O(n log n) lần gọi mỗi khi vẽ lại bảng!) và trong getFiltered() khi bật lọc
// "nhiều xe". Trước đây mỗi lần gọi đều đọc lại localStorage + JSON.parse ->
// với vài nghìn dòng dữ liệu, việc này lặp lại hàng chục nghìn lần mỗi lần
// thao tác, gây "đơ" rõ rệt khi lọc/sắp xếp/cập nhật nhiều xe cùng lúc.
// Nay CACHE kết quả trong bộ nhớ, chỉ đọc 1 lần và cập nhật cache ngay khi lưu.
let _confirmedOwnerMapCache = null;
function loadConfirmedOwnerMap() {
  if (_confirmedOwnerMapCache) return _confirmedOwnerMapCache;
  try { _confirmedOwnerMapCache = JSON.parse(localStorage.getItem(CONFIRMED_OWNER_KEY) || '{}'); }
  catch (e) { _confirmedOwnerMapCache = {}; }
  return _confirmedOwnerMapCache;
}
function saveConfirmedOwnerMap(map) {
  _confirmedOwnerMapCache = map;
  localStorage.setItem(CONFIRMED_OWNER_KEY, JSON.stringify(map));
  notifyDataChanged();
}

// Đánh dấu `vehicleRow` là thuộc về `ownerRow` (theo Số CCCD), tự thêm ghi chú
// (giữ nguyên ghi chú cũ nếu có) và ghi ngược về Sheet nếu đang kết nối 2 chiều.
// Số CCCD/MST của vehicleRow được chuẩn hoá theo số trong ghi chú xác nhận (xem 8a:
// CCCD 12/11 số > CMND 205/206 > khác, không hạ cấp); số cũ được nhớ cục bộ (prev).
// LOCAL-FIRST: xác nhận + cập nhật Ghi Chú ngay trong bộ nhớ/IndexedDB, đồng
// bộ Sheet ở hàng đợi ngầm (không await mạng, không còn cần try/catch báo lỗi
// ngay tại đây — lỗi mạng sẽ tự được xử lý/thử lại bởi hàng đợi đồng bộ).
async function confirmVehicleOwner(vehicleRow, ownerRow) {
  const map = loadConfirmedOwnerMap();
  map[vehicleKey(vehicleRow)] = {
    ownerCccd: ownerRow.cccd, ownerName: ownerRow.chuXe, confirmedAt: new Date().toISOString()
  };
  saveConfirmedOwnerMap(map);

  const noteAddition = `Đã xác nhận thuộc về ${ownerRow.chuXe}${ownerRow.cccd ? ' - CCCD ' + ownerRow.cccd : ''}`;
  const oldNote = (vehicleRow.ghiChu || '').trim();
  const newNote = (!oldNote || !oldNote.includes(noteAddition)) ? (oldNote ? `${oldNote}; ${noteAddition}` : noteAddition) : oldNote;
  vehicleRow.ghiChu = newNote;
  // Chuẩn hoá Số CCCD/MST của xe theo số ghi trong ghi chú xác nhận (ưu tiên CCCD 12/11 số > CMND 205/206 > khác; không hạ cấp).
  const syncUpdates = { 'Ghi Chú': newNote };
  const cccdPlan = planCccdFromConfirmNote(vehicleRow, true);
  if (cccdPlan) {
    const fixedNote = rewriteConfirmNoteForCccdUpdate(vehicleRow.ghiChu, cccdPlan.num, cccdPlan.prev);   // «CCCD [SỐ]» -> «CCCD trước khi cập nhật: [SỐ CŨ]»
    vehicleRow.ghiChu = fixedNote; syncUpdates['Ghi Chú'] = fixedNote;
    vehicleRow.cccd = cccdPlan.num;
    syncUpdates['Số CCCD/MST'] = cccdPlan.num;
    const nm = loadCccdNormMap(); nm[vehicleKey(vehicleRow)] = { num: cccdPlan.num, prev: cccdPlan.prev }; saveCccdNormMap(nm);
  }
  persistRawDataToCache();

  enqueueRowSync(vehicleRow, syncUpdates);
  // Xe vừa được xác nhận sẽ được tính vào đúng nhóm chủ xe mới -> tính lại số
  // lượng xe/chủ xe để bộ lọc "nhiều xe" và cột sắp xếp "Số lượng xe" cập nhật đúng.
  computeOwnerVehicleCounts();
  renderTable();
}

/* ---------------------------- 9. FUZZY MATCHING (4 MỤC) -------------------- */
const NUMBER_FUZZY_MAX_DIST = 2;
// Bỏ qua số khung/số máy quá ngắn khi so khớp gần đúng, để tránh việc các
// chuỗi ngắn (VD "50", "Q12"...) tình cờ giống nhau khắp cả nghìn dòng dữ liệu.
const NUMBER_FUZZY_MIN_LEN = 5;

function vehicleKey(v) { return v.motoId || v.maId || v._rowId; }

// "CCCD hiệu lực" của 1 xe dùng để GOM NHÓM theo đúng chủ xe thật sự: nếu xe
// đã được người dùng bấm "Xác nhận xe đúng" (ở Mục II/III) để gán về một chủ
// xe khác, dùng đúng Số CCCD của chủ xe đó; ngược lại dùng Số CCCD/tên gốc ghi
// trên chính dòng dữ liệu. Dùng chung cho: gộp Bản cam kết, đếm số xe/chủ xe,
// và lọc "gia đình có nhiều xe".
function getEffectiveOwnerKey(row) {
  const confirmedMap = loadConfirmedOwnerMap();
  const confirmed = confirmedMap[vehicleKey(row)];
  if (confirmed && confirmed.ownerCccd) return confirmed.ownerCccd;
  return row.cccd || ('name:' + normalizeName(row.chuXe));
}

// Tính lại số lượng xe theo từng chủ xe (dùng getEffectiveOwnerKey) — gọi lại
// mỗi khi dữ liệu được tải mới hoặc có xe vừa được "Xác nhận xe đúng".
function computeOwnerVehicleCounts() {
  const map = new Map();
  state.rawData.forEach(row => {
    const key = getEffectiveOwnerKey(row);
    map.set(key, (map.get(key) || 0) + 1);
  });
  state.ownerVehicleCounts = map;
}

// Tách 1 họ tên (đã chuẩn hoá) thành: họ (từ đầu), tên (từ cuối), chữ lót (ở giữa).
function splitNameParts(name) {
  const norm = normalizeName(name);
  if (!norm) return null;
  const words = norm.split(' ').filter(Boolean);
  if (!words.length) return null;
  return {
    ho: words[0],
    ten: words[words.length - 1],
    dem: words.slice(1, -1).join(' '),
    words
  };
}

// Mục III chỉ chấp nhận ĐÚNG 1 trong 3 trường hợp sau (không match rộng hơn):
//  a) Chỉ sai dấu trên toàn bộ họ tên (VD: Nguyễn -> Nguyen, Thành -> Thanh).
//  b) Chỉ sai/khác chữ lót (tên đệm) — họ và tên chính phải giống hệt nhau.
//  c) Chỉ sai họ — chữ lót và tên chính phải giống hệt nhau.
function isFuzzyNameMatch(nameA, nameB) {
  if (!nameA || !nameB) return false;
  const normA = normalizeName(nameA), normB = normalizeName(nameB);
  if (!normA || !normB || normA === normB) return false; // trùng hệt -> thuộc Mục II

  // a) Chỉ sai dấu.
  const stripA = stripDiacritics(nameA), stripB = stripDiacritics(nameB);
  if (stripA && stripB && stripA === stripB) return true;

  const partsA = splitNameParts(nameA), partsB = splitNameParts(nameB);
  if (!partsA || !partsB || partsA.words.length < 2 || partsB.words.length < 2) return false;

  // b) Chỉ sai chữ lót: họ giống hệt + tên chính giống hệt, chữ lót khác nhau.
  if (partsA.ho === partsB.ho && partsA.ten === partsB.ten && partsA.dem !== partsB.dem) return true;

  // c) Chỉ sai họ: chữ lót + tên chính giống hệt nhau, chỉ khác họ.
  const restA = partsA.words.slice(1).join(' ');
  const restB = partsB.words.slice(1).join(' ');
  if (partsA.ho !== partsB.ho && restA === restB) return true;

  return false;
}

// Mục IV: Số khung/Số máy chỉ được coi là "gần đúng" khi sai hoặc thiếu tối đa
// 1–2 ký tự (Levenshtein distance <= 2), các ký tự còn lại phải giống hệt, và
// chuỗi phải đủ dài để so khớp có ý nghĩa (tránh trùng ngẫu nhiên hàng loạt).
function isFuzzyNumberMatch(numA, numB) {
  if (!numA || !numB) return false;
  if (numA.length < NUMBER_FUZZY_MIN_LEN || numB.length < NUMBER_FUZZY_MIN_LEN) return false;
  if (Math.abs(numA.length - numB.length) > NUMBER_FUZZY_MAX_DIST) return false;
  const d = levenshtein(numA, numB);
  return d > 0 && d <= NUMBER_FUZZY_MAX_DIST;
}

// Tính 5 mục đối chiếu cho một chủ xe, dựa trên xe hiện đang xem (`vehicle`).
//  I   - Xe cùng Số CCCD (+ xe đã được "Xác nhận xe đúng" thuộc về người này).
//  II  - Xe của người trùng họ tên, khác Số CCCD (có thể "Xác nhận đúng").
//  III - Xe của người có họ tên gần đúng (chưa xác nhận).
//  IV  - Xe của người cùng gia đình (theo cột Y).
//  V   - Xe có Số khung/Số máy gần đúng (trước đây là Mục IV).
function computeOwnerSections(vehicle) {
  const all = state.rawData;
  const cccd = (vehicle.cccd || '').trim();
  const nameNorm = normalizeName(vehicle.chuXe);
  const confirmedMap = loadConfirmedOwnerMap();

  // Mục I: tất cả xe cùng Số CCCD, CỘNG THÊM các xe đã được xác nhận (từ Mục II
  // hoặc Mục III) là thuộc về đúng người có Số CCCD này — dù Số CCCD gốc trên
  // dòng đó khác.
  const sectionI = cccd
    ? all.filter(v => (v.cccd || '').trim() === cccd || (confirmedMap[vehicleKey(v)] || {}).ownerCccd === cccd)
    : [vehicle];

  // Mục II: xe của người trùng họ tên chính xác nhưng khác Số CCCD — loại trừ
  // xe đã thuộc Mục I (kể cả xe vừa được "Xác nhận đúng" chuyển lên đó), và
  // loại trừ xe ĐÃ được xác nhận thuộc về người khác (đã có kết luận rồi).
  const sectionIKeys = new Set(sectionI.map(vehicleKey));
  const sectionII = nameNorm
    ? all.filter(v => {
        if (sectionIKeys.has(vehicleKey(v))) return false;
        if (confirmedMap[vehicleKey(v)]) return false;
        return normalizeName(v.chuXe) === nameNorm && (v.cccd || '').trim() !== cccd;
      })
    : [];

  // Mục III: chỉ những trường hợp sai dấu / sai chữ lót / sai họ (xem isFuzzyNameMatch),
  // loại trừ những xe đã thuộc Mục I hoặc Mục II, và loại trừ xe ĐÃ được xác nhận
  // (dù xác nhận cho chính người này hay cho người khác) vì đã có kết luận rồi.
  const usedAfterII = new Set([...sectionI, ...sectionII].map(vehicleKey));
  const sectionIII = vehicle.chuXe ? all.filter(v => {
    if (usedAfterII.has(vehicleKey(v))) return false;
    if (confirmedMap[vehicleKey(v)]) return false;
    return isFuzzyNameMatch(vehicle.chuXe, v.chuXe);
  }) : [];

  // Mục IV: xe của người CÙNG GIA ĐÌNH — lấy từ cột Y, dạng
  // "Cùng gia đình với: <CCCD>|<CCCD>...". Liệt kê mọi dòng mà cột Y của
  // CHÍNH dòng đó có chứa đúng Số CCCD của người đang xem.
  const usedAfterIII = new Set([...sectionI, ...sectionII, ...sectionIII].map(vehicleKey));
  const sectionIV = cccd ? all.filter(v => {
    if (usedAfterIII.has(vehicleKey(v))) return false;
    return parseFamilyIds(v.giaDinh).includes(cccd);
  }) : [];

  // Mục V (trước đây là Mục IV): xe có Số khung hoặc Số máy gần đúng (sai/thiếu
  // tối đa 2 ký tự) với các xe trong danh sách (Mục I) của người này, loại trừ
  // Mục I–IV.
  const usedAfterIV = new Set([...sectionI, ...sectionII, ...sectionIII, ...sectionIV].map(vehicleKey));
  const ownNumbers = uniq(sectionI.flatMap(v => [
    (v.soKhung || '').trim().toUpperCase(),
    (v.soMay || '').trim().toUpperCase()
  ])).filter(n => n.length >= NUMBER_FUZZY_MIN_LEN);
  const sectionV = ownNumbers.length ? all.filter(v => {
    if (usedAfterIV.has(vehicleKey(v))) return false;
    const sk = (v.soKhung || '').trim().toUpperCase();
    const sm = (v.soMay || '').trim().toUpperCase();
    return ownNumbers.some(own => isFuzzyNumberMatch(sk, own) || isFuzzyNumberMatch(sm, own));
  }) : [];

  return { sectionI, sectionII, sectionIII, sectionIV, sectionV };
}

/* ---------------------------- 10. PANEL CHI TIẾT CHỦ XE --------------------- */
// "Chủ xe đang được xem" trong panel — dùng chung cho 2 nút Lưu ở chân trang
// dính cố định (#detailStickyFooter), vì 2 nút đó nằm NGOÀI #detailBody nên
// KHÔNG được vẽ lại mỗi lần renderDetailPanelFor() chạy (đây chính là điểm
// mấu chốt giúp chúng luôn hiện rõ, không bị khuất). Do đó không thể dùng
// closure bắt biến `row` như cũ — phải đọc "chủ xe hiện tại" qua biến này.
let currentDetailRow = null;

// Yêu cầu (thanh trượt ngang dính cố định): đồng bộ MỘT thanh trượt ngang dùng
// chung cho TẤT CẢ bảng mini (Mục I-V) đang hiển thị trong panel — kéo 1 lần
// là mọi bảng cùng cuộn theo (rất tiện vì các bảng dùng chung phần lớn cột).
// Gắn lại mỗi lần renderDetailPanelFor() vẽ lại nội dung panel.
function setupDetailHScrollSync() {
  const track = $('#detailHScrollTrack');
  const range = $('#detailHScrollRange');
  if (!track || !range) return;
  const wraps = $all('#detailBody .mini-table-wrap');
  const maxScroll = wraps.length
    ? Math.max(0, ...wraps.map(w => w.scrollWidth - w.clientWidth))
    : 0;
  if (maxScroll <= 2) { track.classList.add('hidden'); return; }
  track.classList.remove('hidden');
  range.max = String(maxScroll);
  range.value = String(wraps[0].scrollLeft || 0);

  let syncing = false;
  range.oninput = () => {
    if (syncing) return;
    syncing = true;
    const v = Number(range.value);
    wraps.forEach(w => { w.scrollLeft = Math.min(v, w.scrollWidth - w.clientWidth); });
    syncing = false;
  };
  wraps.forEach(w => {
    w.onscroll = () => {
      if (syncing) return;
      syncing = true;
      range.value = String(w.scrollLeft);
      wraps.forEach(w2 => { if (w2 !== w) w2.scrollLeft = w.scrollLeft; });
      syncing = false;
    };
  });
}

// 2 nút "Lưu tạm / Lưu về Google Sheet" nằm cố định ở #detailStickyFooter —
// chỉ gắn sự kiện MỘT LẦN DUY NHẤT (không nằm trong renderDetailPanelFor),
// luôn thao tác trên `currentDetailRow` (chủ xe đang xem tại thời điểm bấm).
(function setupDetailSaveButtons() {
  const btnLocal = $('#btnSaveNoteLocal');
  const btnSheet = $('#btnSaveNoteSheet');
  if (!btnLocal || !btnSheet) return;

  const doSaveLocal = (row) => {
    saveNoteFor(getEffectiveOwnerKey(row), {
      status: $('#noteStatusSelect').value || row.trangThaiXe,
      text: $('#noteTextArea').value
    });
    toast('Đã lưu ghi chú tạm trên trình duyệt.');
  };

  btnLocal.addEventListener('click', () => {
    const row = currentDetailRow;
    if (!row) return;
    const assigneeVal = $('#noteAssigneeSelect') ? $('#noteAssigneeSelect').value : '';
    const commitmentVal = $('#noteCommitmentSelect') ? $('#noteCommitmentSelect').value : '';
    row.ghiChu = $('#noteTextArea').value;
    const statusVal = $('#noteStatusSelect').value;
    if (statusVal) row.trangThaiXe = statusVal;
    if (commitmentVal) row.tinhTrangCamKet = commitmentVal;
    if (assigneeVal && assigneeVal !== ASSIGNEE_ADD_NEW_VALUE) row.nguoiThucHien = assigneeVal;
    doSaveLocal(row);
    renderTable();
  });

  // LOCAL-FIRST: nút này giờ chỉ khác nút "Lưu tạm" ở chỗ CÓ đẩy thêm việc ghi
  // lên Google Sheet vào hàng đợi đồng bộ ngầm — vẫn lưu local + IndexedDB
  // ngay lập tức, không chờ mạng, và có tự thử lại nếu lỗi/mất mạng (không
  // còn báo lỗi một lần rồi thôi như trước).
  btnSheet.addEventListener('click', () => {
    const row = currentDetailRow;
    if (!row) return;
    const updates = { 'Ghi Chú': $('#noteTextArea').value };
    const statusVal = $('#noteStatusSelect').value;
    const commitmentVal = $('#noteCommitmentSelect') ? $('#noteCommitmentSelect').value : '';
    const assigneeVal = $('#noteAssigneeSelect') ? $('#noteAssigneeSelect').value : '';
    if (statusVal) updates['Trạng thái xe'] = statusVal;
    if (commitmentVal) updates['Tình trạng cam kết'] = commitmentVal;
    if (assigneeVal && assigneeVal !== ASSIGNEE_ADD_NEW_VALUE) updates['Người thực hiện'] = assigneeVal;

    row.ghiChu = updates['Ghi Chú'];
    if (statusVal) row.trangThaiXe = statusVal;
    if (updates['Tình trạng cam kết']) row.tinhTrangCamKet = updates['Tình trạng cam kết'];
    if (updates['Người thực hiện']) row.nguoiThucHien = updates['Người thực hiện'];
    persistRawDataToCache();
    doSaveLocal(row);
    renderTable();

    enqueueRowSync(row, updates);
    toast(isWriteConnected() ? 'Đã lưu cục bộ — đang đồng bộ ngầm lên Google Sheet...'
      : (queueWritesAllowed() ? 'Đã lưu cục bộ — sẽ tự gửi lên Google Sheet khi kết nối xong.' : 'Đã lưu cục bộ (chưa kết nối chế độ 2 chiều nên chưa đồng bộ Sheet).'));
  });
})();

function openDetailPanel(rowId) {
  const row = state.rawData.find(r => r._rowId === rowId);
  if (!row) return;
  renderDetailPanelFor(row);
  openModal('detailOverlay');
}

function renderDetailPanelFor(row) {
  const cccd = row.cccd;
  const chuXe = row.chuXe;
  // Yêu cầu #3: dùng đúng "CCCD hiệu lực" (getEffectiveOwnerKey) của xe ĐANG
  // ĐƯỢC XEM trong panel này làm khóa lưu ghi chú/trạng thái — để khi xe đã
  // được "Xác nhận xe đúng" thuộc về một chủ khác, việc "cập nhật cho riêng xe
  // này" vẫn gắn đúng vào chủ xe (theo số định danh) đang hiển thị, không bị
  // lưu nhầm theo Số CCCD/tên gốc còn ghi trên chính dòng dữ liệu đó.
  const ownerKey = getEffectiveOwnerKey(row);

  const { sectionI, sectionII, sectionIII, sectionIV, sectionV } = computeOwnerSections(row);
  const phones = uniq(sectionI.map(r => r.soDienThoai)).join(' | ') || '—';
  const addr = uniq(sectionI.map(r => r.diaChi)).join(' | ') || '—';

  const notesStore = loadNotesStore();
  const existingNote = notesStore[ownerKey] || { status: '', text: '' };

  // Yêu cầu #1 + #2: bảng mini cũng cần cố định cột Biển số/Chủ xe khi kéo
  // ngang, và có ô Ghi chú / chọn Trạng thái / chọn Người thực hiện ngay trên
  // từng dòng — bọc trong .mini-table-wrap để có thanh trượt ngang riêng.
  const miniTable = (rows, sectionId, extraCols, extraCellsFn, cssClass) => rows.length ? `
    <div class="mini-table-wrap">
    <table class="mini-table" data-section="${sectionId}">
      <thead><tr>
        <th class="col-chk-mini"></th>
        <th class="mini-sticky-col mini-sticky-bienso">Biển số</th>
        <th class="mini-sticky-col mini-sticky-chuxe">Chủ xe</th>
        <th>Số CCCD</th><th>Số khung</th><th>Số máy</th>
        <th>Loại xe</th><th>Trạng thái</th><th>Ghi chú</th><th>Tình trạng cam kết</th><th>Người thực hiện</th>${extraCols || ''}
      </tr></thead>
      <tbody>
        ${rows.map(r => `<tr data-rowid="${r._rowId}" class="${cssClass || ''}">
          <td class="col-chk-mini"><input type="checkbox" data-role="mini-chk" data-rowid="${r._rowId}" ${state.exportSelected.has(r._rowId) ? 'checked' : ''}></td>
          <td class="mini-sticky-col mini-sticky-bienso">${escapeHtml(r.bienSo)}${window.ScanHooks ? window.ScanHooks.badgeHtml(r) : ''}</td>
          <td class="mini-sticky-col mini-sticky-chuxe">${escapeHtml(r.chuXe)}</td>
          <td>${escapeHtml(r.cccd) || '—'}</td>
          <td>${escapeHtml(r.soKhung)}</td><td>${escapeHtml(r.soMay)}</td>
          <td>${escapeHtml(r.loaiXe)}</td>
          <td>${buildRowStatusSelectHtml(r)}</td>
          <td>${buildRowNoteInputHtml(r)}</td>
          <td>${buildRowCommitmentSelectHtml(r)}</td>
          <td>${buildRowAssigneeSelectHtml(r)}</td>
          ${extraCellsFn ? extraCellsFn(r) : ''}
        </tr>`).join('')}
      </tbody>
    </table>
    </div>` : `<p class="hint">Không tìm thấy trường hợp phù hợp.</p>`;

  const selectAllBtn = (sectionId, rows) => rows.length
    ? `<button type="button" class="btn btn-ghost btn-sm" style="margin-left:8px;" data-select-all="${sectionId}">☑️ Chọn tất cả (${rows.length})</button>`
    : '';

  // Yêu cầu (bố trí lại nút "Cập nhật hàng loạt (Mục I đã chọn)"): nút này cần
  // nằm CÙNG HÀNG với tiêu đề Mục I và nút "☑️ Chọn tất cả", nên được truyền vào
  // sectionBlock() qua tham số `titleExtra` — chỉ hiển thị khi Mục I có ít nhất
  // 1 xe (tương tự điều kiện của nút "Chọn tất cả").
  const bulkUpdateSectionIBtn = sectionI.length
    ? `<button type="button" id="btnBulkUpdateSectionI" class="btn btn-secondary btn-sm" style="margin-left:8px;" title="Tích chọn (checkbox) các xe cần cập nhật trong Mục I bên dưới, rồi bấm nút này">🔄 Cập nhật hàng loạt (Mục I đã chọn)</button>`
    : '';

  // Yêu cầu #5: ẩn hoàn toàn các mục II, III, IV, V khi không có dữ liệu (không
  // tiêu đề, không khoảng trống thừa). Mục I luôn hiển thị (ít nhất là chính xe
  // đang xem), nên không cần ẩn.
  const sectionBlock = ({ id, title, desc, rows, extraCols, extraCellsFn, cssClass, hideIfEmpty, titleExtra }) => {
    if (hideIfEmpty && !rows.length) return '';
    return `
    <div class="section-title">${title} <span class="tag-count">${rows.length}</span>${selectAllBtn(id, rows)}${titleExtra || ''}</div>
    ${desc ? `<div class="section-desc">${desc}</div>` : ''}
    ${miniTable(rows, id, extraCols, extraCellsFn, cssClass)}`;
  };

  // Mục II và III: mỗi dòng có thêm nút "Xác nhận xe đúng" để chuyển xe đó lên
  // Mục I của người đang xem. Chỉ khả dụng khi người đang xem đã có Số CCCD.
  const confirmCol = cccd
    ? (r) => `<td><button type="button" class="btn btn-ghost btn-sm" data-confirm-owner="${r._rowId}" title="Xác nhận xe này thuộc về ${escapeHtml(chuXe)}">✅ Xác nhận đúng</button></td>`
    : (r) => `<td><span class="hint" style="margin:0;">Cần CCCD để xác nhận</span></td>`;

  const bodyHtml = `
    <div class="owner-card">
      <div class="row"><b>Họ và tên:</b> ${escapeHtml(chuXe) || '—'}</div>
      <div class="row"><b>Số CCCD/MST:</b> ${escapeHtml(cccd) || '—'}</div>
      <div class="row"><b>Địa chỉ:</b> ${escapeHtml(addr)}</div>
      <div class="row phone-edit-row">
        <b>Số điện thoại:</b>
        <input type="text" id="ownerPhoneInput" class="tpl-input" value="${escapeHtml(phones === '—' ? '' : phones)}" placeholder="Nhập SĐT, phân cách bằng dấu phẩy nếu có nhiều số">
        <button type="button" id="btnSavePhone" class="btn btn-ghost btn-sm">💾 Lưu SĐT</button>
      </div>
      <div class="owner-card-actions">
        ${window.ScanHooks ? window.ScanHooks.detailButtonHtml(row) : ''}
        <button type="button" id="btnThuHoiPanel" class="btn btn-secondary btn-sm" title="Lập Giấy khai thu hồi đăng ký xe, biển số xe (PDF) cho xe đang xem">🗒️ Giấy khai thu hồi</button>
        <button type="button" id="btnCreateCommitmentPanel" class="btn btn-primary btn-sm">
          📄 Tạo Bản cam kết (${state.exportSelected.size} xe đã chọn)
        </button>
        <button type="button" id="btnDeselectAllPanel" class="btn btn-ghost btn-sm" ${state.exportSelected.size ? '' : 'disabled'} title="Bỏ chọn tất cả xe đang chọn (mọi trang / mọi bộ lọc)">
          🗑️ Bỏ chọn tất cả
        </button>
      </div>
    </div>

    ${sectionBlock({
      id: 'I', title: 'I. Xe cùng Số CCCD (xe chính thức)', rows: sectionI, hideIfEmpty: false,
      titleExtra: bulkUpdateSectionIBtn,
      desc: sectionI.length
        ? 'Tích chọn (checkbox) các xe cần cập nhật ở bảng dưới, rồi bấm "🔄 Cập nhật hàng loạt (Mục I đã chọn)" ở trên để cập nhật Trạng thái xe / Người thực hiện cùng lúc cho các xe đã chọn trong Mục I.'
        : undefined
    })}

    ${sectionBlock({
      id: 'II', title: 'II. Xe của người trùng họ tên, khác Số CCCD',
      desc: `Có thể là cùng một người kê khai CCCD khác nhau, hoặc trùng tên ngẫu nhiên — cần đối chiếu thêm. Bấm "Xác nhận đúng" nếu chắc chắn đây là cùng một người với "${escapeHtml(chuXe)}" — xe sẽ được chuyển lên Mục I.`,
      rows: sectionII, extraCols: '<th>Địa chỉ đăng ký</th><th>Xác nhận</th>',
      extraCellsFn: (r) => `<td>${escapeHtml(r.diaChi) || '—'}</td>${confirmCol(r)}`,
      cssClass: 'diff-cccd', hideIfEmpty: true
    })}

    ${sectionBlock({
      id: 'III', title: 'III. Xe của người có họ tên gần đúng',
      desc: `Chỉ hiện các trường hợp: sai dấu (VD: Nguyễn → Nguyen), hoặc chỉ sai chữ lót, hoặc chỉ sai họ (còn chữ lót + tên chính giống hệt "${escapeHtml(chuXe)}"). Bấm "Xác nhận đúng" nếu chắc chắn đây là cùng một người — xe sẽ được chuyển lên Mục I.`,
      rows: sectionIII, extraCols: '<th>Địa chỉ đăng ký</th><th>Xác nhận</th>',
      extraCellsFn: (r) => `<td>${escapeHtml(r.diaChi) || '—'}</td>${confirmCol(r)}`,
      cssClass: 'fuzzy-name', hideIfEmpty: true
    })}

    ${sectionBlock({
      id: 'IV', title: 'IV. Xe của người cùng gia đình',
      desc: 'Lấy từ cột quan hệ gia đình (cột Y): liệt kê các xe có ghi "Cùng gia đình với" chứa đúng Số CCCD của người đang xem.',
      rows: sectionIV, cssClass: 'fuzzy-name', hideIfEmpty: true
    })}

    ${sectionBlock({
      id: 'V', title: 'V. Xe có Số khung/Số máy gần đúng với xe của người này',
      desc: `Số khung/số máy sai hoặc thiếu tối đa ${NUMBER_FUZZY_MAX_DIST} ký tự so với các xe ở Mục I (các ký tự còn lại phải giống hệt) — nghi ngờ nhập liệu sai hoặc trùng khung/máy.`,
      rows: sectionV, cssClass: 'fuzzy-number', hideIfEmpty: true
    })}

    <div class="section-title">Cập nhật Trạng thái xe / Ghi chú (cho riêng xe này)</div>
    <div class="section-desc">Muốn cập nhật cùng lúc nhiều xe? Chọn checkbox các xe cần cập nhật ở bảng chính rồi bấm nút "🔄 Cập nhật hàng loạt" trên thanh công cụ.</div>
    <div class="note-box">
      <select id="noteStatusSelect">
        <option value="">— Giữ nguyên trạng thái hiện tại —</option>
        <option value="Còn sử dụng">Còn sử dụng</option>
        <option value="Đã bán/chuyển nhượng">Đã bán/chuyển nhượng</option>
        <option value="Đã liên hệ">Đã liên hệ</option>
        <option value="Đã xác minh">Đã xác minh</option>
        <option value="Chưa liên hệ được">Chưa liên hệ được</option>
        <option value="Cần xác minh thêm">Cần xác minh thêm</option>
        <option value="Đã thực hiện thu hồi">Đã thực hiện thu hồi</option>
        <option value="Đã hoàn thành sang tên">Đã hoàn thành sang tên</option>
      </select>
      <textarea id="noteTextArea" placeholder="Ghi chú thêm...">${escapeHtml(row.ghiChu || existingNote.text || '')}</textarea>
      <label class="hint-label">Tình trạng cam kết</label>
      ${buildRowCommitmentSelectHtml(row).replace('class="row-inline-select"', 'class="row-inline-select" id="noteCommitmentSelect"')}
      <label class="hint-label">Người thực hiện</label>
      ${buildRowAssigneeSelectHtml(row).replace('class="row-inline-select"', 'class="row-inline-select" id="noteAssigneeSelect"')}
    </div>
  `;
  $('#detailBody').innerHTML = bodyHtml;
  $('#noteStatusSelect').value = '';

  // Yêu cầu (thanh trượt ngang + nút Lưu dính cố định): 2 nút Lưu và thanh
  // trượt ngang nằm ở #detailStickyFooter — NGOÀI #detailBody nên không bị vẽ
  // lại/mất mỗi lần renderDetailPanelFor() chạy. Ở đây chỉ cần cập nhật lại
  // "chủ xe đang xem hiện tại" + trạng thái nút/ghi chú đồng bộ cho đúng.
  currentDetailRow = row;
  const btnSheetEl = $('#btnSaveNoteSheet');
  if (btnSheetEl) {
    btnSheetEl.disabled = state.mode !== 'gas';
    btnSheetEl.title = state.mode !== 'gas' ? 'Cần kết nối chế độ Apps Script (2 chiều)' : '';
  }
  const syncNoteEl = $('#detailSyncNote');
  if (syncNoteEl) {
    syncNoteEl.textContent = state.mode === 'gas'
      ? 'Đã kết nối 2 chiều — có thể ghi trực tiếp về Sheet.'
      : 'Đang ở chế độ chỉ đọc (CSV) — chỉ lưu tạm trên trình duyệt này. Kết nối Apps Script để ghi về Sheet.';
  }
  setupDetailHScrollSync();

  // Yêu cầu #4: cho phép sửa số điện thoại hiện có / thêm số điện thoại mới.
  // Áp dụng cho đúng xe đang xem (`row`) — nếu chủ xe có nhiều xe với SĐT khác
  // nhau, mở panel đúng xe cần sửa rồi lưu ở đây.
  const btnSavePhone = $('#btnSavePhone');
  if (btnSavePhone) {
    btnSavePhone.addEventListener('click', async () => {
      const val = $('#ownerPhoneInput').value.trim();
      btnSavePhone.disabled = true; btnSavePhone.textContent = 'Đang lưu...';
      await updateSingleRowFields(row, { soDienThoai: val });
      btnSavePhone.disabled = false; btnSavePhone.textContent = '💾 Lưu SĐT';
      renderTable();
      renderDetailPanelFor(row);
      toast('Đã lưu số điện thoại.');
    });
  }

  // Yêu cầu #5: chọn "+ Thêm người mới..." trong select Người thực hiện của
  // mục "Cập nhật cho riêng xe này" -> hỏi tên, thêm vào danh sách, chọn luôn.
  const noteAssigneeSelect = $('#noteAssigneeSelect');
  if (noteAssigneeSelect) {
    noteAssigneeSelect.addEventListener('change', () => {
      if (noteAssigneeSelect.value !== ASSIGNEE_ADD_NEW_VALUE) return;
      const name = window.prompt('Nhập tên Người thực hiện mới:');
      const added = addAssigneeToList(name);
      if (added) {
        renderDetailPanelFor(row);
        // renderDetailPanelFor vẽ lại toàn bộ panel -> chọn sẵn người vừa thêm.
        const sel = $('#noteAssigneeSelect');
        if (sel) sel.value = added;
      } else {
        noteAssigneeSelect.value = '';
      }
    });
  }

  // Click vào 1 dòng trong mục I-IV => chuyển panel sang xem chi tiết của xe đó.
  $('#detailBody').querySelectorAll('.mini-table tbody tr').forEach(tr => {
    tr.addEventListener('click', (e) => {
      if (e.target.closest('[data-role="mini-chk"]')) return;
      // Yêu cầu #2: không chuyển panel khi bấm vào ô nhập Ghi chú / chọn
      // Trạng thái / chọn Người thực hiện ngay trên dòng của bảng mini.
      if (e.target.closest('[data-role="row-status-select"], [data-role="row-note-input"], [data-role="row-commitment-select"], [data-role="row-assignee-select"], [data-confirm-owner]')) return;
      // Yêu cầu (bôi đen để copy thông tin dòng xe): tương tự bảng chính,
      // không chuyển panel nếu đây là thao tác kéo chuột chọn chữ / đang có
      // vùng bôi đen — xem isTextSelectOrDragClick().
      if (isTextSelectOrDragClick(e)) return;
      const targetRow = state.rawData.find(r => r._rowId === tr.dataset.rowid);
      if (targetRow) renderDetailPanelFor(targetRow);
    });
  });
  // Yêu cầu #2: xử lý thay đổi Trạng thái / Ghi chú / Người thực hiện nhập
  // trực tiếp trên từng dòng trong các bảng mini (Mục I-V) của panel chi tiết.
  // LƯU Ý: chỉ chọn phần tử NẰM TRONG .mini-table — tránh khớp nhầm vào ô
  // "Người thực hiện" của khối "Cập nhật cho riêng xe này" bên dưới (khối đó
  // dùng chung hàm buildRowAssigneeSelectHtml() nên có cùng data-role, nhưng
  // được lưu qua nút "Lưu tạm/Lưu Google Sheet" riêng, không nên lưu ngay khi
  // vừa chọn).
  $('#detailBody').querySelectorAll('.mini-table [data-role="row-status-select"], .mini-table [data-role="row-note-input"], .mini-table [data-role="row-commitment-select"], .mini-table [data-role="row-assignee-select"]').forEach(el => {
    el.addEventListener('change', async (e) => {
      e.stopPropagation();
      const target = e.target;
      const targetRow = state.rawData.find(r => r._rowId === target.dataset.rowid);
      if (!targetRow) return;
      const role = target.dataset.role;
      if (role === 'row-status-select') {
        await updateSingleRowFields(targetRow, { trangThaiXe: target.value });
      } else if (role === 'row-note-input') {
        await updateSingleRowFields(targetRow, { ghiChu: target.value });
      } else if (role === 'row-commitment-select') {
        await updateSingleRowFields(targetRow, { tinhTrangCamKet: target.value });
      } else if (role === 'row-assignee-select') {
        let value = target.value;
        if (value === ASSIGNEE_ADD_NEW_VALUE) {
          const name = window.prompt('Nhập tên Người thực hiện mới:');
          const added = addAssigneeToList(name);
          if (!added) { renderDetailPanelFor(row); return; }
          value = added;
        }
        await updateSingleRowFields(targetRow, { nguoiThucHien: value });
      }
      renderTable();
      renderDetailPanelFor(row); // vẽ lại panel: có thể ảnh hưởng số đếm/nhóm ở các mục
    });
  });
  $('#detailBody').querySelectorAll('[data-role="mini-chk"]').forEach(chk => {
    chk.addEventListener('click', (e) => {
      e.stopPropagation();
      const id = chk.dataset.rowid;
      if (chk.checked) { state.exportSelected.add(id); state.detailPinnedSelection.add(id); }
      else { state.exportSelected.delete(id); state.detailPinnedSelection.delete(id); }
      updateSelectedCount();
      // Cập nhật lại số đếm hiển thị trên nút "Tạo Bản cam kết" trong panel.
      const btnPanel = $('#btnCreateCommitmentPanel');
      if (btnPanel) btnPanel.textContent = `📄 Tạo Bản cam kết (${state.exportSelected.size} xe đã chọn)`;
      renderTable();
    });
  });

  // Yêu cầu #1: nút "Tạo Bản cam kết" ngay trong panel Chi tiết chủ xe — dùng
  // đúng danh sách xe đang được chọn (checkbox) ở panel này (và/hoặc ở bảng
  // chính), gộp theo đúng chủ xe thực sự (xem createCommitmentFromSelection()).
  const btnCommitPanel = $('#btnCreateCommitmentPanel');
  if (btnCommitPanel) btnCommitPanel.addEventListener('click', createCommitmentFromSelection);

  // Yêu cầu #2: "Bỏ chọn tất cả" ngay trong panel chi tiết — xoá TOÀN BỘ lựa
  // chọn hiện tại (dùng chung state.exportSelected với trang chủ), rồi vẽ lại
  // cả bảng chính lẫn panel để đồng bộ checkbox ở mọi nơi.
  const btnDeselectAllPanel = $('#btnDeselectAllPanel');
  if (btnDeselectAllPanel) {
    btnDeselectAllPanel.addEventListener('click', () => {
      if (!state.exportSelected.size) return;
      state.exportSelected.clear();
      state.detailPinnedSelection.clear();
      renderTable();
      renderDetailPanelFor(row);
      toast('Đã bỏ chọn tất cả.');
    });
  }

  // Yêu cầu mới: "Cập nhật hàng loạt (Mục I đã chọn)" — chỉ áp dụng cho các xe
  // ĐANG được tích chọn (checkbox) VÀ đang nằm trong Mục I của chủ xe này (tập
  // giao giữa sectionI và state.exportSelected), dùng lại chung modal/luồng ghi
  // dữ liệu với nút "Cập nhật hàng loạt" ở thanh công cụ chính (openBulkUpdateModal).
  const btnBulkUpdateSectionI = $('#btnBulkUpdateSectionI');
  if (btnBulkUpdateSectionI) {
    btnBulkUpdateSectionI.addEventListener('click', () => {
      const targetRows = sectionI.filter(r => state.exportSelected.has(r._rowId));
      if (!targetRows.length) {
        toast('Vui lòng tích chọn (checkbox) ít nhất 1 xe trong Mục I trước.', true);
        return;
      }
      openBulkUpdateModal(targetRows);
    });
  }

  // Nút "Chọn tất cả" riêng cho từng mục I/II/III/IV/V.
  const sectionsById = { I: sectionI, II: sectionII, III: sectionIII, IV: sectionIV, V: sectionV };
  $('#detailBody').querySelectorAll('[data-select-all]').forEach(btn => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const secId = btn.dataset.selectAll;
      const rows = sectionsById[secId] || [];
      rows.forEach(r => { state.exportSelected.add(r._rowId); state.detailPinnedSelection.add(r._rowId); });
      renderDetailPanelFor(row);
      renderTable();
      toast(`Đã chọn tất cả ${rows.length} xe ở Mục ${secId} để xuất.`);
    });
  });

  // Yêu cầu: nút "Xác nhận xe đúng" ở Mục II và Mục III -> chuyển xe đó lên Mục I.
  $('#detailBody').querySelectorAll('[data-confirm-owner]').forEach(btn => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const vehicleRow = state.rawData.find(r => r._rowId === btn.dataset.confirmOwner);
      if (!vehicleRow) return;
      btn.disabled = true; btn.textContent = 'Đang lưu...';
      await confirmVehicleOwner(vehicleRow, row);
      toast(`Đã xác nhận xe ${vehicleRow.bienSo || vehicleRow.soKhung || ''} thuộc về ${chuXe}.`);
      renderDetailPanelFor(row); // render lại: xe vừa xác nhận sẽ chuyển từ Mục II/III lên Mục I
    });
  });
}

/* ---------------------------- 11. MẪU BẢN CAM KẾT (CÀI ĐẶT) ---------------- */
function loadTemplate() {
  try {
    const raw = localStorage.getItem(TEMPLATE_KEY);
    return raw ? { ...DEFAULT_TEMPLATE, ...JSON.parse(raw) } : { ...DEFAULT_TEMPLATE };
  } catch (e) { return { ...DEFAULT_TEMPLATE }; }
}
function saveTemplateLocal(tpl) {
  localStorage.setItem(TEMPLATE_KEY, JSON.stringify(tpl));
}

function fillSettingsForm() {
  $('#tplKinhGui').value = state.template.kinhGui;
  $('#tplDiaDanh').value = state.template.diaDanh;
  $('#tplMucI').value = state.template.mucI;
  $('#tplMucII').value = state.template.mucII;
  // SỬA LỖI: ô nhập Mục III trước đây bị trùng id với ô Mục II (id="tplMucII")
  // trong index.html, nên $('#tplMucII') (querySelector, chỉ lấy phần tử ĐẦU
  // TIÊN khớp) luôn trả về đúng ô Mục II — ô Mục III không bao giờ được nạp
  // giá trị, và khi lưu (xem $('#btnSaveTemplate') bên dưới) mucIII cũng
  // không được đọc lại nên state.template.mucIII bị mất hẳn ("Nội dung Mục
  // III" người dùng gõ vào sẽ không bao giờ được lưu). Đã sửa id trong
  // index.html thành "tplMucIII" và bổ sung 2 dòng còn thiếu bên dưới.
  $('#tplMucIII').value = state.template.mucIII;
  $('#tplCamDoan').value = state.template.camDoan;
}

$('#btnSettings').addEventListener('click', () => {
  fillSettingsForm();
  openModal('settingsModal');
});

$('#btnResetTemplate').addEventListener('click', () => {
  state.template = { ...DEFAULT_TEMPLATE };
  fillSettingsForm();
  toast('Đã khôi phục mẫu mặc định (chưa lưu).');
});

$('#btnSaveTemplate').addEventListener('click', () => {
  const tpl = {
    kinhGui: $('#tplKinhGui').value.trim() || DEFAULT_TEMPLATE.kinhGui,
    diaDanh: $('#tplDiaDanh').value.trim() || DEFAULT_TEMPLATE.diaDanh,
    mucI: $('#tplMucI').value,
    mucII: $('#tplMucII').value,
    mucIII: $('#tplMucIII').value,
    camDoan: $('#tplCamDoan').value,
  };
  state.template = tpl;
  saveTemplateLocal(tpl);
  toast('Đã lưu mẫu Bản cam kết trên trình duyệt.');
  closeModal('settingsModal');
  // LOCAL-FIRST: đã lưu xong trên trình duyệt (ở trên) — phần đồng bộ mẫu lên
  // Google Sheet chạy NGẦM phía sau, không giữ modal mở để chờ mạng.
  if (state.mode === 'gas' && state.gasUrl) {
    gasRequest(state.gasUrl, { action: 'saveSettings', template: tpl })
      .then(res => {
        if (res && res.ok) toast('Đã đồng bộ mẫu về Google Sheet.');
        else toast('Lưu tạm thành công, nhưng đồng bộ Sheet thất bại: ' + ((res && res.error) || ''), true);
      })
      .catch(e => toast('Lưu tạm thành công, nhưng đồng bộ Sheet thất bại: ' + String(e), true));
  }
});

async function trySyncTemplateFromSheet(url) {
  try {
    const res = await fetch(url + (url.includes('?') ? '&' : '?') + 'action=settings', { method: 'GET' }).then(r => r.json());
    if (res && res.ok && res.template) {
      const remote = typeof res.template === 'string' ? JSON.parse(res.template) : res.template;
      // Chỉ dùng mẫu từ Sheet nếu trình duyệt hiện chưa có mẫu tuỳ chỉnh riêng.
      if (!localStorage.getItem(TEMPLATE_KEY) && remote) {
        state.template = { ...DEFAULT_TEMPLATE, ...remote };
        saveTemplateLocal(state.template);
      }
    }
  } catch (e) { /* im lặng bỏ qua — không bắt buộc phải có mẫu trên Sheet */ }
}

/* ---------------------------- 12. TẠO BẢN CAM KẾT --------------------------- */
// Yêu cầu #1: gộp các xe của CÙNG MỘT chủ xe vào CHUNG một bản cam kết, kể cả
// những xe ở Mục I chỉ được xác định là "cùng chủ" nhờ đã bấm "Xác nhận xe
// đúng" (nên Số CCCD/tên gốc ghi trên chính dòng đó có thể khác) — dùng
// getEffectiveOwnerKey() thay vì chỉ dựa vào row.cccd để nhóm cho đúng.
// Được gọi từ cả nút trên thanh công cụ và nút trong panel Chi tiết chủ xe.
function createCommitmentFromSelection() {
  const selectedRows = state.rawData.filter(r => state.exportSelected.has(r._rowId));
  if (!selectedRows.length) { toast('Vui lòng chọn ít nhất 1 xe (checkbox) để xuất Bản cam kết.', true); return; }

  const groups = new Map();
  selectedRows.forEach(row => {
    const ownerKey = getEffectiveOwnerKey(row);
    if (!groups.has(ownerKey)) groups.set(ownerKey, { vehicles: [] });
    groups.get(ownerKey).vehicles.push(row);
  });

  groups.forEach((g, ownerKey) => {
    // Lấy tên/CCCD hiển thị từ đúng dòng "chính chủ" (Số CCCD trùng ownerKey)
    // trong toàn bộ dữ liệu — không lấy từ dòng xe đã xác nhận (vì dòng đó vẫn
    // giữ nguyên tên/CCCD gốc của chính xe). Nếu nhóm theo tên (không có CCCD)
    // thì không có "chính chủ" riêng biệt, dùng luôn xe đầu tiên trong nhóm.
    const canonicalRow = state.rawData.find(r => (r.cccd || '').trim() === ownerKey) || g.vehicles[0];
    g.chuXe = canonicalRow.chuXe;
    g.cccd = canonicalRow.cccd;
    g.diaChi = uniq(g.vehicles.map(r => r.diaChi)).join(' | ');
    g.phones = uniq(g.vehicles.map(r => r.soDienThoai)).join(' | ');
  });

  state.commitmentDocs = Array.from(groups.values());
  renderAllCommitmentDocs();
  openModal('commitmentOverlay');
  if (typeof ensureDocxLib === 'function') ensureDocxLib().catch(() => {}); // nạp sẵn thư viện Word
}

$('#btnCreateCommitment').addEventListener('click', createCommitmentFromSelection);

function renderAllCommitmentDocs() {
  const container = $('#commitmentContainer');
  container.innerHTML = '';
  state.commitmentDocs.forEach((doc, i) => {
    container.appendChild(buildDocPageElement(doc, i));
  });
  $('#docCounter').textContent = `${state.commitmentDocs.length} bản cam kết`;
}

/* ---- 12b. THỂ THỨC BẢN CAM KẾT (dùng chung cho xem trước / in PDF / Word) ----
   Khổ A4, lề theo Nghị định 30/2020/NĐ-CP: trên 20mm, dưới 20mm, trái 30mm, phải 15mm
   => vùng nội dung rộng 165mm (= 9354 twips). Phông Times New Roman 13pt.
   Bảng luôn có tổng độ rộng = vùng nội dung nên KHÔNG tràn trang; ô dài tự xuống dòng. */
const DOC_TEXT_WIDTH = 9354; // twips (1mm ≈ 56.7 twips)
const DOC_TABLE_COLS = [ // tổng = DOC_TEXT_WIDTH
  { w: 640,  head: 'STT' },
  { w: 1400, head: 'Biển số' },
  { w: 3050, head: 'Loại xe, nhãn hiệu, số loại<br><span class="nb">(kèm Số khung / Số máy)</span>' },
  { w: 1500, head: 'GCNĐKX số;<br>cấp ngày' },
  { w: 1550, head: 'Tình trạng xe<br><span class="nb">(còn sử dụng / đã bán)</span>' },
  { w: 1214, head: 'Ghi chú' },
];

// CSS duy nhất của Bản cam kết: được nạp vào trang (xem trước) và chép vào iframe khi In/PDF.
const COMMITMENT_DOC_CSS = `
.doc-page{box-sizing:border-box;background:#fff;color:#000;width:210mm;min-height:297mm;margin:0 auto 20px;
  padding:20mm 15mm 20mm 30mm;box-shadow:0 2px 10px rgba(0,0,0,.15);
  font-family:'Times New Roman',Times,serif;font-size:13pt;line-height:1.3;}
.doc-page *{box-sizing:border-box;}
.doc-page:focus{outline:2px dashed #1e5fbf;outline-offset:4px;}
.doc-page u{text-decoration:underline;text-underline-offset:2px;}
.doc-quochieu{margin:0;text-align:center;font-weight:700;font-size:13pt;}
.doc-tieungu{margin:0;text-align:center;font-weight:700;font-size:14pt;}
.doc-title{margin:18pt 0 2pt;text-align:center;font-weight:700;font-size:14pt;}
.doc-trichyeu{margin:0 auto;max-width:125mm;text-align:center;font-weight:700;}
.doc-rule{width:40mm;margin:4pt auto 12pt;border-top:1px solid #000;height:0;}
.doc-kinhgui{margin:6pt 0 8pt;text-align:center;font-weight:700;}
.doc-p{margin:0 0 4pt;text-align:justify;text-indent:10mm;orphans:2;widows:2;}
.doc-heading{margin:8pt 0 3pt;text-align:justify;font-weight:700;break-after:avoid;page-break-after:avoid;}
.doc-fline{display:flex;align-items:baseline;gap:4mm;margin:0 0 3pt;}
.doc-fline .f{display:flex;align-items:baseline;flex:1 1 0;min-width:0;}
.doc-fline .l{white-space:nowrap;padding-right:2mm;}
.doc-fline .v{flex:1 1 auto;min-width:8mm;min-height:1.3em;padding:0 1mm;border-bottom:1px dotted #000;overflow-wrap:anywhere;}
.doc-fline .v:focus,.doc-table td:focus{outline:1px dashed #1e5fbf;}
table.doc-table{width:100%;table-layout:fixed;border-collapse:collapse;margin:6pt 0 10pt;font-size:11pt;line-height:1.25;}
table.doc-table th,table.doc-table td{border:1px solid #000;padding:1.2mm 1.8mm;vertical-align:top;
  overflow-wrap:anywhere;word-break:break-word;text-align:left;}
table.doc-table th{background:#f2f2f2;text-align:center;vertical-align:middle;font-weight:700;}
table.doc-table td.c{text-align:center;}
table.doc-table .nb{font-weight:400;}
table.doc-table .sub{font-size:10pt;}
table.doc-table thead{display:table-header-group;}
table.doc-table tr{break-inside:avoid;page-break-inside:avoid;}
.doc-sign{display:flex;justify-content:flex-end;margin-top:12pt;break-inside:avoid;page-break-inside:avoid;}
.doc-sign-block{width:75mm;text-align:center;}
.doc-sign-block .doc-bold{font-weight:700;}
.doc-sign-block .doc-italic{font-style:italic;}
.doc-sign-block .sign-space{height:26mm;}
`;
// Riêng khi in: bỏ khung giấy giả lập; lề do @page đảm nhiệm nên không bị tràn / mất lề.
const COMMITMENT_PRINT_CSS = `
@page{size:A4;margin:20mm 15mm 20mm 30mm;}
html,body{margin:0;padding:0;background:#fff;}
.doc-page{width:auto;min-height:0;margin:0;padding:0;box-shadow:none;break-after:page;page-break-after:always;}
.doc-page:last-child{break-after:auto;page-break-after:auto;}
`;
(function injectCommitmentCss() {
  const st = document.createElement('style');
  st.id = 'commitmentDocCss';
  st.textContent = COMMITMENT_DOC_CSS;
  document.head.appendChild(st);
})();

// Ghép nhiều dòng nội dung (textarea) thành các đoạn văn đánh số 1., 2., 3. ...
function multilineToFieldLines(text) {
  return (text || '').split('\n').map(l => l.trim()).filter(Boolean)
    .map((line, i) => `<div class="doc-p">${i + 1}. ${escapeHtml(line)}</div>`).join('');
}

// Một dòng điền thông tin: [{label, value}, ...]. Giá trị đặt trên đường chấm chấm (gạch chân).
function docFieldLine(fields) {
  return `<div class="doc-fline">${fields.map(f =>
    `<span class="f"><span class="l">${escapeHtml(f.label)}</span><span class="v" contenteditable="true">${escapeHtml(f.value || '')}</span></span>`
  ).join('')}</div>`;
}

function buildDocPageElement(doc, index) {
  const wrapper = document.createElement('div');
  wrapper.className = 'doc-page';
  wrapper.contentEditable = 'true';
  wrapper.dataset.docIndex = index;
  const tpl = state.template;

  const soldPlates = doc.vehicles
    .filter(v => /bán|chuyển nhượng|cho|tặng/i.test(v.trangThaiXe || ''))
    .map(v => v.bienSo).filter(Boolean).join(', ');

  const colsHtml = DOC_TABLE_COLS.map(c => `<col style="width:${(c.w / DOC_TEXT_WIDTH * 100).toFixed(2)}%">`).join('');
  const headHtml = DOC_TABLE_COLS.map(c => `<th>${c.head}</th>`).join('');
  const rowsHtml = doc.vehicles.map((v, i) => {
    const kind = [v.loaiXe, v.nhanHieu].filter(Boolean).map(escapeHtml).join(' - ');
    return `<tr>` +
      `<td class="c">${i + 1}</td>` +
      `<td>${escapeHtml(v.bienSo)}</td>` +
      `<td>${kind}<br><span class="sub">Số khung: ${escapeHtml(v.soKhung) || '…'}</span><br><span class="sub">Số máy: ${escapeHtml(v.soMay) || '…'}</span></td>` +
      `<td>Số: ............<br>Ngày: ..........</td>` +
      `<td>${escapeHtml(v.trangThaiXe) || '..........'}</td>` +
      `<td>${escapeHtml(v.ghiChu) || '..........'}</td>` +
      `</tr>`;
  }).join('');

  wrapper.innerHTML =
    `<div class="doc-quochieu">CỘNG HÒA XÃ HỘI CHỦ NGHĨA VIỆT NAM</div>` +
    `<div class="doc-tieungu"><u>Độc lập - Tự do - Hạnh phúc</u></div>` +
    `<div class="doc-title">BẢN CAM KẾT</div>` +
    `<div class="doc-trichyeu">Về việc kê khai, xác nhận tình trạng phương tiện và cam kết trách nhiệm đối với phương tiện đứng tên sở hữu</div>` +
    `<div class="doc-rule"></div>` +
    `<div class="doc-kinhgui">${escapeHtml(tpl.kinhGui)}</div>` +
    `<div class="doc-p">Tên tôi là (chủ xe đứng tên trong Giấy chứng nhận đăng ký xe):</div>` +
    docFieldLine([{ label: 'Họ và tên:', value: doc.chuXe }]) +
    docFieldLine([{ label: 'Ngày, tháng, năm sinh:', value: '' }]) +
    docFieldLine([{ label: 'Số CCCD/Mã định danh cá nhân:', value: doc.cccd }]) +
    docFieldLine([{ label: 'Ngày cấp:', value: '' }, { label: 'Nơi cấp:', value: '' }]) +
    docFieldLine([{ label: 'Địa chỉ thường trú:', value: doc.diaChi }]) +
    docFieldLine([{ label: 'Số điện thoại liên hệ:', value: doc.phones }]) +
    `<div class="doc-p">Là chủ sở hữu phương tiện có thông tin như sau:</div>` +
    `<table class="doc-table"><colgroup>${colsHtml}</colgroup><thead><tr>${headHtml}</tr></thead><tbody>${rowsHtml}</tbody></table>` +
    `<div class="doc-p">Nay tôi làm Bản cam kết này để kê khai, xác nhận tình trạng phương tiện nêu trên và cam đoan, chịu trách nhiệm về các nội dung sau đây (đối chiếu theo tình trạng từng xe đã kê khai tại cột "Tình trạng xe" nêu trên):</div>` +
    `<div class="doc-heading">I. Đối với phương tiện <u>đã bán/chuyển nhượng/cho/tặng</u> nhưng không xác định được thông tin người mua/người đang sử dụng xe:</div>` +
    (soldPlates ? docFieldLine([{ label: 'Các phương tiện liên quan có biển số:', value: soldPlates }]) : '') +
    multilineToFieldLines(tpl.mucI) +
    `<div class="doc-heading">II. Đối với phương tiện <u>hư hỏng, không còn hoạt động hoặc bị mất</u>:</div>` +
    multilineToFieldLines(tpl.mucII) +
    `<div class="doc-heading">III. Đối với phương tiện <u>còn đang sử dụng</u> (ngoài những phương tiện ở mục I và mục II):</div>` +
    multilineToFieldLines(tpl.mucIII) +
    `<div class="doc-p">${escapeHtml(tpl.camDoan)}</div>` +
    `<div class="doc-sign"><div class="doc-sign-block">` +
      `<div class="doc-italic">${escapeHtml(tpl.diaDanh)}, ngày ..... tháng ..... năm ..........</div>` +
      `<div class="doc-bold">NGƯỜI CAM KẾT</div>` +
      `<div class="doc-italic">(Ký, ghi rõ họ tên)</div>` +
      `<div class="sign-space"></div>` +
    `</div></div>`;
  return wrapper;
}

$('#btnPrevDoc').addEventListener('click', () => scrollDoc(-1));
$('#btnNextDoc').addEventListener('click', () => scrollDoc(1));
let currentDocScrollIndex = 0;
function scrollDoc(delta) {
  const pages = $all('.doc-page', $('#commitmentContainer'));
  if (!pages.length) return;
  currentDocScrollIndex = Math.min(pages.length - 1, Math.max(0, currentDocScrollIndex + delta));
  pages[currentDocScrollIndex].scrollIntoView({ behavior: 'smooth', block: 'start' });
}

// In / Xuất PDF: dựng bản in trong iframe ẩn (khổ A4 + @page lề chuẩn). Không in trực tiếp từ
// cửa sổ modal vì modal bị giới hạn chiều cao/overflow nên nội dung bị cắt và tràn trang.
function printCommitments() {
  const pages = $all('.doc-page', $('#commitmentContainer'));
  if (!pages.length) { toast('Chưa có bản cam kết nào để in.', true); return; }
  const body = pages.map(p => {
    const c = p.cloneNode(true); // lấy đúng nội dung người dùng đã chỉnh sửa
    c.removeAttribute('contenteditable'); c.removeAttribute('data-doc-index');
    c.querySelectorAll('[contenteditable]').forEach(e => e.removeAttribute('contenteditable'));
    return c.outerHTML;
  }).join('');
  const html = `<!DOCTYPE html><html lang="vi"><head><meta charset="utf-8"><title>Bản cam kết</title>` +
    `<style>${COMMITMENT_DOC_CSS}${COMMITMENT_PRINT_CSS}</style></head><body>${body}</body></html>`;

  const old = document.getElementById('commitmentPrintFrame');
  if (old) old.remove();
  const iframe = document.createElement('iframe');
  iframe.id = 'commitmentPrintFrame';
  iframe.setAttribute('aria-hidden', 'true');
  iframe.style.cssText = 'position:fixed;left:-99999px;top:0;border:0;width:210mm;height:297mm;';
  iframe.onload = () => {
    const w = iframe.contentWindow;
    const go = () => {
      w.onafterprint = () => setTimeout(() => iframe.remove(), 500);
      w.focus(); w.print();
    };
    if (w.document.fonts && w.document.fonts.ready) w.document.fonts.ready.then(() => setTimeout(go, 50)); else setTimeout(go, 100);
  };
  iframe.srcdoc = html;
  document.body.appendChild(iframe);
}
$('#btnPrint').addEventListener('click', printCommitments);

/* ---------------------------- 13. TẢI VỀ WORD (.docx) ----------------------- */
// Lỗi cũ: index.html trỏ tới docx@8.5.0/build/index.js — file này KHÔNG tồn tại trong gói docx 8.5.0
// (bản chạy trên trình duyệt là build/index.umd.js) nên thư viện không bao giờ nạp được.
// Nay: nạp theo yêu cầu, ưu tiên bản đặt cùng ứng dụng (lib/docx.umd.js, dùng được khi offline),
// nếu thiếu thì thử lần lượt các CDN.
const DOCX_SOURCES = [
  'lib/docx.umd.js',
  'https://cdn.jsdelivr.net/npm/docx@8.5.0/build/index.umd.js',
  'https://unpkg.com/docx@8.5.0/build/index.umd.js',
];
let docxLoadPromise = null;
function loadScriptOnce(src) {
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = src; s.async = true;
    s.onload = () => (typeof docx !== 'undefined' && docx.Packer) ? resolve() : reject(new Error('Không nhận ra thư viện: ' + src));
    s.onerror = () => { s.remove(); reject(new Error('Không tải được: ' + src)); };
    document.head.appendChild(s);
  });
}
function ensureDocxLib() {
  if (typeof docx !== 'undefined' && docx.Packer) return Promise.resolve();
  if (!docxLoadPromise) {
    docxLoadPromise = (async () => {
      for (const src of DOCX_SOURCES) {
        try { await loadScriptOnce(src); return; } catch (e) { console.warn(e.message); }
      }
      throw new Error('docx-load-failed');
    })().catch(err => { docxLoadPromise = null; throw err; }); // cho phép thử lại lần sau
  }
  return docxLoadPromise;
}

$('#btnDownloadWord').addEventListener('click', async () => {
  const pages = $all('.doc-page', $('#commitmentContainer'));
  if (!pages.length) { toast('Chưa có bản cam kết nào để tải.', true); return; }
  toast('Đang tạo file Word...');
  try { await ensureDocxLib(); }
  catch (e) { toast('Không tải được thư viện docx. Hãy kiểm tra kết nối mạng hoặc đặt file lib/docx.umd.js cạnh index.html.', true); return; }
  let okCount = 0;
  for (let i = 0; i < pages.length; i++) {
    try {
      const doc = buildDocxFromPage(pages[i]);
      const blob = await docx.Packer.toBlob(doc);
      const ownerName = (state.commitmentDocs[i] && state.commitmentDocs[i].chuXe) || `BanCamKet_${i + 1}`;
      downloadBlob(blob, `BanCamKet_${sanitizeFilename(ownerName)}.docx`);
      okCount++;
      await new Promise(res => setTimeout(res, 500));
    } catch (err) {
      console.error(err);
      toast('Lỗi khi tạo file Word cho bản #' + (i + 1), true);
    }
  }
  // Đánh dấu "đã xuất bản cam kết" ngược về Sheet (nếu đang ở chế độ 2 chiều).
  if (okCount) await markExportedOnSheet();
});

// LOCAL-FIRST: đưa việc đánh dấu ngày xuất cam kết vào hàng đợi đồng bộ ngầm
// cho từng xe thay vì ghi tuần tự và chờ (await) từng request một — không còn
// chặn UI khi xuất bản cam kết cho nhiều xe cùng lúc.
function markExportedOnSheet() {
  if (state.mode !== 'gas' || !state.gasUrl) return;
  const today = new Date().toLocaleDateString('vi-VN');
  const allExportedRows = state.commitmentDocs.flatMap(d => d.vehicles);
  allExportedRows.forEach(row => enqueueRowSync(row, { [EXPORT_FLAG_HEADER]: today }));
  if (allExportedRows.length) {
    toast(`Đang đồng bộ ngầm ngày xuất cam kết cho ${allExportedRows.length} xe lên Google Sheet...`);
  }
}

function sanitizeFilename(s) {
  return (s || 'ChuXe').toString().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/gi, 'd').replace(/[^a-zA-Z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'ChuXe';
}
function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

// Tách nội dung inline của 1 node thành các "dòng", mỗi dòng gồm các đoạn {text,b,i,u,size}.
// Nhận biết <b>/<strong>, <i>/<em>, <u>; <br> hoặc <div>/<p> lồng nhau (do người dùng nhấn Enter
// khi chỉnh sửa) tạo dòng mới.
function docxInlineLines(node, base) {
  const lines = [[]];
  const cur = () => lines[lines.length - 1];
  const walk = (n, fmt) => {
    n.childNodes.forEach(ch => {
      if (ch.nodeType === 3) {
        const t = ch.nodeValue.replace(/[\s\u00a0]+/g, ' ');
        if (t) cur().push({ text: t, b: fmt.b, i: fmt.i, u: fmt.u, size: fmt.size });
      } else if (ch.nodeType === 1) {
        const tag = ch.tagName.toLowerCase();
        if (tag === 'br') { lines.push([]); return; }
        const f = { ...fmt };
        if (tag === 'b' || tag === 'strong') f.b = true;
        if (tag === 'i' || tag === 'em') f.i = true;
        if (tag === 'u') f.u = true;
        if (ch.classList.contains('nb')) f.b = false;
        if (ch.classList.contains('sub')) f.size = 20;
        const block = tag === 'div' || tag === 'p';
        if (block && cur().length) lines.push([]);
        walk(ch, f);
        if (block && cur().length) lines.push([]);
      }
    });
  };
  walk(node, base);
  // Cắt khoảng trắng đầu/cuối dòng, bỏ dòng rỗng ở hai đầu.
  lines.forEach(l => {
    if (l.length) { l[0].text = l[0].text.replace(/^\s+/, ''); l[l.length - 1].text = l[l.length - 1].text.replace(/\s+$/, ''); }
  });
  const clean = lines.map(l => l.filter(p => p.text));
  while (clean.length && !clean[0].length) clean.shift();
  while (clean.length && !clean[clean.length - 1].length) clean.pop();
  return clean;
}

function buildDocxFromPage(pageEl) {
  const D = docx;
  const { Document, Paragraph, TextRun, AlignmentType, Tab, TabStopType, LeaderType, BorderStyle, UnderlineType } = D;
  const W = DOC_TEXT_WIDTH;
  const children = [];

  const toRuns = (line, defSize) => line.map(p => new TextRun({
    text: p.text, bold: !!p.b, italics: !!p.i, size: p.size || defSize,
    underline: p.u ? { type: UnderlineType.SINGLE } : undefined,
  }));

  // Dựng các Paragraph từ 1 node HTML theo tuỳ chọn định dạng.
  const addBlock = (node, o) => {
    const lines = docxInlineLines(node, { b: !!o.bold, i: !!o.italics, u: false, size: o.size });
    lines.forEach((line, idx) => {
      const indent = {};
      if (o.firstLine && idx === 0) indent.firstLine = o.firstLine;
      if (o.left) indent.left = o.left;
      if (o.right) indent.right = o.right;
      children.push(new Paragraph({
        alignment: o.alignment,
        keepNext: !!o.keepNext,
        keepLines: true,
        indent,
        spacing: { before: idx === 0 ? (o.before || 0) : 0, after: idx === lines.length - 1 ? (o.after ?? 80) : 0 },
        children: toRuns(line, o.size),
      }));
    });
    return lines.length;
  };

  Array.from(pageEl.children).forEach(node => {
    const cl = node.classList;
    if (node.tagName.toLowerCase() === 'table') {
      children.push(buildDocxTable(node, D));
      children.push(new Paragraph({ spacing: { before: 0, after: 60 }, children: [] }));
      return;
    }
    if (cl.contains('doc-rule')) { // đường kẻ ngắn dưới trích yếu
      const side = Math.round((W - 2268) / 2); // 40mm
      children.push(new Paragraph({
        indent: { left: side, right: side },
        border: { bottom: { style: BorderStyle.SINGLE, size: 6, space: 1, color: '000000' } },
        spacing: { before: 0, after: 200 }, children: [],
      }));
      return;
    }
    if (cl.contains('doc-fline')) { // dòng điền: nhãn + giá trị (gạch chân) + đường chấm chấm tới hết dòng
      const fields = Array.from(node.querySelectorAll('.f')).map(f => ({
        label: (f.querySelector('.l')?.textContent || '').replace(/\s+/g, ' ').trim(),
        value: (f.querySelector('.v')?.textContent || '').replace(/\s+/g, ' ').trim(),
      }));
      const n = fields.length || 1;
      const runs = [];
      fields.forEach((f, k) => {
        runs.push(new TextRun({ text: (k ? ' ' : '') + f.label + ' ' }));
        if (f.value) runs.push(new TextRun({ text: f.value, underline: { type: UnderlineType.DOTTED } }));
        runs.push(new TextRun({ children: [new Tab()] }));
      });
      children.push(new Paragraph({
        spacing: { before: 0, after: 60 },
        tabStops: fields.map((_, k) => ({
          type: k === n - 1 ? TabStopType.RIGHT : TabStopType.LEFT,
          position: Math.round(W * (k + 1) / n), leader: LeaderType.DOT,
        })),
        children: runs,
      }));
      return;
    }
    if (cl.contains('doc-sign')) { // khối chữ ký: căn giữa trong khối 75mm nằm bên phải
      const left = W - 4250;
      const kids = Array.from(node.querySelectorAll('.doc-sign-block > div')).filter(c => !c.classList.contains('sign-space'));
      kids.forEach((c, idx) => addBlock(c, {
        alignment: AlignmentType.CENTER, left, keepNext: true, before: idx === 0 ? 240 : 0, after: 0,
        bold: c.classList.contains('doc-bold'), italics: c.classList.contains('doc-italic'),
      }));
      for (let k = 0; k < 4; k++) {
        children.push(new Paragraph({ keepNext: k < 3, spacing: { before: 0, after: 0 }, children: [] }));
      }
      return;
    }
    if (cl.contains('doc-quochieu')) { addBlock(node, { alignment: AlignmentType.CENTER, bold: true, after: 0 }); return; }
    if (cl.contains('doc-tieungu'))  { addBlock(node, { alignment: AlignmentType.CENTER, bold: true, size: 28, after: 0 }); return; }
    if (cl.contains('doc-title'))    { addBlock(node, { alignment: AlignmentType.CENTER, bold: true, size: 28, before: 360, after: 40 }); return; }
    if (cl.contains('doc-trichyeu')) { addBlock(node, { alignment: AlignmentType.CENTER, bold: true, after: 0, left: 1400, right: 1400 }); return; }
    if (cl.contains('doc-kinhgui'))  { addBlock(node, { alignment: AlignmentType.CENTER, bold: true, before: 120, after: 120 }); return; }
    if (cl.contains('doc-heading'))  { addBlock(node, { alignment: AlignmentType.JUSTIFIED, bold: true, before: 160, after: 60, keepNext: true }); return; }
    if (cl.contains('doc-p'))        { addBlock(node, { alignment: AlignmentType.JUSTIFIED, firstLine: 567, after: 80 }); return; }
    // Khối do người dùng tự thêm khi chỉnh sửa
    const added = addBlock(node, { alignment: AlignmentType.JUSTIFIED, after: 80 });
    if (!added && node.querySelector('br')) children.push(new Paragraph({ children: [] }));
  });

  return new Document({
    creator: 'Quản lý Phương tiện',
    title: 'Bản cam kết',
    styles: { default: { document: { run: { font: 'Times New Roman', size: 26 }, paragraph: { spacing: { line: 312 } } } } },
    sections: [{
      properties: { page: {
        size: { width: 11906, height: 16838 }, // A4
        margin: { top: 1134, bottom: 1134, left: 1701, right: 851 }, // 20 / 20 / 30 / 15 mm
      } },
      children,
    }],
  });
}

function buildDocxTable(tableEl, D) {
  const { Table, TableRow, TableCell, Paragraph, TextRun, AlignmentType, WidthType, ShadingType, VerticalAlign, TableLayoutType, UnderlineType } = D;
  const colWidths = DOC_TABLE_COLS.map(c => c.w); // tổng = bề rộng vùng nội dung => không tràn trang
  const rows = Array.from(tableEl.querySelectorAll('tr')).map(tr => {
    const isHeader = tr.parentElement.tagName.toLowerCase() === 'thead';
    const cells = Array.from(tr.children).slice(0, colWidths.length).map((td, ci) => {
      const lines = docxInlineLines(td, { b: isHeader, i: false, u: false, size: 22 });
      const centered = isHeader || td.classList.contains('c');
      const paras = (lines.length ? lines : [[]]).map(line => new Paragraph({
        alignment: centered ? AlignmentType.CENTER : AlignmentType.LEFT,
        spacing: { before: 0, after: 0, line: 260 },
        children: line.map(p => new TextRun({
          text: p.text, bold: !!p.b, italics: !!p.i, size: p.size || 22,
          underline: p.u ? { type: UnderlineType.SINGLE } : undefined,
        })),
      }));
      return new TableCell({
        width: { size: colWidths[ci], type: WidthType.DXA },
        verticalAlign: isHeader ? VerticalAlign.CENTER : VerticalAlign.TOP,
        shading: isHeader ? { type: ShadingType.CLEAR, fill: 'F2F2F2', color: 'auto' } : undefined,
        children: paras,
      });
    });
    return new TableRow({ cantSplit: true, tableHeader: isHeader, children: cells });
  });
  return new Table({
    width: { size: DOC_TEXT_WIDTH, type: WidthType.DXA },
    columnWidths: colWidths,
    layout: TableLayoutType.FIXED,
    margins: { top: 60, bottom: 60, left: 100, right: 100 },
    rows,
  });
}

/* ---------------------------- 13b. KÉO GIÃN PANEL CHI TIẾT (DESKTOP) ------- */
// Yêu cầu #2: cho phép kéo rộng/thu hẹp panel "Chi tiết chủ phương tiện" trên
// desktop; trên điện thoại (màn hình <=1000px, trùng breakpoint responsive có
// sẵn) giữ nguyên giao diện cũ — không gắn thao tác kéo.
(function setupDetailPanelResize() {
  const handle = document.getElementById('detailResizeHandle');
  const panel = document.getElementById('detailPanel');
  if (!handle || !panel) return;
  const WIDTH_KEY = 'vehicleDetailPanelWidthV1';
  const MIN_W = 360, MAX_W = 1100;

  const savedWidth = parseInt(localStorage.getItem(WIDTH_KEY), 10);
  if (savedWidth && savedWidth >= MIN_W && savedWidth <= MAX_W) panel.style.width = savedWidth + 'px';

  let dragging = false;
  handle.addEventListener('mousedown', (e) => {
    if (window.innerWidth <= 1000) return; // mobile: không cho kéo, giữ nguyên giao diện
    dragging = true;
    document.body.style.userSelect = 'none';
    e.preventDefault();
  });
  document.addEventListener('mousemove', (e) => {
    if (!dragging) return;
    const newWidth = Math.min(MAX_W, Math.max(MIN_W, window.innerWidth - e.clientX));
    panel.style.width = newWidth + 'px';
  });
  document.addEventListener('mouseup', () => {
    if (!dragging) return;
    dragging = false;
    document.body.style.userSelect = '';
    const w = parseInt(panel.style.width, 10);
    if (w) localStorage.setItem(WIDTH_KEY, w);
    // Đổi độ rộng panel -> độ rộng khả dụng của các bảng mini cũng đổi theo,
    // cần tính lại thanh trượt ngang dùng chung (setupDetailHScrollSync()).
    if (typeof setupDetailHScrollSync === 'function') setupDetailHScrollSync();
  });
})();

/* ---------------------------- 14. KHỞI ĐỘNG ------------------------------- */
function refreshAll() {
  updateRecordCount();
  refreshFilterUIs();
  renderSortBar();
  // Yêu cầu (Lọc nhanh theo Địa bàn cũ / Lưu trạng thái bộ lọc): đồng bộ lại
  // trạng thái "đang chọn" của nhóm nút lọc nhanh sau khi state.quickDiaBan có
  // thể vừa được khôi phục từ localStorage (restoreFilterState()).
  updateQuickDiaBanButtonsUI();
  renderTable();
  updateModeBadge();
  updateSyncStatusBadge();
}

/* ---- TỰ LÀM MỚI NGẦM TỪ SHEET (trước đây chỉ tải 1 lần lúc mở trang -> máy khác sửa Sheet thì máy này không bao giờ thấy) ----
   An toàn dữ liệu:
   • Chỉ làm mới khi KHÔNG còn thay đổi nào chờ gửi (hàng đợi trống / chỉ còn tác vụ bị khóa chờ người dùng — các tác vụ đó vẫn được áp lại bằng
     reapplyPendingSyncToRawData trong processRows), để không tải về giá trị cũ trong lúc giá trị mới đang bay lên.
   • Không làm khi đang mở hộp thoại / đang gõ vào ô nhập; nội dung Sheet không đổi (so chữ ký) thì KHÔNG vẽ lại bảng.
   • Giữ nguyên trang đang xem + các xe đang tick chọn. Ghi đè Sheet vẫn là «thay đổi sau đè thay đổi trước» theo từng ô (updateRow chỉ ghi các cột đã sửa). */
var _bgSig = '', _bgBusy = false, _bgLastAt = 0, _applyingRemote = false;
const BG_REFRESH_MS = 90000;
function sigOfSheet(data) {
  try { const s = JSON.stringify([data.headers, data.rows]); let h = 5381; for (let i = 0; i < s.length; i++) h = ((h << 5) + h + s.charCodeAt(i)) | 0; return s.length + ':' + h; } catch (e) { return ''; }
}
function uiBusyForRefresh() {
  if (document.querySelector('[id$="Modal"]:not(.hidden), [id$="Overlay"]:not(.hidden)')) return true;
  const a = document.activeElement;
  return !!(a && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName) && !a.readOnly && a.type !== 'checkbox' && a.type !== 'button');
}
async function backgroundRefresh(force) {
  if (_bgBusy || state.mode === 'csv' || (localStorage.getItem(MODE_KEY) || 'gas') !== 'gas') return;
  if (!force && Date.now() - _bgLastAt < BG_REFRESH_MS - 5000) return;
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
  if (syncInFlight || nextRunnableSyncJob()) { processSyncQueue(); return; }   // gửi hết thay đổi của máy này lên trước, rồi mới kéo về
  if (!force && uiBusyForRefresh()) return;
  _bgBusy = true;
  try {
    const url = state.gasUrl || localStorage.getItem(GAS_URL_KEY) || DEFAULT_GAS_URL;
    if (!url) return;
    if (!isWriteConnected()) {                                   // lần kết nối lúc mở trang thất bại (mất mạng…) -> thử lại im lặng
      await connectViaAppsScript(url, { silent: true, quiet: true }); _bgLastAt = Date.now(); return;
    }
    const data = await gasRequest(url, null);
    _bgLastAt = Date.now();
    if (!data || data.ok === false) return;
    const sig = sigOfSheet(data);
    if (sig && sig === _bgSig) return;                           // Sheet không đổi -> không vẽ lại
    if (syncInFlight || nextRunnableSyncJob() || (!force && uiBusyForRefresh())) return;   // trong lúc chờ mạng người dùng vừa sửa/mở hộp thoại -> để lượt sau
    const rows = rowsFromHeaderArray(data.headers, data.rows);
    if (!rows.length) return;
    processRows(rows, { keepView: true });
    _bgSig = sig;
    updateModeBadge();
  } catch (e) { console.warn('[refresh] làm mới ngầm lỗi (tự thử lại)', e); }
  finally { _bgBusy = false; }
}
window.BackgroundRefresh = backgroundRefresh;
setInterval(() => backgroundRefresh(false), 30000);
document.addEventListener('visibilitychange', () => { if (!document.hidden) backgroundRefresh(false); });
window.addEventListener('online', () => setTimeout(() => backgroundRefresh(true), 1500));

/* ---- KHO DỮ LIỆU LOCALSTORAGE DÙNG CHUNG GIỮA CÁC MÁY (scan-hub.js gọi) ----
   Ghi chú cục bộ, «xác nhận xe đúng», danh sách người thực hiện, trạng thái xe tự thêm, dấu «đã in» trước đây chỉ nằm ở từng trình duyệt
   nên mỗi máy một khác. Hub gộp theo khóa (khóa nào đổi SAU thì thắng; danh sách thì hợp nhất) và KHÔNG BAO GIỜ xóa dữ liệu của máy nào. */
function notifyDataChanged() { if (_applyingRemote) return; try { if (window.ScanHub && ScanHub.dataChanged) ScanHub.dataChanged(); } catch (e) { /* bỏ qua */ } }
window.AppDataSync = {
  get() {
    let statuses = []; try { statuses = JSON.parse(localStorage.getItem(CUSTOM_STATUS_KEY) || '[]'); } catch (e) { /* bỏ qua */ }
    return {
      notes: loadNotesStore(), owners: loadConfirmedOwnerMap(),
      assignees: loadAssigneeList().filter(x => !DEFAULT_ASSIGNEES.includes(x)),
      statuses: Array.isArray(statuses) ? statuses : [], printed: Array.from(state.printedMarks),
    };
  },
  apply(d) {
    _applyingRemote = true;
    try {
      const ts = (v) => { const t = typeof v === 'number' ? v : Date.parse(v); return isFinite(t) ? t : 0; };
      let changed = false;
      const notes = loadNotesStore();
      for (const k of Object.keys(d.notes || {})) { const r = d.notes[k]; if (r && (!notes[k] || ts(r.updatedAt) > ts(notes[k].updatedAt))) { notes[k] = r; changed = true; } }
      if (changed) persistNotesStore();
      let c2 = false; const owners = loadConfirmedOwnerMap();
      for (const k of Object.keys(d.owners || {})) { const r = d.owners[k]; if (r && (!owners[k] || ts(r.confirmedAt) > ts(owners[k].confirmedAt))) { owners[k] = r; c2 = true; } }
      if (c2) { saveConfirmedOwnerMap(owners); try { computeOwnerVehicleCounts(); } catch (e) { /* bỏ qua */ } }
      const list = loadAssigneeList(), addA = (d.assignees || []).filter(x => x && !list.includes(x));
      if (addA.length) saveAssigneeList([...list, ...addA]);
      const addS = (d.statuses || []).filter(s => s && typeof StatusNorm !== 'undefined' && StatusNorm.isStandardLabel(s) && !STATUS_OPTIONS.some(o => o.toLowerCase() === String(s).toLowerCase()));   // chỉ nhận nhóm chuẩn từ máy khác
      if (addS.length) { addS.forEach(s => STATUS_OPTIONS.push(s)); try { const saved = JSON.parse(localStorage.getItem(CUSTOM_STATUS_KEY) || '[]'); localStorage.setItem(CUSTOM_STATUS_KEY, JSON.stringify([...new Set([...saved, ...addS])])); } catch (e) { /* bỏ qua */ } }
      const addP = (d.printed || []).filter(k => !state.printedMarks.has(k));
      if (addP.length) { addP.forEach(k => state.printedMarks.add(k)); savePrintedMarks(); }
      if (changed || c2 || addA.length || addS.length || addP.length) { try { renderTable(); } catch (e) { /* bỏ qua */ } return true; }
      return false;
    } finally { _applyingRemote = false; }
  },
};

// Bản triển khai Apps Script MỚI NHẤT do chủ dự án công bố trong gas-url.json (cùng thư mục với index.html).
// Máy nào đang giữ URL cũ trong localStorage sẽ tự chuyển sang URL mới khi «rev» trong file lớn hơn «rev» đã áp dụng trên máy đó.
// Sửa tay URL ở hộp «Kết nối» vẫn được tôn trọng: chỉ khi chủ dự án TĂNG rev mới ghi đè.
async function applyPublishedGasUrl() {
  try {
    const res = await fetch('gas-url.json?_=' + Date.now(), { cache: 'no-store' });
    if (!res.ok) return;
    const j = await res.json();
    const url = String((j && j.url) || '').trim(), rev = Number(j && j.rev) || 0;
    if (!/^https:\/\/script\.google\.com\/macros\/s\/[^/]+\/exec$/.test(url)) return;
    if (rev > (Number(localStorage.getItem('vehicleGasUrlRev')) || 0)) {
      localStorage.setItem(GAS_URL_KEY, url);
      localStorage.setItem('vehicleGasUrlRev', String(rev));
    }
  } catch (e) { /* không có file / mất mạng -> giữ URL hiện tại */ }
}

(async function init() {
  // Yêu cầu (Lưu thay đổi trước, đồng bộ ngầm sau): nạp hàng đợi đồng bộ ngầm
  // (nếu phiên trước còn dang dở) TRƯỚC KHI xử lý dữ liệu, để mọi lần tải dữ
  // liệu (từ cache hay từ server) đều áp lại đúng các thay đổi đang chờ.
  await ensureSyncQueueLoaded();

  // Yêu cầu (Lưu dữ liệu cục bộ): ưu tiên hiển thị NGAY dữ liệu đã lưu trên máy
  // (IndexedDB) — không bắt buộc phải chờ tải lại từ server mới được làm việc.
  // Sau bước này, vẫn tự động tải bản mới nhất từ server ở NGẦM phía dưới như
  // trước đây (connectViaAppsScript/connectViaCsv silent) để luôn đồng bộ.
  let hasCachedData = false;
  try {
    const cached = await idbGet(IDB_KEY_RAW_DATA);
    if (Array.isArray(cached) && cached.length) {
      state.rawData = cached;
      reapplyPendingSyncToRawData();
      cleanupLeadingZeroCccdTraces();
      normalizeAllCccdFromConfirmNotes();
      restoreFilterState();
      state.exportSelected = new Set();
      state.page = 1;
      computeOwnerVehicleCounts();
      hasCachedData = true;
    }
  } catch (e) { /* IndexedDB lỗi/không hỗ trợ -> bỏ qua, tải bình thường từ server */ }
  refreshAll();
  if (hasCachedData) {
    toast(`Đã hiển thị ${state.rawData.length} bản ghi từ bộ nhớ cục bộ — đang đồng bộ bản mới nhất...`);
  }

  const preferGas = (localStorage.getItem(MODE_KEY) || 'gas') === 'gas';
  // Nếu trình duyệt/thiết bị này chưa từng lưu URL riêng, dùng URL mặc định
  // đã hardcode ở trên -> luôn tự kết nối, kể cả tab mới / máy khác / điện thoại.
  await applyPublishedGasUrl();   // lấy URL bản triển khai mới nhất (nếu chủ dự án đã công bố)
  const gasUrl = localStorage.getItem(GAS_URL_KEY) || DEFAULT_GAS_URL;
  const csvUrl = localStorage.getItem(LAST_URL_KEY);
  if (preferGas && gasUrl) {
    connectViaAppsScript(gasUrl, { silent: true });
  } else if (csvUrl) {
    connectViaCsv(csvUrl, { silent: true });
  } else if (gasUrl) {
    connectViaAppsScript(gasUrl, { silent: true });
  }
})();
