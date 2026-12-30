import { Empty } from "../../shell/Empty";
import { Hl } from "../../shell/Highlight";
import { filterTree } from "./treeFilter";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { Swap } from "../../shell/Swap";
import { Welcome } from "../../shell/Welcome";
import { ENVS, EnvPicker, EnvTag } from "../../shell/env";
import { JsonTree } from "../../shell/JsonTree";
import { createPortal } from "react-dom";
import "./http.css";
import { copyText } from "../../shell/clipboard";
import { Fragment, memo, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { WandSparkles, Cable, Rabbit, RadioTower, Workflow, Ear, BookmarkPlus, ListChecks, Radio, ArrowLeftRight, FileCode, FileSearch, Network, Plug, Unplug, Waypoints, Check, ChevronDown, Square, Timer, ChevronRight, Copy, CopyPlus, CornerRightDown, Download, Ellipsis, FileInput, Folder, FolderInput, FolderOpen, FolderPlus, KeyRound, Layers, Link, Minimize2, PackageOpen, Pencil, Plus, Save, Search, Send, Settings2, ShieldAlert, ShieldOff, Sparkles, SquareTerminal, Trash2, TriangleAlert, X, Zap } from "lucide-react";
import { open as openDialog, save as saveDialog } from "@tauri-apps/plugin-dialog";
import type { AppModule, Tab } from "../types";
import { setCloseGuard, setQuitGuard, useWorkbench } from "../../store/workbench";
import { saveChangesDialog } from "../../shell/confirm";
import { rich, t, useT, type TKey } from "../../store/lang";
import { TabbedLayout } from "../../shell/TabbedLayout";
import { ContextMenu, type CtxItem } from "../../shell/ContextMenu";
import { Modal } from "../../shell/Modal";
import { confirmDialog } from "../../shell/confirm";
import { listNav, rowKey } from "../../shell/listNav";
import { Picker } from "../../shell/Picker";
import { Loading, Spinner } from "../../shell/Loading";
import { asGrpcOpts, compactGrpcOpts, grpcBadgeGroup, grpcBody, type GrpcCallResult, type GrpcOpts, type GrpcServiceInfo, KIND_BADGE, REQ_KINDS, MQ_URL_HINT, asKind, asMqOpts, compactMqOpts, isMqKind, isStreamKind, mqArgs, type MqKind, type MqOpts, formatXml, parseWsdl, soapEnvelope, switchSoapVersion, wsdlUrlOf, type ReqKind, type SoapVersion, type WsdlOperation } from "./protocols";
import { WsLog, useWsConn } from "./WsView";
import { GrpcMethodBar, GrpcOptionsEditor, cachedServices, describeGrpc, grpcSourceKey, type GrpcTarget } from "./GrpcView";
import { MqOptionsEditor, MqTargetBar, mqLogOf, useMqConn, type MqPubResult } from "./MqView";
import type { GraphQLSchema } from "graphql";
import { sendHttp, cancelHttp, httpErrText, readFile, readDir, saveTextFile, errText, NO_AUTH, type Auth, type Header, type HttpResp } from "./api";
import { looksLikeCurl, parseCurl, parseCurlFile, type ParsedCurl } from "./curl";
import { asRules, newRule, suggestVarName, type ExtractRule } from "./extract";
import { activeEnv, addEnv, lookupLayers, removeEnv, setActiveEnv, setEnvVar, updateEnv, useEnvs, type VarLayer } from "./envs";
import { CodeField, type CodeFieldApi } from "./CodeField";
import { jsonIssue, scriptIssue } from "./codeLint";
import { shortPath } from "./label";
import { looksLikePostman, parsePostman, type PmNode } from "./postman";
import { VarField, VarsCtx, type VarLookup } from "./VarField";
import { KVEditor } from "./KVEditor";
import { ExamplesEditor, MockServerView, MockSync, MockTag, openMockTab } from "./MockView";
import { asExamples, exampleFromResponse, mockPath, type MockExample } from "./mock";
import { VarHelpButton } from "./VarHelp";
import { RunnerView, openRunnerTab } from "./RunnerView";
import { useScriptEngineReady } from "./scriptEngine";
import { Splitter, useSplitSize } from "../../shell/Resizable";
import { BODYLESS, applyExtract, effectiveVars, folderScope, isWriteish, withAuth, wireOf } from "./send";
import { DYNAMIC_VARS, scriptSyntaxError, removeVar, runPreScript, runScript, setVar, substitute, useVars } from "./vars";
import { folderEnv, folderChain, setFolderVar,
  addFolder, addRequest, ensureFolder, flattenFolders, isUnderProd, moveNode, removeNode, renameNode, setFolderEnv, toggleFolder, updateRequest, useTree,
  type FolderNode, type ReqNode, type SavedReq, type TreeNode,
} from "./collections";

const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"] as const;

/** Id tab duy nhất kể cả qua các lần mở app (trước đây đếm từ 1 mỗi lần chạy → trùng id tab của lần trước). */
const tabUid = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
/** Tên tab mặc định + nhãn đầy đủ của từng kiểu request. */
const KIND_NEW: Record<ReqKind, TKey> = {
  http: "http.newRequest", graphql: "http.newGraphql", ws: "http.newWebsocket", soap: "http.newSoap", grpc: "http.newGrpc", amqp: "http.newAmqp", nats: "http.newNats", kafka: "http.newKafka",
};
const KIND_LABEL: Record<ReqKind, string> = { http: "HTTP", graphql: "GraphQL", ws: "WebSocket", soap: "SOAP", grpc: "gRPC", amqp: "RabbitMQ", nats: "NATS", kafka: "Kafka" };
const KIND_ICON: Record<ReqKind, ReactNode> = {
  http: <Send />, graphql: <Waypoints />, ws: <ArrowLeftRight />, soap: <FileCode />, grpc: <Cable />, amqp: <Rabbit />, nats: <RadioTower />, kafka: <Workflow />,
};
const OTHER_KINDS = REQ_KINDS.filter((k) => k !== "http");
/** Nhãn ngắn trên tab / cây: method với HTTP, GQL / WS / SOAP với kiểu khác. */
const badgeOf = (kind: ReqKind, method: string) => (kind === "http" ? method : KIND_BADGE[kind]);

export function newRequest(init?: { method?: string; url?: string; name?: string; kind?: ReqKind }) {
  const kind = init?.kind ?? "http";
  useWorkbench.getState().openTab({
    id: `http:new-${tabUid()}`,
    appId: "http",
    title: init?.name ?? t(KIND_NEW[kind]),
    payload: {
      method: init?.method ?? (kind === "graphql" || kind === "soap" ? "POST" : "GET"),
      url: init?.url ?? "",
      kind,
      ...(kind === "soap" ? { body: soapEnvelope("1.1"), soapVersion: "1.1" } : {}),
    },
  });
}

/* ── Hỏi trước khi đóng tab / cửa sổ còn request chưa lưu ── */

/** Mỗi tab request đăng ký: có thay đổi chưa lưu không + cách lưu (request mới → mở hộp chọn thư mục, Huỷ = false). */
interface TabCtl { name: () => string; dirty: () => boolean; save: () => Promise<boolean> }
const tabCtls = new Map<string, TabCtl>();

/** Hỏi Lưu / Không lưu / Huỷ cho từng tab chưa lưu; trả các tab được đóng (Huỷ → dừng cả loạt). */
async function askUnsaved(ids: string[]): Promise<string[]> {
  const ok: string[] = [];
  for (const id of ids) {
    const c = tabCtls.get(id);
    if (!c?.dirty()) { ok.push(id); continue; }
    useWorkbench.getState().focusTab(id);
    const a = await saveChangesDialog({ message: t("http.unsavedConfirm", { name: c.name() }) });
    if (a === "cancel") break;
    if (a === "save" && !(await c.save())) break;
    ok.push(id);
  }
  return ok;
}
setCloseGuard("http", askUnsaved);
setQuitGuard("http", async () => {
  const dirty = [...tabCtls].filter(([, c]) => c.dirty()).map(([id]) => id);
  return (await askUnsaved(dirty)).length === dirty.length;
});

/** Mở một request đã lưu trong collection thành tab làm việc (mang theo đủ headers/body + id đã lưu). */
function openSavedRequest(id: string, name: string, r: SavedReq) {
  // Request này đã mở ở một tab → chuyển sang tab đó (giữ nguyên chỗ đang sửa dở), không mở thêm tab trùng.
  const wb = useWorkbench.getState();
  const open = wb.apps.http?.tabs.find((t) => t.payload.savedId === id);
  if (open) return wb.focusTab(open.id);
  wb.openTab({
    id: `http:saved-${tabUid()}`,
    appId: "http",
    title: name,
    danger: isUnderProd(id) === true,
    payload: { method: r.method, url: r.url, headers: r.headers, body: r.body, insecure: r.insecure, savedId: id, auth: r.auth, preScript: r.preScript, script: r.script, extract: r.extract, kind: r.kind, gqlVars: r.gqlVars, soapVersion: r.soapVersion, soapAction: r.soapAction, examples: r.examples, mq: r.mq, grpc: r.grpc },
  });
}

/* ── Trạng thái một request (lưu localStorage theo tab để không mất khi đóng app) ── */

interface ReqState {
  method: string;
  url: string;
  headers: Header[];
  body: string;
  insecure: boolean;
  auth: Auth;
  preScript: string;
  script: string;
  extract: ExtractRule[];
  kind: ReqKind;
  gqlVars: string;
  soapVersion: SoapVersion;
  soapAction: string;
  /** Response mẫu cho Mock server. */
  examples: MockExample[];
  /** RabbitMQ / NATS / Kafka. */
  mq: MqOpts;
  /** gRPC: phương thức + nguồn mô tả (reflection / .proto). */
  grpc: GrpcOpts;
}

/**
 * Bản cũ lưu trạng thái từng tab vào localStorage `devkit.http.req.<id tab>` nhưng tab không được khôi phục khi mở lại app,
 * còn id tab đếm lại từ 1 → tab mới mở sau khi khởi động lại nạp nhầm nội dung tab cũ cùng id (dán curl, lưu, mở lại thì ra
 * request khác). Đã bỏ lưu theo tab; xoá các khoá sót lại.
 */
function purgeTabState() {
  try {
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const k = localStorage.key(i);
      if (k?.startsWith("devkit.http.req.")) localStorage.removeItem(k);
    }
  } catch {
    /* không có localStorage */
  }
}

/** Request đã lưu theo id (đọc thẳng localStorage collections — dùng khi mở lại từ "Gần đây" của launcher). */
function findSavedReq(id: string): ReqNode | null {
  const find = (nodes: TreeNode[]): ReqNode | null => {
    for (const n of nodes) {
      if (n.kind === "req" && n.id === id) return n;
      if (n.kind === "folder") { const r = find(n.children); if (r) return r; }
    }
    return null;
  };
  try { return find(JSON.parse(localStorage.getItem("devkit.http.collections") || "[]") as TreeNode[]); } catch { return null; }
}

function loadReq(tab: Tab): ReqState {
  // Mở lại từ "Gần đây" (payload.fromRecent): payload là bản chụp lúc mở tab → lấy bản ĐANG LƯU của request (đã sửa sau đó
  // thì không ra bản cũ / không bị coi là chưa lưu); request đã bị xoá thì dùng bản chụp.
  const saved = tab.payload.fromRecent && typeof tab.payload.savedId === "string" ? findSavedReq(tab.payload.savedId) : null;
  const p = saved ? { ...tab.payload, ...saved.req } : tab.payload;
  return withDefaults({
    method: String(p.method ?? "GET"),
    url: String(p.url ?? ""),
    headers: Array.isArray(p.headers) ? (p.headers as Header[]) : [],
    body: typeof p.body === "string" ? p.body : "",
    insecure: Boolean(p.insecure),
    auth: (p.auth as Auth) ?? undefined,
    preScript: typeof p.preScript === "string" ? p.preScript : "",
    script: typeof p.script === "string" ? p.script : "",
    extract: asRules(p.extract),
    kind: asKind(p.kind),
    gqlVars: typeof p.gqlVars === "string" ? p.gqlVars : "",
    soapVersion: p.soapVersion === "1.2" ? "1.2" : "1.1",
    soapAction: typeof p.soapAction === "string" ? p.soapAction : "",
    examples: asExamples(p.examples),
    mq: asMqOpts(p.mq),
    grpc: asGrpcOpts(p.grpc),
  });
}

/** Bù các trường mới cho request cũ (lưu trước khi có auth/script). */
function withDefaults(r: Partial<ReqState>): ReqState {
  return {
    method: r.method ?? "GET",
    url: r.url ?? "",
    headers: r.headers ?? [],
    body: r.body ?? "",
    insecure: Boolean(r.insecure),
    auth: r.auth ?? { ...NO_AUTH },
    preScript: r.preScript ?? "",
    script: r.script ?? "",
    extract: asRules(r.extract),
    kind: asKind(r.kind),
    gqlVars: r.gqlVars ?? "",
    soapVersion: r.soapVersion === "1.2" ? "1.2" : "1.1",
    soapAction: r.soapAction ?? "",
    examples: asExamples(r.examples),
    mq: asMqOpts(r.mq),
    grpc: asGrpcOpts(r.grpc),
  };
}

/** Request mới còn "trống" (đóng không cần hỏi): chưa có URL và thân rỗng / vẫn là envelope SOAP mặc định. */
function isBlankNew(r: ReqState): boolean {
  if (r.url.trim()) return false;
  const b = r.body.trim();
  return !b || (r.kind === "soap" && r.body === soapEnvelope(r.soapVersion));
}

/** Chuỗi so sánh của một request (đã bù mặc định, cố định thứ tự trường) — dùng cho dấu "chưa lưu". */
function reqSnapshot(r: Partial<ReqState>): string {
  const d = withDefaults(r);
  return JSON.stringify([d.method, d.url, d.headers, d.body, d.insecure, d.auth, d.preScript, d.script, d.extract, d.kind, d.gqlVars, d.soapVersion, d.soapAction, d.examples, isMqKind(d.kind) ? d.mq : null, d.kind === "grpc" ? d.grpc : null]);
}

/** Bản đã lưu trong collection (đọc thẳng cây hiện tại, không theo dõi); không còn node → null. */
function savedReqSnapshot(id: string): string | null {
  const find = (nodes: TreeNode[]): TreeNode | undefined => {
    for (const n of nodes) {
      if (n.id === id) return n;
      if (n.kind === "folder") { const f = find(n.children); if (f) return f; }
    }
    return undefined;
  };
  try {
    const raw = JSON.parse(localStorage.getItem("devkit.http.collections") || "[]");
    const n = Array.isArray(raw) ? find(raw as TreeNode[]) : undefined;
    return n && n.kind === "req" ? reqSnapshot(n.req as Partial<ReqState>) : null;
  } catch {
    return null;
  }
}

/* ── Chuyển lệnh curl đã tách thành request lưu được + tên gợi ý ── */

function toSaved(p: ParsedCurl): SavedReq {
  return { method: p.method, url: p.url, headers: p.headers, body: p.body ?? "", insecure: p.insecure, auth: { ...NO_AUTH }, preScript: "", script: "" };
}

