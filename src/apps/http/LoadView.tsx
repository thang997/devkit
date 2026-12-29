/**
 * Chế độ Load test của tab Runner: N người dùng ảo chạy song song chuỗi request đã chọn trong một khoảng thời gian.
 * Bộ chạy ở loadtest.ts; số liệu đọc mỗi giây (snapshot) → ô số, biểu đồ req/s + độ trễ, bảng theo request.
 */
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { save as saveDialog } from "@tauri-apps/plugin-dialog";
import { ChevronDown, CircleAlert, Download, FileCode, FileSpreadsheet, Play, Square } from "lucide-react";
import { confirmDialog } from "../../shell/confirm";
import { ContextMenu } from "../../shell/ContextMenu";
import { Progress } from "../../shell/Loading";
import { useLang, useT } from "../../store/lang";
import { useWorkbench } from "../../store/workbench";
import { cancelHttp, errText, saveTextFile, sendHttp, type HttpReq } from "./api";
import { isUnderProd } from "./collections";
import { activeEnv } from "./envs";
import { bucketsCsv, createLoadTest, loadHtml, LOAD_LIMITS, type LoadSnapshot } from "./loadtest";
import type { RunItem } from "./runner";

type Prefs = { vus: number; durationSec: number; rampSec: number; thinkMs: number; scripts: boolean };
const DEF: Prefs = { vus: 10, durationSec: 30, rampSec: 5, thinkMs: 0, scripts: false };
const key = (id: string) => `devstation.http.load.${id}`;
function loadPrefs(id: string): Prefs {
  try { return { ...DEF, ...JSON.parse(localStorage.getItem(key(id)) || "{}") }; } catch { return DEF; }
}
const timeoutNow = () => { const v = Number(localStorage.getItem("devstation.http.timeoutSecs")); return Number.isFinite(v) && v >= 0 ? v : 30; };
const clampInt = (v: string, lo: number, hi: number) => Math.max(lo, Math.min(hi, Math.trunc(Number(v)) || 0));

