import { describe, expect, it } from "vitest";
import { bucketsCsv, createLoadTest, loadHtml, pct } from "./loadtest";
import type { HttpReq, HttpResp } from "./api";
import type { RunItem } from "./runner";

const item = (id: string, url: string, kind?: "ws"): RunItem => ({ id, name: id, path: "", req: { method: "GET", url, headers: [], body: "", insecure: false, kind } });

/** Đồng hồ ảo: mỗi request tốn `lat(url)` ms, sleep tiến đồng hồ. Không chờ thật. */
function fakeClock() {
  let t = 0;
  return {
    now: () => t,
    sleep: async (ms: number) => { t += ms; await Promise.resolve(); },
    send: (lat: (r: HttpReq) => number, status: (r: HttpReq) => number = () => 200) => async (r: HttpReq): Promise<HttpResp> => {
      const ms = lat(r);
      t += ms;
      await Promise.resolve();
      return { status: status(r), statusText: "", headers: [], body: "", bodyBytes: 0, timeMs: ms, truncated: false };
    },
  };
}

describe("pct", () => {
  it("nearest-rank", () => {
    const s = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
    expect([pct(s, 50), pct(s, 90), pct(s, 95), pct(s, 99), pct([], 50)]).toEqual([5, 9, 10, 10, 0]);
  });
});

describe("createLoadTest", () => {
  it("chạy tới hết thời gian, đếm theo request, lỗi = mạng hoặc HTTP ≥ 400, bỏ WebSocket", async () => {
    const c = fakeClock();
    const lt = createLoadTest(
      { items: [item("a", "https://x/a"), item("b", "https://x/b"), item("w", "wss://x", "ws")], vus: 2, durationSec: 2, rampSec: 0, thinkMs: 0, scripts: false, timeoutSecs: 30, data: null },
      { send: c.send((r) => (r.url.endsWith("/a") ? 100 : 300), (r) => (r.url.endsWith("/b") ? 500 : 200)), shouldStop: () => false, now: c.now, sleep: c.sleep },
    );
    const s = await lt.run();
    expect(s.done).toBe(true);
    expect(s.items.map((x) => x.id)).toEqual(["a", "b"]);
    expect(s.items[0].count).toBeGreaterThan(0);
    expect(s.items[0].errors).toBe(0);
    expect(s.items[1].errors).toBe(s.items[1].count);
    expect(s.total.count).toBe(s.items[0].count + s.items[1].count);
    expect(s.topErrors[0][0]).toBe("HTTP 500");
    expect(s.buckets.reduce((a, b) => a + b.count, 0)).toBe(s.total.count);
  });

  it("dừng giữa chừng → stopped; dữ liệu chia theo VU", async () => {
    const c = fakeClock();
    let n = 0;
    const urls: string[] = [];
    const lt = createLoadTest(
      { items: [item("a", "https://x/{{u}}")], vus: 2, durationSec: 60, rampSec: 0, thinkMs: 10, scripts: false, timeoutSecs: 30, data: [{ u: "one" }, { u: "two" }] },
      { send: c.send((r) => { urls.push(r.url); n++; return 50; }), shouldStop: () => n >= 6, now: c.now, sleep: c.sleep },
    );
    const s = await lt.run();
    expect(s.stopped).toBe(true);
    expect(new Set(urls)).toEqual(new Set(["https://x/one", "https://x/two"]));
  });

  it("báo cáo HTML + CSV theo giây", async () => {
    const c = fakeClock();
    const lt = createLoadTest(
      { items: [item("<a>", "https://x/a")], vus: 1, durationSec: 1, rampSec: 0, thinkMs: 0, scripts: false, timeoutSecs: 30, data: null },
      { send: c.send(() => 200), shouldStop: () => false, now: c.now, sleep: c.sleep },
    );
    const s = await lt.run();
    expect(bucketsCsv(s).split("\n")[0]).toBe("second,requests,errors,p50_ms,p95_ms,vus");
    const h = loadHtml("T", { vus: 1, durationSec: 1, rampSec: 0, thinkMs: 0 }, s, { title: "Load", requests: "Req", rps: "RPS", errors: "Err", request: "Request", count: "Count", config: "Cfg" });
    expect(h).toContain("&lt;a&gt;");
    expect(h).not.toContain("<b>GET</b> <a>");
  });
});
