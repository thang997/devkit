import { useContext, useEffect, useRef, type RefObject } from "react";
import { Compartment, EditorState, RangeSet, StateEffect, StateField, type Extension } from "@codemirror/state";
import {
  Decoration, EditorView, GutterMarker, ViewPlugin, drawSelection, gutterLineClass, highlightActiveLine, highlightActiveLineGutter,
  hoverTooltip, keymap, lineNumbers, placeholder as cmPlaceholder, type DecorationSet, type ViewUpdate,
} from "@codemirror/view";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { bracketMatching, foldGutter, foldKeymap, indentOnInput } from "@codemirror/language";
import { highlightSelectionMatches, search, searchKeymap } from "@codemirror/search";
import { closeBrackets, closeBracketsKeymap } from "@codemirror/autocomplete";
import { forceLinting, linter, setDiagnosticsEffect, type Diagnostic } from "@codemirror/lint";
import { json } from "@codemirror/lang-json";
import { javascript } from "@codemirror/lang-javascript";
import { xml } from "@codemirror/lang-xml";
import type { GraphQLSchema } from "graphql";
import { t } from "../../store/lang";
import { cmHighlight, cmTheme } from "./cmTheme";
import { VarsCtx, type VarLookup } from "./VarField";
import type { CodeIssue } from "./codeLint";

/** Điều khiển từ ngoài: chèn đoạn mã (nút mẫu script) + focus. */
export interface CodeFieldApi {
  insert: (text: string) => void;
  focus: () => void;
}

const VAR_RE = /\{\{\s*([\w.$-]+)\s*\}\}/g;

/** Báo plugin tô màu biến dựng lại (bảng biến đổi, văn bản không đổi). */
const refreshVars = StateEffect.define<null>();

/** Tô màu `{{biến}}` như VarField: xanh lá = có, vàng = có nhưng rỗng, đỏ = chưa khai báo. */
function varsHighlight(lookup: { current: VarLookup }): Extension {
  const build = (view: EditorView): DecorationSet => {
    const marks = [];
    for (const { from, to } of view.visibleRanges) {
      const text = view.state.doc.sliceString(from, to);
      for (const m of text.matchAll(VAR_RE)) {
        const info = lookup.current(m[1]);
        const cls = info === null ? "bad" : info.value === "" ? "ok blank" : "ok";
        const s = from + m.index;
        marks.push(Decoration.mark({ class: `varf-var ${cls}` }).range(s, s + m[0].length));
      }
    }
    return Decoration.set(marks, true);
  };
  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      constructor(view: EditorView) { this.decorations = build(view); }
      update(u: ViewUpdate) {
        if (u.docChanged || u.viewportChanged || u.transactions.some((tr) => tr.effects.some((e) => e.is(refreshVars)))) this.decorations = build(u.view);
      }
    },
    { decorations: (v) => v.decorations },
  );
}

/** Rê chuột lên `{{biến}}` đã khai báo → tooltip tên + nguồn + giá trị (giống VarField). */
function varsHover(lookup: { current: VarLookup }): Extension {
  return hoverTooltip((view, pos) => {
    const line = view.state.doc.lineAt(pos);
    for (const m of line.text.matchAll(VAR_RE)) {
      const from = line.from + m.index, to = from + m[0].length;
      if (pos < from || pos > to) continue;
      const info = lookup.current(m[1]);
      if (!info) return null;
      return {
        pos: from, end: to, above: false,
        create: () => {
          const dom = document.createElement("div");
          dom.className = "cm-var-tip";
          const head = dom.appendChild(document.createElement("div"));
          head.className = "varf-tip-head";
          const n = head.appendChild(document.createElement("span"));
          n.className = "mono";
          n.textContent = m[1];
          const src = head.appendChild(document.createElement("span"));
          src.className = "varf-tip-src";
          src.textContent = info.source;
          const val = dom.appendChild(document.createElement("div"));
          val.className = info.value === "" ? "varf-tip-empty" : "mono varf-tip-val";
          val.textContent = info.value === "" ? t("http.varEmpty") : info.value;
          return { dom };
        },
      };
    }
    return null;
  }, { hoverTime: 250 });
}

/** Số dòng có lỗi tô đỏ (gutterLineClass theo diagnostics của linter). */
const errMarker = new (class extends GutterMarker { elementClass = "cm-err-line"; })();
const errLines = StateField.define<RangeSet<GutterMarker>>({
  create: () => RangeSet.empty,
  update(v, tr) {
    for (const e of tr.effects) {
      if (!e.is(setDiagnosticsEffect)) continue;
      const doc = tr.state.doc;
      const lines = [...new Set((e.value as readonly Diagnostic[]).map((d) => doc.lineAt(Math.min(d.from, doc.length)).from))].sort((a, b) => a - b);
      return RangeSet.of(lines.map((p) => errMarker.range(p)));
    }
    return tr.docChanged ? v.map(tr.changes) : v;
  },
  provide: (f) => gutterLineClass.from(f),
});

