# Báo cáo giao diện — 16/12/2026

Chế độ: **phần mới** — rà 16 tệp giao diện chưa commit (đổi phím mở danh sách app sang Ctrl+Space, Ctrl+S lưu query ở Database, vòng xoay trên nút của Git).

## Tóm tắt

| Hạng mục | Kết quả |
|---|---|
| Giá trị cứng (màu, cỡ chữ, khoảng cách, bo góc) | Không có giá trị mới ngoài thang trong DESIGN.md |
| Thành phần dùng chung | Dùng lại `Spinner`, `Swap`, `Picker`, `confirmDialog`; không tạo thành phần trùng |
| Chuỗi giao diện | Chuỗi mới (`db.querySaved`, `keys.dbSaveQuery`) có ở cả `en.json` và `vi.json` |
| Trạng thái tương tác | Đã sửa lỗi "đang tải" bị mờ (xem bảng) |
| Tài liệu thiết kế | DESIGN.md, PRODUCT.md đã cập nhật theo phím mới và quy tắc `aria-busy` |

Số lỗi: nghiêm trọng 0 · cao 1 · trung bình 1 · thấp 1 — **đã sửa 2, còn 1 (thấp)**.

## Bảng lỗi

| Mức | Vị trí | Mô tả | Quy ước bị vi phạm | Trạng thái |
|---|---|---|---|---|
| Cao | `src/apps/git/index.tsx` (các nút Fetch / Pull / Push / Stash / Pop / Merge / Commit / Undo / Abort merge / Reload) | Vòng xoay nằm trên nút đang bị khoá nên mờ 50% (nút chính Commit còn chuyển hẳn sang xám) → trông như nút bị tắt, không phải đang chạy. | Trạng thái "đang tải" phải nhận ra được, khác "vô hiệu" | **Đã sửa**: nút đang chạy mang `aria-busy`; quy tắc chung ở `src/styles.css` giữ nút rõ, nút chính giữ màu xanh, con trỏ `progress`. `Picker` thêm prop `busy` (ô chọn nhánh). Đã xem trên giao diện dựng thật. |
| Trung bình | `DESIGN.md` (mục Navigation, Feedback), `PRODUCT.md` (Operating Context) | Vẫn ghi launcher là Ctrl+G; chưa có quy tắc vòng xoay trên nút + `aria-busy`. | Tài liệu chuẩn phải khớp mã | **Đã sửa** |
| Thấp | `src/apps/git/index.tsx` — thao tác từ menu chuột phải / hộp thoại | Không có nút riêng nên vòng xoay hiện ở nút Reload status; người dùng có thể không đoán ra đó là "đang chạy thao tác vừa chọn". | — | Chấp nhận; nếu cần rõ hơn thì gợi ý `clarify` (thêm tooltip nút Reload khi đang bận nêu tên thao tác) |

## Giá trị cứng nên gom vào DESIGN.md

Không có giá trị mới lặp lại trong lượt thay đổi này.
