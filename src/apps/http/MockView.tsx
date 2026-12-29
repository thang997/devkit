/**
 * Mock server trong app HTTP (giao diện): trạng thái server đang chạy, đồng bộ route khi collection đổi, tab quản lý một
 * Mock server (cổng / LAN / CORS / route / nhật ký) và tab con Mock của request (soạn response mẫu).
 * Server chạy ở Rust (`src-tauri/src/mock.rs`); route dựng bằng `mock.ts`.
 */
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { memo, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { ChevronDown, ChevronRight, Copy, Play, Plus, Radio, Search, Square, Trash2, TriangleAlert, X } from "lucide-react";
import { copyText } from "../../shell/clipboard";
import { Picker } from "../../shell/Picker";
import { Splitter, useSplitSize } from "../../shell/Resizable";
import { Spinner } from "../../shell/Loading";
import { listNav, rowKey } from "../../shell/listNav";
import { t, useT } from "../../store/lang";
import { useWorkbench } from "../../store/workbench";
import { CodeField } from "./CodeField";
import { KVEditor } from "./KVEditor";
import { VarsCtx, type VarLookup } from "./VarField";
import { folderChain, getFolder, setFolderMock, useTree, type FolderNode } from "./collections";
import { activeEnvVars, useEnvs } from "./envs";
import { buildMockRoutes, DEFAULT_MOCK_PORT, type MockBuild, type MockCond, type MockExample } from "./mock";
import { getVars, useVars } from "./vars";

/* ── Server đang chạy (một store cho cả cửa sổ; Rust là nguồn thật) ── */

type Running = Record<string, { port: number }>;
let running: Running = {};
const subs = new Set<() => void>();
const setRunning = (next: Running) => {
  running = next;
  subs.forEach((f) => f());
};
const subscribe = (f: () => void) => {
  subs.add(f);
  return () => subs.delete(f);
};
export const useMockRunning = () => useSyncExternalStore(subscribe, () => running);

/** Route + cấu hình gửi Rust cho thư mục `folderId` (biến: chung › environment › thư mục cha › thư mục mock › thư mục con). */
export function mockBuildFor(folder: FolderNode): MockBuild {
  const chain = folderChain(folder.id) ?? [folder];
  const base = Object.assign({}, getVars(), activeEnvVars(), ...chain.slice(0, -1).map((f) => f.vars ?? {}));
  return buildMockRoutes(folder, base);
}
const cfgOf = (folder: FolderNode) => ({ routes: mockBuildFor(folder).routes, cors: folder.mock?.cors !== false });

function mockErr(e: unknown): string {
  const s = e instanceof Error ? e.message : String(e);
  const m = s.match(/__PORT_IN_USE__:(\d+)/);
  return m ? t("http.mockPortInUse", { port: m[1] }) : s;
}

export async function startMock(folderId: string): Promise<number> {
  const f = getFolder(folderId);
  if (!f) throw new Error(t("http.mockNoFolder"));
  const mock = f.mock ?? { port: DEFAULT_MOCK_PORT, cors: true };
  if (!f.mock) setFolderMock(folderId, mock);
  try {
    const port = await invoke<number>("mock_start", { id: folderId, port: mock.port, lan: !!mock.lan, cfg: cfgOf(getFolder(folderId) ?? f) });
    useWorkbench.getState().log(`[mock] ${f.name} → http://${mock.lan ? "0.0.0.0" : "127.0.0.1"}:${port}`);
    return port;
  } catch (e) {
    throw new Error(mockErr(e));
  }
}

export async function stopMock(folderId: string) {
  await invoke("mock_stop", { id: folderId });
}

/** Gắn ở gốc app HTTP: nạp danh sách server đang chạy + đẩy route mới xuống khi collection / biến / environment đổi. */
export function MockSync() {
  const tree = useTree();
  const vars = useVars();
  const envs = useEnvs();
  const run = useMockRunning();
  useEffect(() => {
    let off: (() => void) | undefined;
    let dead = false;
    void listen<{ id: string; running: boolean; port: number }>("mock-status", (e) => {
      const { id, running: on, port } = e.payload;
      const next = { ...running };
      if (on) next[id] = { port };
      else delete next[id];
      setRunning(next);
    }).then((u) => (dead ? u() : (off = u)));
    void invoke<{ id: string; port: number }[]>("mock_list").then((list) => setRunning(Object.fromEntries(list.map((s) => [s.id, { port: s.port }])))).catch(() => {});
    return () => {
      dead = true;
      off?.();
    };
  }, []);
  useEffect(() => {
    const ids = Object.keys(run);
    if (!ids.length) return;
    const h = window.setTimeout(() => {
      for (const id of ids) {
        const f = getFolder(id);
        // Thư mục đã xoá → tắt server của nó.
        if (!f) void invoke("mock_stop", { id }).catch(() => {});
        else void invoke("mock_update", { id, cfg: cfgOf(f) }).catch(() => {});
      }
    }, 300);
    return () => window.clearTimeout(h);
  }, [tree, vars, envs, run]);
  return null;
}

/* ── Tab Mock server ── */

interface LogEntry {
  seq: number;
  ts: number;
  method: string;
  path: string;
  status: number;
  route: string | null;
  example: string | null;
  ms: number;
  reqHeaders: [string, string][];
  reqBody: string;
  resHeaders: [string, string][];
  resBody: string;
}
const LOG_MAX = 1000;

function findFolder(nodes: ReturnType<typeof useTree>, id: string): FolderNode | null {
  for (const n of nodes) {
    if (n.kind !== "folder") continue;
    if (n.id === id) return n;
    const r = findFolder(n.children, id);
    if (r) return r;
  }
  return null;
}

export function MockServerView({ folderId, onOpenReq }: { folderId: string; onOpenReq: (reqId: string) => void }) {
  const tr = useT();
  const tree = useTree();
  useVars();
  useEnvs();
  const folder = findFolder(tree, folderId);
  const run = useMockRunning()[folderId];
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const [portText, setPortText] = useState(() => String(folder?.mock?.port ?? DEFAULT_MOCK_PORT));
  const [entries, setEntries] = useState<LogEntry[]>([]);
  const [routesH, setRoutesH] = useSplitSize("http.mockRoutes", 220, 80, 2000);

  // Nhật ký: nạp phần Rust đang giữ (server chạy từ trước / cửa sổ mở lại) + nghe dòng mới.
  useEffect(() => {
    let off: (() => void) | undefined;
    let dead = false;
    void invoke<LogEntry[]>("mock_log", { id: folderId }).then((l) => !dead && setEntries(l.slice(-LOG_MAX))).catch(() => {});
    void listen<{ id: string; entry: LogEntry }>("mock-event", (e) => {
      if (e.payload.id !== folderId) return;
      setEntries((cur) => {
        const next = cur.length >= LOG_MAX ? cur.slice(cur.length - LOG_MAX + 1) : cur.slice();
        next.push(e.payload.entry);
        return next;
      });
    }).then((u) => (dead ? u() : (off = u)));
    return () => {
      dead = true;
      off?.();
    };
  }, [folderId]);

  const build = useMemo(() => (folder ? mockBuildFor(folder) : null), [folder]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!folder || !build) return <div className="empty">{tr("http.mockNoFolder")}</div>;

  const cfg = folder.mock ?? { port: DEFAULT_MOCK_PORT, cors: true };
  const lan = !!cfg.lan;
  const cors = cfg.cors !== false;
  const host = lan ? "localhost" : "127.0.0.1";
  const url = run ? `http://${host}:${run.port}` : "";
  const patchCfg = (p: Partial<typeof cfg>) => setFolderMock(folderId, { ...cfg, ...p });
  const commitPort = () => {
    const n = Math.trunc(Number(portText));
    if (Number.isFinite(n) && n >= 0 && n <= 65535) patchCfg({ port: n });
    else setPortText(String(cfg.port));
  };

  const toggle = async () => {
    if (busy) return;
    setBusy(true);
    setErr("");
    try {
      if (run) await stopMock(folderId);
      else {
        commitPort();
        await startMock(folderId);
      }
    } catch (e) {
      setErr(mockErr(e));
    } finally {
      setBusy(false);
    }
  };
  const noEx = build.routes.filter((r) => !r.examples.length).length;

  return (
    <div className="view mock-view">
      <div className="mock-bar">
        <span className={`ws-state ${run ? "s-open" : ""}`}>{run ? tr("http.mockRunning") : tr("http.mockStopped")}</span>
        <label className="mock-field">
          {tr("http.mockPort")}
          <input type="number" min={0} max={65535} value={portText} disabled={!!run}
            onChange={(e) => setPortText(e.target.value)} onBlur={commitPort} onKeyDown={(e) => e.key === "Enter" && void toggle()} />
        </label>
        <label className="mock-field" title={tr("http.mockLanTitle")}>
          <input type="checkbox" checked={lan} disabled={!!run} onChange={(e) => patchCfg({ lan: e.target.checked })} /> {tr("http.mockLan")}
        </label>
        <label className="mock-field" title={tr("http.mockCorsTitle")}>
          <input type="checkbox" checked={cors} onChange={(e) => patchCfg({ cors: e.target.checked })} /> CORS
        </label>
        <button className={run ? "danger" : "primary"} aria-busy={busy} onClick={() => void toggle()}>
          {busy ? <Spinner /> : run ? <Square /> : <Play />} {run ? tr("http.mockStop") : tr("http.mockStart")}
        </button>
        {url && (
          <span className="mock-url">
            <code className="ellipsis">{url}</code>
            <button className="icon-btn" title={tr("http.copy")} onClick={() => void copyText(url)}><Copy /></button>
          </span>
        )}
      </div>
      {err && <div className="error-box">{err}</div>}
      {lan && <div className="webtr-msg mock-note"><TriangleAlert /> {tr("http.mockLanWarn")}</div>}

      <div className="mock-routes" style={{ height: routesH }}>
        <div className="pane-title">
          {tr("http.mockRoutes", { n: build.routes.length })}
          {noEx > 0 && <span className="mock-warn">{tr("http.mockRoutesNoExample", { n: noEx })}</span>}
        </div>
        <div className="mock-route-list" onKeyDown={(e) => listNav(e, { row: ".mock-route" })}>
          {build.routes.length === 0 && <div className="empty">{tr("http.mockNoRoutes")}</div>}
          {build.routes.map((r) => (
            <div key={r.reqId} className="mock-route" tabIndex={0} title={tr("http.mockOpenReqTitle")}
              onDoubleClick={() => onOpenReq(r.reqId)} onKeyDown={(e) => rowKey(e, { Enter: () => onOpenReq(r.reqId) })}>
              <span className={`method m-${r.method}`}>{r.method}</span>
              <code className="mock-path ellipsis">{r.path}</code>
              <span className="muted ellipsis mock-rname">{r.name}</span>
              {r.examples.length
                ? <span className="muted small mock-count">{tr("http.mockExampleCount", { n: r.examples.length })}</span>
                : <span className="mock-warn mock-count">{tr("http.mockNoExample")}</span>}
            </div>
          ))}
          {build.skipped.map((s) => (
            <div key={s.reqId} className="mock-route skipped">
              <span className="method">—</span>
              <span />
              <span className="muted ellipsis mock-rname">{s.name}</span>
              <span className="muted small mock-count">{s.reason === "ws" ? tr("http.mockSkipWs") : tr("http.mockSkipNoPath")}</span>
            </div>
          ))}
        </div>
      </div>
      <Splitter axis="y" live="prev" min={80} max={2000} onResize={(d) => setRoutesH((h) => h + d)} onReset={() => setRoutesH(220)} />
      <MockLog entries={entries} url={url} firstPath={build.routes[0]?.path} onClear={() => { void invoke("mock_clear_log", { id: folderId }); setEntries([]); }} />
    </div>
  );
}

function MockLog({ entries, url, firstPath, onClear }: { entries: LogEntry[]; url: string; firstPath?: string; onClear: () => void }) {
  const tr = useT();
  const [q, setQ] = useState("");
  const [open, setOpen] = useState<Set<number>>(() => new Set());
  const listRef = useRef<HTMLDivElement>(null);
  const atBottom = useRef(true);
  const shown = useMemo(() => {
    const s = q.trim().toLowerCase();
    return s ? entries.filter((e) => `${e.method} ${e.path} ${e.status} ${e.route ?? ""}`.toLowerCase().includes(s)) : entries;
  }, [entries, q]);
  useEffect(() => {
    const el = listRef.current;
    if (el && atBottom.current) el.scrollTop = el.scrollHeight;
  }, [shown]);
  const toggle = (seq: number) => setOpen((cur) => {
    const n = new Set(cur);
    if (n.has(seq)) n.delete(seq);
    else n.add(seq);
    return n;
  });
  return (
    <div className="mock-log">
      <div className="ws-log-bar">
        <span className="mock-log-title">{tr("http.mockLog")}</span>
        <span className="muted small">{tr("http.mockLogCount", { n: entries.length })}</span>
        <span className="grow" />
        <label className="ws-search"><Search /><input value={q} placeholder={tr("http.wsFilter")} onChange={(e) => setQ(e.target.value)} /></label>
        <button className="icon-btn" title={tr("http.wsClear")} disabled={!entries.length} onClick={() => { onClear(); setOpen(new Set()); }}><Trash2 /></button>
      </div>
      <div className="ws-list" ref={listRef} onScroll={(e) => { const el = e.currentTarget; atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24; }}
        onKeyDown={(e) => listNav(e, { row: ".mock-line" })}>
        {shown.length === 0 && (
          <div className="empty">
            {entries.length ? tr("http.wsNoMatch") : url ? <>{tr("http.mockLogEmptyTry")} <code>curl {url}{firstPath && firstPath !== "/" ? firstPath : ""}</code></> : tr("http.mockLogEmpty")}
          </div>
        )}
        {shown.map((e) => <MockRow key={e.seq} e={e} open={open.has(e.seq)} onToggle={toggle} />)}
      </div>
    </div>
  );
}

const MockRow = memo(function MockRow({ e, open, onToggle }: { e: LogEntry; open: boolean; onToggle: (seq: number) => void }) {
  const tr = useT();
  const time = new Date(e.ts).toLocaleTimeString();
  return (
    <div className="ws-row">
      <div className="ws-line mock-line" tabIndex={0} role="button" aria-expanded={open} onClick={() => onToggle(e.seq)}
        onKeyDown={(k) => rowKey(k, { Enter: () => onToggle(e.seq), " ": () => onToggle(e.seq) })}>
        <span className="ws-ic">{open ? <ChevronDown /> : <ChevronRight />}</span>
        <span className="ws-time">{time}</span>
        <span className={`method m-${e.method}`}>{e.method}</span>
        <code className="ws-text ellipsis">{e.path}</code>
        <span className={`res-badge sb-${Math.floor(e.status / 100)}`}>{e.status}</span>
        <span className="muted small ellipsis mock-hit">{e.route ? `${e.route}${e.example ? ` · ${e.example}` : ""}` : tr("http.mockNoMatch")}</span>
        <span className="ws-size muted">{e.ms} ms</span>
      </div>
      {open && (
        <div className="mock-detail">
          <div className="pane-title">{tr("http.mockRequest")}</div>
          <pre className="mono">{e.reqHeaders.map(([k, v]) => `${k}: ${v}`).join("\n")}{e.reqBody ? `\n\n${e.reqBody}` : ""}</pre>
          <div className="pane-title">{tr("http.mockResponse")}</div>
          <pre className="mono">{e.resHeaders.map(([k, v]) => `${k}: ${v}`).join("\n")}{e.resBody ? `\n\n${e.resBody}` : ""}</pre>
        </div>
      )}
    </div>
  );
});

/* ── Tab con Mock của request: soạn response mẫu ── */

const COND_SRC: MockCond["in"][] = ["query", "header", "body"];
const exUid = () => `ex${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

export function newExample(n: number): MockExample {
  return { id: exUid(), name: t("http.mockExampleName", { n }), status: 200, headers: [{ name: "Content-Type", value: "application/json", on: true }], body: "{\n  \n}" };
}

/** Giá trị server điền theo từng request ({{params.id}}, {{query.x}}…) — tô xanh như biến đã khai báo thay vì đỏ. */
const MOCK_VAR = /^(params|param|query|header|headers|body)\.[^\s]+$|^(method|path|body)$/;

export function ExamplesEditor({ examples, onChange, savedId, method, path }: {
  examples: MockExample[];
  onChange: (x: MockExample[]) => void;
  savedId: string | null;
  method: string;
  path: string;
}) {
  const tr = useT();
  const run = useMockRunning();
  useTree();
  const outer = useContext(VarsCtx);
  const lookup = useMemo<VarLookup>(() => (name) => outer(name) ?? (MOCK_VAR.test(name) ? { value: t("http.mockPerRequest"), source: "Mock" } : null), [outer]);
  const [sel, setSel] = useState(0);
  const i = Math.min(sel, examples.length - 1);
  const ex = i >= 0 ? examples[i] : null;
  // Thư mục mock gần nhất chứa request (để hiện route + cổng).
  const mockFolder = savedId ? [...(folderChain(savedId) ?? [])].reverse().find((f) => f.mock) : undefined;
  const port = mockFolder ? run[mockFolder.id]?.port : undefined;
  const set = (patch: Partial<MockExample>) => onChange(examples.map((e, j) => (j === i ? { ...e, ...patch } : e)));
  const add = () => {
    onChange([...examples, newExample(examples.length + 1)]);
    setSel(examples.length);
  };
  const remove = () => {
    onChange(examples.filter((_, j) => j !== i));
    setSel(Math.max(0, i - 1));
  };
  const conds = ex?.conds ?? [];
  const setCond = (k: number, p: Partial<MockCond>) => set({ conds: conds.map((c, j) => (j === k ? { ...c, ...p } : c)) });
  const ctype = ex?.headers.find((h) => h.on && h.name.toLowerCase() === "content-type")?.value ?? "";
  const lang = /xml/i.test(ctype) || /^\s*</.test(ex?.body ?? "") ? "xml" : /json/i.test(ctype) || /^\s*[[{]/.test(ex?.body ?? "") ? "json" : "text";

  return (
    <VarsCtx.Provider value={lookup}>
    <div className="mock-ex">
      <div className="mock-ex-info">
        {mockFolder
          ? <span><Radio /> {tr("http.mockRouteInfo", { route: `${method} ${path || "/"}`, folder: mockFolder.name })}{port != null && <code> :{port}</code>}</span>
          : <span className="muted">{savedId ? tr("http.mockEnableHint") : tr("http.mockSaveHint")}</span>}
        <span className="grow" />
        <span className="muted small">{tr("http.mockTemplateHint")} <code>{"{{params.id}} {{query.x}} {{header.x}} {{body.name}} {{$guid}}"}</code></span>
      </div>
      <div className="mock-ex-main">
        <div className="mock-ex-list" onKeyDown={(e) => listNav(e, { row: ".mock-ex-item", select: true })}>
          {examples.map((e, j) => (
            <div key={e.id} className={`mock-ex-item ${j === i ? "sel" : ""}`} tabIndex={0} onClick={() => setSel(j)}>
              <span className={`res-badge sb-${Math.floor(e.status / 100)}`}>{e.status}</span>
              <span className="ellipsis">{e.name || tr("http.mockUnnamed")}</span>
              {!!e.conds?.length && <span className="muted small">{tr("http.mockCondCount", { n: e.conds.length })}</span>}
            </div>
          ))}
          <button className="kv-add" onClick={add}><Plus /> {tr("http.mockAddExample")}</button>
          {examples.length > 1 && <div className="muted small pad">{tr("http.mockOrderHint")}</div>}
        </div>
        {ex ? (
          <div className="mock-ex-edit">
            <div className="mock-ex-row">
              <input className="grow" value={ex.name} placeholder={tr("http.mockExampleNamePh")} onChange={(e) => set({ name: e.target.value })} />
              <label className="mock-field">{tr("http.mockStatus")}
                <input type="number" min={100} max={999} value={ex.status} onChange={(e) => set({ status: Math.trunc(Number(e.target.value)) || 0 })} />
              </label>
              <label className="mock-field">{tr("http.mockDelay")}
                <input type="number" min={0} max={60000} step={100} value={ex.delayMs ?? 0} onChange={(e) => set({ delayMs: Math.max(0, Math.trunc(Number(e.target.value)) || 0) })} />
              </label>
              <button className="icon-btn danger" title={tr("http.delete")} onClick={remove}><Trash2 /></button>
            </div>
            <div className="mock-sub">{tr("http.tabBody")}</div>
            <CodeField key={ex.id} className="mock-ex-body" value={ex.body} lang={lang} onChange={(v) => set({ body: v })} placeholder={tr("http.mockBodyPh")} />
            <div className="mock-sub">{tr("http.mockConds")} <span className="muted">{tr("http.mockCondsHint")}</span></div>
            <div className="kv">
              {conds.map((c, k) => (
                <div className="kv-row mock-cond" key={k}>
                  <div className="mock-cond-src">
                    <Picker label={<span>{tr(`http.mockIn_${c.in}`)}</span>} items={COND_SRC.map((s) => ({ id: s, label: tr(`http.mockIn_${s}`), selected: s === c.in }))} onPick={(id) => setCond(k, { in: id as MockCond["in"] })} />
                  </div>
                  <input className="kv-k" value={c.key} placeholder={c.in === "body" ? tr("http.mockCondBodyKey") : tr("http.name")} onChange={(e) => setCond(k, { key: e.target.value })} />
                  <input className="kv-v" value={c.value} placeholder={tr("http.mockCondValue")} onChange={(e) => setCond(k, { value: e.target.value })} />
                  <button className="icon-btn danger" title={tr("http.delete")} onClick={() => set({ conds: conds.filter((_, j) => j !== k) })}><X /></button>
                </div>
              ))}
              <button className="kv-add" onClick={() => set({ conds: [...conds, { in: "query", key: "", value: "" }] })}><Plus /> {tr("http.mockAddCond")}</button>
            </div>
            <div className="mock-sub">{tr("http.tabHeaders")}</div>
            <KVEditor rows={ex.headers} onChange={(h) => set({ headers: h })} addLabel={tr("http.addHeader")} />
          </div>
        ) : (
          <div className="empty">
            <p>{tr("http.mockNoExamples")}</p>
            <button className="primary" onClick={add}><Plus /> {tr("http.mockAddExample")}</button>
          </div>
        )}
      </div>
    </div>
    </VarsCtx.Provider>
  );
}

/* ── Mở tab Mock server + nhãn trên hàng thư mục ── */

/** Mở (hoặc chuyển sang) tab quản lý Mock server của thư mục. */
export function openMockTab(folderId: string, name: string) {
  const wb = useWorkbench.getState();
  const open = wb.apps.http?.tabs.find((x) => x.payload.mockFolder === folderId);
  if (open) return wb.focusTab(open.id);
  wb.openTab({ id: `http:mock-${folderId}`, appId: "http", title: t("http.mockTabTitle", { name }), payload: { mockFolder: folderId } });
}

/** Nhãn ":3000" trên hàng thư mục khi Mock server của nó đang chạy (trạng thái thật — chấm xanh hợp lệ). */
export function MockTag({ folderId, name }: { folderId: string; name: string }) {
  const tr = useT();
  const run = useMockRunning()[folderId];
  if (!run) return null;
  return (
    <button className="mock-tag" title={tr("http.mockTagTitle", { port: run.port })} onClick={(e) => { e.stopPropagation(); openMockTab(folderId, name); }}>
      <Radio /> :{run.port}
    </button>
  );
}
