/*
 * Runner: chạy lần lượt các request của một thư mục (kiểu Postman Collection Runner), dữ liệu từ CSV/JSON, xuất báo cáo.
 * Logic thuần + bộ chạy nhận `send` từ ngoài (test thay bằng hàm giả). Giao diện ở RunnerView.tsx.
 */
import { NO_AUTH, type HttpReq, type HttpResp } from "./api";
import type { FolderNode, SavedReq, TreeNode } from "./collections";
import { asRules } from "./extract";
import { KIND_BADGE, asKind, isStreamKind } from "./protocols";
import { applyExtract, effectiveVars, folderScope, isWriteish, wireOf, withAuth, type Wire } from "./send";
import { runPreScript, runScript, substitute, type FolderScope, type TestResult } from "./vars";

export interface RunItem {
  id: string;
  name: string;
  /** Đường dẫn thư mục con tính từ thư mục chạy ("" = ngay trong thư mục), để hiển thị. */
  path: string;
  req: SavedReq;
}

/** Mọi request trong thư mục (theo thứ tự cây, kể cả thư mục con). */
export function collectRunItems(folder: { children: TreeNode[] }, path = ""): RunItem[] {
  const out: RunItem[] = [];
  for (const n of folder.children) {
    if (n.kind === "req") out.push({ id: n.id, name: n.name, path, req: n.req });
    else out.push(...collectRunItems(n as FolderNode, path ? `${path} / ${n.name}` : n.name));
  }
  return out;
}

/* ── Dữ liệu chạy: CSV (dòng đầu = tên biến) hoặc JSON (mảng object) ── */

function parseCsv(text: string): string[][] {
  const src = text.replace(/^﻿/, "");
  const first = src.split(/\r?\n/, 1)[0] ?? "";
  // Excel tiếng Việt hay xuất ";" — chọn dấu phân cách xuất hiện nhiều hơn ở dòng tiêu đề.
  const sep = (first.match(/;/g)?.length ?? 0) > (first.match(/,/g)?.length ?? 0) ? ";" : first.includes("\t") && !first.includes(",") ? "\t" : ",";
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let q = false;
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (q) {
      if (c === '"' && src[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') q = false;
      else cell += c;
    } else if (c === '"' && cell === "") q = true;
    else if (c === sep) { row.push(cell); cell = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && src[i + 1] === "\n") i++;
      row.push(cell); cell = "";
      if (row.some((x) => x !== "")) rows.push(row);
      row = [];
    } else cell += c;
  }
  row.push(cell);
  if (row.some((x) => x !== "")) rows.push(row);
  return rows;
}

const str = (v: unknown) => (v == null ? "" : typeof v === "string" ? v : JSON.stringify(v));

/** Đọc file dữ liệu: mỗi phần tử = một vòng chạy, khoá = tên biến. Lỗi định dạng → throw (thông báo tiếng Anh ngắn, UI bọc lại). */
export function parseData(text: string, fileName = ""): Record<string, string>[] {
  const t = text.trim();
  if (/\.json$/i.test(fileName) || t.startsWith("[") || t.startsWith("{")) {
    const v = JSON.parse(t);
    const arr = Array.isArray(v) ? v : [v];
    return arr.map((o) => {
      if (!o || typeof o !== "object" || Array.isArray(o)) throw new Error("JSON must be an array of objects");
      return Object.fromEntries(Object.entries(o).map(([k, x]) => [k, str(x)]));
    });
  }
  const rows = parseCsv(text);
  if (!rows.length) return [];
  const head = rows[0].map((h) => h.trim());
  return rows.slice(1).map((r) => Object.fromEntries(head.map((h, i) => [h, r[i] ?? ""]).filter(([h]) => h)));
}

/* ── Bộ chạy ── */

export interface RunOpts {
  items: RunItem[];
  /** Số vòng khi không có dữ liệu; có dữ liệu thì số vòng = số dòng. */
  iterations: number;
  data: Record<string, string>[] | null;
  delayMs: number;
  stopOnFail: boolean;
  timeoutSecs: number;
}

