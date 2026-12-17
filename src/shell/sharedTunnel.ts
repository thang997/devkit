import { invoke } from "@tauri-apps/api/core";

/** Cấu hình forward `-L` gửi cho Rust (cùng dạng `TunnelCfg` của `ssh_tunnel_open`). */
export interface ForwardCfg {
  id: string;
  host: string;
  port: number;
  user: string;
  keyPath?: string;
  kind: "L";
  localPort: number;
  remoteHost: string;
  remotePort: number;
}

/** Tunnel nền của app SSH đang chạy tới đúng đích này → cổng local của nó (DB/Redis/MCP dùng chung, không mở thêm
 *  một ssh.exe + kết nối SSH nữa). Không có / lỗi → null (tự mở tunnel phụ như cũ). Tunnel dùng chung KHÔNG được đóng
 *  khi ngắt kết nối — nó thuộc app SSH. */
export async function sharedTunnelPort(cfg: ForwardCfg): Promise<number | null> {
  try {
    return (await invoke<number | null>("ssh_tunnel_shared", { cfg })) ?? null;
  } catch {
    return null;
  }
}
