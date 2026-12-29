# Báo cáo giao diện — chế độ phần mới

Ngày: 28/12/2026

Phạm vi: các tệp giao diện chưa commit — hiệu ứng kính (`src/store/glass.ts`, `src/styles.css`, `src/apps/settings/index.tsx`) và kiểu request GraphQL / WebSocket / SOAP của app HTTP (`src/apps/http/index.tsx`, `WsView.tsx`, `CodeField.tsx`, `http.css`, `protocols.ts`, `collections.ts`).

## Tóm tắt

| Hạng mục | Điểm (0–4) | Ghi chú |
|---|---|---|
| Khả năng truy cập | 4 | Hàng nhật ký WS và danh sách WSDL có `tabIndex` + Enter + ↑/↓; nhóm Văn bản/Nhị phân, SOAP 1.1/1.2 dùng `role="radio"`; nút chỉ có icon có `title`. |
| Hiệu năng | 4 | Hàng nhật ký `memo`, giữ tối đa 2000 tin; gói GraphQL nạp lười; tô XML chỉ khi ≤ 2MB. |
| Theme (tối / sáng) | 4 | Màu đều qua biến; màu kính giờ suy từ `var(--bg)`. |
| Bố cục khung hẹp | 4 | Các thanh mới có `flex-wrap`, ô co giãn có `min-width`; nhãn kiểu rộng cố định bằng ô method. |
| Tuân thủ DESIGN.md | 4 (sau khi sửa) | Đã sửa 3 lỗi bên dưới. |

Số lỗi: nghiêm trọng 0 · cao 0 · trung bình 2 · thấp 1. Cả 3 đã sửa.

Bộ dò tự động (`impeccable detect --changed`): không có cảnh báo nào nằm trong phần mới. Các cảnh báo còn lại (cỡ chữ 15/20/22px, bo 2px, mã màu theme sáng ở `styles.css`, bo 2px ở dòng 82/88 `http.css`) đều có từ trước, ngoài phạm vi.

## Bảng lỗi

| Mức | Vị trí | Mô tả | Vi phạm | Lệnh gợi ý | Trạng thái |
|---|---|---|---|---|---|
| Trung bình | `src/apps/http/index.tsx` nút Schema (GraphQL) | Đang tải thì nút bị `disabled` nên mờ đi | Trạng thái đang tải: spinner trên nút + `aria-busy`, không mờ | `harden` | Đã sửa: `aria-busy`, chặn bấm lại trong hàm |
| Trung bình | `src/apps/http/index.tsx` hộp WSDL | Nút Nạp vừa xoay vừa mờ, thêm một dòng `<Loading row>` thừa bên dưới | Không dựng dòng "đang chạy…" riêng | `harden` | Đã sửa: bỏ dòng loading, nút `aria-busy` |
| Thấp | `src/styles.css` biến `--glass` | Đặt cứng `#0d111759` / `#f4f5f766` (chép màu nền) | Màu luôn qua biến | `extract` | Đã sửa: `color-mix(in srgb, var(--bg) 35% / 40%, transparent)` (cùng màu, theo theme) |

## Giá trị đã gom vào DESIGN.md

- Màu nhãn kiểu request `.m-GQL` / `.m-WS` / `.m-SOAP` và `.kind-badge` (mục Colors → Diff & dữ liệu).
- Nhãn trạng thái kết nối `.ws-state` (nền `color-mix` 15%).
- Quy tắc "The Glass Frame Rule": kính chỉ cho khung, ba biến `--glass`, `--glass-line`, `--glass-hover` (mục Elevation & Depth).

## Ghi chú

- Hình dạng giao diện của GraphQL / SOAP / WebSocket và kính đã chụp kiểm ở lượt trước; lượt sửa này không đổi bố cục (chỉ trạng thái tải và cách khai báo màu kính, giá trị màu như cũ).
- Đã chạy `tsc` và `npm test`: 22 tệp / 226 bài đều qua.