/** Tên ngắn cho request: "GET /đường/dẫn" lấy từ URL. */
function reqName(p: ParsedCurl): string {
  let path = p.url;
  try {
    const u = new URL(/:\/\//.test(p.url) ? p.url : `https://${p.url}`);
    path = u.pathname + u.search || "/";
  } catch {
    /* URL lạ — giữ nguyên */
  }
  return `${p.method} ${path}`;
}

const baseName = (p: string) => p.replace(/[/\\]+$/, "").split(/[/\\]/).pop() || p;

/* ── Query params ↔ URL ── */

function parseQuery(url: string): { base: string; params: { k: string; v: string }[] } {
  const qi = url.indexOf("?");
  if (qi < 0) return { base: url, params: [] };
  const base = url.slice(0, qi);
  const params = url
    .slice(qi + 1)
    .split("&")
    .filter(Boolean)
    .map((p) => {
      const eq = p.indexOf("=");
      const dec = (s: string) => { try { return decodeURIComponent(s.replace(/\+/g, " ")); } catch { return s; } };
      return eq < 0 ? { k: dec(p), v: "" } : { k: dec(p.slice(0, eq)), v: dec(p.slice(eq + 1)) };
    });
  return { base, params };
}

function buildUrl(base: string, params: { k: string; v: string; on?: boolean }[]): string {
  const q = params
    .filter((p) => (p.on ?? true) && p.k)
    .map((p) => `${encodeURIComponent(p.k)}=${encodeURIComponent(p.v)}`)
    .join("&");
  return q ? `${base}?${q}` : base;
}

/* ── Copy as curl ── */

const sq = (s: string) => `'${s.replace(/'/g, "'\\''")}'`;

function toCurl(r: ReqState, savedId: string | null): string {
  const w = wireOf(r, (s) => s, false);
  const parts = [`curl -X ${w.method}`, sq(w.url)];
  for (const h of withAuth(w.headers, r.auth, effectiveVars(savedId))) parts.push(`-H ${sq(`${h.name}: ${h.value}`)}`);
  if (w.body) parts.push(`--data ${sq(w.body)}`);
  if (r.insecure) parts.push("-k");
  return parts.join(" \\\n  ");
}

/* ── Sidebar: collections (folder + request, import file/thư mục) ── */

/** Thêm các request từ 1 file curl vào `parent`. Nhiều lệnh → bọc trong 1 folder theo tên file. */
/** Import một file collection Postman → thư mục mới mang tên collection; biến collection thành biến của thư mục đó. */
function importPostmanText(text: string): string {
  const pm = parsePostman(text);
  return importTree(pm) + (pm.unsupportedBodies ? " " + t("http.importedPostmanMultipart", { n: pm.unsupportedBodies }) : "");
}

/** Import OpenAPI / Swagger (JSON hoặc YAML): thư mục theo tag, biến baseUrl/token… ở thư mục gốc, response mẫu thành ví dụ Mock. Nạp lười (gói yaml). */
async function importOpenApiText(text: string): Promise<string> {
  const { parseOpenApi } = await import("./openapi");
  const oa = parseOpenApi(text);
  return importTree(oa) + " " + t("http.importedOpenApiExamples", { n: oa.examples });
}

function importTree(pm: { name: string; nodes: PmNode[]; vars: Record<string, string>; total: number }): string {
  const root = addFolder(null, pm.name);
  const walk = (nodes: PmNode[], parent: string) => {
    for (const n of nodes) {
      if (n.kind === "folder") walk(n.children, addFolder(parent, n.name));
      else addRequest(parent, n.name, n.req);
    }
  };
  walk(pm.nodes, root);
  // Biến collection gắn vào thư mục gốc của collection (áp cho mọi request bên trong), không trộn vào biến chung.
  const added = Object.keys(pm.vars).length;
  for (const [k, v] of Object.entries(pm.vars)) setFolderVar(root, k, v);
  return t("http.importedPostman", { n: pm.total, name: pm.name })
    + (added ? t("http.importedPostmanVars", { n: added }) : "");
}

function importReqsInto(parent: string | null, reqs: ParsedCurl[], folderName: string) {
  if (reqs.length === 1) return void addRequest(parent, reqName(reqs[0]), toSaved(reqs[0]));
  const fid = addFolder(parent, folderName);
  for (const r of reqs) addRequest(fid, reqName(r), toSaved(r));
}

function Sidebar() {
  const tr = useT();
  const tree = useTree();
  const [msg, setMsg] = useState("");
  const [menu, setMenu] = useState<{ node: TreeNode; parent: string | null; x: number; y: number } | null>(null);
  /** Menu "Import" (gộp 3 kiểu import để thanh đầu sidebar chỉ còn các nút hay dùng). */
  const [importMenu, setImportMenu] = useState<{ x: number; y: number } | null>(null);
  const [newMenu, setNewMenu] = useState<{ x: number; y: number } | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [varsFolder, setVarsFolder] = useState<string | null>(null);
  const [dragId, setDragId] = useState<string | null>(null);
  const [sel, setSel] = useState<string | null>(null);
  /** Đang kéo file từ ngoài vào sidebar (hiện vùng thả). */
  const [fileOver, setFileOver] = useState(false);
  /** Ô lọc cây collection (theo tên / URL, bỏ dấu) — lọc phía UI, thư mục còn hàng khớp tự mở. */
  const [q, setQ] = useState("");
  const dq = useDeferredValue(q.trim());
  const shown = useMemo(() => filterTree(tree, dq), [tree, dq]);

  const importPostmanFile = async () => {
    setMsg("");
    try {
      const f = await openDialog({ multiple: false, title: tr("http.choosePostmanFile"), filters: [{ name: "Postman collection", extensions: ["json"] }] });
      if (typeof f !== "string") return;
      setMsg(importPostmanText(await readFile(f)));
    } catch (e) {
      setMsg(errText(e));
    }
  };

  const importOpenApiFile = async () => {
    setMsg("");
    try {
      const f = await openDialog({ multiple: false, title: tr("http.chooseOpenApiFile"), filters: [{ name: "OpenAPI / Swagger", extensions: ["json", "yaml", "yml"] }] });
      if (typeof f !== "string") return;
      setMsg(await importOpenApiText(await readFile(f)));
    } catch (e) {
      setMsg(errText(e));
    }
  };

  /** Kéo thả file vào sidebar: collection Postman (.json), đặc tả OpenAPI / Swagger hoặc file lệnh curl. */
  const importDropped = async (files: File[]) => {
    const notes: string[] = [];
    for (const file of files) {
      try {
        const text = await file.text();
        if (looksLikePostman(text)) { notes.push(importPostmanText(text)); continue; }
        if (/\b(openapi|swagger)\b/.test(text.slice(0, 4000))) {
          const { looksLikeOpenApi } = await import("./openapi");
          if (looksLikeOpenApi(text)) { notes.push(await importOpenApiText(text)); continue; }
        }
        const reqs = parseCurlFile(text);
        if (reqs.length) {
          importReqsInto(null, reqs, file.name);
          notes.push(tr("http.importedRequestsFrom", { reqsLength: reqs.length, p: file.name }));
        } else notes.push(tr("http.notCollectionOrCurl", { name: file.name }));
      } catch (e) {
        notes.push(`${file.name}: ${errText(e)}`);
      }
    }
    setMsg(notes.join("\n"));
  };
  const isFileDrag = (e: React.DragEvent) => Array.from(e.dataTransfer.types).includes("Files");

  /** Hành động của cây — ref ổn định để các dòng (memo) không vẽ lại khi Sidebar đổi state. */
  const treeApi = useRef<TreeApi>(null!);
  treeApi.current = {
    setEditing, setDragId, setSel, dragId, openVars: setVarsFolder,
    onMenu: (node, parent, e) => { e.preventDefault(); setMenu({ node, parent, x: e.clientX, y: e.clientY }); },
  };

  const importFile = async () => {
    setMsg("");
    try {
      const f = await openDialog({ multiple: false, title: tr("http.chooseAFileWithCurlCommands") });
      if (typeof f !== "string") return;
      const reqs = parseCurlFile(await readFile(f));
      if (!reqs.length) return setMsg(tr("http.noCurlCommandsFoundInThe"));
      importReqsInto(null, reqs, baseName(f));
      setMsg(tr("http.importedRequestsFrom", { reqsLength: reqs.length, p: baseName(f) }));
    } catch (e) {
      setMsg(errText(e));
    }
  };

  const importFolder = async () => {
    setMsg("");
    try {
      const dir = await openDialog({ directory: true, title: tr("http.chooseAFolderOfCommandFiles") });
      if (typeof dir !== "string") return;
      const files = await readDir(dir);
      let count = 0;
      const rootId = addFolder(null, baseName(dir));
      for (const file of files) {
        const reqs = parseCurlFile(file.content);
        if (!reqs.length) continue;
        const segs = file.name.split("/");
        const fileName = segs.pop() || file.name;
        let parent = rootId;
        for (const seg of segs) parent = ensureFolder(parent, seg); // dựng lại cây thư mục
        importReqsInto(parent, reqs, fileName);
        count += reqs.length;
      }
      setMsg(count ? tr("http.importedRequestsFrom2", { count, p: baseName(dir) }) : tr("http.noCurlCommandsFoundInThe2"));
    } catch (e) {
      setMsg(errText(e));
    }
  };

  return (
    <div
      className={`side-list fill${fileOver ? " file-drop" : ""}`}
      onDragOver={(e) => { if (isFileDrag(e)) { e.preventDefault(); e.dataTransfer.dropEffect = "copy"; setFileOver(true); } }}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setFileOver(false); }}
      onDrop={(e) => {
        if (!isFileDrag(e)) return;
        e.preventDefault();
        setFileOver(false);
        void importDropped(Array.from(e.dataTransfer.files));
      }}
    >
      {fileOver && <div className="file-drop-hint"><Download /> {tr("http.dropToImport")}</div>}
      <div className="side-head">
        <span>{tr("http.collectionsHead")}</span>
        <span className="side-actions">
          <button
            className="icon-btn"
            title={tr("http.newMenu")}
            aria-haspopup="menu"
            onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setNewMenu({ x: r.left, y: r.bottom + 2 }); }}
          ><Plus /></button>
          <button className="icon-btn" title={tr("http.newFolder")} onClick={() => setEditing(addFolder(null))}><FolderPlus /></button>
          <button
            className="icon-btn"
            title={tr("http.importMenu")}
            aria-haspopup="menu"
            onClick={(e) => { const r = e.currentTarget.getBoundingClientRect(); setImportMenu({ x: r.left, y: r.bottom + 2 }); }}
          ><Download /></button>
          <VarsButton />
          <VarHelpButton />
        </span>
      </div>
      {msg && (
        <div className="muted small pad http-msg" style={{ whiteSpace: "pre-line", display: "flex", gap: 6, alignItems: "flex-start" }}>
          <span className="grow" style={{ flex: 1, minWidth: 0 }}>{msg}</span>
          <button className="icon-btn" title={tr("http.dismiss")} onClick={() => setMsg("")}><X /></button>
        </div>
      )}
      {tree.length > 0 && (
        <div className="http-filter">
          <Search />
          <input
            value={q}
            placeholder={tr("http.filterTree")}
            aria-label={tr("http.filterTree")}
            spellCheck={false}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape" && q) { e.preventDefault(); e.stopPropagation(); setQ(""); }
              else if (e.key === "ArrowDown") {
                const row = e.currentTarget.closest(".side-list")?.querySelector<HTMLElement>(".tree .tree-row");
                if (row) { e.preventDefault(); row.focus(); }
              }
            }}
          />
          {dq && <span className="match-count">{tr("http.matchCount", { n: shown.matched, total: shown.total })}</span>}
          {q && <button className="icon-btn" title={tr("http.clearSearch")} aria-label={tr("http.clearSearch")} onClick={() => setQ("")}><X /></button>}
        </div>
      )}
      {dq && tree.length > 0 && shown.nodes.length === 0 && (
        <Empty size="sm" icon={<Search />} title={tr("http.noTreeMatch", { q: dq })} />
      )}
      {tree.length === 0 && (
        <Empty size="sm" icon={<Send />} title={tr("http.emptyTreeTitle")} hint={tr("http.emptyTreeHint")}
          action={<button onClick={() => setEditing(addFolder(null))}><FolderPlus />{tr("http.newFolder")}</button>} />
      )}
      <div
        className="tree"
        onKeyDown={(e) => { listNav(e, { row: ".tree-row" }); }}
        onDragOver={(e) => { if (dragId) { e.preventDefault(); e.dataTransfer.dropEffect = "move"; } }}
        onDrop={(e) => { if (dragId) { e.preventDefault(); moveNode(dragId, null, false); setDragId(null); } }}
      >
        {shown.nodes.map((n) => <TreeRow key={n.id} node={n} depth={0} parent={null} inProd={false} editing={editing} sel={sel} dragId={dragId} hl={dq} api={treeApi} />)}
      </div>
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          onClose={() => setMenu(null)}
          items={nodeMenu(menu.node, setEditing, setVarsFolder)}
        />
      )}
      {varsFolder && <FolderVarsModal folderId={varsFolder} onClose={() => setVarsFolder(null)} />}
      {newMenu && (
        <ContextMenu
          x={newMenu.x}
          y={newMenu.y}
          onClose={() => setNewMenu(null)}
          items={REQ_KINDS.map((k) => ({
            id: k, icon: KIND_ICON[k], label: tr(KIND_NEW[k]), hint: k === "http" ? "Ctrl+N" : undefined, action: () => newRequest({ kind: k }),
          }))}
        />
      )}
      {importMenu && (
        <ContextMenu
          x={importMenu.x}
          y={importMenu.y}
          onClose={() => setImportMenu(null)}
          items={[
            { id: "postman", icon: <PackageOpen />, label: tr("http.importPostman"), action: () => void importPostmanFile() },
            { id: "openapi", icon: <FileCode />, label: tr("http.importOpenApi"), action: () => void importOpenApiFile() },
            { id: "curl", icon: <FileInput />, label: tr("http.importCurlCommandFile"), action: () => void importFile() },
            { id: "folder", icon: <FolderInput />, label: tr("http.importAWholeFolderOfCommands"), action: () => void importFolder() },
          ]}
        />
      )}
    </div>
  );
}

function nodeMenu(node: TreeNode, setEditing: (id: string) => void, openVars: (id: string) => void): CtxItem[] {
  const items: CtxItem[] = [{ id: "rename", icon: <Pencil />, label: t("http.rename"), action: () => setEditing(node.id) }];
  if (node.kind === "folder") {
    items.push(
      { id: "newReqHere", icon: <Plus />, label: t("http.newRequestHere"), action: () => setEditing(addRequestHere(node.id, "http")) },
      ...OTHER_KINDS.map((k): CtxItem => ({
        id: `new-${k}`, icon: KIND_ICON[k], label: t("http.newKindHere", { kind: KIND_LABEL[k] }), action: () => setEditing(addRequestHere(node.id, k)),
      })),
      { id: "newFolderHere", icon: <FolderPlus />, label: t("http.subfolder"), action: () => setEditing(addFolder(node.id)) },
      { id: "vars", icon: <KeyRound />, label: t("http.folderVariables"), action: () => openVars(node.id) },
      { id: "run", icon: <ListChecks />, label: t("http.runFolderMenu"), action: () => openRunnerTab(node.id, node.name) },
      { id: "mock", icon: <Radio />, label: t("http.mockServerMenu"), action: () => openMockTab(node.id, node.name) },
      { id: "s-env", sep: true },
      ...ENVS.map((env): CtxItem => ({
        id: `env-${env}`,
        icon: folderEnv(node) === env ? <Check /> : <ShieldAlert />,
        label: t("http.markEnv", { env: env.toUpperCase() }),
        action: () => setFolderEnv(node.id, env),
      })),
      ...(folderEnv(node) ? [{ id: "env-none", icon: <X />, label: t("http.clearEnv"), action: () => setFolderEnv(node.id, undefined) }] : []),
    );
  } else {
    items.push({ id: "open", icon: <Send />, label: t("http.openRequest"), action: () => openSavedRequest(node.id, node.name, node.req) });
  }
  items.push({ id: "s", sep: true }, {
    id: "del", icon: <Trash2 />, label: t("http.delete"), danger: true,
    action: () => confirmRemove(node),
  });
  return items;
}

/** Xoá folder/request (hỏi trước) — dùng chung cho menu chuột phải và phím Delete. */
function confirmRemove(node: TreeNode) {
  void confirmDialog({ message: t(node.kind === "folder" ? "http.deleteFolderNamed" : "http.deleteNodeNamed", { name: node.name }) }).then((ok) => ok && removeNode(node.id));
}

/** Tạo một request rỗng trong folder và trả id để đổi tên ngay. */
function addRequestHere(folderId: string, kind: ReqKind): string {
  if (kind === "http") return addRequest(folderId, "GET /", { method: "GET", url: "", headers: [], body: "", insecure: false });
  return addRequest(folderId, `${KIND_BADGE[kind]} /`, {
    method: kind === "ws" ? "GET" : "POST", url: "", headers: [], insecure: false, kind,
    body: kind === "soap" ? soapEnvelope("1.1") : "",
    ...(kind === "soap" ? { soapVersion: "1.1" as const } : {}),
  });
}

