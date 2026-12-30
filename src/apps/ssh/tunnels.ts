import { useSyncExternalStore } from "react";
import { ssh, errText, type TunBgState, type TunnelCfg } from "./api";
import { uid } from "./hosts";
import { t as tr } from "../../store/lang";

/** Một tunnel đã lưu (độc lập, tự chứa thông tin kết nối — giống MobaXterm). */
export interface SavedTunnel {
  id: string;
  name: string;
  host: string;
  port: number;
  user: string;
  keyPath: string;
  kind: "L" | "R" | "D";
  /** Cổng mở ở máy (với D là cổng SOCKS). */
  localPort: number;
  /** Đích (không dùng cho D). */
  remoteHost: string;
  remotePort: number;
  /** Tự mở tunnel này (chạy nền) ngay khi mở DevKit — không cần mở app SSH. */
  autostart?: boolean;
  /** Thư mục chứa (tunnelFolders trong folders.ts); rỗng / thư mục đã xoá = ở gốc. */
  folderId?: string;
}

/** `warn`: ssh vẫn chạy nhưng lần mở kết nối gần nhất tới đích thất bại (dịch vụ đích chưa chạy) — đích sống lại là
 *  dùng được ngay. `retrying`: ssh đã thoát ngoài ý muốn, đang chờ tự nối lại. */
export type TunStatus = "stopped" | "starting" | "running" | "warn" | "retrying" | "error";
/** Tunnel đang "bật" (người dùng muốn nó chạy): nút hiện ■ Dừng. */
export const tunActive = (st: TunStatus | string | undefined) => st === "running" || st === "starting" || st === "warn" || st === "retrying";
export interface TunRuntime {
  status: TunStatus;
  msg: string;
}

const KEY = "devkit.ssh.tunnels";

function load(): SavedTunnel[] {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) || "[]");
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

let tunnels: SavedTunnel[] = load();
let runtime: Record<string, TunRuntime> = {};
const subs = new Set<() => void>();

function notify() {
  subs.forEach((f) => f());
}
function saveList(next: SavedTunnel[]) {
  tunnels = next;
  try {
    localStorage.setItem(KEY, JSON.stringify(tunnels));
  } catch {
    /* hết chỗ */
  }
  notify();
  saveAutostart();
}
function setRuntime(id: string, r: TunRuntime) {
  runtime = { ...runtime, [id]: r };
  notify();
}

export { uid };

// subscribe/getSnapshot cố định (tạo mới mỗi render → React đăng ký lại mỗi lần vẽ).
const subscribe = (cb: () => void) => { subs.add(cb); return () => { subs.delete(cb); }; };
const listSnap = () => tunnels;
const runtimeSnap = () => runtime;

export function useTunnels(): SavedTunnel[] {
  return useSyncExternalStore(subscribe, listSnap);
}
/** Trạng thái hiện tại của một tunnel (đọc ngoài React — test, lệnh). */
export const tunnelStatus = (id: string): TunStatus => runtime[id]?.status ?? "stopped";

export function useTunnelRuntime(): Record<string, TunRuntime> {
  return useSyncExternalStore(subscribe, runtimeSnap);
}

export function saveTunnel(t: SavedTunnel) {
  const i = tunnels.findIndex((x) => x.id === t.id);
  saveList(i >= 0 ? tunnels.map((x) => (x.id === t.id ? t : x)) : [...tunnels, t]);
}
/** Ghi lại cả danh sách (kéo-thả sắp thứ tự / chuyển thư mục). */
export function setTunnels(next: SavedTunnel[]) {
  saveList(next);
}
export function removeTunnel(id: string) {
  void stopTunnel(id);
  saveList(tunnels.filter((x) => x.id !== id));
}

const toCfg = (t: SavedTunnel): TunnelCfg => ({
  id: t.id, name: t.name, host: t.host, port: t.port, user: t.user, keyPath: t.keyPath,
  kind: t.kind, localPort: t.localPort, remoteHost: t.remoteHost, remotePort: t.remotePort,
});

/**
 * Tunnel chạy NỀN phía Rust (`tunsup.rs`): mở, đọc lỗi, tự nối lại (3s, 6s, 12s… tối đa 60s), lỗi cố định (sai key,
 * host key, cổng local bận…) thì dừng — đều ở Rust, KHÔNG phụ thuộc cửa sổ SSH còn mở. Tunnel ⚡ được Rust mở ngay khi
 * DevKit khởi động. Cửa sổ SSH chỉ hiển thị/điều khiển: `syncRunningTunnels` + event `ssh-tunnel-state`.
 * `startTunnel` khi đang chạy = mở lại từ đầu (Rust giết tiến trình cũ, chờ nhả cổng rồi mở).
 */
export async function startTunnel(id: string): Promise<boolean> {
  const t = tunnels.find((x) => x.id === id);
  if (!t) return false;
  setRuntime(id, { status: "starting", msg: tr("ssh.opening") });
  try {
    await ssh.bgStart(toCfg(t));
    return true;
  } catch (e) {
    setRuntime(id, { status: "error", msg: errText(e) });
    return false;
  }
}

export async function stopTunnel(id: string) {
  setRuntime(id, { status: "stopped", msg: "" });
  try {
    await ssh.bgStop(id);
  } catch {
    /* kệ */
  }
  // Sự kiện phát trước khi Rust gỡ tunnel có thể tới sau → đặt lại cho chắc.
  setRuntime(id, { status: "stopped", msg: "" });
}

/** Trạng thái Rust → trạng thái hiển thị (dịch phần khung). */
export function onTunnelState(st: TunBgState) {
  const t = tunnels.find((x) => x.id === st.id);
  if (!t) return;
  const msg =
    st.status === "running" ? tunnelDesc(t)
    : st.status === "stopped" ? ""
    : st.status === "starting" ? tr("ssh.opening")
    : st.status === "retrying" ? tr("ssh.tunnelRetrying", { secs: st.secs, n: st.attempt, reason: st.msg || tr("ssh.sshExitedCheckKeyPort") })
    : st.msg;
  setRuntime(st.id, { status: st.status, msg });
}

/** Cửa sổ SSH mở ra (state JS riêng): lấy trạng thái thật của mọi tunnel nền. */
export async function syncRunningTunnels() {
  try {
    const list = await ssh.bgList();
    const live = new Set(list.map((x) => x.id));
    for (const st of list) onTunnelState(st);
    for (const id of Object.keys(runtime)) if (!live.has(id)) setRuntime(id, { status: "stopped", msg: "" });
  } catch { /* bỏ qua */ }
}

/** Gửi danh sách tunnel ⚡ cho Rust (lần chạy sau tự mở lúc khởi động; lần đầu sau khi cập nhật thì Rust mở luôn). */
export function saveAutostart() {
  void ssh.bgAutostartSave(tunnels.filter((x) => x.autostart).map(toCfg)).catch(() => {});
  void ssh.bgKnown(tunnels.map(toCfg)).catch(() => {});
}

export function tunnelDesc(t: SavedTunnel): string {
  if (t.kind === "D") return `SOCKS :${t.localPort}`;
  const arrow = t.kind === "L" ? "→" : "←";
  return `:${t.localPort} ${arrow} ${t.remoteHost}:${t.remotePort}`;
}

export const newTunnel = (folderId = ""): SavedTunnel => ({
  id: uid("t"), name: tr("ssh.newTunnel"), host: "", port: 22, user: "", keyPath: "",
  kind: "L", localPort: 8080, remoteHost: "localhost", remotePort: 80, folderId,
});