export interface RunResult {
  seq: number;
  /** Vòng (từ 1). */
  iteration: number;
  itemId: string;
  name: string;
  path: string;
  /** Nhãn method / kiểu (GET, POST, GQL, SOAP, WS). */
  badge: string;
  url: string;
  status: number | null;
  statusText: string;
  timeMs: number;
  bytes: number;
  tests: TestResult[];
  error: string | null;
  /** Bỏ qua (WebSocket không chạy được trong Runner). */
  skipped: boolean;
  /** Lệnh đã gửi (đã thay biến). */
  request: Wire | null;
  respHeaders: [string, string][];
  /** Thân response (cắt 64KB). */
  respBody: string;
  notes: string[];
}

export const failed = (r: RunResult) => !r.skipped && (!!r.error || r.tests.some((x) => !x.ok));

export interface RunSummary {
  requests: number;
  failedRequests: number;
  skipped: number;
  tests: number;
  failedTests: number;
  totalMs: number;
  iterations: number;
  stopped: boolean;
}

export function summarize(results: RunResult[], iterations: number, totalMs: number, stopped: boolean): RunSummary {
  const ran = results.filter((r) => !r.skipped);
  const tests = ran.flatMap((r) => r.tests);
  return {
    requests: ran.length,
    failedRequests: ran.filter(failed).length,
    skipped: results.length - ran.length,
    tests: tests.length,
    failedTests: tests.filter((x) => !x.ok).length,
    totalMs,
    iterations,
    stopped,
  };
}

export interface RunHooks {
  send: (req: HttpReq) => Promise<HttpResp>;
  onResult: (r: RunResult) => void;
  /** Vòng / request đang chạy (để hiện tiến độ). */
  onProgress?: (done: number, total: number) => void;
  shouldStop: () => boolean;
  sleep?: (ms: number) => Promise<void>;
}

const BODY_CAP = 64 * 1024;

/** Bù mặc định cho request đã lưu (như withDefaults của tab). */
export function normReq(r: SavedReq) {
  return {
    method: r.method || "GET",
    url: r.url ?? "",
    headers: r.headers ?? [],
    body: r.body ?? "",
    insecure: !!r.insecure,
    auth: r.auth ?? { ...NO_AUTH },
    preScript: r.preScript ?? "",
    script: r.script ?? "",
    extract: asRules(r.extract),
    kind: asKind(r.kind),
    gqlVars: r.gqlVars ?? "",
    soapVersion: r.soapVersion === "1.2" ? ("1.2" as const) : ("1.1" as const),
    soapAction: r.soapAction ?? "",
  };
}

export const badgeOfReq = (r: SavedReq) => { const k = asKind(r.kind); return k === "http" ? r.method || "GET" : KIND_BADGE[k]; };

/** Có request ghi nào trong danh sách (để hỏi một lần trước khi chạy trên PROD). */
export const anyWriteish = (items: RunItem[]) => items.some((i) => !isStreamKind(asKind(i.req.kind)) && isWriteish(normReq(i.req)));

/** Biến thư mục + dữ liệu vòng hiện tại (dữ liệu thắng — như Postman "data" variables). */
function scopeWith(id: string, row: Record<string, string>): FolderScope | undefined {
  const base = folderScope(id);
  if (!Object.keys(row).length) return base;
  return {
    folderVars: () => ({ ...(base?.folderVars() ?? {}), ...row }),
    setFolder: (n, v, w) => base?.setFolder(n, v, w) ?? false,
  };
}

let seqN = 0;