/** Nút biến môi trường: tự theo dõi store biến → sửa biến không vẽ lại cả cây collection. */
function VarsButton() {
  const tr = useT();
  const vars = useVars();
  const [open, setOpen] = useState(false);
  const n = Object.keys(vars).length;
  return (
    <>
      <button className="icon-btn" title={`${tr("http.environmentVariables")}${n ? ` (${n})` : ""}`} onClick={() => setOpen(true)}><KeyRound /></button>
      {open && <VarsModal onClose={() => setOpen(false)} />}
    </>
  );
}

interface TreeApi {
  setEditing: (id: string | null) => void;
  setDragId: (id: string | null) => void;
  setSel: (id: string | null) => void;
  /** Node đang kéo (đọc trong handler, không cần vẽ lại dòng). */
  dragId: string | null;
  onMenu: (node: TreeNode, parent: string | null, e: React.MouseEvent) => void;
  /** Mở modal biến của thư mục. */
  openVars: (id: string) => void;
}

/** Thuộc tính kéo-thả của một dòng: thả lên folder = vào trong; thả lên request = chèn trước nó. */
function dndProps(node: TreeNode, into: boolean, isEditing: boolean, api: { current: TreeApi }) {
  return {
    draggable: !isEditing,
    onDragStart: (e: React.DragEvent) => { e.stopPropagation(); api.current.setDragId(node.id); e.dataTransfer.effectAllowed = "move"; },
    onDragEnd: () => api.current.setDragId(null),
    onDragOver: (e: React.DragEvent) => { const d = api.current.dragId; if (d) { e.preventDefault(); e.dataTransfer.dropEffect = "move"; if (d !== node.id) e.currentTarget.classList.add(into ? "drop-into" : "drop-before"); } },
    onDragLeave: (e: React.DragEvent) => e.currentTarget.classList.remove("drop-into", "drop-before"),
    onDrop: (e: React.DragEvent) => {
      e.preventDefault(); e.stopPropagation();
      e.currentTarget.classList.remove("drop-into", "drop-before");
      const d = api.current.dragId;
      if (d) { moveNode(d, node.id, into); api.current.setDragId(null); }
    },
  };
}

function TreeName({ node, isEditing, hl, api }: { node: TreeNode; isEditing: boolean; hl?: string; api: { current: TreeApi } }) {
  return isEditing ? (
    <input
      autoFocus
      className="tree-rename"
      defaultValue={node.name}
      onFocus={(e) => e.currentTarget.select()}
      onBlur={(e) => { renameNode(node.id, e.target.value.trim() || node.name); api.current.setEditing(null); }}
      onKeyDown={(e) => {
        if (e.key === "Enter") e.currentTarget.blur();
        if (e.key === "Escape") api.current.setEditing(null);
      }}
      onClick={(e) => e.stopPropagation()}
    />
  ) : (
    <span className="grow ellipsis"><Hl text={node.name} q={hl} /></span>
  );
}

/** Dòng folder (memo): nhận id đang sửa/chọn/kéo để truyền xuống con; dòng request chỉ nhận cờ boolean. */
const TreeRow = memo(function TreeRow({
  node, depth, parent, inProd, editing, sel, dragId, hl, api,
}: {
  node: TreeNode;
  depth: number;
  parent: string | null;
  /** Nằm trong thư mục PROD (kế thừa từ thư mục cha) → hàng tô nền đỏ nhạt như hàng PROD ở sidebar các app khác. */
  inProd: boolean;
  editing: string | null;
  sel: string | null;
  dragId: string | null;
  /** Chữ ô lọc để tô phần khớp (chuỗi → memo so được). */
  hl: string;
  api: { current: TreeApi };
}) {
  const tr = useT();
  if (node.kind === "req") {
    return <ReqRow node={node} depth={depth} parent={parent} prod={inProd} isEditing={editing === node.id} isSel={sel === node.id} isDragging={dragId === node.id} hl={hl} api={api} />;
  }
  const isEditing = editing === node.id;
  const prod = inProd || !!node.prod;
  return (
    <>
      <div
        className={`tree-row ${prod ? "prod" : ""} ${dragId === node.id ? "dragging" : ""}`}
        style={{ paddingLeft: 8 + depth * 14 }}
        tabIndex={0}
        {...dndProps(node, true, isEditing, api)}
        onClick={() => toggleFolder(node.id)}
        onKeyDown={(e) => {
          if (isEditing) return;
          rowKey(e, {
            F2: () => api.current.setEditing(node.id),
            Enter: () => toggleFolder(node.id),
            " ": () => toggleFolder(node.id),
            ArrowLeft: () => { if (node.open) toggleFolder(node.id); },
            ArrowRight: () => { if (!node.open) toggleFolder(node.id); },
            Delete: () => confirmRemove(node),
          });
        }}
        onContextMenu={(e) => api.current.onMenu(node, parent, e)}
      >
        <span className="tree-caret">{node.open ? <ChevronDown /> : <ChevronRight />}</span>
        <span className="tree-icon">{node.open ? <FolderOpen /> : <Folder />}</span>
        <TreeName node={node} isEditing={isEditing} hl={hl} api={api} />
        {(() => { const n = Object.keys(node.vars ?? {}).length; return n ? (
          <button className="icon-btn folder-vars" title={tr("http.folderVarsCount", { n })} onClick={(e) => { e.stopPropagation(); api.current.openVars(node.id); }}><KeyRound /><span>{n}</span></button>
        ) : null; })()}
        {node.mock && <MockTag folderId={node.id} name={node.name} />}
        {(() => { const env = folderEnv(node); return env ? <EnvTag env={env} /> : null; })()}
      </div>
      {node.open &&
        node.children.map((c) => (
          <TreeRow key={c.id} node={c} depth={depth + 1} parent={node.id} inProd={prod} editing={editing} sel={sel} dragId={dragId} hl={hl} api={api} />
        ))}
    </>
  );
});

/** Dòng request (memo, props nguyên thuỷ): đổi chọn / kéo chỉ vẽ lại dòng liên quan. */
const ReqRow = memo(function ReqRow({ node, depth, parent, prod, isEditing, isSel, isDragging, hl, api }: {
  node: ReqNode;
  depth: number;
  parent: string | null;
  prod: boolean;
  isEditing: boolean;
  isSel: boolean;
  isDragging: boolean;
  hl: string;
  api: { current: TreeApi };
}) {
  return (
    <div
      className={`tree-row req ${prod ? "prod" : ""} ${isSel ? "sel" : ""} ${isDragging ? "dragging" : ""}`}
      style={{ paddingLeft: 8 + depth * 14 }}
      tabIndex={0}
      {...dndProps(node, false, isEditing, api)}
      onClick={() => !isEditing && api.current.setSel(node.id)}
      onDoubleClick={() => !isEditing && openSavedRequest(node.id, node.name, node.req)}
      onKeyDown={(e) => {
        if (isEditing) return;
        rowKey(e, {
          F2: () => api.current.setEditing(node.id),
          Enter: () => { api.current.setSel(node.id); openSavedRequest(node.id, node.name, node.req); },
          Delete: () => confirmRemove(node),
        });
      }}
      onContextMenu={(e) => { api.current.setSel(node.id); api.current.onMenu(node, parent, e); }}
      title={node.req.url}
    >
      <span className={`method m-${badgeOf(asKind(node.req.kind), node.req.method)}`}>{badgeOf(asKind(node.req.kind), node.req.method)}</span>
      <TreeName node={node} isEditing={isEditing} hl={hl} api={api} />
    </div>
  );
});

/** Dropdown tự vẽ (hover đẹp như bên Git) thay cho <select> native. */
function SelectPicker({
  value, options, onPick, title, filter, className = "picker-field",
}: {
  value: string;
  options: { id: string; label: string; className?: string }[];
  onPick: (id: string) => void;
  title?: string;
  filter?: string;
  /** Class bọc để chỉnh bề rộng (mặc định full-width trong form). */
  className?: string;
}) {
  const current = options.find((o) => o.id === value);
  return (
    <div className={className}>
      <Picker
        title={title}
        filterPlaceholder={filter ?? t("http.filter")}
        label={<span className={`ellipsis ${current?.className ?? ""}`}>{current?.label ?? t("http.choose")}</span>}
        items={options.map((o) => ({ id: o.id, label: o.label, selected: o.id === value, className: o.className }))}
        onPick={onPick}
      />
    </div>
  );
}

/* ── Tab Auth: Bearer / Basic / API key, hỗ trợ {{biến}} ── */

function AuthEditor({ auth, onChange }: { auth: Auth; onChange: (a: Auth) => void }) {
  const tr = useT();
  const AUTH_TYPES = [
    { id: "none", label: tr("http.none") },
    { id: "bearer", label: "Bearer Token" },
    { id: "basic", label: "Basic Auth" },
    { id: "apikey", label: "API Key (header)" },
  ];
  const set = (p: Partial<Auth>) => onChange({ ...auth, ...p });
  return (
    <div className="form auth-editor">
      <div className="field">
        <span className="field-cap">{tr("http.authType")}</span>
        <SelectPicker value={auth.type} options={AUTH_TYPES} onPick={(id) => set({ type: id as Auth["type"] })} title={tr("http.authType")} />
      </div>
      {auth.type === "bearer" && (
        <label>Token<VarField value={auth.token} placeholder={tr("http.tokenOr")} onChange={(v) => set({ token: v })} /></label>
      )}
      {auth.type === "basic" && (
        <div className="form-row">
          <label className="grow">{tr("http.username")}<VarField value={auth.username} onChange={(v) => set({ username: v })} /></label>
          <label className="grow">{tr("http.password")}<input type="password" value={auth.password} onChange={(e) => set({ password: e.target.value })} /></label>
        </div>
      )}
      {auth.type === "apikey" && (
        <div className="form-row">
          <label className="grow">{tr("http.headerName")}<VarField value={auth.key} placeholder="X-API-Key" onChange={(v) => set({ key: v })} /></label>
          <label className="grow">{tr("http.value")}<VarField value={auth.value} placeholder="{{apiKey}}" onChange={(v) => set({ value: v })} /></label>
        </div>
      )}
      {auth.type !== "none" && (
        <div className="muted small">{tr("http.theAuthHeaderIsInsertedWhen")} <span className="mono">{"{{name}}"}</span> {tr("http.variablesVarsButtonInSidebar")}</div>
      )}
    </div>
  );
}

/* ── Modal biến môi trường ── */

function VarsModal({ onClose }: { onClose: () => void }) {
  const tr = useT();
  const vars = useVars();
  const rows = Object.entries(vars);
  const [k, setK] = useState("");
  const [v, setV] = useState("");
  const add = () => { if (k.trim()) { setVar(k.trim(), v); setK(""); setV(""); } };
  return (
    <Modal title={<><KeyRound /> {tr("http.environmentVariables2")}</>} width={520} onClose={onClose}>
      <div className="form save-form">
        <div className="muted small">{tr("http.use")} <span className="mono">{"{{name}}"}</span> {tr("http.inUrlHeaderBodyAuthScripts")} <span className="mono">setVar</span>.</div>
        {rows.length === 0 && <div className="muted small">{tr("http.noVariablesYet")}</div>}
        {rows.map(([name, val]) => (
          <div className="var-row" key={name}>
            <span className="mono var-k ellipsis" title={name}>{name}</span>
            <input value={val} onChange={(e) => setVar(name, e.target.value)} />
            <button className="icon-btn danger" title={tr("http.delete")} onClick={() => void confirmDialog({ message: tr("http.deleteVarConfirm", { name }) }).then((ok) => ok && removeVar(name))}><Trash2 /></button>
          </div>
        ))}
        <div className="var-row">
          <input placeholder={tr("http.variableName")} value={k} onChange={(e) => setK(e.target.value)} onKeyDown={(e) => e.key === "Enter" && add()} />
          <input placeholder={tr("http.value2")} value={v} onChange={(e) => setV(e.target.value)} onKeyDown={(e) => e.key === "Enter" && add()} />
          <button className="primary" disabled={!k.trim()} onClick={add}><Plus />{tr("http.add")}</button>
        </div>
      </div>
    </Modal>
  );
}

/** Biến của một thư mục: sửa biến riêng + xem biến kế thừa (thư mục cha, biến chung 🔑) đang áp cho request bên trong. */
function FolderVarsModal({ folderId, onClose }: { folderId: string; onClose: () => void }) {
  const tr = useT();
  useTree(); // vẽ lại khi cây đổi
  const global = useVars();
  const env = activeEnv(useEnvs());
  const [k, setK] = useState("");
  const [v, setV] = useState("");
  const chain = folderChain(folderId);
  const folder = chain?.[chain.length - 1] as FolderNode | undefined;
  useEffect(() => { if (!folder) onClose(); }, [folder, onClose]);
  if (!folder) return null;
  const own = folder.vars ?? {};
  // Kế thừa: biến chung rồi thư mục cha (gần hơn đè), bỏ biến thư mục này đã đè.
  const inherited = new Map<string, { val: string; from: string }>();
  for (const [n, val] of Object.entries(global)) inherited.set(n, { val, from: tr("http.globalVars") });
  if (env) for (const [n, val] of Object.entries(env.vars)) inherited.set(n, { val, from: tr("http.varFromEnv", { name: env.name || tr("http.unnamedEnv") }) });
  for (const f of chain!.slice(0, -1)) for (const [n, val] of Object.entries(f.vars ?? {})) inherited.set(n, { val, from: f.name });
  for (const n of Object.keys(own)) inherited.delete(n);
  const add = () => { if (k.trim()) { setFolderVar(folder.id, k.trim(), v); setK(""); setV(""); } };
  return (
    <Modal title={<><KeyRound /> {tr("http.folderVarsTitle", { name: folder.name })}</>} width={560} onClose={onClose}>
      <div className="form save-form">
        <div className="muted small">{tr("http.folderVarsHint")}</div>
        {Object.keys(own).length === 0 && <div className="muted small">{tr("http.noVariablesYet")}</div>}
        {Object.entries(own).map(([name, val]) => (
          <div className="var-row" key={name}>
            <span className="mono var-k ellipsis" title={name}>{name}</span>
            <input value={val} onChange={(e) => setFolderVar(folder.id, name, e.target.value)} />
            <button className="icon-btn danger" title={tr("http.delete")} onClick={() => void confirmDialog({ message: tr("http.deleteVarConfirm", { name }) }).then((ok) => ok && setFolderVar(folder.id, name, null))}><Trash2 /></button>
          </div>
        ))}
        <div className="var-row">
          <input placeholder={tr("http.variableName")} value={k} onChange={(e) => setK(e.target.value)} onKeyDown={(e) => e.key === "Enter" && add()} />
          <input placeholder={tr("http.value2")} value={v} onChange={(e) => setV(e.target.value)} onKeyDown={(e) => e.key === "Enter" && add()} />
          <button className="primary" disabled={!k.trim()} onClick={add}><Plus />{tr("http.add")}</button>
        </div>
        {inherited.size > 0 && (
          <>
            <div className="pane-title var-section">{tr("http.inheritedVars")}</div>
            {[...inherited].map(([name, { val, from }]) => (
              <div className="var-row inherited" key={name}>
                <span className="mono var-k ellipsis" title={name}>{name}</span>
                <span className="mono var-v ellipsis" title={val}>{val}</span>
                <span className="muted small var-from ellipsis" title={from}>{from}</span>
              </div>
            ))}
          </>
        )}
      </div>
    </Modal>
  );
}

