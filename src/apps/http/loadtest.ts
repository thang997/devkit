/*
 * Load test: nhiều "người dùng ảo" (VU) chạy song song, mỗi VU lặp lại chuỗi request đã chọn tới hết thời gian.
 * Thuần (đồng hồ, gửi, ngủ đều truyền vào) → test được. Giao diện ở LoadView.tsx.
 */
import type { HttpReq, HttpResp } from "./api";
import { asKind, isStreamKind } from "./protocols";
import { badgeOfReq, normReq, runOne, type RunItem } from "./runner";
import { effectiveVars, wireOf, withAuth } from "./send";
import { substitute } from "./vars";

export interface LoadOpts {
  items: RunItem[];
  /** Số người dùng ảo chạy song song. */
  vus: number;
  durationSec: number;
  /** Tăng dần số VU trong N giây đầu (0 = bật hết ngay). */
  rampSec: number;
  /** Nghỉ giữa hai request của cùng một VU (ms). */
  thinkMs: number;
  /** Chạy pre-request / script / Vars / pm.test (chậm hơn, biến ghi chung cho mọi VU). */
  scripts: boolean;
  timeoutSecs: number;
  /** Dữ liệu: VU thứ i dùng dòng i % số dòng. */
  data: Record<string, string>[] | null;
}

export const LOAD_LIMITS = { vus: 200, durationSec: 3600 } as const;

export interface Sample { t: number; item: number; ms: number; ok: boolean; status: number | null; err: string | null }

export interface ItemStats { id: string; name: string; badge: string; count: number; errors: number; avg: number; min: number; p50: number; p90: number; p95: number; p99: number; max: number }
export interface Bucket { sec: number; count: number; errors: number; p50: number; p95: number; vus: number }
export interface LoadSnapshot {
  elapsedMs: number;
  activeVus: number;
  total: ItemStats;
  items: ItemStats[];
  buckets: Bucket[];
  /** Lỗi gặp nhiều nhất: thông điệp → số lần. */
  topErrors: [string, number][];
  rps: number;
  done: boolean;
  stopped: boolean;
}

export interface LoadHooks {
  send: (req: HttpReq) => Promise<HttpResp>;
  shouldStop: () => boolean;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

/** Phân vị trên mảng ĐÃ sắp xếp (nearest-rank). */
export function pct(sorted: number[], p: number): number {
  if (!sorted.length) return 0;
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))];
}

function stats(id: string, name: string, badge: string, ms: number[], errors: number): ItemStats {
  const s = [...ms].sort((a, b) => a - b);
  const sum = s.reduce((a, b) => a + b, 0);
  return { id, name, badge, count: s.length, errors, avg: s.length ? Math.round(sum / s.length) : 0, min: s[0] ?? 0, p50: pct(s, 50), p90: pct(s, 90), p95: pct(s, 95), p99: pct(s, 99), max: s[s.length - 1] ?? 0 };
}

