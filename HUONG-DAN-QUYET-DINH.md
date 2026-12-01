# Quyết định đối chiếu phiếu scan ↔ Google Sheet

## Mức tin cậy (ngưỡng sửa được trong CFG của scan-decide.js)
- **Chắc chắn** (≥90): có thể chấp nhận. Chưa bật «Xác nhận nhanh = áp dụng luôn» thì vẫn không tự ghi gì.
- **Nên xem lại** (70–89): xem bảng so sánh song song rồi quyết định.
- **Thủ công** (<70, xung đột, nhiều ứng viên sát nhau, AI bất đồng với quy tắc): không tự quyết.
- Quyết định gồm: Gán vào xe có sẵn / Ghi phiếu lạ mới (AL–AP) / Không quyết định được.
- «Phiếu không ghi biển»: không dùng biển do AI đoán làm khoá; tìm theo số khung, số máy, rồi tên chủ.
- Ký tự lệch được tô đỏ ở cả hai cột; chip lý do ghi rõ cặp nhầm, ví dụ «Biển lệch 1 ký tự (8↔9)».

## Bộ lọc duyệt thủ công (khung «🧭 Bộ lọc duyệt thủ công»)
- Lọc theo mức, loại quyết định, lý do/cờ, nguồn, trạng thái duyệt, có/không có biển, có/không có khung-máy, khoảng độ tin cậy.
- Số trong ngoặc là số phiếu đã tính; bấm «🧮 Rà soát phiếu lạ» để tính hết (chạy nền, có tạm dừng/dừng).
- Chọn «Tin cậy tăng dần» để xem ca nghi nhất trước. Phím `[` và `]` đi qua lại giữa các phiếu đang lọc.
- Lựa chọn lọc được nhớ sau khi tải lại.

## Áp dụng cho phiếu tương tự
- Sau khi bạn chấp nhận ứng viên lệch ký tự hoặc sửa biển, app ghi nhớ kiểu nhầm (ví dụ 9→8) và giảm dần chi phí cặp đó (có sàn).
- Nếu có phiếu đang chờ cùng cặp nhầm/cùng ứng viên/cùng khung/máy, hiện hộp xem trước: bỏ chọn từng dòng rồi bấm «Áp dụng đã chọn». Không có gì tự áp dụng.
- Phiếu xung đột không bao giờ nằm trong danh sách này. «Quay lại bước trước» hoàn tác cả lô.
- Có nút Xuất / Xoá bộ nhớ nhầm lẫn.

## Độ chính xác thực tế
Tính từ các phiếu bạn đã duyệt (đúng) hoặc đã sửa (sai), theo ba khoảng ≥90 / 70–89 / <70. Dưới 30 mẫu ghi «chưa đủ mẫu».