/** Chạy một request (vòng `iteration`, dữ liệu `row`). Không throw — lỗi ghi vào kết quả. */
export async function runOne(item: RunItem, iteration: number, row: Record<string, string>, opts: Pick<RunOpts, "timeoutSecs">, send: RunHooks["send"], sendId: string): Promise<RunResult> {
  const r = normReq(item.req);
  const res: RunResult = {
    seq: ++seqN, iteration, itemId: item.id, name: item.name, path: item.path, badge: badgeOfReq(item.req), url: r.url,
    status: null, statusText: "", timeMs: 0, bytes: 0, tests: [], error: null, skipped: false, request: null, respHeaders: [], respBody: "", notes: [],
  };
  if (isStreamKind(r.kind)) {
    res.skipped = true;
    return res;
  }
  const scope = scopeWith(item.id, row);
  try {
    if (r.preScript.trim()) {
      const pre = await runPreScript(r.preScript, {
        method: r.kind === "http" ? r.method : "POST",
        url: r.url,
        body: r.body,
        headers: Object.fromEntries(r.headers.filter((h) => h.on && h.name.trim()).map((h) => [h.name, h.value])),
      }, scope);
      res.tests.push(...pre.tests);
      res.notes.push(`[pre-script] ${pre.message}`);
      if (!pre.ok) {
        if (!pre.tests.some((x) => !x.ok)) res.error = pre.message;
        return res;
      }
    }
    const vars = { ...effectiveVars(item.id), ...row };
    const w = wireOf(r, (s) => substitute(s, vars), true);
    const wire = { ...w, headers: withAuth(w.headers, r.auth, vars) };
    res.request = wire;
    res.url = wire.url;
    const resp = await send({ ...wire, insecure: r.insecure, id: sendId, timeoutSecs: opts.timeoutSecs });
    res.status = resp.status;
    res.statusText = resp.statusText;
    res.timeMs = resp.timeMs;
    res.bytes = resp.bodyBytes;
    res.respHeaders = resp.headers;
    res.respBody = resp.body.length > BODY_CAP ? resp.body.slice(0, BODY_CAP) : resp.body;
    if (r.extract.some((x) => x.on && x.name.trim())) res.notes.push(`[vars] ${applyExtract(r.extract, resp, item.id).message}`);
    if (r.script.trim()) {
      const post = await runScript(r.script, resp, scope);
      res.tests.push(...post.tests);
      res.notes.push(`[script] ${post.message}`);
      if (!post.ok && !post.tests.some((x) => !x.ok)) res.error = post.message;
    }
  } catch (e) {
    res.error = e instanceof Error ? e.message : String(e);
  }
  return res;
}

/** Chạy cả danh sách: vòng ngoài = iteration / dòng dữ liệu, vòng trong = request theo thứ tự. */
export async function runFolder(opts: RunOpts, hooks: RunHooks): Promise<{ results: RunResult[]; summary: RunSummary }> {
  const rows = opts.data?.length ? opts.data : Array.from({ length: Math.max(1, Math.trunc(opts.iterations) || 1) }, () => ({}));
  const sleep = hooks.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const total = rows.length * opts.items.length;
  const results: RunResult[] = [];
  const t0 = performance.now();
  let done = 0;
  let stopped = false;
  outer: for (let it = 0; it < rows.length; it++) {
    for (const item of opts.items) {
      if (hooks.shouldStop()) { stopped = true; break outer; }
      if (done > 0 && opts.delayMs > 0) {
        await sleep(opts.delayMs);
        if (hooks.shouldStop()) { stopped = true; break outer; }
      }
      const res = await runOne(item, it + 1, rows[it], opts, hooks.send, `run${Date.now().toString(36)}${done}`);
      results.push(res);
      hooks.onResult(res);
      hooks.onProgress?.(++done, total);
      if (opts.stopOnFail && failed(res)) { stopped = true; break outer; }
    }
  }
  return { results, summary: summarize(results, rows.length, Math.round(performance.now() - t0), stopped) };
}

/* ── Báo cáo ── */

const xml = (s: string) => s.replace(/[<>&"']/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;", "'": "&apos;" })[c]!);

