# Lịch sử thao tác và hoàn tác

## Quay lại / Tới bước sau
- "Quay lại bước trước" chỉ đảo thao tác của NGƯỜI DÙNG (kể cả lô hàng loạt do bạn bấm). Kết quả AI kiểm nền, quy tắc tự động và đồng bộ vẫn được ghi vào nhật ký nhưng không nằm trong luồng này.
- Muốn quay lại cả bước của AI, bật công tắc "Quay lại cả bước của AI" (mặc định tắt).
- Rê chuột vào nút để xem trước bước sắp hoàn tác: "Hoàn tác: <thao tác> · <mã phiếu> · <biển> · <giờ>". Phím tắt: Ctrl+Z, Ctrl+Y.

## Mở Lịch sử
- Bấm nút "Lịch sử" cạnh Quay lại / Tới bước sau (huy hiệu là số thao tác chưa đồng bộ). Đóng bằng Esc.
- Lọc theo thời gian, nguồn, loại thao tác, biển số, mã phiếu/tên file, trạng thái đồng bộ, "Chỉ thao tác của tôi", "Chỉ đã ghi lên Sheet", "Chỉ hàng loạt", "Biển phiếu ≠ biển xe".
- Bấm vào một dòng để xem bảng TRƯỚC/SAU của từng trường.

## Hoàn tác chọn lọc
- "Hoàn tác mục này": chỉ đảo mục đó, giữ các thao tác sau nếu không xung đột.
- "Quay lại trạng thái trước mục này": đảo mọi thao tác từ mục đó đến nay; có danh sách xem trước và xác nhận.
- "Sửa lại thành…": chọn lại xe đích, trạng thái hoặc trường; ghi thành thao tác mới có liên kết tới mục gốc.
- Nếu một trường đã bị thao tác sau sửa, app hiện "đã bị đổi bởi …" và để bạn chọn giữ giá trị mới hay đặt về giá trị cũ. App không tự ghi đè.
- Mọi hoàn tác cũng được ghi vào nhật ký nên hoàn tác lại được.

## Khi đã ghi lên Google Sheet
- Thao tác còn trong hàng đợi "Đồng bộ dữ liệu treo": hoàn tác chỉ huỷ khỏi hàng đợi.
- Thao tác đã ghi: app đọc lại ô thật trên Sheet. Nếu ô vẫn bằng giá trị app đã ghi thì ghi lại giá trị cũ; khác thì báo xung đột và dừng.
- Dự phòng thủ công: Google Sheet có "Lịch sử phiên bản" và "Show edit history" cho từng ô.

## Khi nhầm xe
- Dùng "Tách phiếu khỏi xe này" hoặc "Chuyển sang xe khác" trên phiếu, hoặc "Thao tác gần đây của tôi".
- Trước khi áp dụng, nếu biển trên phiếu khác biển xe đích, app hiện hộp xác nhận 2 bước (mặc định là Huỷ). Trùng tên chủ không đủ để bỏ qua cảnh báo.
- Thao tác từ 5 phiếu trở lên (cấu hình được) bắt buộc xác nhận kèm danh sách tóm tắt.

## Giới hạn hiện tại
- Hoàn tác / làm lại chỉ chạy cho thao tác của phiên đang mở (ảnh chụp mục nằm trong bộ nhớ). Nhật ký trong Lịch sử vẫn còn sau khi tải lại trang để xem; mục cũ muốn khôi phục thì dùng "Lịch sử phiên bản" của Google Sheet.
- Trạng thái đồng bộ lấy từ hàng đợi thật: "đang chờ đồng bộ" khi còn trong hàng đợi, "đã ghi Sheet" (kèm dòng, cột) khi gửi xong, "đã huỷ" khi bị huỷ. Hoàn tác thay đổi chưa gửi thì chỉ huỷ khỏi hàng đợi; đã gửi rồi thì ghi lại giá trị cũ.
- Trước mỗi lần ghi lên Sheet (kể cả hoàn tác), app đọc lại Sheet thật và so với giá trị app đã biết. Nếu ô đã bị đổi từ nơi khác, tác vụ dừng lại, hiện trong "Đồng bộ dữ liệu treo" kèm bảng "Sheet đang là / máy tưởng là / sắp ghi". Bạn chọn "Ghi đè Google Sheet" hoặc "Bỏ thay đổi này". App chỉ đọc đúng dòng và các cột sắp ghi (action `readRow` của Apps Script). Muốn dùng, dán bản mới của `AppsScript.gs` và `AppsScript_UpdateRow.gs` rồi Triển khai → Phiên bản mới (giữ nguyên URL /exec). Nếu chưa cập nhật, app tự lùi về đọc cả Sheet cho mỗi lần ghi (chậm hơn nhưng vẫn an toàn). Ngưỡng cấu hình trong `window.QLX_CONFIG.sheetGuard` (`enabled`, `cacheMs`).
- Xuất JSON để lưu hoặc chuyển máy; nhập JSON sẽ bỏ qua bản ghi trùng id.
- Mặc định giữ 5.000 bản ghi hoặc 90 ngày; bản ghi chưa đồng bộ không bao giờ bị xoá tự động.
