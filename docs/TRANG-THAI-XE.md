# Trạng thái xe: nhóm chuẩn, ghi chú, chuẩn hoá hàng loạt

## Nhóm chuẩn (status-norm.js, DEFAULT_CONFIG.groups)
Còn sử dụng · Đã bán chưa sang tên · Bán không rõ người sử dụng · Mất cắp · Hết niên hạn · Hỏng, đang quản lý · Đã bán phế liệu
Nhóm quy trình: Đã liên hệ · Đã xác minh · Chưa liên hệ được · Cần xác minh thêm · Đã thực hiện thu hồi · Đã hoàn thành sang tên
Ngoài ra có «Chưa rõ / Khác» cho giá trị không nhận ra. Cột «Trạng thái xe» chỉ chứa MỘT nhãn ở trên.
Thêm nhóm: nút «Thêm nhóm trạng thái» (có xác nhận, hiện số dòng bị ảnh hưởng).

## Quy ước Ghi chú
- Chỉ ý thật sự cần lưu ý, mỗi ý một cụm ngắn, nối bằng "; ", tối đa 120 ký tự (cấu hình maxNoteLen).
- Không chép: SĐT, CCCD, biển số, số khung/máy, màu biển, loại xe, tên chủ, toạ độ khung, trang, checkMark, mã tinhTrang, câu lặp lại tên trạng thái.
- Ghi chú viết tay của người dùng luôn được giữ; ý mới chỉ được nối thêm khi chưa có.
- Bản AI gốc chỉ nằm trong dữ liệu phiếu (mục «Nội dung AI đọc được»), không ghi lên Sheet.

## Chuẩn hoá trạng thái xe (nút ở góc dưới trái)
1. Bước 1 (chỉ đọc): bảng mọi giá trị khác nhau, số dòng, nhóm đề xuất, tin cậy, ghi chú rút ra. Có thể gán lại nhóm cho một giá trị gốc; lựa chọn được nhớ.
2. Bước 2: xem trước TRƯỚC/SAU, lọc theo chắc chắn / xem lại / chưa rõ / mâu thuẫn / bỏ qua / không đổi.
3. Bước 3: chỉ áp dòng «chắc chắn» (≥ 0,9). Dòng có «Kiểm phiếu» = «Đã kiểm» bị bỏ qua. Chạy theo lô 50 dòng, có tạm dừng/dừng.
4. «Hoàn tác lô gần nhất» trả lại Trạng thái + Ghi chú cũ (nhật ký lô lưu cục bộ, giữ 20 lô gần nhất).
Chạy lại nhiều lần không nhân bản ghi chú.

## Thống kê và lọc
- Bộ lọc «Trạng thái xe» lọc theo nhóm, có số xe cạnh mỗi nhóm, kèm «Ngoài nhóm chuẩn» và «Cần xem lại».
- Nút «Thống kê trạng thái»: số xe theo nhóm, tỷ lệ, xe có ghi chú, xe ngoài nhóm chuẩn, biển trùng mâu thuẫn; xuất CSV.
- Nút «Rà cột khác»: chỉ báo cáo giá trị dài/siêu dữ liệu/SĐT-CCCD sai cột/trùng cột, xuất CSV; không tự sửa.

## Kiểm tra dữ liệu trên Google Sheet (chỉ cảnh báo, không chặn)
Apps Script (chạy tay một lần), thay danh sách bằng đúng các nhãn chuẩn ở trên:

    function addStatusValidation() {
      var sh = SpreadsheetApp.getActiveSheet();
      var h = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
      var c = h.indexOf('Trạng thái xe') + 1; if (!c) return;
      var labels = ['Còn sử dụng', 'Đã bán chưa sang tên', 'Bán không rõ người sử dụng', 'Mất cắp', 'Hết niên hạn', 'Hỏng, đang quản lý', 'Đã bán phế liệu', 'Đã liên hệ', 'Đã xác minh', 'Chưa liên hệ được', 'Cần xác minh thêm', 'Đã thực hiện thu hồi', 'Đã hoàn thành sang tên', 'Chưa rõ / Khác'];
      var rule = SpreadsheetApp.newDataValidation().requireValueInList(labels, true).setAllowInvalid(true).build();
      sh.getRange(2, c, sh.getMaxRows() - 1, 1).setDataValidation(rule);
    }

Sao lưu thủ công trước khi chuẩn hoá lô: nhân bản tab dữ liệu thành «Backup_TrangThai» rồi ẩn đi.
