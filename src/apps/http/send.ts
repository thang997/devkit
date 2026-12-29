/*
 * Dựng request gửi đi + biến / script / bảng Vars quanh một lần gửi — dùng chung cho tab request (index.tsx) và Runner.
 * Không có React; đọc store biến / environment / collection hiện tại.
 */
import { t } from "../../store/lang";
import type { Auth } from "./api";
import { GRAPHQL_HEADERS, graphqlBody, isMqKind, soapHeaders, withDefaults as withDefaultHeaders, type ReqKind, type SoapVersion } from "./protocols";
import { activeEnvVars, setActiveEnvVar } from "./envs";
import { runRules, type ExtractRule } from "./extract";
import { getVars, setVar, substitute, type FolderScope } from "./vars";
import { folderChain, folderVarsFor, setFolderVar } from "./collections";
import type { HttpResp } from "./api";

export const BODYLESS = new Set(["GET", "HEAD"]);

/** Phần của request cần để dựng lệnh gửi (ReqState của tab và SavedReq đã bù mặc định đều thoả). */
export interface WireSrc {
  method: string;
  url: string;
  headers: { name: string; value: string; on: boolean }[];
  body: string;
  kind: ReqKind;
  gqlVars: string;
  soapVersion: SoapVersion;
  soapAction: string;
}

export type Wire = { method: string; url: string; headers: { name: string; value: string }[]; body: string | null };

/** Biến áp cho request `savedId`: biến chung 🔑 ‹ environment đang chọn ‹ thư mục gốc ‹ … ‹ thư mục gần nhất. */
export function effectiveVars(savedId: string | null): Record<string, string> {
  return { ...getVars(), ...activeEnvVars(), ...folderVarsFor(savedId) };
}

/** Request thật gửi đi theo kiểu: GraphQL = POST JSON {query, variables}; SOAP = POST XML + Content-Type/SOAPAction theo phiên bản.
 *  `sub` thay biến (Copy curl truyền hàm giữ nguyên); `strict` = variables GraphQL sai thì báo lỗi (gửi) thay vì bỏ qua (curl). */
export function wireOf(r: WireSrc, sub: (s: string) => string, strict: boolean): Wire {
  const headers = r.headers.filter((h) => h.on && h.name.trim()).map((h) => ({ name: sub(h.name), value: sub(h.value) }));
  const url = sub(r.url.trim());
  if (r.kind === "graphql") {
    let body: string;
    try {
      body = graphqlBody(sub(r.body), sub(r.gqlVars));
    } catch (e) {
      if (strict) throw e;
      body = JSON.stringify({ query: r.body });
    }
    return { method: "POST", url, headers: withDefaultHeaders(headers, GRAPHQL_HEADERS), body };
  }
  if (r.kind === "soap") return { method: "POST", url, headers: withDefaultHeaders(headers, soapHeaders(r.soapVersion, sub(r.soapAction))), body: sub(r.body) || null };
  return { method: r.method, url, headers, body: BODYLESS.has(r.method) ? null : sub(r.body) || null };
}

/** Header suy ra từ cấu hình Auth (đã thay {{biến}}); null nếu kiểu None/thiếu dữ liệu. */
export function authHeader(auth: Auth, vars: Record<string, string>): { name: string; value: string } | null {
  const b64 = (s: string) => { try { return btoa(String.fromCharCode(...new TextEncoder().encode(s))); } catch { return ""; } };
  const s = (x: string) => substitute(x, vars);
  if (auth.type === "bearer" && auth.token.trim()) return { name: "Authorization", value: `Bearer ${s(auth.token)}` };
  if (auth.type === "basic") return { name: "Authorization", value: `Basic ${b64(`${s(auth.username)}:${s(auth.password)}`)}` };
  if (auth.type === "apikey" && auth.key.trim()) return { name: s(auth.key), value: s(auth.value) };
  return null;
}

/** Chèn header xác thực (đè header cùng tên). */
export function withAuth(hdrs: { name: string; value: string }[], auth: Auth, vars: Record<string, string>) {
  const ah = authHeader(auth, vars);
  if (!ah) return hdrs;
  const out = [...hdrs];
  const i = out.findIndex((h) => h.name.toLowerCase() === ah.name.toLowerCase());
  if (i >= 0) out[i] = ah;
  else out.push(ah);
  return out;
}

/** Lệnh có thể ghi dữ liệu (PROD phải hỏi): GraphQL có mutation; SOAP luôn; HTTP khác GET/HEAD/OPTIONS. */
export function isWriteish(r: { kind: ReqKind; method: string; body: string }): boolean {
  return r.kind === "graphql" ? /\bmutation\b/.test(r.body) : r.kind === "soap" || r.kind === "grpc" || isMqKind(r.kind) || !["GET", "HEAD", "OPTIONS"].includes(r.method);
}

/** Biến thư mục cho script của request `savedId` (đọc lại cây mỗi lần — request có thể vừa bị kéo sang thư mục khác). */
export function folderScope(savedId: string | null): FolderScope | undefined {
  if (!savedId) return undefined;
  return {
    folderVars: () => folderVarsFor(savedId),
    setFolder: (name, value, where) => {
      const chain = folderChain(savedId) ?? [];
      const f = where === "owner" ? [...chain].reverse().find((x) => x.vars && name in x.vars)
        : where === "root" ? chain[0] : chain[chain.length - 1];
      if (!f) return false;
      setFolderVar(f.id, name, value);
      return true;
    },
  };
}

/** Chạy bảng Vars trên response và ghi biến. Phạm vi "thư mục" = thư mục gần nhất chứa request; chưa lưu vào thư mục → biến chung. */
export function applyExtract(rules: ExtractRule[], resp: HttpResp, savedId: string | null): { ok: boolean; message: string } {
  const { got, missing } = runRules(rules, resp);
  const chain = savedId ? folderChain(savedId) : null;
  const folder = chain?.length ? chain[chain.length - 1] : null;
  let fellBack = false;
  let noEnv = false;
  for (const { rule, value } of got) {
    const name = rule.name.trim();
    if (rule.scope === "folder" && folder) setFolderVar(folder.id, name, value);
    else if (rule.scope === "env" && setActiveEnvVar(name, value)) { /* environment đang chọn */ }
    else { if (rule.scope === "folder") fellBack = true; if (rule.scope === "env") noEnv = true; setVar(name, value); }
  }
  const parts: string[] = [];
  if (got.length) parts.push(t("http.varsSaved", { names: got.map((g) => g.rule.name.trim()).join(", ") }));
  if (missing.length) parts.push(t("http.varsMissing", { names: missing.join(", ") }));
  if (fellBack) parts.push(t("http.varsNoFolder"));
  if (noEnv) parts.push(t("http.varsNoEnv"));
  return { ok: missing.length === 0, message: parts.join(" · ") };
}
