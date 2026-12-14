/**
 * Cửa sổ ẩn `mcp` (index.html?mcp=1): nhận lượt gọi công cụ từ MCP server (src-tauri/src/mcp.rs) qua event `mcp-call`,
 * chạy trong ./tools.ts, trả kết quả bằng `mcp_reply`. Không vẽ giao diện.
 */
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { callTool, toolList } from "./tools";

export async function startMcpHost() {
  const me = getCurrentWebviewWindow();
  await me.listen<{ rid: number; name: string; args: Record<string, unknown> }>("mcp-call", async (ev) => {
    const { rid, name, args } = ev.payload;
    try {
      const result = await callTool(name, args);
      await invoke("mcp_reply", { rid, result, error: null });
    } catch (e) {
      await invoke("mcp_reply", { rid, result: null, error: String(e) }).catch(() => {});
    }
  });
  // Đăng ký SAU khi đã nghe — Rust chỉ gửi lượt gọi khi đã có danh sách công cụ.
  await invoke("mcp_register_tools", { tools: toolList() });
}