export function LoadView({ folderId, folderName, items, data, envSlot, dataSlot, left, onBusy }: {
  folderId: string; folderName: string; items: RunItem[]; data: Record<string, string>[] | null;
  envSlot: ReactNode; dataSlot: ReactNode; left: ReactNode; onBusy: (b: boolean) => void;
}) {
  const tr = useT();
  const lang = useLang();
  const log = useWorkbench((s) => s.log);
  const [p, setP] = useState(() => loadPrefs(folderId));
  useEffect(() => { try { localStorage.setItem(key(folderId), JSON.stringify(p)); } catch { /* hết chỗ */ } }, [p, folderId]);
  const [snap, setSnap] = useState<LoadSnapshot | null>(null);
  const [running, setRunning] = useState(false);
  const [err, setErr] = useState("");
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  const stopRef = useRef(false);
  const inflight = useRef(new Set<string>());
  const ranWith = useRef(p);
  const patch = (x: Partial<Prefs>) => setP((o) => ({ ...o, ...x }));
  useEffect(() => onBusy(running), [running, onBusy]);

  const cancelAll = () => { for (const id of inflight.current) void cancelHttp(id); };
  useEffect(() => () => { stopRef.current = true; cancelAll(); }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const send = (r: HttpReq) => {
    const id = r.id!;
    inflight.current.add(id);
    return sendHttp(r).finally(() => inflight.current.delete(id));
  };

  const start = async () => {
    if (running || !items.length) return;
    if (isUnderProd(folderId) === true || activeEnv()?.kind === "prod") {
      const ok = await confirmDialog({ message: tr("http.loadConfirmProd", { vus: p.vus, s: p.durationSec }), confirmLabel: tr("http.runAnyway"), icon: <Play /> });
      if (!ok) return;
    }
    stopRef.current = false;
    setErr("");
    setSnap(null);
    setRunning(true);
    ranWith.current = p;
    log(`[load] ${folderName}: ${items.length} request · ${p.vus} VU · ${p.durationSec}s`);
    const lt = createLoadTest({ items, vus: p.vus, durationSec: p.durationSec, rampSec: p.rampSec, thinkMs: p.thinkMs, scripts: p.scripts, timeoutSecs: timeoutNow(), data }, { send, shouldStop: () => stopRef.current });
    const h = window.setInterval(() => setSnap(lt.snapshot()), 1000);
    try {
      const s = await lt.run();
      setSnap(s);
      log(`[load] ${folderName}: ${s.total.count} req · ${(s.total.count / Math.max(1, s.elapsedMs / 1000)).toFixed(1)} req/s · p95 ${s.total.p95}ms · ${tr("http.loadErrors")} ${s.total.errors}${s.stopped ? " · stopped" : ""}`);
    } catch (e) {
      setErr(errText(e));
    } finally {
      window.clearInterval(h);
      setRunning(false);
    }
  };
  const stop = () => { stopRef.current = true; cancelAll(); };

  const doExport = async (kind: "html" | "csv") => {
    if (!snap) return;
    const safe = folderName.replace(/[\\/:*?"<>|]+/g, "_");
    const path = await saveDialog({ defaultPath: kind === "html" ? `${safe}-load.html` : `${safe}-load.csv`, filters: [kind === "html" ? { name: "HTML", extensions: ["html"] } : { name: "CSV", extensions: ["csv"] }] });
    if (!path) return;
    const text = kind === "csv" ? bucketsCsv(snap)
      : loadHtml(folderName, ranWith.current, snap, { title: tr("http.loadReportTitle"), requests: tr("http.loadRequests"), rps: tr("http.loadRps"), errors: tr("http.loadErrors"), request: tr("http.loadRequest"), count: tr("http.loadCount"), config: tr("http.loadConfig") });
    try { await saveTextFile(path, text); log(`[load] ✓ ${path}`); } catch (e) { setErr(errText(e)); }
  };

  const nf = (n: number, d = 0) => n.toLocaleString(lang, { maximumFractionDigits: d, minimumFractionDigits: d });
  const s = snap;
  const errPct = s && s.total.count ? (s.total.errors / s.total.count) * 100 : 0;
  const totalMs = ranWith.current.durationSec * 1000;

  return (
    <>
      <div className="mock-bar runner-bar">
        {envSlot}
        <label className="mock-field" title={tr("http.loadVusTitle")}>{tr("http.loadVus")}
          <input type="number" min={1} max={LOAD_LIMITS.vus} value={p.vus} disabled={running} onChange={(e) => patch({ vus: clampInt(e.target.value, 1, LOAD_LIMITS.vus) })} />
        </label>
        <label className="mock-field">{tr("http.loadDuration")}
          <input type="number" min={1} max={LOAD_LIMITS.durationSec} value={p.durationSec} disabled={running} onChange={(e) => patch({ durationSec: clampInt(e.target.value, 1, LOAD_LIMITS.durationSec) })} /> s
        </label>
        <label className="mock-field" title={tr("http.loadRampTitle")}>{tr("http.loadRamp")}
          <input type="number" min={0} max={LOAD_LIMITS.durationSec} value={p.rampSec} disabled={running} onChange={(e) => patch({ rampSec: clampInt(e.target.value, 0, LOAD_LIMITS.durationSec) })} /> s
        </label>
        <label className="mock-field" title={tr("http.loadThinkTitle")}>{tr("http.loadThink")}
          <input type="number" min={0} max={60000} value={p.thinkMs} disabled={running} onChange={(e) => patch({ thinkMs: clampInt(e.target.value, 0, 60000) })} /> ms
        </label>
        <label className="mock-field" title={tr("http.loadScriptsTitle")}>
          <input type="checkbox" checked={p.scripts} disabled={running} onChange={(e) => patch({ scripts: e.target.checked })} /> {tr("http.loadScripts")}
        </label>
        {dataSlot}
        <span className="grow" />
        {running
          ? <button className="danger" onClick={stop}><Square />{tr("http.runStop")}</button>
          : <button className="primary" disabled={!items.length} onClick={() => void start()}><Play />{tr("http.loadStart")}</button>}
      </div>
      {err && <div className="error-box">{err}</div>}
      <div className="runner-main">
        {left}
        <div className="runner-results load-results">
          {!s && !running && <div className="empty">{tr("http.loadIdle")}</div>}
          {(s || running) && (
            <>
              <div className="load-tiles">
                <Tile label={tr("http.loadRequests")} value={s ? nf(s.total.count) : "0"} />
                <Tile label={tr("http.loadRps")} value={s ? nf(s.rps, 1) : "0"} />
                <Tile label="p50" value={s ? `${nf(s.total.p50)} ms` : "—"} />
                <Tile label="p95" value={s ? `${nf(s.total.p95)} ms` : "—"} />
                <Tile label={tr("http.loadErrors")} value={`${nf(errPct, 1)}%`} bad={errPct > 0} />
                <Tile label={tr("http.loadActiveVus")} value={s ? `${s.activeVus} / ${ranWith.current.vus}` : "0"} />
                <div className="load-time">
                  <span className="muted small">{tr("http.loadElapsed", { a: nf((s?.elapsedMs ?? 0) / 1000), b: nf(totalMs / 1000) })}{s?.stopped ? ` · ${tr("http.runStopped")}` : ""}</span>
                  <Progress value={s ? s.elapsedMs / totalMs : 0} />
                </div>
                <span className="grow" />
                <button disabled={running || !s} onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setMenu({ x: r.left, y: r.bottom + 2 }); }}>
                  <Download />{tr("http.runExport")}<ChevronDown />
                </button>
              </div>
              <div className="load-charts">
                <LineChart title={tr("http.loadChartRps")} unit="req/s" buckets={s?.buckets ?? []} lang={lang}
                  series={[{ key: "rps", label: tr("http.loadSeriesReq"), cls: "v1", get: (b) => b.count }, { key: "err", label: tr("http.loadSeriesErr"), cls: "verr", get: (b) => b.errors }]} />
                <LineChart title={tr("http.loadChartLatency")} unit="ms" buckets={s?.buckets ?? []} lang={lang}
                  series={[{ key: "p50", label: "p50", cls: "v1", get: (b) => b.p50 }, { key: "p95", label: "p95", cls: "v2", get: (b) => b.p95 }]} />
              </div>
              {s && (
                <div className="load-table">
                  <table className="grid">
                    <thead><tr><th>{tr("http.loadRequest")}</th><th>{tr("http.loadCount")}</th><th>{tr("http.loadErrors")}</th><th>avg</th><th>p50</th><th>p90</th><th>p95</th><th>p99</th><th>max</th></tr></thead>
                    <tbody>
                      {s.items.map((x) => (
                        <tr key={x.id}>
                          <td><span className={`method m-${x.badge}`}>{x.badge}</span> {x.name}</td>
                          <td>{nf(x.count)}</td>
                          <td className={x.errors ? "load-bad" : ""}>{x.count ? nf((x.errors / x.count) * 100, 1) : "0"}%</td>
                          <td>{nf(x.avg)}</td><td>{nf(x.p50)}</td><td>{nf(x.p90)}</td><td>{nf(x.p95)}</td><td>{nf(x.p99)}</td><td>{nf(x.max)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {s.topErrors.length > 0 && (
                    <div className="load-errors">
                      {s.topErrors.map(([m, n]) => <div key={m}><CircleAlert /><b>{nf(n)}×</b><span className="ellipsis">{m}</span></div>)}
                    </div>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      </div>
      {menu && (
        <ContextMenu x={menu.x} y={menu.y} onClose={() => setMenu(null)} items={[
          { id: "html", label: tr("http.runExportHtml"), icon: <FileCode />, action: () => void doExport("html") },
          { id: "csv", label: tr("http.loadExportCsv"), icon: <FileSpreadsheet />, action: () => void doExport("csv") },
        ]} />
      )}
    </>
  );
}

function Tile({ label, value, bad }: { label: string; value: string; bad?: boolean }) {
  return (
    <div className="load-tile">
      <span className="load-tile-label">{label}</span>
      <span className={`load-tile-value ${bad ? "load-bad" : ""}`}>{bad && <CircleAlert />}{value}</span>
    </div>
  );
}

type Series = { key: string; label: string; cls: string; get: (b: LoadSnapshot["buckets"][number]) => number };

/** Biểu đồ đường theo giây: một trục y, lưới mờ, vạch dọc + tooltip theo con trỏ, chú thích + nhãn cuối đường. */
function LineChart({ title, unit, series, buckets, lang }: { title: string; unit: string; series: Series[]; buckets: LoadSnapshot["buckets"]; lang: string }) {
  const wrap = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(400);
  const [hover, setHover] = useState<number | null>(null);
  useLayoutEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setW(el.clientWidth));
    ro.observe(el);
    setW(el.clientWidth);
    return () => ro.disconnect();
  }, []);
  const H = 150, PL = 44, PR = 44, PT = 8, PB = 20;
  const n = buckets.length;
  const max = Math.max(1, ...series.flatMap((s) => buckets.map(s.get)));
  const step = niceStep(max / 3);
  const top = Math.ceil(max / step) * step;
  const iw = Math.max(10, w - PL - PR), ih = H - PT - PB;
  const x = (i: number) => PL + (n <= 1 ? 0 : (i / (n - 1)) * iw);
  const y = (v: number) => PT + ih - (v / top) * ih;
  const ticks = Array.from({ length: Math.round(top / step) + 1 }, (_, i) => i * step);
  const xEvery = Math.max(1, Math.ceil(n / Math.max(2, Math.floor(iw / 60))));
  const fmt = (v: number) => v.toLocaleString(lang, { maximumFractionDigits: v < 10 && v % 1 ? 1 : 0 });
  // Nhãn cuối đường: đẩy cách nhau tối thiểu 12px.
  const ends = series.map((s) => ({ s, y: n ? y(s.get(buckets[n - 1])) : 0 })).sort((a, b) => a.y - b.y);
  for (let i = 1; i < ends.length; i++) if (ends[i].y - ends[i - 1].y < 12) ends[i].y = ends[i - 1].y + 12;

  const onMove = (e: React.PointerEvent) => {
    if (n < 1) return;
    const r = (e.currentTarget as SVGElement).getBoundingClientRect();
    const i = Math.round(((e.clientX - r.left - PL) / iw) * (n - 1));
    setHover(Math.max(0, Math.min(n - 1, i)));
  };
  const hb = hover != null ? buckets[hover] : null;
  return (
    <div className="load-chart">
      <div className="load-chart-head">
        <span className="load-chart-title">{title}</span>
        <span className="load-legend">{series.map((s) => <span key={s.key}><i className={`load-key ${s.cls}`} />{s.label}</span>)}</span>
      </div>
      <div className="load-chart-body" ref={wrap}>
        <svg width={w} height={H} role="img" aria-label={title} onPointerMove={onMove} onPointerLeave={() => setHover(null)}>
          {ticks.map((t) => (
            <g key={t}>
              <line className="load-grid" x1={PL} x2={PL + iw} y1={y(t)} y2={y(t)} />
              <text className="load-axis" x={PL - 6} y={y(t) + 4} textAnchor="end">{fmt(t)}</text>
            </g>
          ))}
          {buckets.map((b, i) => (i % xEvery === 0 ? <text key={i} className="load-axis" x={x(i)} y={H - 4} textAnchor="middle">{b.sec}s</text> : null))}
          {n > 0 && series.map((s) => (
            <polyline key={s.key} className={`load-line ${s.cls}`} points={buckets.map((b, i) => `${x(i)},${y(s.get(b))}`).join(" ")} />
          ))}
          {n === 1 && series.map((s) => <circle key={s.key} className={`load-dot ${s.cls}`} cx={x(0)} cy={y(s.get(buckets[0]))} r={4} />)}
          {n > 0 && ends.map(({ s, y: ly }) => <text key={s.key} className="load-end" x={PL + iw + 6} y={ly + 4}>{s.label}</text>)}
          {hover != null && <line className="load-cross" x1={x(hover)} x2={x(hover)} y1={PT} y2={PT + ih} />}
          {hover != null && series.map((s) => <circle key={s.key} className={`load-dot ${s.cls}`} cx={x(hover)} cy={y(s.get(buckets[hover]))} r={4} />)}
        </svg>
        {hb && (
          <div className="load-tip" style={{ left: Math.min(x(hover!) + 10, w - 150) }}>
            <div className="muted small">{hb.sec}s · {hb.vus} VU</div>
            {series.map((s) => <div key={s.key}><i className={`load-key ${s.cls}`} /><b>{fmt(s.get(hb))}</b> <span className="muted">{s.label}</span></div>)}
            <div className="muted small">{unit}</div>
          </div>
        )}
      </div>
    </div>
  );
}

function niceStep(raw: number): number {
  const p = Math.pow(10, Math.floor(Math.log10(Math.max(raw, 1e-9))));
  const f = raw / p;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * p;
}
