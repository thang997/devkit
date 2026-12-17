import { memo, useMemo, useState, type MouseEvent, type ReactNode } from "react";
import { useT } from "../store/lang";

/**
 * JSON dạng cây gập/mở (response HTTP, giá trị Redis…).
 * - Chỉ dựng phần đang mở: nhánh gập không tạo DOM → JSON vài MB vẫn nhẹ. Mảng/object > PAGE phần tử hiện dần ("Hiện thêm").
 * - Mặc định mở `openDepth` tầng (2). `query` (không phân biệt hoa thường) tô vàng khoá/giá trị khớp và tự mở các nhánh
 *   chứa chỗ khớp.
 * - `onValueMenu(path, value, e)`: chuột phải một dòng; `path` dạng `data.items[0].id` (khoá lạ → `["a b"]`), đúng cú pháp
 *   đường dẫn của tab Biến (extract.ts) để "Lưu thành biến" dùng thẳng.
 */
type Json = unknown;
const PAGE = 200;
/** Quá số nút này thì không tìm kiếm sâu (tránh đơ khi gõ trên JSON khổng lồ). */
const SEARCH_MAX_NODES = 200_000;

export function jsonPath(parent: string, key: string | number): string {
  if (typeof key === "number") return `${parent}[${key}]`;
  if (/^[A-Za-z_$][\w$]*$/.test(key)) return parent ? `${parent}.${key}` : key;
  return `${parent}[${JSON.stringify(key)}]`;
}

const isObj = (v: Json): v is Record<string, Json> | Json[] => v !== null && typeof v === "object";

/** Tập đường dẫn các nhánh chứa chỗ khớp `q` (để tự mở). null = không tìm (q trống / JSON quá lớn). */
function matchPaths(root: Json, q: string): Set<string> | null {
  if (!q) return null;
  const hits = new Set<string>();
  let budget = SEARCH_MAX_NODES;
  const walk = (v: Json, path: string): boolean => {
    if (--budget < 0) return false;
    let found = false;
    if (isObj(v)) {
      const entries: [string | number, Json][] = Array.isArray(v) ? v.map((x, i) => [i, x]) : Object.entries(v);
      for (const [k, child] of entries) {
        const p = jsonPath(path, k);
        const self = typeof k === "string" && k.toLowerCase().includes(q);
        if (walk(child, p) || self) found = true;
      }
    } else if (String(v).toLowerCase().includes(q)) found = true;
    if (found) hits.add(path);
    return found;
  };
  walk(root, "");
  return budget < 0 ? null : hits;
}

function mark(text: string, q: string): ReactNode {
  if (!q) return text;
  const i = text.toLowerCase().indexOf(q);
  if (i < 0) return text;
  return <>{text.slice(0, i)}<mark className="jt-hit">{text.slice(i, i + q.length)}</mark>{text.slice(i + q.length)}</>;
}

function Scalar({ v, q }: { v: Json; q: string }) {
  if (v === null) return <span className="js-null">null</span>;
  if (typeof v === "string") return <span className="js-str">"{mark(v, q)}"</span>;
  if (typeof v === "number") return <span className="js-num">{mark(String(v), q)}</span>;
  if (typeof v === "boolean") return <span className="js-bool">{String(v)}</span>;
  return <span>{String(v)}</span>;
}

interface Ctx {
  q: string;
  hits: Set<string> | null;
  openDepth: number;
  menu?: (path: string, value: Json, e: MouseEvent) => void;
  tr: ReturnType<typeof useT>;
}

const Node = memo(function Node({ k, v, path, depth, last, ctx }: {
  k: string | number | null; v: Json; path: string; depth: number; last: boolean; ctx: Ctx;
}) {
  const container = isObj(v);
  const auto = ctx.hits ? ctx.hits.has(path) : depth < ctx.openDepth;
  const [manual, setManual] = useState<boolean | null>(null);
  const open = container && (manual ?? auto);
  const [shown, setShown] = useState(PAGE);
  const comma = last ? "" : ",";
  const keyEl = k === null ? null : typeof k === "number"
    ? null
    : <><span className="js-key">"{mark(k, ctx.q)}"</span>: </>;
  const onMenu = ctx.menu ? (e: MouseEvent) => { e.preventDefault(); e.stopPropagation(); ctx.menu!(path, v, e); } : undefined;
  const pad = { paddingLeft: depth * 16 + 14 };

  if (!container) {
    return <div className="jt-row" style={pad} onContextMenu={onMenu}>{keyEl}<Scalar v={v} q={ctx.q} />{comma}</div>;
  }
  const arr = Array.isArray(v);
  const entries: [string | number, Json][] = arr ? (v as Json[]).map((x, i) => [i, x]) : Object.entries(v as Record<string, Json>);
  const [o, c] = arr ? ["[", "]"] : ["{", "}"];
  const toggle = () => setManual(!open);
  if (!open) {
    return (
      <div className="jt-row" style={pad} onContextMenu={onMenu}>
        <span className="jt-tw" onClick={toggle}>▸</span>{keyEl}
        <span className="jt-fold" onClick={toggle}>{o} <span className="jt-meta">{arr ? ctx.tr("shell.jsonItems", { n: entries.length }) : ctx.tr("shell.jsonFields", { n: entries.length })}</span> {c}</span>{comma}
      </div>
    );
  }
  return (
    <>
      <div className="jt-row" style={pad} onContextMenu={onMenu}>
        <span className="jt-tw" onClick={toggle}>▾</span>{keyEl}{o}
        {depth === 0 && <span className="jt-meta"> {arr ? ctx.tr("shell.jsonItems", { n: entries.length }) : ctx.tr("shell.jsonFields", { n: entries.length })}</span>}
      </div>
      {entries.slice(0, shown).map(([ck, cv], i) => (
        <Node key={ck} k={ck} v={cv} path={jsonPath(path, ck)} depth={depth + 1} last={i === entries.length - 1} ctx={ctx} />
      ))}
      {entries.length > shown && (
        <div className="jt-row" style={{ paddingLeft: (depth + 1) * 16 + 14 }}>
          <button className="link-btn" onClick={() => setShown((s) => s + PAGE)}>{ctx.tr("shell.jsonShowMore", { n: Math.min(PAGE, entries.length - shown), rest: entries.length - shown })}</button>
        </div>
      )}
      <div className="jt-row" style={pad}>{c}{comma}</div>
    </>
  );
});

export const JsonTree = memo(function JsonTree({ value, query = "", openDepth = 2, onValueMenu, className }: {
  value: Json;
  query?: string;
  openDepth?: number;
  onValueMenu?: (path: string, value: Json, e: MouseEvent) => void;
  className?: string;
}) {
  const tr = useT();
  const q = query.trim().toLowerCase();
  const hits = useMemo(() => matchPaths(value, q), [value, q]);
  const ctx = useMemo<Ctx>(() => ({ q, hits, openDepth, menu: onValueMenu, tr }), [q, hits, openDepth, onValueMenu, tr]);
  // Đổi từ khoá tìm → dựng lại cây (bỏ trạng thái gập/mở tay của lần trước) để các nhánh khớp được mở.
  return (
    <div className={`json-view json-tree mono ${className ?? ""}`}>
      <Node key={q} k={null} v={value} path="" depth={0} last ctx={ctx} />
    </div>
  );
});
