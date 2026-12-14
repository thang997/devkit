import { beforeEach, describe, expect, it, vi } from "vitest";

// localStorage giả (môi trường node) — tunnels.ts / lang.ts đọc lúc nạp module.
const store = new Map<string, string>();
vi.stubGlobal("localStorage", {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, v),
  removeItem: (k: string) => void store.delete(k),
});

// Lệnh Rust giả. Vòng đời thật (tự nối lại, lỗi cố định, cảnh báo kênh) nằm ở Rust — test trong tunsup.rs.
const calls: string[] = [];
let autostartSaved: unknown[] = [];
let bgList: unknown[] = [];
let startFail: string | null = null;
vi.mock("./api", () => ({
  errText: (e: unknown) => String(e instanceof Error ? e.message : e),
  ssh: {
    bgStart: vi.fn(async (cfg: { id: string }) => { calls.push("start " + cfg.id); if (startFail) throw new Error(startFail); }),
    bgStop: vi.fn(async (id: string) => { calls.push("stop " + id); }),
    bgList: vi.fn(async () => bgList),
    bgAutostartSave: vi.fn(async (cfgs: unknown[]) => { autostartSaved = cfgs; }),
    bgKnown: vi.fn(async () => {}),
  },
}));

const T = await import("./tunnels");
const base = { name: "db", host: "h", port: 22, user: "u", keyPath: "", kind: "L" as const, localPort: 3307, remoteHost: "10.0.0.1", remotePort: 3306 };
beforeEach(async () => {
  calls.length = 0;
  startFail = null;
  bgList = [];
  T.setTunnels([{ id: "t1", ...base }, { id: "t2", ...base, localPort: 3308, autostart: true }]);
  await T.stopTunnel("t1");
  await T.stopTunnel("t2");
  calls.length = 0;
});

describe("tunActive", () => {
  it("bật = running / starting / warn / retrying", () => {
    expect(["running", "starting", "warn", "retrying"].every((s) => T.tunActive(s))).toBe(true);
    expect(T.tunActive("error")).toBe(false);
    expect(T.tunActive("stopped")).toBe(false);
    expect(T.tunActive(undefined)).toBe(false);
  });
});

describe("tunnel nền (Rust giữ vòng đời)", () => {
  it("mở/dừng gọi lệnh nền", async () => {
    await T.startTunnel("t1");
    expect(calls).toEqual(["start t1"]);
    expect(T.tunnelStatus("t1")).toBe("starting");
    await T.stopTunnel("t1");
    expect(calls).toEqual(["start t1", "stop t1"]);
    expect(T.tunnelStatus("t1")).toBe("stopped");
  });

  it("lệnh mở lỗi → error", async () => {
    startFail = "boom";
    await T.startTunnel("t1");
    expect(T.tunnelStatus("t1")).toBe("error");
  });

  it("trạng thái từ Rust được hiển thị, retrying có số giây + lần thử", () => {
    T.onTunnelState({ id: "t1", status: "running", msg: "", secs: 0, attempt: 0 });
    expect(T.tunnelStatus("t1")).toBe("running");
    T.onTunnelState({ id: "t1", status: "retrying", msg: "Connection closed by 1.2.3.4", secs: 6, attempt: 2 });
    expect(T.tunnelStatus("t1")).toBe("retrying");
    // tunnel không có trong danh sách (đã xoá) → bỏ qua
    T.onTunnelState({ id: "khac", status: "running", msg: "", secs: 0, attempt: 0 });
    expect(T.tunnelStatus("khac")).toBe("stopped");
  });

  it("đồng bộ khi mở cửa sổ SSH: có trong danh sách nền = chạy, không có = dừng", async () => {
    T.onTunnelState({ id: "t1", status: "running", msg: "", secs: 0, attempt: 0 });
    bgList = [{ id: "t2", status: "warn", msg: "channel 2: open failed", secs: 0, attempt: 0 }];
    await T.syncRunningTunnels();
    expect(T.tunnelStatus("t1")).toBe("stopped");
    expect(T.tunnelStatus("t2")).toBe("warn");
  });

  it("đổi danh sách → gửi tunnel ⚡ cho Rust", () => {
    expect((autostartSaved as { id: string }[]).map((x) => x.id)).toEqual(["t2"]);
    T.saveTunnel({ id: "t1", ...base, autostart: true });
    expect((autostartSaved as { id: string }[]).map((x) => x.id)).toEqual(["t1", "t2"]);
  });
});
