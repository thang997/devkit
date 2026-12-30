import "./shell/legacyStorage"; // PHẢI đứng đầu: đổi khoá localStorage cũ devstation.* trước khi các store đọc
import React from "react";
import ReactDOM from "react-dom/client";
import { Shell } from "./shell/Shell";
import { initTheme } from "./store/theme";
import { initGlass } from "./store/glass";
import { initDensity } from "./store/density";
import { loadLang } from "./store/lang";
import { useWorkbench } from "./store/workbench";
import { adoptPoppedTabs, unregisterOnClose, windowAppParam } from "./shell/windows";
import { initFileOpen } from "./shell/fileOpen";
import "./styles.css";

// Cửa sổ ẩn của MCP server (src-tauri/src/mcp.rs): chỉ chạy công cụ, không dựng giao diện.
const isMcpHost = new URLSearchParams(location.search).get("mcp") === "1";
if (isMcpHost) void import("./mcp/host").then((m) => m.startMcpHost());

if (!isMcpHost) {
initTheme();
initDensity();
initGlass();
unregisterOnClose();

// Thả file ra ngoài vùng nhận (vd. sidebar HTTP) → chặn WebView mở/điều hướng tới file thay cho app.
for (const ev of ["dragover", "drop"] as const) {
  window.addEventListener(ev, (e) => {
    if (e.dataTransfer?.types.includes("Files")) e.preventDefault();
  });
}

// Cửa sổ mở riêng cho một app (index.html?app=<id>) → vào thẳng app đó, không qua màn hình chính.
if (windowAppParam) { useWorkbench.getState().openApp(windowAppParam); adoptPoppedTabs(windowAppParam); }


// Nạp file ngôn ngữ đã chọn trước lần vẽ đầu (en có sẵn trong bundle → không chờ).
// initFileOpen: app được mở bằng file .pdf (Explorer) → cửa sổ main vào thẳng app PDF.
void Promise.all([loadLang(), initFileOpen()]).finally(() => {
  ReactDOM.createRoot(document.getElementById("root")!).render(
    <React.StrictMode>
      <Shell />
    </React.StrictMode>,
  );
});
}
