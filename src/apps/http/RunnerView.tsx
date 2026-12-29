/**
 * Tab Runner (payload.runFolder): chạy lần lượt các request của một thư mục, dữ liệu CSV/JSON, xem kết quả pm.test, xuất báo cáo.
 * Bộ chạy ở runner.ts; mỗi lần gửi đi qua đúng luồng của tab request (pre-script → biến → Vars → script sau).
 */
import { memo, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { open as openDialog, save as saveDialog } from "@tauri-apps/plugin-dialog";
import { Check, ChevronDown, ChevronRight, CircleCheck, CircleX, Download, Gauge, ListChecks, FileCheck, FileCode, FileInput, GripVertical, Play, RefreshCw, Square, X } from "lucide-react";
import { confirmDialog } from "../../shell/confirm";
import { ContextMenu, type CtxItem } from "../../shell/ContextMenu";
import { listNav } from "../../shell/listNav";
import { Progress, Spinner } from "../../shell/Loading";
import { Splitter, useSplitSize } from "../../shell/Resizable";
import { t, useT } from "../../store/lang";
import { useWorkbench } from "../../store/workbench";
import { cancelHttp, errText, httpErrText, readFile, saveTextFile, sendHttp } from "./api";
import { getFolder, isUnderProd, useTree } from "./collections";
import { activeEnv } from "./envs";
import { LoadView } from "./LoadView";
import { anyWriteish, collectRunItems, failed, parseData, runFolder, runOne, summarize, toHtml, toJUnit, badgeOfReq, type RunItem, type RunResult, type RunSummary } from "./runner";

type Prefs = { order: string[]; off: string[]; iterations: number; delayMs: number; stopOnFail: boolean };
const prefKey = (id: string) => `devstation.http.runner.${id}`;
function loadPrefs(id: string): Prefs {
  try {
    const v = JSON.parse(localStorage.getItem(prefKey(id)) || "{}");
    return { order: Array.isArray(v.order) ? v.order : [], off: Array.isArray(v.off) ? v.off : [], iterations: Number(v.iterations) || 1, delayMs: Number(v.delayMs) || 0, stopOnFail: !!v.stopOnFail };
  } catch {
    return { order: [], off: [], iterations: 1, delayMs: 0, stopOnFail: false };
  }
}
const timeoutNow = () => { const v = Number(localStorage.getItem("devstation.http.timeoutSecs")); return Number.isFinite(v) && v >= 0 ? v : 30; };

export function openRunnerTab(folderId: string, name: string) {
  const wb = useWorkbench.getState();
  const open = wb.apps.http?.tabs.find((x) => x.payload.runFolder === folderId);
  if (open) return wb.focusTab(open.id);
  wb.openTab({ id: `http:run-${folderId}`, appId: "http", title: t("http.runTabTitle", { name }), danger: isUnderProd(folderId) === true, payload: { runFolder: folderId } });
}

export function RunnerView({ folderId, envSlot }: { folderId: string; envSlot: ReactNode }) {
  const tr = useT();
  const log = useWorkbench((s) => s.log);
  const tree = useTree();
  const folder = useMemo(() => getFolder(folderId), [tree, folderId]); // eslint-disable-line react-hooks/exhaustive-deps
  const all = useMemo(() => (folder ? collectRunItems(folder) : []), [folder]);
  const [prefs, setPrefs] = useState(() => loadPrefs(folderId));
  useEffect(() => { try { localStorage.setItem(prefKey(folderId), JSON.stringify(prefs)); } catch { /* hết chỗ */ } }, [prefs, folderId]);
  // Thứ tự đã lưu trước, request mới thêm vào cuối; request đã xoá tự rơi ra.
  const items = useMemo(() => {
    const byId = new Map(all.map((i) => [i.id, i]));
    const seen = new Set<string>();
    const out: RunItem[] = [];
    for (const id of prefs.order) { const i = byId.get(id); if (i) { out.push(i); seen.add(id); } }
    for (const i of all) if (!seen.has(i.id)) out.push(i);
    return out;
  }, [all, prefs.order]);
  const off = useMemo(() => new Set(prefs.off), [prefs.off]);
  const selected = items.filter((i) => !off.has(i.id));

  const [data, setData] = useState<{ name: string; rows: Record<string, string>[] } | null>(null);
  const [results, setResults] = useState<RunResult[]>([]);
  const [summary, setSummary] = useState<RunSummary | null>(null);
  const [running, setRunning] = useState(false);
  const [prog, setProg] = useState<[number, number]>([0, 0]);
  const [err, setErr] = useState("");
  const [onlyFailed, setOnlyFailed] = useState(false);
  const [openRows, setOpenRows] = useState<Set<number>>(new Set());
  const [exportMenu, setExportMenu] = useState<{ x: number; y: number } | null>(null);
  const [mode, setMode] = useState<"test" | "load">(() => (localStorage.getItem("devstation.http.runnerMode") === "load" ? "load" : "test"));
  useEffect(() => { try { localStorage.setItem("devstation.http.runnerMode", mode); } catch { /* */ } }, [mode]);
  const [loadBusy, setLoadBusy] = useState(false);
  const [leftW, setLeftW] = useSplitSize("http.runnerItems", 300, 200, 700);
  const stopRef = useRef(false);
  const sendIdRef = useRef<string | null>(null);
  const runCtx = useRef<{ rows: Record<string, string>[] }>({ rows: [] });

  useEffect(() => () => { stopRef.current = true; if (sendIdRef.current) void cancelHttp(sendIdRef.current); }, []);

  if (!folder) return <div className="empty">{tr("http.mockNoFolder")}</div>;

  const patch = (p: Partial<Prefs>) => setPrefs((x) => ({ ...x, ...p }));
  const toggleItem = (id: string) => patch({ off: off.has(id) ? prefs.off.filter((x) => x !== id) : [...prefs.off, id] });
  const allOn = selected.length === items.length;
  const move = (from: string, to: string) => {
    const ids = items.map((i) => i.id);
    const a = ids.indexOf(from);
    ids.splice(a, 1);
    ids.splice(ids.indexOf(to), 0, from);
    patch({ order: ids });
  };

  const pickData = async () => {
    setErr("");
    try {
      const path = await openDialog({ multiple: false, filters: [{ name: "CSV / JSON", extensions: ["csv", "json", "txt"] }] });
      if (typeof path !== "string") return;
      const name = path.split(/[/\\]/).pop() || path;
      const rows = parseData(await readFile(path), name);
      if (!rows.length) return setErr(tr("http.runDataEmpty"));
      setData({ name, rows });
    } catch (e) {
      setErr(tr("http.runDataError", { msg: errText(e) }));
    }
  };

  const guardProd = async (list: RunItem[]) => {
    const prod = isUnderProd(folderId) === true || activeEnv()?.kind === "prod";
    if (!prod || !anyWriteish(list)) return true;
    return confirmDialog({ message: tr("http.runConfirmProd", { n: list.length }), confirmLabel: tr("http.runAnyway"), icon: <Play /> });
  };

  const sendFn = (r: Parameters<typeof sendHttp>[0]) => { sendIdRef.current = r.id ?? null; return sendHttp(r).finally(() => { sendIdRef.current = null; }); };

  const start = async () => {
    if (running || !selected.length) return;
    if (!(await guardProd(selected))) return;
    stopRef.current = false;
    setErr("");
    setResults([]);
    setSummary(null);
    setOpenRows(new Set());
    setOnlyFailed(false);
    setRunning(true);
    const rows = data?.rows ?? null;
    runCtx.current.rows = rows ?? [];
    const n = rows?.length ?? Math.max(1, prefs.iterations);
    setProg([0, n * selected.length]);
    log(`[runner] ${folder.name}: ${selected.length} request × ${n}`);
    const buf: RunResult[] = [];
    let raf = 0;
    const flush = () => { raf = 0; setResults([...buf]); };
    try {
      const out = await runFolder(
        { items: selected, iterations: prefs.iterations, data: rows, delayMs: prefs.delayMs, stopOnFail: prefs.stopOnFail, timeoutSecs: timeoutNow() },
        {
          send: sendFn,
          onResult: (r) => { buf.push(r); if (!raf) raf = requestAnimationFrame(flush); },
          onProgress: (d, total) => setProg([d, total]),
          shouldStop: () => stopRef.current,
        },
      );
      cancelAnimationFrame(raf);
      setResults(out.results);
      setSummary(out.summary);
      const s = out.summary;
      log(`[runner] ${folder.name}: ${s.requests - s.failedRequests}/${s.requests} ✓ · tests ${s.tests - s.failedTests}/${s.tests} · ${(s.totalMs / 1000).toFixed(1)}s${s.stopped ? " · stopped" : ""}`);
    } finally {
      setRunning(false);
    }
  };

  const stop = () => {
    stopRef.current = true;
    if (sendIdRef.current) void cancelHttp(sendIdRef.current);
  };

  /** Chạy lại các cặp (request, vòng) bị trượt — cùng dòng dữ liệu của vòng đó. */
  const rerunFailed = async () => {
    const bad = results.filter(failed);
    if (!bad.length || running) return;
    const byId = new Map(items.map((i) => [i.id, i]));
    const list = bad.map((b) => byId.get(b.itemId)).filter((x): x is RunItem => !!x);
    if (!(await guardProd(list))) return;
    stopRef.current = false;
    setRunning(true);
    setProg([0, bad.length]);
    const t0 = performance.now();
    const next = [...results];
    try {
      for (let k = 0; k < bad.length; k++) {
        if (stopRef.current) break;
        const it = byId.get(bad[k].itemId);
        if (!it) continue;
        const r = await runOne(it, bad[k].iteration, runCtx.current.rows[bad[k].iteration - 1] ?? {}, { timeoutSecs: timeoutNow() }, sendFn, `rr${Date.now().toString(36)}${k}`);
        const i = next.findIndex((x) => x.seq === bad[k].seq);
        if (i >= 0) next[i] = r;
        setResults([...next]);
        setProg([k + 1, bad.length]);
      }
      setSummary(summarize(next, summary?.iterations ?? 1, Math.round(performance.now() - t0), stopRef.current));
    } finally {
      setRunning(false);
    }
  };

  const doExport = async (kind: "html" | "junit") => {
    if (!summary) return;
    const safe = folder.name.replace(/[\\/:*?"<>|]+/g, "_");
    const path = await saveDialog({ defaultPath: kind === "html" ? `${safe}-report.html` : `${safe}-junit.xml`, filters: [kind === "html" ? { name: "HTML", extensions: ["html"] } : { name: "JUnit XML", extensions: ["xml"] }] });
    if (!path) return;
    const text = kind === "html"
      ? toHtml(folder.name, results, summary, { title: tr("http.runReportTitle"), requests: tr("http.runRequests"), tests: tr("http.runTests"), failed: tr("http.runFailed"), time: tr("http.runTime"), status: tr("http.runStatus") })
      : toJUnit(folder.name, results, summary);
    try {
      await saveTextFile(path, text);
      log(`[runner] ✓ ${path}`);
    } catch (e) {
      setErr(errText(e));
    }
  };

  const shown = onlyFailed ? results.filter(failed) : results;
  const failCount = results.filter(failed).length;
  const toggleRow = (seq: number) => setOpenRows((s) => { const n = new Set(s); if (n.has(seq)) n.delete(seq); else n.add(seq); return n; });

  const dataSlot = (
    data ? (
          <span className="runner-data" title={tr("http.runDataTitle")}>
            <FileInput /><span className="ellipsis">{data.name}</span><span className="muted small">{tr("http.runDataRows", { n: data.rows.length })}</span>
            <button className="icon-btn" title={tr("http.runDataClear")} disabled={running || loadBusy} onClick={() => setData(null)}><X /></button>
          </span>
        ) : (
          <button disabled={running || loadBusy} title={tr("http.runDataTitle")} onClick={() => void pickData()}><FileInput />{tr("http.runData")}</button>
    )
  );
  const left = (
    <>
        <div className="runner-items" style={{ width: leftW }}>
          <div className="pane-title runner-items-head">
            <input type="checkbox" checked={allOn} ref={(el) => { if (el) el.indeterminate = !allOn && selected.length > 0; }} disabled={running || loadBusy}
              aria-label={tr("http.runSelectAll")} onChange={() => patch({ off: allOn ? items.map((i) => i.id) : [] })} />
            <span>{tr("http.runItemsTitle", { n: selected.length, total: items.length })}</span>
          </div>
          <div className="runner-item-list" onKeyDown={(e) => listNav(e, { row: ".runner-item" })}>
            {items.length === 0 && <div className="empty">{tr("http.runNoItems")}</div>}
            {items.map((i) => (
              <ItemRow key={i.id} item={i} on={!off.has(i.id)} disabled={running || loadBusy} onToggle={toggleItem} onMove={move} />
            ))}
          </div>
          <div className="muted small pad">{tr("http.runOrderHint")}</div>
        </div>
        <Splitter axis="x" live="prev" min={200} max={700} onResize={(d) => setLeftW((w) => w + d)} onReset={() => setLeftW(300)} />
    </>
  );

  return (
    <div className="view runner-view">
      <div className="subtabs runner-modes" role="tablist">
        <button role="tab" aria-selected={mode === "test"} className={mode === "test" ? "on" : ""} disabled={running || loadBusy} onClick={() => setMode("test")}><ListChecks />{tr("http.runModeTest")}</button>
        <button role="tab" aria-selected={mode === "load"} className={mode === "load" ? "on" : ""} disabled={running || loadBusy} onClick={() => setMode("load")}><Gauge />{tr("http.runModeLoad")}</button>
      </div>
      {mode === "load" ? (
        <LoadView folderId={folderId} folderName={folder.name} items={selected} data={data?.rows ?? null} envSlot={envSlot} dataSlot={dataSlot} left={left} onBusy={setLoadBusy} />
      ) : (<>
      <div className="mock-bar runner-bar">
        {envSlot}
        <label className="mock-field" title={data ? tr("http.runIterDataTitle") : undefined}>
          {tr("http.runIterations")}
          <input type="number" min={1} max={10000} value={data ? data.rows.length : prefs.iterations} disabled={!!data || running}
            onChange={(e) => patch({ iterations: Math.max(1, Math.min(10000, Math.trunc(Number(e.target.value)) || 1)) })} />
        </label>
        <label className="mock-field">
          {tr("http.runDelay")}
          <input type="number" min={0} max={600000} value={prefs.delayMs} disabled={running}
            onChange={(e) => patch({ delayMs: Math.max(0, Math.trunc(Number(e.target.value)) || 0) })} /> ms
        </label>
        <label className="mock-field">
          <input type="checkbox" checked={prefs.stopOnFail} disabled={running} onChange={(e) => patch({ stopOnFail: e.target.checked })} /> {tr("http.runStopOnFail")}
        </label>
        {dataSlot}
        <span className="grow" />
        {running
          ? <button className="danger" onClick={stop}><Square />{tr("http.runStop")}</button>
          : <button className="primary" disabled={!selected.length} onClick={() => void start()}><Play />{tr("http.runStart", { n: selected.length })}</button>}
      </div>
      {err && <div className="error-box">{err}</div>}

      <div className="runner-main">
        {left}
        <div className="runner-results">
          <div className="ws-log-bar runner-sum">
            {running ? (
              <span className="runner-prog"><Spinner /><span>{tr("http.runProgress", { done: prog[0], total: prog[1] })}</span><Progress value={prog[1] ? prog[0] / prog[1] : null} /></span>
            ) : summary ? (
              <>
                <span className={`runner-stat ${summary.failedRequests ? "bad" : "good"}`}>
                  {summary.failedRequests ? <CircleX /> : <CircleCheck />}
                  {tr("http.runSumRequests", { ok: summary.requests - summary.failedRequests, n: summary.requests })}
                </span>
                <span className="runner-stat">{tr("http.runSumTests", { ok: summary.tests - summary.failedTests, n: summary.tests })}</span>
                <span className="muted small">{(summary.totalMs / 1000).toLocaleString(undefined, { maximumFractionDigits: 1 })}s</span>
                {summary.skipped > 0 && <span className="muted small">{tr("http.runSumSkipped", { n: summary.skipped })}</span>}
                {summary.stopped && <span className="mock-warn small">{tr("http.runStopped")}</span>}
              </>
            ) : null}
            <span className="grow" />
            {results.length > 0 && (
              <label className="mock-field"><input type="checkbox" checked={onlyFailed} onChange={(e) => setOnlyFailed(e.target.checked)} /> {tr("http.runOnlyFailed", { n: failCount })}</label>
            )}
            <button disabled={running || !failCount} onClick={() => void rerunFailed()}><RefreshCw />{tr("http.runRerunFailed")}</button>
            <button disabled={running || !summary} onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setExportMenu({ x: r.left, y: r.bottom + 2 }); }}>
              <Download />{tr("http.runExport")}<ChevronDown />
            </button>
          </div>
          <div className="ws-list runner-list" onKeyDown={(e) => listNav(e, { row: ".ws-line" })}>
            {!results.length && !running && <div className="empty">{tr("http.runIdle")}</div>}
            {shown.map((r) => <ResultRow key={r.seq} r={r} multi={(summary?.iterations ?? (data?.rows.length || prefs.iterations)) > 1} open={openRows.has(r.seq)} onToggle={toggleRow} />)}
          </div>
        </div>
      </div>
      </>)}
      {exportMenu && (
        <ContextMenu x={exportMenu.x} y={exportMenu.y} onClose={() => setExportMenu(null)}
          items={[
            { id: "html", label: tr("http.runExportHtml"), icon: <FileCode />, action: () => void doExport("html") },
            { id: "junit", label: tr("http.runExportJunit"), icon: <FileCheck />, action: () => void doExport("junit") },
          ] satisfies CtxItem[]} />
      )}
    </div>
  );
}

const ItemRow = memo(function ItemRow({ item, on, disabled, onToggle, onMove }: {
  item: RunItem; on: boolean; disabled: boolean; onToggle: (id: string) => void; onMove: (from: string, to: string) => void;
}) {
  const badge = badgeOfReq(item.req);
  const [over, setOver] = useState(false);
  return (
    <div className={`runner-item ${on ? "" : "off"} ${over ? "drop-before" : ""}`} tabIndex={0} draggable={!disabled}
      onDragStart={(e) => { e.dataTransfer.setData("text/x-run-item", item.id); e.dataTransfer.effectAllowed = "move"; }}
      onDragOver={(e) => { if (e.dataTransfer.types.includes("text/x-run-item")) { e.preventDefault(); setOver(true); } }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => { setOver(false); const from = e.dataTransfer.getData("text/x-run-item"); if (from && from !== item.id) onMove(from, item.id); }}
      onKeyDown={(e) => { if (e.key === " " && e.target === e.currentTarget) { e.preventDefault(); if (!disabled) onToggle(item.id); } }}>
      <GripVertical className="runner-grip" />
      <input type="checkbox" checked={on} disabled={disabled} tabIndex={-1} onChange={() => onToggle(item.id)} aria-label={item.name} />
      <span className={`method m-${badge}`}>{badge}</span>
      <span className="ellipsis runner-iname">{item.name}</span>
      {item.path && <span className="muted small ellipsis runner-ipath">{item.path}</span>}
    </div>
  );
});

const ResultRow = memo(function ResultRow({ r, multi, open, onToggle }: { r: RunResult; multi: boolean; open: boolean; onToggle: (seq: number) => void }) {
  const tr = useT();
  const bad = failed(r);
  const passed = r.tests.filter((x) => x.ok).length;
  return (
    <div className={`ws-row runner-row ${r.skipped ? "skip" : bad ? "bad" : "good"}`}>
      <div className="ws-line" tabIndex={0} role="button" aria-expanded={open} onClick={() => onToggle(r.seq)}
        onKeyDown={(e) => { if ((e.key === "Enter" || e.key === " ") && e.target === e.currentTarget) { e.preventDefault(); onToggle(r.seq); } }}>
        <span className="ws-ic">{open ? <ChevronDown /> : <ChevronRight />}</span>
        <span className="runner-res-ic">{r.skipped ? <span className="muted">—</span> : bad ? <CircleX /> : <Check />}</span>
        {multi && <span className="ws-time">#{r.iteration}</span>}
        <span className={`method m-${r.badge}`}>{r.badge}</span>
        <span className="ellipsis runner-rname">{r.name}</span>
        <code className="ws-text ellipsis muted">{r.url}</code>
        {r.skipped ? <span className="muted small">{tr("http.runSkippedWs")}</span> : (
          <>
            {r.tests.length > 0 && <span className={`small ${passed === r.tests.length ? "runner-ok" : "runner-bad"}`}>{tr("http.runTestsCount", { ok: passed, n: r.tests.length })}</span>}
            {r.status != null ? <span className={`res-badge sb-${Math.floor(r.status / 100)}`}>{r.status}</span> : r.error ? <span className="res-badge sb-5">ERR</span> : null}
            <span className="ws-size muted">{r.timeMs} ms</span>
          </>
        )}
      </div>
      {open && (
        <div className="mock-detail runner-detail">
          {r.error && <div className="runner-err">{httpErrText(r.error)}</div>}
          {r.tests.length > 0 && (
            <ul className="runner-tests">
              {r.tests.map((x, i) => <li key={i} className={x.ok ? "runner-ok" : "runner-bad"}>{x.ok ? <Check /> : <X />}<span>{x.name}{x.msg ? ` — ${x.msg}` : ""}</span></li>)}
            </ul>
          )}
          {r.notes.length > 0 && <div className="muted small">{r.notes.join(" · ")}</div>}
          {r.request && (
            <>
              <div className="pane-title">{tr("http.mockRequest")}</div>
              <pre className="mono">{`${r.request.method} ${r.request.url}\n${r.request.headers.map((h) => `${h.name}: ${h.value}`).join("\n")}${r.request.body ? `\n\n${r.request.body}` : ""}`}</pre>
            </>
          )}
          {r.status != null && (
            <>
              <div className="pane-title">{tr("http.mockResponse")}</div>
              <pre className="mono">{`${r.status} ${r.statusText}\n${r.respHeaders.map(([k, v]) => `${k}: ${v}`).join("\n")}${r.respBody ? `\n\n${r.respBody}` : ""}`}</pre>
            </>
          )}
        </div>
      )}
    </div>
  );
});
