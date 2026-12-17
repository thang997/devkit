/** Tách câu SQL thành đoạn tô màu cho ô soạn (từ khoá, chuỗi, số, comment, tên trong nháy, hàm). Thuần, có test. */
export type SqlTok = "kw" | "str" | "num" | "cmt" | "id" | "fn" | "";

const KW = new Set((
  "select from where insert into values update set delete join left right inner outer full cross natural on using " +
  "group by order having limit offset fetch first next rows row only top as and or not null is in like ilike between " +
  "distinct all any some exists case when then else end asc desc union intersect except with recursive returning " +
  "create alter drop table view index unique primary key foreign references constraint default check column columns " +
  "add modify change rename to truncate database schema if replace temporary temp cascade restrict auto_increment " +
  "engine charset collate comment begin commit rollback transaction start savepoint grant revoke show describe explain " +
  "analyze use procedure function trigger event returns return declare language call do for each before after " +
  "instead of over partition window filter lateral true false unsigned zerofill nulls interval " +
  "int integer bigint smallint tinyint mediumint decimal numeric float double real bit bool boolean char varchar text " +
  "tinytext mediumtext longtext blob longblob binary varbinary date time datetime timestamp year json jsonb uuid serial " +
  "bigserial enum keyspace materialized ttl writetime allow filtering"
).split(/\s+/));

/** Sau các từ này, tên đứng trước "(" là tên bảng (INSERT INTO t (…), CREATE TABLE t (…)), không phải hàm. */
const BEFORE_TABLE = new Set(["into", "table", "exists", "references", "on", "join", "update", "view", "index", "procedure", "function"]);
const isWordStart = (c: string) => /[A-Za-z_]/.test(c);
const isWord = (c: string) => /[A-Za-z0-9_$]/.test(c);

export function tokenizeSql(s: string): { t: SqlTok; v: string }[] {
  const out: { t: SqlTok; v: string }[] = [];
  const push = (t: SqlTok, v: string) => {
    const last = out[out.length - 1];
    if (last && last.t === t) last.v += v; else out.push({ t, v });
  };
  let i = 0;
  const n = s.length;
  let lastWord = "";
  while (i < n) {
    const c = s[i];
    const c2 = s[i + 1];
    // Comment dòng: -- … / # … (MySQL)
    if ((c === "-" && c2 === "-") || c === "#") {
      let j = s.indexOf("\n", i);
      if (j < 0) j = n;
      push("cmt", s.slice(i, j)); i = j; continue;
    }
    if (c === "/" && c2 === "*") {
      let j = s.indexOf("*/", i + 2);
      j = j < 0 ? n : j + 2;
      push("cmt", s.slice(i, j)); i = j; continue;
    }
    // Chuỗi '…' (hai nháy liền = escape, \' của MySQL cũng bỏ qua)
    if (c === "'") {
      let j = i + 1;
      while (j < n) {
        if (s[j] === "\\") { j += 2; continue; }
        if (s[j] === "'") { if (s[j + 1] === "'") { j += 2; continue; } j++; break; }
        j++;
      }
      push("str", s.slice(i, Math.min(j, n))); i = Math.min(j, n); continue;
    }
    // Tên trong nháy: `x` / "x" / [x] không tính (dễ nhầm mảng Postgres)
    if (c === "`" || c === '"') {
      let j = s.indexOf(c, i + 1);
      j = j < 0 ? n : j + 1;
      push("id", s.slice(i, j)); i = j; continue;
    }
    // Dollar-quote Postgres: $$…$$ / $tag$…$tag$
    if (c === "$") {
      const m = /^\$([A-Za-z_][A-Za-z0-9_]*)?\$/.exec(s.slice(i, i + 64));
      if (m) {
        const tag = m[0];
        let j = s.indexOf(tag, i + tag.length);
        j = j < 0 ? n : j + tag.length;
        push("str", s.slice(i, j)); i = j; continue;
      }
    }
    // Số (không dính vào tên: col1)
    if (/[0-9]/.test(c) || (c === "." && /[0-9]/.test(c2 ?? ""))) {
      const prev = s[i - 1];
      if (!prev || !isWord(prev)) {
        const m = /^(0x[0-9a-fA-F]+|\d*\.?\d+(?:[eE][+-]?\d+)?)/.exec(s.slice(i, i + 64));
        if (m) { push("num", m[0]); i += m[0].length; continue; }
      }
    }
    if (isWordStart(c)) {
      let j = i + 1;
      while (j < n && isWord(s[j])) j++;
      const w = s.slice(i, j);
      const prev = s[i - 1];
      let k = j;
      while (k < n && (s[k] === " " || s[k] === "\t")) k++;
      // Sau dấu "." là tên cột/bảng (t.order) → không tô từ khoá.
      const lw = w.toLowerCase();
      const t: SqlTok = prev === "." ? "" : KW.has(lw) ? "kw" : s[k] === "(" && !BEFORE_TABLE.has(lastWord) ? "fn" : "";
      lastWord = lw;
      push(t, w); i = j; continue;
    }
    push("", c); i++;
  }
  return out;
}