/** Tab Vars: bảng "tên biến ← nguồn" lưu biến từ response sau mỗi lần gửi, không cần viết script. */
function ExtractEditor({ rules, onChange, msg, hasFolder, hasEnv }: {
  rules: ExtractRule[];
  onChange: (r: ExtractRule[]) => void;
  msg: { ok: boolean; message: string } | null;
  hasFolder: boolean;
  hasEnv: boolean;
}) {
  const tr = useT();
  const FROM = [
    { id: "json", label: tr("http.fromJson") },
    { id: "header", label: tr("http.fromHeader") },
    { id: "status", label: tr("http.fromStatus") },
  ];
  const SCOPE = [
    { id: "global", label: tr("http.globalVars") },
    { id: "folder", label: tr("http.scopeFolder") },
    { id: "env", label: tr("http.scopeEnv") },
  ];
  const set = (i: number, p: Partial<ExtractRule>) => onChange(rules.map((r, j) => (j === i ? { ...r, ...p } : r)));
  return (
    <div className="kv extract">
      <div className="muted small extract-help">{rich(tr("http.extractHelpRich"), { ex: <span className="mono">data.token</span>, ex2: <span className="mono">items[0].id</span>, use: <span className="mono">{"{{token}}"}</span> })} <VarHelpButton label /></div>
      {rules.map((r, i) => (
        <div className="extract-row" key={i}>
          <input type="checkbox" checked={r.on} title={tr("http.onOff")} onChange={(e) => set(i, { on: e.target.checked })} />
          <input className="mono" value={r.name} placeholder={tr("http.variableName")} onChange={(e) => set(i, { name: e.target.value })} />
          <SelectPicker value={r.from} options={FROM} onPick={(id) => set(i, { from: id as ExtractRule["from"] })} title={tr("http.extractFrom")} className="extract-pick" />
          <input
            className="mono"
            value={r.from === "status" ? "" : r.path}
            disabled={r.from === "status"}
            placeholder={r.from === "header" ? tr("http.headerName") : r.from === "json" ? "data.token" : ""}
            onChange={(e) => set(i, { path: e.target.value })}
          />
          <SelectPicker value={r.scope} options={SCOPE} onPick={(id) => set(i, { scope: id as ExtractRule["scope"] })} title={r.scope === "env" && !hasEnv ? tr("http.varsNoEnv") : r.scope === "folder" && !hasFolder ? tr("http.varsNoFolder") : tr("http.extractScope")} className="extract-pick" />
          <button className="icon-btn danger" title={tr("http.delete")} onClick={() => onChange(rules.filter((_, j) => j !== i))}><X /></button>
        </div>
      ))}
      <button className="kv-add" onClick={() => onChange([...rules, newRule()])}><Plus /> {tr("http.addExtract")}</button>
      {msg && <div className={`script-msg ${msg.ok ? "" : "warn-text"}`}>{msg.ok ? <Check /> : <TriangleAlert />} {msg.message}</div>}
    </div>
  );
}

/* ── Tab params: đồng bộ với query của URL ── */

function ParamsEditor({ url, onUrl }: { url: string; onUrl: (u: string) => void }) {
  const tr = useT();
  const { base, params } = parseQuery(url);
  const [rows, setRows] = useState<{ k: string; v: string; on: boolean }[]>(() => params.map((p) => ({ ...p, on: true })));
  const lastBuilt = useRef(url);

  // URL đổi từ bên ngoài (gõ tay / dán curl) → nạp lại bảng.
  useEffect(() => {
    if (url !== lastBuilt.current) {
      setRows(parseQuery(url).params.map((p) => ({ ...p, on: true })));
      lastBuilt.current = url;
    }
  }, [url]);

  const apply = (next: { k: string; v: string; on: boolean }[]) => {
    setRows(next);
    const built = buildUrl(base, next);
    lastBuilt.current = built;
    onUrl(built);
  };
  const set = (i: number, patch: Partial<{ k: string; v: string; on: boolean }>) =>
    apply(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)));

  return (
    <div className="kv">
      {rows.map((r, i) => (
        <div className="kv-row" key={i}>
          <input type="checkbox" checked={r.on} title={tr("http.onOff")} onChange={(e) => set(i, { on: e.target.checked })} />
          <VarField className="kv-k" value={r.k} placeholder={tr("http.param")} onChange={(v) => set(i, { k: v })} />
          <VarField className="kv-v" value={r.v} placeholder={tr("http.value")} onChange={(v) => set(i, { v })} />
          <button className="icon-btn danger" title={tr("http.delete")} onClick={() => apply(rows.filter((_, j) => j !== i))}><X /></button>
        </div>
      ))}
      <button className="kv-add" onClick={() => apply([...rows, { k: "", v: "", on: true }])}><Plus /> {tr("http.addParam")}</button>
    </div>
  );
}

const REQ_TABS = ["Params", "Headers", "Auth", "Body", "Vars", "Script", "Query", "Message", "Mock", "Options"] as const;
type ReqTab = (typeof REQ_TABS)[number];
/** Tab con theo kiểu request (GraphQL: Query thay Params+Body; WebSocket: tin soạn sẵn + header kết nối). */
const TABS_OF: Record<ReqKind, ReqTab[]> = {
  http: ["Params", "Headers", "Auth", "Body", "Vars", "Script", "Mock"],
  graphql: ["Query", "Headers", "Auth", "Vars", "Script", "Mock"],
  soap: ["Body", "Headers", "Auth", "Vars", "Script", "Mock"],
  ws: ["Message", "Headers", "Auth"],
  grpc: ["Message", "Headers", "Auth", "Vars", "Script", "Options"],
  amqp: ["Message", "Headers", "Options"],
  nats: ["Message", "Headers", "Options"],
  kafka: ["Message", "Headers", "Options"],
};
const RES_TABS = ["Body", "Headers"] as const;
/** Nhãn hiển thị của tab (id tab giữ tiếng Anh vì dùng làm state). */
const TAB_LABEL = {
  Params: "http.tabParams", Headers: "http.tabHeaders", Auth: "http.tabAuth", Body: "http.tabBody", Vars: "http.tabVars", Script: "http.tabScript",
  Query: "http.tabQuery", Message: "http.tabMessage", Mock: "http.tabMock", Options: "http.tabOptions",
} as const satisfies Record<(typeof REQ_TABS)[number] | (typeof RES_TABS)[number], TKey>;

/** Nút chèn mẫu script (chèn tại con trỏ; dòng đang có chữ → chèn thành dòng mới). Mã giữ nguyên, nhãn dịch. */
const SNIPPETS: Record<"pre" | "post", { label: TKey; code: string }[]> = {
  pre: [
    { label: "http.snipTimestamp", code: 'setVar("ts", String(Math.floor(Date.now() / 1000)));' },
    { label: "http.snipUuid", code: 'setVar("requestId", pm.variables.replaceIn("{{$guid}}"));' },
    { label: "http.snipReadVar", code: 'const baseUrl = getVar("baseUrl");' },
  ],
  post: [
    { label: "http.snipSaveToken", code: 'setVar("token", json.token);' },
    { label: "http.snipStatus200", code: 'pm.test("status 200", () => pm.response.to.have.status(200));' },
    { label: "http.snipSaveIdFolder", code: 'setFolderVar("id", json.id);' },
  ],
};

