# Báo cáo giao diện — 17/12/2026

Chế độ: **kiểm tra** (đã có DESIGN.md, không có thay đổi giao diện chưa commit). Phạm vi: 5 app làm lại ở v0.9.7 — HTTP, Database, SSH, Redis, Git — chụp ở cửa sổ 1280×760 và 1000×760, riêng Database tái hiện ảnh người dùng (danh sách kết nối 516 px + danh sách bảng 340 px → vùng query còn khoảng 175 px).

## Tóm tắt

| Hạng mục | Điểm (0–4) | Ghi chú |
|---|---|---|
| Hiển thị ở cỡ hẹp | 2 → 3,5 sau khi sửa | Lỗi chính: phần tử đè lên nhau / bẻ dòng giữa chữ |
| Nhất quán giữa các app | 3,5 | Cùng kiểu nút, nút chuyển chế độ, nhãn môi trường |
| Theme / màu | 4 | Không thấy mã màu viết thẳng mới trong phần đã sửa |

Số lỗi: nghiêm trọng 1 · cao 3 · trung bình 3 · thấp 3. **Đã sửa: 1 nghiêm trọng + 3 cao + 3 trung bình.**

## Bảng lỗi

| Mức | Vị trí | Mô tả | Vi phạm | Trạng thái |
|---|---|---|---|---|
| Nghiêm trọng | `src/apps/db/db.css` `.db-crumb` | Thanh công cụ vùng query: cụm `kết nối › database · Queries` có `flex: 1 1 0` → khi xuống dòng trình duyệt coi nó rộng 0 px, không đẩy nút xuống dòng, chữ và ô chọn đè lên Lưu / EXPLAIN / Run (ảnh người dùng) | Thành phần không được chồng lên nhau | **Đã sửa** — `flex: 1 1 auto`, cụm tự xuống dòng bên trong, ô chọn co lại được, quá hẹp thì cắt |
| Cao | `src/apps/db/db.css` `.result-bar` | Thanh trên lưới kết quả không xuống dòng → nút Xuất CSV / Chi tiết dòng bị cắt mất khi hẹp | Mọi chức năng phải với tới được | **Đã sửa** — cho xuống dòng |
| Cao | `src/apps/http/http.css` `.res-views` | Nút chuyển Cây / Đẹp / Gốc rớt "Gốc" xuống dòng riêng | Nút chuyển chế độ là một khối | **Đã sửa** — không bẻ dòng |
| Cao | `src/apps/redis/index.tsx` + `redis.css` `.rvhead` | Khung giá trị: Xoá và Sửa mỗi nút rớt một dòng | Vị trí nút nhất quán | **Đã sửa** — hàng tên key không xuống dòng (tên tự cắt …), nhóm nút bên phải `.rvhead-actions` đi cùng nhau |
| Trung bình | `src/apps/db/db.css` `.grid-pager` | "Page 1", "Count rows" bị bẻ thành 2 dòng | Không bẻ dòng giữa nhãn | **Đã sửa** — `white-space: nowrap` + cho cả thanh xuống dòng |
| Trung bình | `src/apps/http/http.css` `.res-badge`, `.res-search` | "201 Created" bẻ 2 dòng; ô tìm cố định 190 px chiếm chỗ | Như trên | **Đã sửa** — nhãn không bẻ, ô tìm co từ 230 px xuống 90 px |
| Trung bình | `src/apps/ssh/ssh.css` `.ssh-snips`, `.ssh-status` | Lệnh nhanh tràn thành 2–3 dòng đẩy terminal lên; chữ nhãn trạng thái tràn khi hẹp | Không lấy mất chỗ terminal | **Đã sửa** — lệnh nhanh một hàng cuộn ngang; nhãn trạng thái cắt địa chỉ |
| Thấp | `src/apps/ssh` thanh thống kê CPU/RAM/Disk | Ở 1000 px xuống 3 dòng (có từ trước v0.9.7) | — | Chưa sửa |
| Thấp | `src/apps/db` vùng query ~175 px | Ô chọn Queries bị cắt mép phải khi cực hẹp (không còn đè) | — | Chấp nhận — nên kéo hẹp danh sách bảng |
| Thấp | `src/apps/git` nút Commit | Tên nhánh dài bị cắt … trong cột 300 px (xem đủ ở tooltip) | — | Chấp nhận |

## Thay đổi phụ

- `scripts/readme-shots/shoot.mjs`: đọc `SHOOT_W` / `SHOOT_H` để chụp ở cỡ cửa sổ khác (kiểm bố cục hẹp).

## Giá trị nên gom vào DESIGN.md

Không phát sinh giá trị cứng mới. Nên ghi thêm quy ước: **thanh công cụ có `flex-wrap` thì phần tử co giãn dùng `flex-basis: auto`, không dùng `0`** (basis 0 làm trình duyệt không xuống dòng đúng → đè chữ); **nút chuyển chế độ (`.ax-seg`) và nhãn trạng thái không bẻ dòng**.
