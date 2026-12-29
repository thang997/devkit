<div align="center">

<img src="public/favicon.png" width="88" alt="Dev Kit" />

# Dev Kit

**Workbench cho lập trình viên trên Windows** — Git · HTTP client · SSH · Database · Redis · Tools… trong một ứng dụng desktop nhẹ, mở cả ngày.

[![Release](https://img.shields.io/github/v/release/thang997/devkit?label=release)](https://github.com/thang997/devkit/releases/latest)
![Platform](https://img.shields.io/badge/platform-Windows%20%7C%20Linux%20%7C%20macOS-informational)
![Tauri](https://img.shields.io/badge/Tauri-2-24C8DB?logo=tauri)
![React](https://img.shields.io/badge/React-19-61DAFB?logo=react)

[**⬇ Tải bản mới nhất**](https://github.com/thang997/devkit/releases/latest) · [Tính năng](#tính-năng) · [Phím tắt](#phím-tắt) · [Phát triển](#phát-triển)

<img src="docs/screenshots/home.png" alt="Màn hình chính Dev Kit" width="900" />

</div>

---

## Vì sao

Thay vì mở 6–8 ứng dụng riêng lẻ (GitHub Desktop, Postman, MobaXterm, Navicat, RedisInsight, Notepad++…), Dev Kit gom chúng thành các **mini app** trong cùng một bộ cài:

- **Mỗi app một cửa sổ Windows riêng** — chuyển bằng Alt+Tab, mở app bằng Ctrl+Space hoặc Ctrl+1..9.
- **Dùng lại cấu hình của máy** — gọi thẳng `git`, `ssh`, `sftp` của hệ thống nên kết quả giống hệt terminal (config, hook, credential, `~/.ssh/config`).
- **An toàn với PROD** — host / connection / thư mục gắn nhãn `DEV` · `STAGING` · `PROD`; mọi thao tác ghi lên PROD đều hỏi lại.
- **Nhanh** — mỗi app là một chunk tải lười, danh sách lớn được ảo hoá; việc nặng (mạng, git, ssh, SQL) chạy phía Rust.
- **Mật khẩu nằm trong keyring của hệ điều hành** (Windows Credential Manager / Keychain / Secret Service), không lưu file.
- Theme tối / sáng / theo Windows, màu nhấn tuỳ chọn (kể cả màu tự chọn), hiệu ứng kính Mica / Acrylic trên Windows 11, giao diện tiếng Anh / tiếng Việt, tự cập nhật.

## Tính năng

### Git
Kiểu GitHub Desktop: Changes với ô tick từng file, diff có màu, History cuộn vô hạn, nhánh / merge / stash, giải xung đột, pull / push / force push có xác nhận.

![Git — Changes](docs/screenshots/git.png)

<details><summary>Xem commit trong History</summary>

![Git — History](docs/screenshots/git-history.png)

</details>

### HTTP Client
Postman mini: dán / copy cURL, collection dạng cây, biến `{{var}}` theo thư mục và environment DEV / STAGING / PROD, script pre-request / after-response (tương thích `pm.*`), import Postman / OpenAPI / Swagger, thư mục PROD, huỷ / timeout. Request chạy phía Rust nên không dính CORS.

- **Nhiều giao thức:** HTTP · GraphQL (gợi ý theo schema) · WebSocket · SOAP (đọc WSDL) · gRPC (server reflection hoặc file `.proto`, cả streaming) · RabbitMQ · NATS · Kafka (gửi / nghe tin).
- **Mock server:** mỗi thư mục thành một server giả trên máy, trả ví dụ theo điều kiện, giá trị động, CORS, nhật ký request.
- **Runner (API test):** chạy cả thư mục với `pm.test`, file dữ liệu CSV / JSON, xuất báo cáo HTML hoặc JUnit XML cho CI.
- **Load test:** người dùng ảo, tăng dần, biểu đồ lưu lượng / độ trễ p50 · p95 theo giây, xuất HTML / CSV.

![HTTP Client](docs/screenshots/http.png)

### SSH
Terminal (ssh trong ConPTY + xterm.js), cây host theo thư mục, lưu mật khẩu vào keyring, jump host, tunnel `-L` / `-R` / `-D` chạy nền (bật / tắt cả từ khay hệ thống), panel SFTP, thống kê CPU / RAM / disk của server, Docker exec, lịch sử lệnh.

![SSH](docs/screenshots/ssh.png)

### Database
PostgreSQL · MySQL / MariaDB · SQLite · Cassandra: cây bảng, ô SQL tô màu, lưới kết quả ảo hoá sửa được từng ô, phân trang server, sửa cấu trúc bảng, so sánh / đồng bộ cấu trúc, sơ đồ ER, kết nối qua SSH tunnel, huỷ query.

![Database](docs/screenshots/db.png)

### Redis
SCAN phân trang, cây key theo dấu `:`, xem / sửa theo kiểu (string — tự làm đẹp JSON —, hash, list, set, zset, stream), TTL, kết nối qua SSH tunnel.

![Redis](docs/screenshots/redis.png)

### Editor
Soạn thảo kiểu Notepad++ (CodeMirror 6): tô màu cú pháp, làm đẹp / thu gọn JSON · XML · JS, kiểm cú pháp, Base64 / URL / JWT decode, giữ các tab chưa lưu giữa các lần mở, xem trước HTML, đặt làm app mặc định cho file văn bản.

![Editor](docs/screenshots/editor.png)

### Tools
Base64, JSON, JWT (kiểm chữ ký bằng Web Crypto), CSR → public key và các tiện ích nhỏ khác.

![Tools (theme sáng)](docs/screenshots/tools.png)

### Và còn nữa

| App | Mô tả |
|---|---|
| **Registry** | Duyệt Harbor (project / repo / artifact), tải image về `.tar` không cần Docker. |
| **PDF** | Xem PDF (pdf.js), kiểm chữ ký số (PAdES, dấu thời gian, thu hồi, DocMDP), làm app PDF mặc định. |
| **Web Translate** | Mở trang web thật trong cửa sổ riêng, dịch theo đoạn sang ngôn ngữ của bạn. |
| **Video Translate** | Link / file video → phụ đề dịch (nhận dạng giọng nói offline Whisper / Vosk, OCR phụ đề, dịch AI). |
| **MCP server** | Cho Claude / AI agent dùng các kết nối đã lưu qua MCP: query DB, lệnh Redis, lệnh SSH, gửi HTTP / GraphQL / SOAP, WebSocket, gRPC, RabbitMQ / NATS / Kafka, chạy Runner / Load test, bật Mock server, tunnel — chỉ nghe `127.0.0.1`, có token, chặn lệnh ghi trên PROD. Mặc định tắt. |
| **Settings** | Theme, màu nhấn, hiệu ứng kính, ngôn ngữ, key DeepL / AI, MCP server, xuất / nhập cấu hình, trang Giới thiệu kèm kiểm tra cập nhật. |
| **Khay hệ thống** | Đóng cửa sổ cuối thì thu xuống khay; tunnel và phiên SSH vẫn chạy; khởi động cùng Windows. |

## Cài đặt

Tải `DevStation_<version>_x64-setup.exe` ở trang [Releases](https://github.com/thang997/devkit/releases/latest) rồi chạy. App tự kiểm tra và tải bản mới ngầm; tắt app là bản mới được cài.

Yêu cầu: Windows 10/11 (WebView2 có sẵn). `git` và OpenSSH client trong PATH nếu dùng app Git / SSH.

## Phím tắt

| Phím | Tác dụng |
|---|---|
| `Ctrl+Space` | Danh sách app + tìm lệnh. Đang ở app khác / Dev Kit thu dưới khay: gọi Dev Kit lên |
| `Ctrl+1` … `Ctrl+9` | Vào thẳng app (theo thứ tự trong launcher, kéo-thả để sắp) |
| `Ctrl+Tab` / `Ctrl+PageUp/PageDown` | Chuyển tab trong app |
| `Ctrl+W` / `Ctrl+Shift+W` | Đóng tab / tắt app đang chạy |
| `Ctrl+B` · ``Ctrl+` `` | Ẩn/hiện sidebar · panel Output |
| `F1` | Bảng phím tắt đầy đủ |

## Phát triển

Stack: **Tauri 2 (Rust)** + **React 19** + TypeScript + Vite, state bằng Zustand.

```bash
npm install
npm run app:dev      # chạy app (Vite cổng 1430)
npm test             # vitest
npm run app:build    # build bộ cài cho nền tảng đang chạy
```

Ảnh chụp màn hình trong README được sinh tự động bằng dữ liệu giả: chạy `npm run dev`, rồi `node scripts/readme-shots/shoot.mjs` (cần Chrome hoặc Edge) → `docs/screenshots/`.

Kiến trúc, quy ước giao diện và ghi chú từng app: xem [`CLAUDE.md`](CLAUDE.md) và `src/apps/<app>/CLAUDE.md`.

> Tên nội bộ: **DevStation** — dùng cho bộ cài, `devstation.exe`, thư mục dữ liệu `%LOCALAPPDATA%\DevStation`, keyring.