/** JUnit XML (Jenkins / GitLab / Azure DevOps đọc được): mỗi request một testcase, pm.test trượt / lỗi = failure. */
export function toJUnit(name: string, results: RunResult[], s: RunSummary): string {
  const cases = results.map((r) => {
    const cn = `${r.path ? `${r.path} / ` : ""}${r.name}${s.iterations > 1 ? ` #${r.iteration}` : ""}`;
    const time = (r.timeMs / 1000).toFixed(3);
    if (r.skipped) return `    <testcase name="${xml(cn)}" classname="${xml(name)}" time="0"><skipped message="WebSocket"/></testcase>`;
    const bad = r.tests.filter((x) => !x.ok);
    const fails = [
      ...(r.error ? [`      <failure message="${xml(r.error)}" type="error"/>`] : []),
      ...bad.map((x) => `      <failure message="${xml(`${x.name}: ${x.msg ?? ""}`)}" type="assert"/>`),
    ];
    const out = `      <system-out>${xml(`${r.badge} ${r.url} → ${r.status ?? "-"} ${r.statusText} (${r.timeMs}ms)\n${r.tests.map((x) => `${x.ok ? "✓" : "✗"} ${x.name}${x.msg ? ` — ${x.msg}` : ""}`).join("\n")}`)}</system-out>`;
    return `    <testcase name="${xml(cn)}" classname="${xml(name)}" time="${time}">\n${[...fails, out].join("\n")}\n    </testcase>`;
  });
  return `<?xml version="1.0" encoding="UTF-8"?>
<testsuites name="${xml(name)}" tests="${results.length}" failures="${s.failedRequests}" skipped="${s.skipped}" time="${(s.totalMs / 1000).toFixed(3)}">
  <testsuite name="${xml(name)}" tests="${results.length}" failures="${s.failedRequests}" skipped="${s.skipped}" time="${(s.totalMs / 1000).toFixed(3)}" timestamp="${new Date().toISOString()}">
${cases.join("\n")}
  </testsuite>
</testsuites>
`;
}

const esc = (s: string) => s.replace(/[<>&"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;" })[c]!);

/** Báo cáo HTML một file (mở bằng trình duyệt, gửi kèm mail). `labels` = chữ theo ngôn ngữ app. */
export function toHtml(name: string, results: RunResult[], s: RunSummary, labels: Record<"title" | "requests" | "tests" | "failed" | "time" | "status", string>): string {
  const rows = results.map((r) => {
    const st = r.skipped ? "skip" : failed(r) ? "fail" : "pass";
    const tests = r.tests.map((x) => `<li class="${x.ok ? "ok" : "bad"}">${x.ok ? "✓" : "✗"} ${esc(x.name)}${x.msg ? ` — ${esc(x.msg)}` : ""}</li>`).join("");
    return `<tr class="${st}"><td>${r.iteration}</td><td><b>${esc(r.badge)}</b></td><td>${esc(r.path ? `${r.path} / ` : "")}${esc(r.name)}<div class="u">${esc(r.url)}</div>${r.error ? `<div class="err">${esc(r.error)}</div>` : ""}${tests ? `<ul>${tests}</ul>` : ""}</td><td>${r.status ?? "-"}</td><td>${r.timeMs} ms</td></tr>`;
  }).join("\n");
  return `<!doctype html><html><head><meta charset="utf-8"><title>${esc(labels.title)} — ${esc(name)}</title><style>
body{font:13px/1.5 system-ui,sans-serif;margin:24px;color:#1f2328;background:#fff}h1{font-size:18px;margin:0 0 4px}.m{color:#59636e;margin-bottom:16px}
.s{display:flex;gap:24px;margin-bottom:16px}.s div{font-size:12px;color:#59636e}.s b{display:block;font-size:20px;color:#1f2328}.s .bad b{color:#cf222e}
table{border-collapse:collapse;width:100%}th,td{text-align:left;padding:6px 8px;border-bottom:1px solid #d1d9e0;vertical-align:top}th{font-size:12px;color:#59636e}
tr.fail td:nth-child(4){color:#cf222e;font-weight:600}tr.skip{color:#59636e}.u{font-family:ui-monospace,monospace;font-size:12px;color:#59636e;word-break:break-all}
.err{color:#cf222e}ul{margin:4px 0 0;padding:0;list-style:none}li.ok{color:#1a7f37}li.bad{color:#cf222e}
</style></head><body><h1>${esc(name)}</h1><div class="m">${esc(labels.title)} · ${esc(new Date().toLocaleString())}</div>
<div class="s"><div>${esc(labels.requests)}<b>${s.requests}</b></div><div class="${s.failedRequests ? "bad" : ""}">${esc(labels.failed)}<b>${s.failedRequests}</b></div><div>${esc(labels.tests)}<b>${s.tests - s.failedTests} / ${s.tests}</b></div><div>${esc(labels.time)}<b>${(s.totalMs / 1000).toFixed(1)}s</b></div></div>
<table><thead><tr><th>#</th><th></th><th></th><th>${esc(labels.status)}</th><th>${esc(labels.time)}</th></tr></thead><tbody>
${rows}
</tbody></table></body></html>
`;
}