/**
 * Ô soạn mã CodeMirror 6 cho Body (JSON) và Script (JS): số dòng, gập khối, tô màu cú pháp, tô màu `{{biến}}` + tooltip
 * giá trị (tra qua `VarsCtx` như VarField), gạch đỏ chỗ lỗi (`check` trả CodeIssue), Ctrl+F tìm trong ô. Không kiểm chính tả.
 * `recheck` đổi → chạy lại `check` (vd. máy script vừa nạp xong). Ctrl+Enter do TabView bắt (gửi request).
 */
export type CodeLang = "json" | "js" | "xml" | "graphql" | "text";

/** Ngôn ngữ dựng sẵn; GraphQL (gói graphql + cm6-graphql) nạp lười khi có ô GraphQL đầu tiên. */
function baseLang(lang: CodeLang): Extension {
  return lang === "json" ? json() : lang === "js" ? javascript() : lang === "xml" ? xml() : [];
}

export function CodeField({ value, onChange, lang, placeholder, check, recheck, apiRef, className, schema }: {
  value: string;
  onChange: (v: string) => void;
  lang: CodeLang;
  /** GraphQL: schema để gợi ý / kiểm lỗi (lấy bằng introspection). */
  schema?: GraphQLSchema | null;
  placeholder?: string;
  check?: (text: string) => CodeIssue | null;
  recheck?: unknown;
  apiRef?: RefObject<CodeFieldApi | null>;
  className?: string;
}) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const lookup = useContext(VarsCtx);
  const lookupRef = useRef(lookup);
  lookupRef.current = lookup;
  const changeRef = useRef(onChange);
  changeRef.current = onChange;
  const checkRef = useRef(check);
  checkRef.current = check;
  const langComp = useRef(new Compartment());
  const schemaRef = useRef(schema);
  schemaRef.current = schema;

  useEffect(() => {
    const exts: Extension[] = [
      lineNumbers(), foldGutter(), highlightActiveLineGutter(), history(), drawSelection(), highlightActiveLine(),
      indentOnInput(), bracketMatching(), closeBrackets(), highlightSelectionMatches(), search({ top: true }),
      keymap.of([...closeBracketsKeymap, ...defaultKeymap, ...searchKeymap, ...historyKeymap, ...foldKeymap, indentWithTab]),
      langComp.current.of(baseLang(lang)),
      cmTheme, cmHighlight,
      EditorView.contentAttributes.of({ spellcheck: "false", autocorrect: "off", autocapitalize: "off" }),
      varsHighlight(lookupRef), varsHover(lookupRef),
      linter((v) => {
        const issue = checkRef.current?.(v.state.doc.toString());
        return issue ? [{ from: issue.from, to: issue.to, severity: "error", message: issue.message }] : [];
      }, { delay: 300 }),
      errLines,
      EditorView.updateListener.of((u) => { if (u.docChanged) changeRef.current(u.state.doc.toString()); }),
    ];
    if (placeholder) exts.push(cmPlaceholder(placeholder));
    const v = new EditorView({ state: EditorState.create({ doc: value, extensions: exts }), parent: host.current! });
    view.current = v;
    if (lang === "graphql") {
      void import("cm6-graphql").then((m) => {
        if (view.current === v) v.dispatch({ effects: langComp.current.reconfigure(m.graphql(schemaRef.current ?? undefined)) });
      });
    }
    return () => { v.destroy(); view.current = null; };
    // Dựng một lần theo ngôn ngữ; value/placeholder đổi sau đó đi qua effect bên dưới.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lang]);

  // Giá trị đổi từ ngoài (dán curl, Format JSON, đổi tab Pre/Post) → thay cả văn bản.
  useEffect(() => {
    const v = view.current;
    if (v && v.state.doc.toString() !== value) v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: value } });
  }, [value]);

  // Schema GraphQL đổi (vừa lấy xong) → gợi ý / kiểm lỗi theo schema mới.
  useEffect(() => {
    if (lang !== "graphql" || !view.current) return;
    const v = view.current;
    void import("cm6-graphql").then((m) => { if (view.current === v) m.updateSchema(v, schema ?? undefined); });
  }, [schema, lang]);

  // Bảng biến đổi → tô màu lại.
  useEffect(() => { view.current?.dispatch({ effects: refreshVars.of(null) }); }, [lookup]);
  useEffect(() => { if (view.current) forceLinting(view.current); }, [recheck]);

  useEffect(() => {
    if (!apiRef) return;
    apiRef.current = {
      focus: () => view.current?.focus(),
      insert: (text) => {
        const v = view.current;
        if (!v) return;
        const { head } = v.state.selection.main;
        const line = v.state.doc.lineAt(head);
        // Dòng đang đứng có chữ → chèn thành dòng mới bên dưới, không cắt ngang dòng.
        const at = line.text.trim() ? line.to : head;
        const insert = line.text.trim() ? `\n${text}` : text;
        v.dispatch({ changes: { from: at, insert }, selection: { anchor: at + insert.length }, scrollIntoView: true });
        v.focus();
      },
    };
    return () => { apiRef.current = null; };
  }, [apiRef]);

  return <div ref={host} className={`code-field ${className ?? ""}`} />;
}