/** Bộ chạy load test: `run()` chạy tới hết, `snapshot()` đọc số liệu bất kỳ lúc nào (UI gọi mỗi giây). */
export function createLoadTest(opts: LoadOpts, hooks: LoadHooks) {
  const now = hooks.now ?? (() => performance.now());
  const sleep = hooks.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const items = opts.items.filter((i) => !isStreamKind(asKind(i.req.kind)));
  const vus = Math.max(1, Math.min(LOAD_LIMITS.vus, Math.trunc(opts.vus) || 1));
  const dur = Math.max(1, Math.min(LOAD_LIMITS.durationSec, opts.durationSec)) * 1000;
  const ramp = Math.max(0, Math.min(opts.rampSec * 1000, dur));
  const samples: Sample[] = [];
  const perItem = items.map(() => ({ ms: [] as number[], errors: 0 }));
  const vusAt: number[] = [];
  const errCount = new Map<string, number>();
  let t0 = 0;
  let active = 0;
  let finished = false;
  let stopped = false;
  let seq = 0;

  const record = (item: number, start: number, r: { ms: number; ok: boolean; status: number | null; err: string | null }) => {
    const t = start - t0;
    samples.push({ t, item, ...r });
    perItem[item].ms.push(r.ms);
    if (!r.ok) {
      perItem[item].errors++;
      const k = r.err ?? `HTTP ${r.status}`;
      errCount.set(k, (errCount.get(k) ?? 0) + 1);
    }
  };

  /** Gửi nhanh (không script): thay biến (dữ liệu › thư mục › environment › chung) rồi gửi. */
  const fast = async (it: RunItem, row: Record<string, string>, id: string) => {
    const r = normReq(it.req);
    const vars = { ...effectiveVars(it.id), ...row };
    const w = wireOf(r, (s) => substitute(s, vars), true);
    const t1 = now();
    const resp = await hooks.send({ ...w, headers: withAuth(w.headers, r.auth, vars), insecure: r.insecure, id, timeoutSecs: opts.timeoutSecs });
    return { ms: Number.isFinite(resp.timeMs) ? resp.timeMs : Math.round(now() - t1), ok: resp.status < 400, status: resp.status, err: null };
  };

  const vu = async (n: number) => {
    const startAt = vus > 1 ? (ramp * n) / vus : 0;
    while (now() - t0 < startAt) {
      if (hooks.shouldStop()) return;
      await sleep(Math.min(200, startAt - (now() - t0)));
    }
    const row = opts.data?.length ? opts.data[n % opts.data.length] : {};
    active++;
    try {
      while (!hooks.shouldStop() && now() - t0 < dur) {
        for (let i = 0; i < items.length; i++) {
          if (hooks.shouldStop() || now() - t0 >= dur) return;
          const start = now();
          const id = `lt${n}_${++seq}`;
          try {
            if (opts.scripts) {
              const r = await runOne(items[i], n + 1, row, opts, hooks.send, id);
              const bad = !!r.error || r.tests.some((x) => !x.ok) || (r.status ?? 0) >= 400;
              record(i, start, { ms: r.status != null ? r.timeMs : Math.round(now() - start), ok: !bad, status: r.status, err: r.error ?? (r.tests.some((x) => !x.ok) ? "pm.test failed" : null) });
            } else {
              record(i, start, await fast(items[i], row, id));
            }
          } catch (e) {
            const msg = e instanceof Error ? e.message : String(e);
            if (msg === "__CANCELLED__" && hooks.shouldStop()) return;
            record(i, start, { ms: Math.round(now() - start), ok: false, status: null, err: msg });
          }
          if (opts.thinkMs > 0) await sleep(opts.thinkMs);
        }
      }
    } finally {
      active--;
    }
  };

  const snapshot = (): LoadSnapshot => {
    const elapsed = t0 ? Math.min(now() - t0, dur) : 0;
    const sec = Math.floor(elapsed / 1000);
    while (vusAt.length <= sec) vusAt.push(active);
    vusAt[sec] = Math.max(vusAt[sec], active);
    const nb = Math.max(1, Math.ceil(elapsed / 1000));
    const byS: { ms: number[]; errors: number }[] = Array.from({ length: nb }, () => ({ ms: [], errors: 0 }));
    for (const s of samples) {
      const b = byS[Math.min(nb - 1, Math.floor(s.t / 1000))];
      b.ms.push(s.ms);
      if (!s.ok) b.errors++;
    }
    const buckets = byS.map((b, i) => {
      const s = b.ms.sort((x, y) => x - y);
      return { sec: i, count: s.length, errors: b.errors, p50: pct(s, 50), p95: pct(s, 95), vus: vusAt[i] ?? active };
    });
    const itemStats = items.map((it, i) => stats(it.id, it.name, badgeOfReq(it.req), perItem[i].ms, perItem[i].errors));
    const total = stats("", "", "", perItem.flatMap((p) => p.ms), perItem.reduce((a, p) => a + p.errors, 0));
    // req/s: 5 giây gần nhất đã trọn (giây đang chạy dở bị bỏ để số không tụt về 0 mỗi đầu giây).
    const full = finished ? buckets : buckets.slice(0, -1);
    const last = full.slice(-5);
    const rps = last.length ? last.reduce((a, b) => a + b.count, 0) / last.length : 0;
    return {
      elapsedMs: Math.round(elapsed), activeVus: active, total, items: itemStats, buckets, rps,
      topErrors: [...errCount.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5), done: finished, stopped,
    };
  };

  const run = async () => {
    t0 = now();
    await Promise.all(Array.from({ length: vus }, (_, n) => vu(n)));
    stopped = hooks.shouldStop() && now() - t0 < dur;
    finished = true;
    return snapshot();
  };

  return { run, snapshot, vus, durationMs: dur };
}