function fmtSize(n: number) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(2)} MB`;
}

/** Chiều cao mặc định phần request (Params/Headers/Body/Script…); phần response chiếm phần còn lại. */
const REQ_H = 300;

/** Bắt phím trong vùng request: Ctrl+Enter gửi từ mọi ô (kể cả ô soạn Body/Script); bỏ qua khi đang trong hộp thoại. */
function isModEnter(e: React.KeyboardEvent) {
  return (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key === "Enter" && !(e.target as HTMLElement).closest?.(".modal");
}

/** Menu ⋯ ở thanh gửi: timeout, bỏ kiểm TLS, Copy curl, nhân bản request (có ô nhập nên không dùng ContextMenu). */
function MoreMenu({ timeoutSecs, onTimeout, insecure, onInsecure, onCopyCurl, onDuplicate }: {
  timeoutSecs: number;
  onTimeout: (s: number) => void;
  insecure: boolean;
  onInsecure: (v: boolean) => void;
  onCopyCurl?: () => void;
  onDuplicate: () => void;
}) {
  const tr = useT();
  const btn = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ x: number; y: number } | null>(null);
  useEffect(() => {
    if (!pos) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!pop.current?.contains(t) && !btn.current?.contains(t)) setPos(null);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { e.stopPropagation(); setPos(null); btn.current?.focus(); } };
    window.addEventListener("mousedown", onDown, true);
    window.addEventListener("keydown", onKey, true);
    const onResize = () => setPos(null);
    window.addEventListener("resize", onResize);
    return () => { window.removeEventListener("mousedown", onDown, true); window.removeEventListener("keydown", onKey, true); window.removeEventListener("resize", onResize); };
  }, [pos]);
  const act = (f: () => void) => () => { setPos(null); f(); };
  const W = 290;
  return (
    <>
      <button
        ref={btn}
        className={`more-btn ${pos ? "on" : ""}`}
        title={tr("http.moreOptions")}
        aria-label={tr("http.moreOptions")}
        aria-haspopup="menu"
        aria-expanded={!!pos}
        onClick={() => { if (pos) return setPos(null); const r = btn.current!.getBoundingClientRect(); setPos({ x: Math.max(4, r.right - W), y: r.bottom + 4 }); }}
      ><Ellipsis /></button>
      {pos && createPortal(
        <div ref={pop} className="ctx http-more" role="menu" style={{ left: pos.x, top: pos.y, width: W }} onMouseDown={(e) => e.stopPropagation()}>
          <label className="ctx-item http-more-row" title={tr("http.timeoutTitle")}>
            <span className="ctx-icon"><Timer /></span>
            <span className="grow">{tr("http.timeout")}</span>
            <input type="number" min={0} value={timeoutSecs} autoFocus onChange={(e) => onTimeout(Math.max(0, Number(e.target.value) || 0))} />
            <span className="muted small">{tr("http.seconds")}</span>
          </label>
          <label className="ctx-item http-more-row" title={tr("http.skipTlsCertificateCheckDevSelf")}>
            <span className="ctx-icon"><ShieldOff /></span>
            <span className="grow">{tr("http.skipTlsLong")}</span>
            <input type="checkbox" checked={insecure} onChange={(e) => onInsecure(e.target.checked)} />
          </label>
          <div className="ctx-sep" role="separator" />
          {onCopyCurl && <div className="ctx-item" role="menuitem" onClick={act(onCopyCurl)}><span className="ctx-icon"><SquareTerminal /></span><span className="grow">{tr("http.copyAsCurl")}</span></div>}
          <div className="ctx-item" role="menuitem" onClick={act(onDuplicate)}><span className="ctx-icon"><CopyPlus /></span><span className="grow">{tr("http.duplicateRequest")}</span></div>
        </div>,
        document.body,
      )}
    </>
  );
}

/** Chọn environment đang dùng (dùng chung mọi tab) + mở hộp quản lý. */
function EnvButton() {
  const tr = useT();
  const s = useEnvs();
  const env = activeEnv(s);
  const [manage, setManage] = useState(false);
  return (
    <div className={`env-pick ${env?.kind === "prod" ? "prod" : ""}`}>
      <Picker width="fixed"
        title={tr("http.environment")}
        filterPlaceholder={tr("http.filter")}
        label={env
          ? <span className="env-pick-label"><EnvTag env={env.kind} /><span className="ellipsis">{env.name || tr("http.unnamedEnv")}</span></span>
          : <span className="env-pick-label muted"><Layers /><span className="ellipsis">{tr("http.noEnvironment")}</span></span>}
        items={[
          { id: "", label: tr("http.noEnvironment"), selected: !env },
          ...s.list.map((e) => ({ id: e.id, label: e.name || tr("http.unnamedEnv"), hint: e.kind.toUpperCase(), selected: e.id === s.active })),
          { id: "__manage", label: tr("http.manageEnvironments"), icon: <Settings2 /> },
        ]}
        onPick={(id) => (id === "__manage" ? setManage(true) : setActiveEnv(id || null))}
      />
      {manage && <EnvModal onClose={() => setManage(false)} />}
    </div>
  );
}

/** Quản lý environment: danh sách bên trái, sửa tên / mức DEV-STAGING-PROD / biến của environment đang chọn bên phải. */
function EnvModal({ onClose }: { onClose: () => void }) {
  const tr = useT();
  const s = useEnvs();
  const [selId, setSelId] = useState<string | null>(() => s.active ?? s.list[0]?.id ?? null);
  const sel = s.list.find((e) => e.id === selId) ?? null;
  const [k, setK] = useState("");
  const [v, setV] = useState("");
  const add = () => { if (sel && k.trim()) { setEnvVar(sel.id, k.trim(), v); setK(""); setV(""); } };
  const create = () => setSelId(addEnv(tr("http.newEnvName", { n: s.list.length + 1 }), "dev"));
  return (
    <Modal title={<><Layers /> {tr("http.environments")}</>} width={760} onClose={onClose}>
      <div className="env-modal">
        <div className="env-list">
          {s.list.map((e) => (
            <div
              key={e.id}
              className={`side-item ${e.id === selId ? "sel" : ""} ${e.kind === "prod" ? "prod" : ""}`}
              tabIndex={0}
              onClick={() => setSelId(e.id)}
              onKeyDown={(ev) => rowKey(ev, { Enter: () => setSelId(e.id) })}
            >
              <span className="grow ellipsis">{e.name || tr("http.unnamedEnv")}</span>
              {e.id === s.active && <Check className="env-active" />}
              <EnvTag env={e.kind} />
            </div>
          ))}
          {s.list.length === 0 && <div className="muted small pad">{tr("http.noEnvsYet")}</div>}
          <button className="kv-add env-add" onClick={create}><Plus /> {tr("http.addEnvironment")}</button>
        </div>
        <div className="form save-form env-edit">
          {!sel ? <div className="muted small">{tr("http.envHint")}</div> : (
            <>
              <div className="form-row">
                <label className="grow">{tr("http.name")}<input value={sel.name} onChange={(e) => updateEnv(sel.id, { name: e.target.value })} /></label>
                <div className="field env-kind">
                  <span className="field-cap">{tr("http.envKind")}</span>
                  <EnvPicker value={sel.kind} onPick={(kind) => updateEnv(sel.id, { kind })} />
                </div>
              </div>
              <div className="muted small">{tr("http.envHint")}</div>
              {Object.keys(sel.vars).length === 0 && <div className="muted small">{tr("http.noVariablesYet")}</div>}
              {Object.entries(sel.vars).map(([name, val]) => (
                <div className="var-row" key={name}>
                  <span className="mono var-k ellipsis" title={name}>{name}</span>
                  <input value={val} onChange={(e) => setEnvVar(sel.id, name, e.target.value)} />
                  <button className="icon-btn danger" title={tr("http.delete")} onClick={() => void confirmDialog({ message: tr("http.deleteVarConfirm", { name }) }).then((ok) => ok && setEnvVar(sel.id, name, null))}><Trash2 /></button>
                </div>
              ))}
              <div className="var-row">
                <input placeholder={tr("http.variableName")} value={k} onChange={(e) => setK(e.target.value)} onKeyDown={(e) => e.key === "Enter" && add()} />
                <input placeholder={tr("http.value2")} value={v} onChange={(e) => setV(e.target.value)} onKeyDown={(e) => e.key === "Enter" && add()} />
                <button disabled={!k.trim()} onClick={add}><Plus />{tr("http.add")}</button>
              </div>
              <div className="toolbar env-foot">
                <span className="grow" />
                <button className="danger" onClick={() => void confirmDialog({ message: tr("http.deleteEnvConfirm", { name: sel.name }) }).then((ok) => { if (ok) { removeEnv(sel.id); setSelId(null); } })}><Trash2 />{tr("http.delete")}</button>
                <button onClick={onClose}><X />{tr("http.close")}</button>
                <button className="primary" disabled={s.active === sel.id} onClick={() => setActiveEnv(sel.id)}><Check />{tr("http.useEnvironment")}</button>
              </div>
            </>
          )}
        </div>
      </div>
    </Modal>
  );
}

/** Dòng trạng thái một dòng dưới ô script: lỗi cú pháp (kiểm lúc gõ) hoặc kết quả lần chạy trước. */
function ScriptStatus({ src, last }: { src: string; last: { ok: boolean; message: string } | null }) {
  const tr = useT();
  const d = useDeferredValue(src);
  const ready = useScriptEngineReady(); // lần đầu máy script chưa nạp → scriptSyntaxError nạp ngầm, xong thì kiểm lại
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const err = useMemo(() => scriptSyntaxError(d), [d, ready]);
  if (err) return <div className="script-status danger-text"><TriangleAlert /><span className="ellipsis" title={err}>{tr("http.syntaxError", { msg: err })}</span></div>;
  if (!last) return <div className="script-status muted">{tr("http.scriptNotRun")}</div>;
  return (
    <div className={`script-status ${last.ok ? "ok-text" : "danger-text"}`}>
      {last.ok ? <Check /> : <TriangleAlert />}<span className="ellipsis" title={last.message}>{tr("http.lastRun", { msg: last.message })}</span>
    </div>
  );
}

/** Kiểm cú pháp cho ô soạn script (gạch đỏ dòng lỗi). */
const scriptCheck = (text: string) => scriptIssue(text, scriptSyntaxError(text));

/** Tab Mock server (payload.mockFolder) hoặc tab request. */
function TabView({ tab }: { tab: Tab }) {
  if (typeof tab.payload.runFolder === "string") return <RunnerView folderId={tab.payload.runFolder} envSlot={<EnvButton />} />;
  if (typeof tab.payload.mockFolder === "string") {
    return <MockServerView folderId={tab.payload.mockFolder} onOpenReq={openSavedById} />;
  }
  return <ReqTabView tab={tab} />;
}

/** Mở request đã lưu theo id (từ bảng route của Mock server). */
function openSavedById(id: string) {
  const n = findSavedReq(id);
  if (n) openSavedRequest(n.id, n.name, n.req);
}

function ReqTabView({ tab }: { tab: Tab }) {
  const tr = useT();
  const log = useWorkbench((s) => s.log);
  const [req, setReq] = useState<ReqState>(() => loadReq(tab));
  const globalVars = useVars();
  const treeNow = useTree();
  const envState = useEnvs();
  const env = activeEnv(envState);
  const [reqTab, setReqTab] = useState<ReqTab>(() => TABS_OF[asKind(tab.payload.kind)][0]);
  const [scriptTab, setScriptTab] = useState<"pre" | "post">(() => (tab.payload.preScript && !tab.payload.script ? "pre" : "post"));
  const [resTab, setResTab] = useState<(typeof RES_TABS)[number]>("Body");
  const [reqH, setReqH] = useSplitSize("http.reqPane", REQ_H, 90, 2000);
  const [resp, setResp] = useState<HttpResp | null>(null);
  const [sending, setSending] = useState(false);
  /** Lượt gửi hiện tại: id để Hủy + bỏ qua kết quả của lượt cũ (đã hủy / bị thay). */
  const sendIdRef = useRef<string | null>(null);
  const [timeoutSecs, setTimeoutSecs] = useState(() => {
    const v = localStorage.getItem("devkit.http.timeoutSecs");
    return v == null ? 30 : Math.max(0, Number(v) || 0);
  });
  const [error, setError] = useState("");
  // Đã lưu vào collection chưa (id của node); null = chưa lưu.
  const [savedId, setSavedId] = useState<string | null>(() => (typeof tab.payload.savedId === "string" ? tab.payload.savedId : null));
  /** Hộp lưu đang mở: tên gợi ý ban đầu; null = đóng. (Cây collection chỉ theo dõi trong hộp — đổi cây không vẽ lại tab.) */
  const [saveInit, setSaveInit] = useState<string | null>(null);
  const [savedFlash, setSavedFlash] = useState(false);
  const [preMsg, setPreMsg] = useState<{ ok: boolean; message: string } | null>(null);
  const [postMsg, setPostMsg] = useState<{ ok: boolean; message: string } | null>(null);
  const [extractMsg, setExtractMsg] = useState<{ ok: boolean; message: string } | null>(null);
  const scriptApi = useRef<CodeFieldApi | null>(null);
  const engineReady = useScriptEngineReady();
  // GraphQL: schema (introspection) để gợi ý — nhớ theo URL trong phiên.
  const [schema, setSchema] = useState<GraphQLSchema | null>(() => schemaCache.get(String(tab.payload.url ?? "").trim()) ?? null);
  const [schemaLoading, setSchemaLoading] = useState(false);
  const [wsdlOpen, setWsdlOpen] = useState(false);
  // WebSocket: kết nối của tab này (chỉ nghe event khi tab là WebSocket).
  const ws = useWsConn(req.kind === "ws");
  const [wsBinary, setWsBinary] = useState(false);
  // RabbitMQ / NATS / Kafka: lượt nghe của tab này (chỉ nghe event khi tab là kiểu hàng đợi tin).
  const mqKind: MqKind | null = isMqKind(req.kind) ? req.kind : null;
  const mq = useMqConn(mqKind !== null);
  const [publishing, setPublishing] = useState(false);
  const patchMq = (p: Partial<MqOpts>) => setReq((r) => ({ ...r, mq: { ...r.mq, ...p } }));

  const patch = (p: Partial<ReqState>) => setReq((r) => ({ ...r, ...p }));
  const prodFolder = !!savedId && isUnderProd(savedId) === true;
  const isProd = prodFolder || env?.kind === "prod";

  const applyCurl = (text: string) => {
    const p = parseCurl(text);
    if (!p) return setError(tr("http.couldnTParseAUrlFrom"));
    setReq((r) => ({
      ...r,
      method: p.method,
      url: p.url,
      headers: p.headers.length ? p.headers : r.headers,
      body: p.body ?? "",
      insecure: p.insecure,
    }));
    setReqTab(p.headers.length ? "Headers" : p.body ? "Body" : "Params");
    setError("");
    // Tab chưa lưu → đặt tên theo method + path của lệnh curl (request đã lưu giữ tên người dùng đặt).
    if (!savedId) useWorkbench.getState().updateTab(tab.id, { title: reqName(p) });
    log(`curl → ${p.method} ${p.url}`);
  };

  const send = async () => {
    const url = req.url.trim();
    if (!url) return setError(tr("http.enterAUrl"));
    // Dán nguyên lệnh curl vào ô URL rồi bấm Send → tách trước.
    if (looksLikeCurl(url)) return applyCurl(url);
    if (sendIdRef.current) return; // đang gửi (Enter ở ô URL / Ctrl+Enter không bị chặn bởi nút) → không gửi trùng
    // Thư mục PROD hoặc environment PROD: lệnh ghi phải xác nhận (GraphQL: mutation; SOAP: luôn POST, không biết đọc hay ghi).
    const writeish = isWriteish(req);
    if (isProd && writeish) {
      const ok = await confirmDialog({ message: tr("http.confirmSendProd", { method: req.kind === "http" ? req.method : KIND_LABEL[req.kind], url }), confirmLabel: tr("http.sendToProd") });
      if (!ok) return;
    }
    if (sendIdRef.current) return;
    const sid = `h${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    sendIdRef.current = sid;
    const current = () => sendIdRef.current === sid;
    setSending(true);
    setError("");
    try {
      // Pre-request script: chạy TRƯỚC khi thay biến (vd. tính timestamp/chữ ký → setVar).
      if (req.preScript.trim()) {
        const pre = await runPreScript(req.preScript, {
          method: req.kind === "http" ? req.method : "POST",
          url,
          body: req.body,
          headers: Object.fromEntries(req.headers.filter((h) => h.on && h.name.trim()).map((h) => [h.name, h.value])),
        }, folderScope(savedId));
        setPreMsg(pre);
        log(`[pre-script] ${pre.message}`);
        if (!current()) return;
        if (!pre.ok) return; // pre-script lỗi → không gửi
      }
      // Thay {{biến}} trong URL / header / body và chèn header xác thực.
      // Biến chung 🔑 ‹ environment đang chọn ‹ biến các thư mục chứa request (thư mục gần hơn thắng).
      const vars = effectiveVars(savedId);
      let r: HttpResp;
      if (req.kind === "grpc") {
        if (!req.grpc.method) return setError(tr("http.grpcPickMethodFirst"));
        r = await callGrpc(sid, vars);
      } else {
        const w = wireOf(req, (s) => substitute(s, vars), true);
        r = await sendHttp({
          method: w.method,
          url: w.url,
          headers: withAuth(w.headers, req.auth, vars),
          body: w.body,
          insecure: req.insecure,
          id: sid,
          timeoutSecs,
        });
      }
      if (!current()) return; // đã hủy → bỏ kết quả về muộn
      setResp(r);
      setResTab("Body");
      log(`${badgeOf(req.kind, req.method)} ${url} → ${r.status} ${r.statusText} (${r.timeMs}ms, ${fmtSize(r.bodyBytes)})`);
      // Bảng "Vars": lưu biến từ response (trước script để script còn ghi đè được).
      if (req.extract.some((x) => x.on && x.name.trim())) {
        const out = applyExtract(req.extract, r, savedId);
        setExtractMsg(out);
        log(`[vars] ${out.message}`);
      }
      // Script sau response (vd. lưu token vào biến).
      if (req.script.trim()) {
        const out = await runScript(req.script, r, folderScope(savedId));
        setPostMsg(out);
        log(`[script] ${out.message}`);
      }
    } catch (e) {
      const raw = errText(e);
      if (raw === "__CANCELLED__" || !current()) {
        log(`${req.method} ${url} ✗ ${httpErrText("__CANCELLED__")}`);
        return;
      }
      setResp(null);
      setError(httpErrText(raw));
      log(`${req.method} ${url} ✗ ${httpErrText(raw)}`);
    } finally {
      if (current()) {
        sendIdRef.current = null;
        setSending(false);
      }
    }
  };

  /** Hủy request đang gửi: thả UI ngay, Rust bỏ future (đóng kết nối). */
  const cancelSend = () => {
    const id = sendIdRef.current;
    if (!id) return;
    sendIdRef.current = null;
    setSending(false);
    setError(t("http.cancelled"));
    void cancelHttp(id);
    void invoke("grpc_cancel", { id }).catch(() => {});
  };
  // Đóng tab khi đang gửi → hủy luôn.
  useEffect(() => () => {
    const id = sendIdRef.current;
    if (id) { void cancelHttp(id); void invoke("grpc_cancel", { id }).catch(() => {}); }
  }, []);

  /* ── gRPC ── */
  const grpcKey = req.kind === "grpc" ? grpcSourceKey(req.url, req.grpc) : "";
  const [grpcSvcs, setGrpcSvcs] = useState<GrpcServiceInfo[] | null>(() => (grpcKey ? cachedServices(grpcKey) : null));
  const [grpcLoading, setGrpcLoading] = useState(false);
  useEffect(() => { if (grpcKey) setGrpcSvcs(cachedServices(grpcKey)); }, [grpcKey]);
  const grpcMethod = grpcSvcs?.flatMap((s) => s.methods).find((m) => m.path === req.grpc.method) ?? null;
  const patchGrpc = (p: Partial<GrpcOpts>) => setReq((r) => ({ ...r, grpc: { ...r.grpc, ...p } }));
  const grpcTarget = (vars: Record<string, string>): GrpcTarget => {
    const sub = (s: string) => substitute(s, vars);
    const hdrs = withAuth(req.headers.filter((h) => h.on && h.name.trim()).map((h) => ({ name: sub(h.name), value: sub(h.value) })), req.auth, vars);
    return { url: sub(req.url), insecure: req.insecure, headers: hdrs.map((h) => [h.name, h.value]), protoFiles: req.grpc.protoFiles, importPaths: req.grpc.importPaths, timeoutSecs: timeoutSecs || null };
  };
  const loadGrpc = async () => {
    if (grpcLoading) return;
    if (!req.url.trim() && !req.grpc.protoFiles.length) return setError(tr("http.enterAUrl"));
    setGrpcLoading(true);
    setError("");
    try {
      const s = await describeGrpc(grpcKey, grpcTarget(effectiveVars(savedId)));
      setGrpcSvcs(s);
      const n = s.reduce((a, x) => a + x.methods.length, 0);
      log(`gRPC ${req.grpc.protoFiles.length ? "proto" : "reflection"} ✓ ${s.length} services · ${n} methods`);
      // Chưa chọn phương thức → chọn cái đầu tiên (đỡ một bước với dịch vụ chỉ có một hàm).
      const first = s[0]?.methods[0];
      if (!req.grpc.method && first) setReq((r) => ({ ...r, grpc: { ...r.grpc, method: first.path }, body: r.body.trim() ? r.body : first.template }));
    } catch (e) {
      setError(httpErrText(errText(e)));
    } finally {
      setGrpcLoading(false);
    }
  };
  const insertGrpcTemplate = async () => {
    if (!grpcMethod) return;
    if (req.body.trim() && req.body.trim() !== grpcMethod.template.trim()) {
      const ok = await confirmDialog({ message: tr("http.grpcReplaceBody"), confirmLabel: tr("http.grpcTemplate"), icon: <Check /> });
      if (!ok) return;
    }
    patch({ body: grpcMethod.template });
  };
  /** Gọi gRPC → HttpResp để dùng chung khung response, bảng Vars, script (status = mã gRPC, 0 = OK). */
  const callGrpc = async (sid: string, vars: Record<string, string>): Promise<HttpResp> => {
    const g = await invoke<GrpcCallResult>("grpc_call", { id: sid, target: grpcTarget(vars), method: req.grpc.method, body: substitute(req.body, vars) });
    const body = grpcBody(g, !!grpcMethod?.serverStreaming || g.count > 1);
    return {
      status: g.status, statusText: g.message ? `${g.statusName}: ${g.message}` : g.statusName,
      headers: [...g.headers, ...g.trailers], body, bodyBytes: new TextEncoder().encode(body).length, timeMs: g.ms,
      truncated: g.count > g.messages.length, grpc: { code: g.status, name: g.statusName },
    };
  };
  // Server streaming: tin về hiện dần trong khung response (gộp theo khung hình).
  useEffect(() => {
    if (req.kind !== "grpc" || !isTauri()) return;
    let off: (() => void) | undefined;
    let dead = false;
    let raf = 0;
    const acc = { id: "", msgs: [] as string[] };
    void listen<{ id: string; text: string }>("grpc-event", (e) => {
      const sid = sendIdRef.current;
      if (!sid || e.payload.id !== sid) return;
      if (acc.id !== sid) { acc.id = sid; acc.msgs = []; }
      if (acc.msgs.length < 1000) acc.msgs.push(e.payload.text);
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        if (sendIdRef.current !== acc.id) return;
        const body = `[\n${acc.msgs.join(",\n")}\n]`;
        setResp({ status: 0, statusText: tr("http.grpcStreaming", { n: acc.msgs.length }), headers: [], body, bodyBytes: body.length, timeMs: 0, truncated: false, grpc: { code: 0, name: "…" } });
      });
    }).then((f) => { if (dead) f(); else off = f; });
    return () => { dead = true; off?.(); if (raf) cancelAnimationFrame(raf); };
  }, [req.kind, tr]);

  const copyCurl = () => void copyText(toCurl(req, savedId));

  /* ── GraphQL ── */
  const fetchSchema = async () => {
    if (schemaLoading) return;
    const url = req.url.trim();
    if (!url) return setError(tr("http.enterAUrl"));
    setSchemaLoading(true);
    setError("");
    try {
      const g = await import("graphql");
      const vars = effectiveVars(savedId);
      const w = wireOf({ ...req, body: g.getIntrospectionQuery(), gqlVars: "" }, (s) => substitute(s, vars), true);
      const r = await sendHttp({ method: w.method, url: w.url, headers: withAuth(w.headers, req.auth, vars), body: w.body, insecure: req.insecure, timeoutSecs });
      let j: { data?: { __schema?: unknown }; errors?: { message?: string }[] } | null = null;
      try { j = JSON.parse(r.body); } catch { /* không phải JSON */ }
      if (!j?.data?.__schema) throw new Error(j?.errors?.[0]?.message ?? tr("http.gqlNoSchema", { status: r.status }));
      const s = g.buildClientSchema(j.data as Parameters<typeof g.buildClientSchema>[0]);
      schemaCache.set(url, s);
      setSchema(s);
      log(`GraphQL schema ${url} ✓ (${Object.keys(s.getTypeMap()).length} types)`);
    } catch (e) {
      setError(`${tr("http.gqlSchemaFailed")}: ${httpErrText(errText(e))}`);
    } finally {
      setSchemaLoading(false);
    }
  };
  const prettifyGql = () => {
    void import("graphql").then((g) => { patch({ body: g.print(g.parse(req.body)) }); setError(""); })
      .catch((e) => setError(`GraphQL: ${errText(e)}`));
  };
  const schemaTypes = useMemo(() => (schema ? Object.keys(schema.getTypeMap()).filter((k) => !k.startsWith("__")).length : 0), [schema]);

  /* ── SOAP ── */
  const insertEnvelope = async () => {
    if (req.body.trim() && req.body !== soapEnvelope(req.soapVersion)) {
      const ok = await confirmDialog({ message: tr("http.soapReplaceBody"), confirmLabel: tr("http.soapEnvelope"), icon: <FileCode /> });
      if (!ok) return;
    }
    patch({ body: soapEnvelope(req.soapVersion) });
  };
  const pickWsdl = (op: WsdlOperation) => {
    patch({ body: op.envelope, soapAction: op.soapAction, soapVersion: op.version, ...(op.address ? { url: op.address } : {}) });
    setWsdlOpen(false);
    log(`WSDL → ${op.name} (SOAP ${op.version})`);
  };

  /* ── WebSocket ── */
  const wsErr = (e: unknown) => {
    const m = errText(e);
    return m === "__NOT_CONNECTED__" ? tr("http.wsNotConnected") : httpErrText(m);
  };
  const connectWs = async () => {
    const url = req.url.trim();
    if (!url) return setError(tr("http.enterAUrl"));
    if (isProd) {
      const ok = await confirmDialog({ message: tr("http.wsConfirmProd", { url }), confirmLabel: tr("http.wsConnect"), icon: <Plug /> });
      if (!ok) return;
    }
    const vars = effectiveVars(savedId);
    const sub = (s: string) => substitute(s, vars);
    const hdrs = withAuth(req.headers.filter((h) => h.on && h.name.trim()).map((h) => ({ name: sub(h.name), value: sub(h.value) })), req.auth, vars);
    setError("");
    try {
      await ws.connect(sub(url), hdrs, req.insecure, timeoutSecs);
      log(`WS ${url} ✓`);
    } catch (e) {
      setError(wsErr(e));
      log(`WS ${url} ✗ ${wsErr(e)}`);
    }
  };
  const sendWs = async () => {
    if (ws.state !== "open") return setError(tr("http.wsNotConnected"));
    try {
      await ws.send(substitute(req.body, effectiveVars(savedId)), wsBinary);
      setError("");
    } catch (e) {
      setError(wsErr(e));
    }
  };
  /* ── RabbitMQ / NATS / Kafka ── */
  const mqErr = (e: unknown) => {
    const m = errText(e);
    return m === "url" ? tr("http.enterAUrl") : m === "target" ? tr("http.mqNeedTarget") : m === "partition" ? tr("http.mqBadPartition") : httpErrText(m);
  };
  /** Tham số gửi Rust (đã thay {{biến}} ở URL, đích, key, header, thân, tài khoản SASL). */
  const mqBuild = (kind: MqKind, purpose: "pub" | "sub") => {
    const vars = effectiveVars(savedId);
    const sub = (s: string) => substitute(s, vars);
    const m = req.mq;
    const o: MqOpts = { ...m, target: sub(m.target), key: sub(m.key), subKey: sub(m.subKey), contentType: sub(m.contentType), username: sub(m.username), password: sub(m.password) };
    const headers = req.headers.filter((h) => h.on && h.name.trim()).map((h) => ({ name: sub(h.name), value: sub(h.value) }));
    return mqArgs(kind, sub(req.url), o, { purpose, payload: purpose === "pub" ? sub(req.body) : undefined, binary: wsBinary, headers, insecure: req.insecure, timeoutSecs });
  };
  const publishMq = async () => {
    if (!mqKind || publishing) return;
    let args: ReturnType<typeof mqBuild>;
    try { args = mqBuild(mqKind, "pub"); } catch (e) { return setError(mqErr(e)); }
    const where = [args.target, args.key].filter(Boolean).join(" / ");
    // Gửi tin = ghi → thư mục / environment PROD luôn hỏi.
    if (isProd) {
      const ok = await confirmDialog({ message: tr("http.mqConfirmProd", { kind: KIND_LABEL[mqKind], target: where }), confirmLabel: tr("http.mqPublish"), icon: <Send /> });
      if (!ok) return;
    }
    setError("");
    setPublishing(true);
    try {
      const r = await invoke<MqPubResult>("mq_publish", { args });
      const bytes = args.binary ? Math.floor((args.payload.trim().length * 3) / 4) : new TextEncoder().encode(args.payload).length;
      mq.push({ kind: "out", text: args.payload, binary: args.binary, bytes, ts: Date.now(), meta: `${r.info} · ${r.ms} ms` });
      if (r.reply) mq.push(mqLogOf(r.reply, "in"));
      log(`${KIND_LABEL[mqKind]} ${r.info} ✓ ${r.ms} ms`);
    } catch (e) {
      const m = mqErr(e);
      setError(m);
      mq.push({ kind: "error", text: m, binary: false, bytes: 0, ts: Date.now() });
      log(`${KIND_LABEL[mqKind]} ${where} ✗ ${m}`);
    } finally {
      setPublishing(false);
    }
  };
  const subscribeMq = async () => {
    if (!mqKind) return;
    let args: ReturnType<typeof mqBuild>;
    try { args = mqBuild(mqKind, "sub"); } catch (e) { return setError(mqErr(e)); }
    // Đọc thẳng hàng đợi RabbitMQ là LẤY tin đi (người khác không nhận nữa) → PROD hỏi.
    if (isProd && mqKind === "amqp" && args.mode === "queue") {
      const ok = await confirmDialog({ message: tr("http.mqConfirmQueueProd", { queue: args.target }), confirmLabel: tr("http.mqSubscribe"), icon: <Ear /> });
      if (!ok) return;
    }
    setError("");
    try { await mq.subscribe(args); } catch (e) { setError(mqErr(e)); }
  };
  const loadTopics = () => {
    const vars = effectiveVars(savedId);
    const sub = (s: string) => substitute(s, vars);
    const m = req.mq;
    return invoke<[string, number][]>("mq_topics", {
      args: { kind: "kafka", url: sub(req.url), tls: m.tls, insecure: req.insecure, sasl: m.sasl, username: m.sasl ? sub(m.username) : "", password: m.sasl ? sub(m.password) : "", timeoutSecs: timeoutSecs || null },
    }).catch((e) => { throw new Error(mqErr(e)); });
  };
  const duplicate = () => {
    useWorkbench.getState().openTab({
      id: `http:new-${tabUid()}`,
      appId: "http",
      title: tr("http.copyOfName", { name: tab.title }),
      payload: { method: req.method, url: req.url, headers: req.headers, body: req.body, insecure: req.insecure, auth: req.auth, preScript: req.preScript, script: req.script, extract: req.extract, kind: req.kind, gqlVars: req.gqlVars, soapVersion: req.soapVersion, soapAction: req.soapAction, examples: req.examples, mq: req.mq, grpc: req.grpc },
    });
  };
  const setTimeoutPersist = (v: number) => { setTimeoutSecs(v); localStorage.setItem("devkit.http.timeoutSecs", String(v)); };

  // Body có phải JSON hợp lệ (để bật nút Format/Minify).
  const bodyIsJson = useMemo(() => {
    const t = req.body.trim();
    if (!t || (t[0] !== "{" && t[0] !== "[")) return false;
    try { JSON.parse(t); return true; } catch { return false; }
  }, [req.body]);

  const formatBody = (min: boolean) => {
    try {
      patch({ body: JSON.stringify(JSON.parse(req.body), null, min ? 0 : 2) });
      setError("");
    } catch {
      setError(tr("http.bodyIsNotValidJsonTo"));
    }
  };

  const flashSaved = () => { setSavedFlash(true); setTimeout(() => setSavedFlash(false), 1200); };
  const asSaved = (): SavedReq => ({
    method: req.method, url: req.url, headers: req.headers, body: req.body, insecure: req.insecure, auth: req.auth, preScript: req.preScript, script: req.script, extract: req.extract,
    ...(req.kind !== "http" ? { kind: req.kind } : {}),
    ...(req.kind === "graphql" ? { gqlVars: req.gqlVars } : {}),
    ...(req.kind === "soap" ? { soapVersion: req.soapVersion, soapAction: req.soapAction } : {}),
    ...(req.examples.length ? { examples: req.examples } : {}),
    ...(isMqKind(req.kind) ? { mq: compactMqOpts(req.mq) } : {}),
    ...(req.kind === "grpc" ? { grpc: compactGrpcOpts(req.grpc) } : {}),
  });
  const badge = badgeOf(req.kind, req.method);

  // Dấu "chưa lưu": so request hiện tại với bản đã lưu trong collection. Bản gốc (chuỗi JSON) chỉ đọc một lần
  // khi mở/sau khi lưu (không theo dõi cây → đổi cây không vẽ lại tab); so sánh chạy ở lượt render hoãn.
  const [baseline, setBaseline] = useState<string | null>(() => (savedId ? savedReqSnapshot(savedId) : null));
  const dReq = useDeferredValue(req);
  const dirty = useMemo(() => (baseline === null ? true : reqSnapshot(dReq) !== baseline), [dReq, baseline]);

  // Bấm Lưu: đã lưu rồi thì ghi đè tại chỗ; chưa thì mở hộp chọn folder + tên.
  const onSave = () => {
    if (savedId) {
      updateRequest(savedId, asSaved());
      setBaseline(reqSnapshot(req));
      flashSaved();
      log(t("http.logUpdatedSavedRequest"));
    } else {
      const u = req.url.trim();
      const path = (() => { try { return new URL(/:\/\//.test(u) ? u : `https://${u}`).pathname; } catch { return u; } })();
      setSaveInit(`${badge} ${path || "/"}`);
    }
  };
  // Lưu từ hộp hỏi khi đóng tab: chờ hộp chọn thư mục (request mới) xong mới đóng.
  const pendingSave = useRef<((ok: boolean) => void) | null>(null);
  const closeSaveModal = () => { setSaveInit(null); pendingSave.current?.(false); pendingSave.current = null; };
  const confirmSave = (saveName: string, saveFolder: string) => {
    pendingSave.current?.(true);
    pendingSave.current = null;
    const name = saveName.trim() || `${badge} ${req.url}`;
    const id = addRequest(saveFolder || null, name, asSaved());
    setSavedId(id);
    // Ghi savedId vào payload để mở lại request này từ cây thì chuyển về đúng tab (openSavedRequest).
    useWorkbench.getState().updateTab(tab.id, { title: name, payload: { ...tab.payload, savedId: id } });
    setBaseline(reqSnapshot(req));
    setSaveInit(null);
    flashSaved();
    log(t("http.logSavedRequest", { name }));
  };

  // Tra biến cho tô màu {{biến}}: thư mục gần nhất → thư mục cha → environment đang chọn → biến chung → biến động.
  const varLookup = useMemo<VarLookup>(() => {
    const chain = savedId ? folderChain(savedId) ?? [] : [];
    const layers: VarLayer[] = [
      { source: tr("http.globalVars"), vars: globalVars },
      ...(env ? [{ source: tr("http.varFromEnv", { name: env.name || tr("http.unnamedEnv") }), vars: env.vars }] : []),
      ...chain.map((f) => ({ source: tr("http.varFromFolder", { name: f.name }), vars: f.vars ?? {} })),
    ];
    return (name) => lookupLayers(layers, name)
      ?? (DYNAMIC_VARS.includes(name) ? { value: tr("http.dynamicVarValue"), source: tr("http.dynamicVar") } : null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [savedId, globalVars, treeNow, env, tr]);

  // Thanh tab: method màu + đoạn cuối đường dẫn, chấm "chưa lưu", viền đỏ khi PROD (thư mục hoặc environment).
  const tabDirty = savedId ? dirty : !isBlankNew(dReq);
  // Hàng đợi tin: nhãn tab = đích (topic / subject / exchange·key) thay cho URL broker.
  const label = (isMqKind(dReq.kind) ? [dReq.mq.target, dReq.mq.key].filter(Boolean).join(" · ") : shortPath(dReq.url)) || undefined;
  useEffect(() => {
    const p: Partial<Tab> = {};
    if (!!tab.danger !== isProd) p.danger = isProd;
    if (!!tab.dirty !== tabDirty) p.dirty = tabDirty;
    if (tab.label !== label) p.label = label;
    if (tab.badge?.text !== badge) p.badge = { text: badge, className: `m-${badge}` };
    if (Object.keys(p).length) useWorkbench.getState().updateTab(tab.id, p);
  }, [tab, isProd, tabDirty, label, badge]);

  // Chuột phải một giá trị trong cây response → "Lưu thành biến": thêm quy tắc vào tab Vars + lưu ngay giá trị hiện tại.
  const respApi = useRef<RespApi>(null!);
  const hasFolder = !!savedId && (folderChain(savedId)?.length ?? 0) > 0;
  const defaultScope: ExtractRule["scope"] = hasFolder ? "folder" : env ? "env" : "global";
  respApi.current = {
    scopeLabel: defaultScope === "folder" ? tr("http.toFolder") : defaultScope === "env" ? tr("http.toEnv", { name: env?.name ?? "" }) : tr("http.toGlobal"),
    saveVar: (path) => {
      const rule: ExtractRule = { on: true, name: suggestVarName(path), from: "json", path, scope: defaultScope };
      setReq((r) => ({ ...r, extract: [...r.extract, rule] }));
      if (resp) {
        const out = applyExtract([rule], resp, savedId);
        setExtractMsg(out);
        log(`[vars] ${out.message}`);
      }
      setReqTab("Vars");
    },
    saveExample: () => {
      if (!resp) return;
      const ex = exampleFromResponse(resp, `ex${tabUid()}`);
      setReq((r) => ({ ...r, examples: [...r.examples, ex] }));
      setReqTab("Mock");
    },
  };

  // Đăng ký với hỏi-trước-khi-đóng. Request mới mà còn trống (chưa gõ URL/body) không tính là chưa lưu.
  const ctl = useRef({ req, savedId, baseline, title: tab.title, onSave });
  ctl.current = { req, savedId, baseline, title: tab.title, onSave };
  useEffect(() => {
    tabCtls.set(tab.id, {
      name: () => ctl.current.title,
      dirty: () => {
        const c = ctl.current;
        if (!c.savedId) return !isBlankNew(c.req);
        return c.baseline === null || reqSnapshot(c.req) !== c.baseline;
      },
      save: () => {
        const c = ctl.current;
        if (c.savedId) { c.onSave(); return Promise.resolve(true); }
        return new Promise<boolean>((res) => { pendingSave.current?.(false); pendingSave.current = res; c.onSave(); });
      },
    });
    return () => { tabCtls.delete(tab.id); };
  }, [tab.id]);

  // Ctrl+S = Lưu (chỉ tab đang hiện của app HTTP; hộp lưu đang mở thì bỏ qua).
  const saveRef = useRef(onSave);
  saveRef.current = onSave;
  const saveOpen = saveInit !== null;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || e.code !== "KeyS") return;
      const wb = useWorkbench.getState();
      if (wb.activeApp !== "http" || wb.apps.http?.activeTabId !== tab.id || saveOpen) return;
      e.preventDefault();
      saveRef.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [tab.id, saveOpen]);

  const urlIsCurl = looksLikeCurl(req.url);
  const mqLabels = useMemo(() => ({ open: tr("http.mqStateOpen"), connecting: tr("http.mqStateConnecting"), idle: tr("http.mqStateIdle"), empty: tr("http.mqEmpty") }), [tr]);

  // Breadcrumb thư mục › request (chỉ request đã lưu) — tên đọc từ cây hiện tại nên đổi tên / chuyển thư mục là cập nhật.
  const crumbs = useMemo(() => {
    if (!savedId) return null;
    const chain = folderChain(savedId, treeNow);
    if (!chain) return null;
    const node = (chain.length ? chain[chain.length - 1].children : treeNow).find((n) => n.id === savedId);
    return { folders: chain.map((f) => f.name), name: node?.name ?? tab.title };
  }, [savedId, treeNow, tab.title]);

  const headerCount = req.headers.filter((h) => h.on && h.name.trim()).length;
  const paramCount = parseQuery(req.url).params.length;
  const scriptSrc = scriptTab === "pre" ? req.preScript : req.script;

  return (
    <VarsCtx.Provider value={varLookup}>
    <div
      className="view http"
      onKeyDownCapture={(e) => {
        if (!isModEnter(e)) return;
        e.preventDefault();
        e.stopPropagation();
        if (req.kind === "ws") void sendWs();
        else if (mqKind) void publishMq();
        else if (!sending) void send();
      }}
    >
      {crumbs && (
        <nav className="req-crumbs" aria-label={tr("http.breadcrumb")} title={[...crumbs.folders, crumbs.name].join(" › ")}>
          {crumbs.folders.map((f, i) => (
            <Fragment key={i}>
              <span className="crumb">{i === 0 && <Folder />}<span className="ellipsis">{f}</span></span>
              <ChevronRight className="crumb-sep" />
            </Fragment>
          ))}
          <span className="crumb cur"><span className="ellipsis">{crumbs.name}</span></span>
        </nav>
      )}
      <div className="toolbar send-bar">
        {req.kind === "http" ? (
          <SelectPicker
            className="method-picker"
            value={req.method}
            options={METHODS.map((m) => ({ id: m, label: m, className: `m-${m}` }))}
            onPick={(id) => patch({ method: id })}
            title={tr("http.method")}
          />
        ) : (
          <span className={`kind-badge m-${badge}`} title={KIND_LABEL[req.kind]}>{KIND_ICON[req.kind]}{KIND_LABEL[req.kind]}</span>
        )}
        <VarField
          className="grow"
          inputClassName="url"
          value={req.url}
          placeholder={mqKind ? MQ_URL_HINT[mqKind] : req.kind === "grpc" ? "localhost:50051 · https://api.example.com" : req.kind === "ws" ? "wss://echo.websocket.org" : req.kind === "graphql" ? "https://api.example.com/graphql" : req.kind === "soap" ? "https://example.com/Service.asmx" : tr("http.httpsApiOrPasteAWhole")}
          onChange={(v) => patch({ url: v })}
          onPaste={(e) => {
            if (req.kind !== "http") return;
            const text = e.clipboardData.getData("text");
            if (looksLikeCurl(text)) { e.preventDefault(); applyCurl(text); }
          }}
          onKeyDown={(e) => {
            if (e.key !== "Enter" || e.ctrlKey || e.metaKey) return;
            if (mqKind) return; // Enter không gửi tin (gửi = ghi) — dùng Ctrl+Enter / nút Gửi
            if (req.kind === "ws") { if (ws.state === "idle") void connectWs(); }
            else void send();
          }}
        />
        {urlIsCurl && req.kind === "http" && <button onClick={() => applyCurl(req.url)} title={tr("http.parseCurlCommandIntoARequest")}><CornerRightDown /> {tr("http.parseCurl")}</button>}
        <EnvButton />
        {mqKind ? (
          <>
            <button className="primary" aria-busy={publishing} disabled={publishing} onClick={() => void publishMq()} title={tr("http.mqPublishTitle")}>
              {publishing ? <Spinner /> : <Send />} {tr("http.mqPublish")}
            </button>
            {mq.state === "idle" ? (
              <button onClick={() => void subscribeMq()} title={tr("http.mqSubscribeTitle")}><Ear /> {tr("http.mqSubscribe")}</button>
            ) : (
              <button className="danger" onClick={mq.stop}>{mq.state === "connecting" ? <Spinner /> : <Square />} {tr("http.mqStop")}</button>
            )}
          </>
        ) : req.kind === "ws" ? (
          ws.state === "idle" ? (
            <button className="primary" onClick={() => void connectWs()}><Plug /> {tr("http.wsConnect")}</button>
          ) : (
            <button className="danger" onClick={ws.close}>{ws.state === "connecting" ? <Spinner /> : <Unplug />} {ws.state === "connecting" ? tr("http.cancel") : tr("http.wsDisconnect")}</button>
          )
        ) : (
          <button className={sending ? "danger" : "primary"} onClick={() => (sending ? cancelSend() : void send())} title={sending ? tr("http.cancelTitle") : tr("http.sendTitle")}>
            <Swap on={sending} a={<><Square /> {tr("http.cancel")}</>} b={<><Send /> {tr("http.send")}</>} />
          </button>
        )}
        <button
          onClick={onSave}
          title={`${savedId ? tr("http.overwriteTheSavedRequest") : tr("http.saveThisRequestIntoAFolder")}${tabDirty ? ` • ${tr("http.unsavedChanges")}` : ""} (Ctrl+S)`}
        >
          {savedFlash ? <Check /> : <Save />} {savedFlash ? tr("http.saved") : savedId ? tr("http.save") : tr("http.save2")}
        </button>
        <MoreMenu
          timeoutSecs={timeoutSecs}
          onTimeout={setTimeoutPersist}
          insecure={req.insecure}
          onInsecure={(v) => patch({ insecure: v })}
          onCopyCurl={isStreamKind(req.kind) ? undefined : copyCurl}
          onDuplicate={duplicate}
        />
      </div>

      {saveInit !== null && <SaveModal initialName={saveInit} onSave={confirmSave} onClose={closeSaveModal} />}
      {wsdlOpen && <WsdlModal initialUrl={wsdlUrlOf(req.url)} insecure={req.insecure} timeoutSecs={timeoutSecs} savedId={savedId} onPick={pickWsdl} onClose={() => setWsdlOpen(false)} />}

      {error && <div className="error-box pre">{error}</div>}

      {/* Chiều cao phần request — kéo thanh ngăn bên dưới để nới/thu phần response (double-click về mặc định), nhớ theo máy. */}
      <div className="pane req-pane" style={{ height: reqH }}>
        <div className="subtabs">
          {TABS_OF[req.kind].map((t) => (
            <button key={t} className={t === reqTab ? "on" : ""} onClick={() => setReqTab(t)}>
              {tr(TAB_LABEL[t])}
              {t === "Headers" && headerCount > 0 && <span className="subtab-n">{headerCount}</span>}
              {t === "Params" && paramCount > 0 && <span className="subtab-n">{paramCount}</span>}
              {t === "Vars" && req.extract.length > 0 && <span className="subtab-n">{req.extract.length}</span>}
              {t === "Auth" && req.auth.type !== "none" && <span className="subtab-dot">•</span>}
              {t === "Script" && (req.preScript.trim() || req.script.trim()) && <span className="subtab-dot">•</span>}
              {t === "Query" && req.gqlVars.trim() && <span className="subtab-dot">•</span>}
              {t === "Mock" && req.examples.length > 0 && <span className="subtab-n">{req.examples.length}</span>}
            </button>
          ))}
          <span className="grow" />
          {req.insecure && <span className="muted small tls-off" title={tr("http.skipTlsCertificateCheckDevSelf")}><ShieldOff /> {tr("http.skipTls")}</span>}
          {reqTab === "Body" && req.kind === "http" && !BODYLESS.has(req.method) && (
            <>
              <span className="muted small">{req.body.trim() ? `${bodyIsJson ? "JSON · " : ""}${tr("http.chars", { bodyLength: req.body.length })}` : tr("http.requestBody")}</span>
              <button className="ghost-sm" disabled={!bodyIsJson} title={tr("http.formatJsonForReadability")} onClick={() => formatBody(false)}><Sparkles /> {tr("http.formatJson")}</button>
              <button className="ghost-sm" disabled={!bodyIsJson} title={tr("http.collapseJsonToOneLine")} onClick={() => formatBody(true)}><Minimize2 />{tr("http.minify")}</button>
            </>
          )}
        </div>
        <div className="req-body">
          {reqTab === "Params" && <ParamsEditor url={req.url} onUrl={(u) => patch({ url: u })} />}
          {reqTab === "Headers" && <KVEditor rows={req.headers} onChange={(h) => patch({ headers: h })} addLabel={tr("http.addHeader")} />}
          {reqTab === "Auth" && <AuthEditor auth={req.auth} onChange={(a) => patch({ auth: a })} />}
          {reqTab === "Mock" && <ExamplesEditor examples={req.examples} onChange={(x) => patch({ examples: x })} savedId={savedId}
            method={req.kind === "http" ? req.method : "POST"} path={mockPath(req.url)} />}
          {reqTab === "Vars" && <ExtractEditor rules={req.extract} onChange={(x) => patch({ extract: x })} msg={extractMsg} hasFolder={hasFolder} hasEnv={!!env} />}
          {reqTab === "Script" && (
            <div className="script-editor">
              <div className="script-bar">
                <div className="ax-seg" role="tablist">
                  <button role="tab" aria-selected={scriptTab === "pre"} className={scriptTab === "pre" ? "on" : ""} onClick={() => setScriptTab("pre")}>
                    {tr("http.preRequest")}{req.preScript.trim() && <span className="subtab-dot">•</span>}
                  </button>
                  <button role="tab" aria-selected={scriptTab === "post"} className={scriptTab === "post" ? "on" : ""} onClick={() => setScriptTab("post")}>
                    {tr("http.postResponse")}{req.script.trim() && <span className="subtab-dot">•</span>}
                  </button>
                </div>
                <span className="muted small snip-cap">{tr("http.insertSnippet")}</span>
                {SNIPPETS[scriptTab].map((s) => (
                  <button key={s.label} className="snip" title={s.code} onClick={() => scriptApi.current?.insert(s.code)}><Zap />{tr(s.label)}</button>
                ))}
                <span className="grow" />
                <VarHelpButton label />
              </div>
              <CodeField
                key={scriptTab}
                lang="js"
                className="script-code"
                value={scriptSrc}
                placeholder={scriptTab === "pre" ? tr("http.eGTimestampSignatureSetvarTs") : tr("http.saveTokenFromResponseIntoSetvar")}
                onChange={(v) => patch(scriptTab === "pre" ? { preScript: v } : { script: v })}
                check={scriptCheck}
                recheck={engineReady}
                apiRef={scriptApi}
              />
              <ScriptStatus src={scriptSrc} last={scriptTab === "pre" ? preMsg : postMsg} />
            </div>
          )}
          {reqTab === "Query" && (
            <div className="gql-editor">
              <div className="gql-col">
                <div className="gql-bar">
                  <span className="muted small">{tr("http.gqlQuery")}</span>
                  <span className="grow" />
                  {schema && <span className="muted small" title={tr("http.gqlSchemaHint")}>{tr("http.gqlSchemaTypes", { n: schemaTypes })}</span>}
                  <button className="ghost-sm" aria-busy={schemaLoading} title={tr("http.gqlFetchSchemaTitle")} onClick={() => void fetchSchema()}>
                    {schemaLoading ? <Spinner /> : <Network />} {tr("http.gqlFetchSchema")}
                  </button>
                  <button className="ghost-sm" disabled={!req.body.trim()} onClick={prettifyGql}><Sparkles /> {tr("http.gqlPrettify")}</button>
                </div>
                <CodeField lang="graphql" schema={schema} className="body-code" value={req.body} placeholder={"query {\n  \n}"} onChange={(v) => patch({ body: v })} />
              </div>
              <div className="gql-col gql-vars">
                <div className="gql-bar"><span className="muted small">{tr("http.gqlVariables")}</span></div>
                <CodeField lang="json" className="body-code" value={req.gqlVars} placeholder={'{ "id": 1 }'} onChange={(v) => patch({ gqlVars: v })} check={jsonIssue} />
              </div>
            </div>
          )}
          {reqTab === "Options" && mqKind && <MqOptionsEditor kind={mqKind} o={req.mq} onChange={patchMq} />}
          {reqTab === "Options" && req.kind === "grpc" && <GrpcOptionsEditor o={req.grpc} onChange={patchGrpc} />}
          {reqTab === "Message" && req.kind === "grpc" && (
            <div className="ws-compose">
              <GrpcMethodBar o={req.grpc} onChange={patchGrpc} services={grpcSvcs} loading={grpcLoading} onLoad={() => void loadGrpc()} />
              <div className="gql-bar">
                <span className="muted small">{grpcMethod?.clientStreaming ? tr("http.grpcStreamHint") : tr("http.grpcBodyHint")}</span>
                <span className="grow" />
                <button className="ghost-sm" disabled={!grpcMethod} onClick={() => void insertGrpcTemplate()} title={tr("http.grpcTemplateTitle")}><WandSparkles /> {tr("http.grpcTemplate")}</button>
                <button className="ghost-sm" disabled={!bodyIsJson} onClick={() => formatBody(false)}><Sparkles /> {tr("http.formatJson")}</button>
              </div>
              <CodeField lang="json" className="body-code" value={req.body} placeholder={'{ "name": "{{name}}" }'} onChange={(v) => patch({ body: v })} check={jsonIssue} />
            </div>
          )}
          {reqTab === "Message" && req.kind !== "grpc" && (
            <div className="ws-compose">
              {mqKind && <MqTargetBar kind={mqKind} o={req.mq} onChange={patchMq} loadTopics={mqKind === "kafka" ? loadTopics : undefined} />}
              <div className="gql-bar">
                <div className="ax-seg" role="radiogroup">
                  <button role="radio" aria-checked={!wsBinary} className={!wsBinary ? "on" : ""} onClick={() => setWsBinary(false)}>{tr("http.wsText")}</button>
                  <button role="radio" aria-checked={wsBinary} className={wsBinary ? "on" : ""} onClick={() => setWsBinary(true)}>{tr("http.wsBinary")}</button>
                </div>
                <span className="muted small">{tr("http.wsComposeHint")}</span>
                <span className="grow" />
                <button className="ghost-sm" disabled={!bodyIsJson} onClick={() => formatBody(false)}><Sparkles /> {tr("http.formatJson")}</button>
                {/* Hàng đợi tin: nút Gửi tin nằm ở thanh trên (như Gửi của HTTP), không lặp lại ở đây. */}
                {!mqKind && <button className="primary" disabled={ws.state !== "open" || !req.body} onClick={() => void sendWs()} title={tr("http.sendTitle")}><Send /> {tr("http.send")}</button>}
              </div>
              <CodeField lang={wsBinary ? "text" : "json"} className="body-code" value={req.body} placeholder={wsBinary ? "aGVsbG8=" : '{ "type": "ping" }'} onChange={(v) => patch({ body: v })} />
            </div>
          )}
          {reqTab === "Body" && req.kind === "soap" && (
            <div className="soap-editor">
              <div className="gql-bar">
                <div className="ax-seg" role="radiogroup">
                  {(["1.1", "1.2"] as const).map((v) => (
                    <button key={v} role="radio" aria-checked={req.soapVersion === v} className={req.soapVersion === v ? "on" : ""}
                      onClick={() => v !== req.soapVersion && patch({ soapVersion: v, body: switchSoapVersion(req.body, v) })}>SOAP {v}</button>
                  ))}
                </div>
                <span className="muted small">SOAPAction</span>
                <VarField className="soap-action" value={req.soapAction} placeholder="http://tempuri.org/Method" onChange={(v) => patch({ soapAction: v })} />
                <span className="grow" />
                <button className="ghost-sm" title={tr("http.soapWsdlTitle")} onClick={() => setWsdlOpen(true)}><FileSearch /> WSDL…</button>
                <button className="ghost-sm" onClick={() => void insertEnvelope()}><FileCode /> {tr("http.soapEnvelope")}</button>
                <button className="ghost-sm" disabled={!req.body.trim()} onClick={() => patch({ body: formatXml(req.body) })}><Sparkles /> {tr("http.soapFormatXml")}</button>
              </div>
              <CodeField lang="xml" className="body-code" value={req.body} onChange={(v) => patch({ body: v })} />
            </div>
          )}
          {reqTab === "Body" && req.kind === "http" && (
            BODYLESS.has(req.method) ? (
              <div className="empty">{tr("http.sendsNoRequestBody", { method: req.method })}</div>
            ) : (
              <CodeField
                lang="json"
                className="body-code"
                value={req.body}
                placeholder={tr("http.requestBodyJsonFormExample")}
                onChange={(v) => patch({ body: v })}
                check={jsonIssue}
              />
            )
          )}
        </div>
      </div>
      {/* live="prev": lúc kéo chỉ đổi style.height của phần request, thả chuột mới chốt state. */}
      <Splitter axis="y" live="prev" min={90} max={2000} onResize={(d) => setReqH((h) => h + d)} onReset={() => setReqH(REQ_H)} />

      {mqKind
        ? <WsLog msgs={mq.msgs} onClear={mq.clear} state={mq.state} labels={mqLabels} />
        : req.kind === "ws"
        ? <WsLog msgs={ws.msgs} onClear={ws.clear} state={ws.state} />
        : <ResponsePane resp={resp} sending={sending} resTab={resTab} setResTab={setResTab} tabId={tab.id} api={respApi} />}
    </div>
    </VarsCtx.Provider>
  );
}

/** Schema GraphQL đã lấy trong phiên, theo URL (mở lại tab cùng endpoint không phải lấy lại). */
const schemaCache = new Map<string, GraphQLSchema>();

/** Nạp WSDL (GET qua Rust, không CORS) → chọn operation → điền envelope mẫu + SOAPAction + địa chỉ dịch vụ. */
function WsdlModal({ initialUrl, insecure, timeoutSecs, savedId, onPick, onClose }: {
  initialUrl: string;
  insecure: boolean;
  timeoutSecs: number;
  savedId: string | null;
  onPick: (op: WsdlOperation) => void;
  onClose: () => void;
}) {
  const tr = useT();
  const [url, setUrl] = useState(initialUrl);
  const [ops, setOps] = useState<WsdlOperation[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const load = async () => {
    if (busy || !url.trim()) return;
    setBusy(true);
    setErr("");
    try {
      const r = await sendHttp({ method: "GET", url: substitute(url.trim(), effectiveVars(savedId)), headers: [], body: null, insecure, timeoutSecs });
      if (r.status >= 400) throw new Error(`HTTP ${r.status} ${r.statusText}`);
      const list = parseWsdl(r.body, new DOMParser());
      if (!list.length) throw new Error(tr("http.soapNoOps"));
      setOps(list);
    } catch (e) {
      setOps(null);
      setErr(httpErrText(errText(e)));
    } finally {
      setBusy(false);
    }
  };
  // Mở hộp là nạp luôn URL gợi ý.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { if (initialUrl) void load(); }, []);
  return (
    <Modal title={tr("http.soapWsdlTitle")} onClose={onClose} width={680}>
      <div className="toolbar">
        <input className="grow" value={url} placeholder="https://example.com/Service.asmx?wsdl" onChange={(e) => setUrl(e.target.value)} onKeyDown={(e) => e.key === "Enter" && void load()} autoFocus />
        <button className="primary" aria-busy={busy} disabled={!busy && !url.trim()} onClick={() => void load()}>{busy ? <Spinner /> : <Download />} {tr("http.soapLoadWsdl")}</button>
      </div>
      {err && <div className="error-box pre">{err}</div>}
      {ops && (
        <div className="wsdl-ops" onKeyDown={(e) => listNav(e, { row: ".wsdl-op" })}>
          {ops.map((o) => (
            <div key={`${o.name}|${o.version}`} className="wsdl-op" tabIndex={0} onClick={() => onPick(o)} onKeyDown={(e) => rowKey(e, { Enter: () => onPick(o) })}>
              <FileCode />
              <span className="grow ellipsis">{o.name}</span>
              <span className="muted small ellipsis" title={o.soapAction}>{o.soapAction}</span>
              <span className="badge">SOAP {o.version}</span>
            </div>
          ))}
        </div>
      )}
    </Modal>
  );
}

/** Hộp lưu request vào collection: tự theo dõi cây (chỉ khi mở) + giữ state tên/thư mục riêng. */
function SaveModal({ initialName, onSave, onClose }: { initialName: string; onSave: (name: string, folder: string) => void; onClose: () => void }) {
  const tr = useT();
  const tree = useTree();
  const folders = useMemo(() => flattenFolders(tree), [tree]);
  const [saveName, setSaveName] = useState(initialName);
  const [saveFolder, setSaveFolder] = useState("");
  return (
    <Modal title={<><Save /> {tr("http.saveRequestToCollection")}</>} width={560} onClose={onClose}>
      <div className="form save-form">
        <label>{tr("http.name")}
          <input autoFocus value={saveName} onChange={(e) => setSaveName(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") onSave(saveName, saveFolder); if (e.key === "Escape") onClose(); }} />
        </label>
        <div className="field">
          <span className="field-cap">{tr("http.folder")}</span>
          <SelectPicker
            value={saveFolder}
            options={[{ id: "", label: tr("http.collectionsRoot") }, ...folders.map((f) => ({ id: f.id, label: f.label }))]}
            onPick={setSaveFolder}
            title={tr("http.chooseFolder")}
            filter={tr("http.filterFolders")}
          />
        </div>
        <div className="muted small">{tr("http.tipCreateAFolderInThe")}</div>
        <div className="toolbar">
          <span className="grow" />
          <button onClick={onClose}><X />{tr("http.cancel")}</button>
          <button className="primary" disabled={!saveName.trim()} onClick={() => onSave(saveName, saveFolder)}><Save />{tr("http.save")}</button>
        </div>
      </div>
    </Modal>
  );
}

/** Hành động từ khung response lên tab (ref ổn định → ResponsePane memo không vẽ lại khi gõ). */
interface RespApi {
  saveVar: (path: string) => void;
  /** Lưu response hiện tại thành ví dụ Mock của request (chuyển sang tab Mock). */
  saveExample: () => void;
  /** "vào thư mục" / "vào environment X" / "vào biến chung" — gợi ý trong menu chuột phải. */
  scopeLabel: string;
}

type ResView = "tree" | "pretty" | "raw";
const RES_VIEW_KEY = "devkit.http.resView";
/** Quá cỡ này thì không tô chỗ khớp tìm kiếm trong Pretty/Raw (tránh đơ). */
const MARK_MAX = 2 * 1024 * 1024;

/** Tô vàng chỗ khớp `q` trong văn bản (không phân biệt hoa thường, tối đa 2000 chỗ). */
function markText(text: string, q: string): ReactNode {
  if (!q || text.length > MARK_MAX) return text;
  const low = text.toLowerCase();
  const out: ReactNode[] = [];
  let i = 0, n = 0;
  for (let j = low.indexOf(q); j >= 0 && n < 2000; j = low.indexOf(q, j + q.length), n++) {
    out.push(text.slice(i, j), <mark key={j} className="jt-hit">{text.slice(j, j + q.length)}</mark>);
    i = j + q.length;
  }
  if (!n) return text;
  out.push(text.slice(i));
  return out;
}

/** Khung response (memo): gõ URL/body/header ở trên không vẽ lại body response lớn + bảng header. */
const ResponsePane = memo(function ResponsePane({ resp, sending, resTab, setResTab, tabId, api }: {
  resp: HttpResp | null;
  sending: boolean;
  resTab: (typeof RES_TABS)[number];
  setResTab: (t: (typeof RES_TABS)[number]) => void;
  tabId: string;
  api: { current: RespApi };
}) {
  const tr = useT();
  const [view, setView] = useState<ResView>(() => {
    const v = localStorage.getItem(RES_VIEW_KEY);
    return v === "pretty" || v === "raw" ? v : "tree";
  });
  const [query, setQuery] = useState("");
  const q = useDeferredValue(query.trim().toLowerCase());
  const [menu, setMenu] = useState<{ x: number; y: number; path: string; value: unknown } | null>(null);
  const [fileMsg, setFileMsg] = useState("");
  const searchRef = useRef<HTMLInputElement>(null);

  /** Body đã parse nếu là JSON (theo Content-Type hoặc dáng `{` / `[`); undefined = không phải JSON. */
  const parsed = useMemo(() => {
    if (!resp) return undefined;
    const ct = resp.headers.find(([k]) => k.toLowerCase() === "content-type")?.[1] ?? "";
    if (!/json/i.test(ct) && !/^\s*[[{]/.test(resp.body)) return undefined;
    try { return { v: JSON.parse(resp.body) as unknown }; } catch { return undefined; }
  }, [resp]);
  const isJson = parsed !== undefined;
  const mode: ResView = isJson ? view : view === "raw" ? "raw" : "pretty";
  const text = useMemo(() => {
    if (!resp) return "";
    if (isJson && mode !== "raw") return JSON.stringify(parsed!.v, null, 2);
    // XML (SOAP, API XML) ≤ 2MB: chế độ Đẹp thụt lề thẻ.
    if (mode === "pretty" && resp.body.length <= 2_000_000 && /^\s*</.test(resp.body)
      && resp.headers.some(([k, v]) => k.toLowerCase() === "content-type" && /xml/i.test(v))) return formatXml(resp.body);
    return resp.body;
  }, [resp, parsed, isJson, mode]);
  const pick = (v: ResView) => { setView(v); localStorage.setItem(RES_VIEW_KEY, v); };

  // Ctrl+F (tab này đang hiện, focus không ở ô soạn mã / hộp thoại) → ô tìm trong response.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || e.code !== "KeyF") return;
      const wb = useWorkbench.getState();
      if (wb.activeApp !== "http" || wb.apps.http?.activeTabId !== tabId || !searchRef.current) return;
      const el = e.target as HTMLElement;
      if (el.closest?.(".cm-editor, .modal")) return;
      e.preventDefault();
      setResTab("Body");
      searchRef.current.focus();
      searchRef.current.select();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [tabId, setResTab]);

  const onValueMenu = useCallback((path: string, value: unknown, e: React.MouseEvent) => setMenu({ x: e.clientX, y: e.clientY, path, value }), []);

  const saveFile = async () => {
    if (!resp) return;
    setFileMsg("");
    try {
      const path = await saveDialog({
        title: tr("http.saveResponse"),
        defaultPath: isJson ? "response.json" : "response.txt",
        filters: isJson ? [{ name: "JSON", extensions: ["json"] }] : undefined,
      });
      if (typeof path !== "string") return;
      await saveTextFile(path, isJson && mode !== "raw" ? text : resp.body);
      setFileMsg(tr("http.savedTo", { path: baseName(path) }));
    } catch (e) {
      setFileMsg(errText(e));
    }
  };

  const views: ResView[] = isJson ? ["tree", "pretty", "raw"] : ["pretty", "raw"];
  const VIEW_LABEL: Record<ResView, TKey> = { tree: "http.viewTree", pretty: "http.pretty", raw: "http.raw" };
  const menuItems = (m: { path: string; value: unknown }): CtxItem[] => [
    {
      id: "var", icon: <KeyRound />, label: tr("http.saveAsVar", { name: suggestVarName(m.path) }), hint: api.current.scopeLabel,
      disabled: !m.path, action: () => api.current.saveVar(m.path),
    },
    { id: "val", icon: <Copy />, label: tr("http.copyValue"), action: () => void copyText(typeof m.value === "string" ? m.value : JSON.stringify(m.value, null, 2)) },
    { id: "path", icon: <Link />, label: tr("http.copyPath"), hint: m.path, disabled: !m.path, action: () => void copyText(m.path) },
  ];

  return (
      <div className="pane res-pane">
        <div className="subtabs">
          {RES_TABS.map((t) => (
            <button key={t} className={t === resTab ? "on" : ""} onClick={() => setResTab(t)}>
              {tr(TAB_LABEL[t])}{t === "Headers" && resp && resp.headers.length > 0 && <span className="subtab-n">{resp.headers.length}</span>}
            </button>
          ))}
          {resp && resTab === "Body" && (
            <div className="ax-seg res-views" role="radiogroup">
              {views.map((v) => (
                <button key={v} role="radio" aria-checked={mode === v} className={mode === v ? "on" : ""} onClick={() => pick(v)}>{tr(VIEW_LABEL[v])}</button>
              ))}
            </div>
          )}
          <span className="grow" />
          {resp && resTab === "Body" && (
            <label className="res-search">
              <Search />
              <input ref={searchRef} value={query} placeholder={tr("http.searchResponse")} spellCheck={false} onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Escape" && query) { e.stopPropagation(); setQuery(""); } }} />
            </label>
          )}
          {resp ? (
            <span className="res-meta">
              <span className={`res-stat sb-${resp.grpc ? grpcBadgeGroup(resp.grpc.code) : Math.floor(resp.status / 100)}`}>
                <b title={resp.grpc ? `gRPC ${resp.grpc.code}` : undefined}>{resp.grpc ? resp.statusText : `${resp.status} ${resp.statusText}`}</b>
                <span title={tr("http.resTime")}>{resp.timeMs} ms</span>
                <span title={tr("http.resSize")}>{fmtSize(resp.bodyBytes)}</span>
              </span>
              <button className="icon-btn" title={tr("http.copyResponse")} aria-label={tr("http.copyResponse")} disabled={!text} onClick={() => void copyText(text)}><Copy /></button>
              <button className="icon-btn" title={tr("http.saveResponse")} aria-label={tr("http.saveResponse")} onClick={() => void saveFile()}><Download /></button>
              {!resp.grpc && <button className="icon-btn" title={tr("http.mockSaveExample")} aria-label={tr("http.mockSaveExample")} onClick={() => api.current.saveExample()}><BookmarkPlus /></button>}
            </span>
          ) : (
            <span className="muted small">{sending ? tr("http.sending") : tr("http.notSent")}</span>
          )}
        </div>
        {fileMsg && resp && <div className="muted small pad res-file-msg">{fileMsg}</div>}
        {!resp ? (
          sending ? <Loading variant="wait" label={tr("http.waitingForResponse")} /> : <div className="empty">{tr("http.clickSendToSendTheRequest")}</div>
        ) : resTab === "Body" ? (
          <>
            {resp.truncated && <div className="muted small pad">{tr("http.responseTooLargeShowingFirst", { p: fmtSize(8 * 1024 * 1024) })}</div>}
            {isJson && mode === "tree"
              ? <div className="res-tree"><JsonTree value={parsed!.v} query={q} openDepth={2} onValueMenu={onValueMenu} /></div>
              : <pre className={`res-raw mono ${mode === "raw" ? "nowrap" : ""}`}>{text ? markText(text, q) : tr("http.emptyBody")}</pre>}
          </>
        ) : (
          <div className="res-headers mono">
            {resp.headers.map(([k, v], i) => (
              <div key={i} className="res-h"><span className="res-hk">{k}</span><span className="res-hv">{v}</span></div>
            ))}
            {!resp.headers.length && <div className="muted small pad">{t("http.noHeaders")}</div>}
          </div>
        )}
        {menu && <ContextMenu x={menu.x} y={menu.y} items={menuItems(menu)} onClose={() => setMenu(null)} />}
      </div>
  );
});

/** Gốc app HTTP: bố cục tab + phím tắt Ctrl+N mở request mới (khi đang ở app này). */
function HttpRoot() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.code === "KeyN") {
        if (useWorkbench.getState().activeApp === "http") { e.preventDefault(); newRequest(); }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  useEffect(purgeTabState, []);
  return <><MockSync /><TabbedLayout appId="http" Sidebar={Sidebar} TabView={TabView} empty={<HttpEmpty />} /></>;
}

const httpApp: AppModule = {
  View: HttpRoot,
  commands: () => [
    { id: "http.new", group: "HTTP", title: t("http.newRequest"), hint: "Ctrl+N", run: () => newRequest() },
    ...OTHER_KINDS.map((k) => ({ id: `http.new-${k}`, group: "HTTP", title: t(KIND_NEW[k]), run: () => newRequest({ kind: k }) })),
  ],
};

function HttpEmpty() {
  const tr = useT();
  return (
    <Welcome
      app="http"
      subtitle={tr("http.sendRealRequestsViaRustNo")}
      actions={<>
        <button className="primary" onClick={() => newRequest()}><Plus /> {tr("http.newRequest")}</button>
        {OTHER_KINDS.map((k) => <button key={k} onClick={() => newRequest({ kind: k })}>{KIND_ICON[k]} {KIND_LABEL[k]}</button>)}
      </>}
    />
  );
}

export default httpApp;