/* ── Báo cáo ── */

const esc = (s: string) => s.replace(/[<>&"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;" })[c]!);

/** Bảng theo giây (CSV) — để vẽ lại / so sánh ở công cụ khác. */
export function bucketsCsv(s: LoadSnapshot): string {
  return ["second,requests,errors,p50_ms,p95_ms,vus", ...s.buckets.map((b) => `${b.sec},${b.count},${b.errors},${b.p50},${b.p95},${b.vus}`)].join("\n") + "\n";
}

export function loadHtml(name: string, opts: Pick<LoadOpts, "vus" | "durationSec" | "rampSec" | "thinkMs">, s: LoadSnapshot, L: Record<"title" | "requests" | "rps" | "errors" | "request" | "count" | "config", string>): string {
  const row = (x: ItemStats, label: string) => `<tr><td>${label}</td><td>${x.count}</td><td>${x.count ? ((x.errors / x.count) * 100).toFixed(1) : "0"}%</td><td>${x.avg}</td><td>${x.min}</td><td>${x.p50}</td><td>${x.p90}</td><td>${x.p95}</td><td>${x.p99}</td><td>${x.max}</td></tr>`;
  const secs = Math.max(1, s.elapsedMs / 1000);
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(L.title)} — ${esc(name)}</title><style>
body{font:13px/1.5 system-ui,sans-serif;margin:24px;color:#1f2328;background:#fff}h1{font-size:18px;margin:0 0 4px}.m{color:#59636e;margin-bottom:16px}
.s{display:flex;gap:28px;margin-bottom:16px}.s div{font-size:12px;color:#59636e}.s b{display:block;font-size:20px;color:#1f2328}
table{border-collapse:collapse;width:100%}th,td{text-align:right;padding:6px 8px;border-bottom:1px solid #d1d9e0}th:first-child,td:first-child{text-align:left}th{font-size:12px;color:#59636e}
tr.t td{font-weight:600}ul{color:#cf222e}
</style></head><body><h1>${esc(name)}</h1><div class="m">${esc(L.title)} · ${esc(new Date().toLocaleString())} · ${esc(L.config)}: ${opts.vus} VU, ${opts.durationSec}s, ramp ${opts.rampSec}s, think ${opts.thinkMs}ms</div>
<div class="s"><div>${esc(L.requests)}<b>${s.total.count}</b></div><div>${esc(L.rps)}<b>${(s.total.count / secs).toFixed(1)}</b></div><div>p50<b>${s.total.p50} ms</b></div><div>p95<b>${s.total.p95} ms</b></div><div>${esc(L.errors)}<b>${s.total.count ? ((s.total.errors / s.total.count) * 100).toFixed(1) : "0"}%</b></div></div>
<table><thead><tr><th>${esc(L.request)}</th><th>${esc(L.count)}</th><th>${esc(L.errors)}</th><th>avg</th><th>min</th><th>p50</th><th>p90</th><th>p95</th><th>p99</th><th>max</th></tr></thead><tbody>
${s.items.map((x) => row(x, `<b>${esc(x.badge)}</b> ${esc(x.name)}`)).join("\n")}
<tr class="t">${row(s.total, "Total").slice(4)}
</tbody></table>
${s.topErrors.length ? `<h3>${esc(L.errors)}</h3><ul>${s.topErrors.map(([m, n]) => `<li>${n}× ${esc(m)}</li>`).join("")}</ul>` : ""}
</body></html>
`;
}
