/**
 * Giao diện CodeMirror của app HTTP (ô Body / Script) — ăn theo theme sáng/tối qua biến CSS (`--bg`, `--fg`, `--hl-*`
 * trong styles.css). Chép gọn từ theme của app Editor (không import chéo app).
 */
import { EditorView } from "@codemirror/view";
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { tags as t } from "@lezer/highlight";

const MONO = '"Cascadia Mono", "SF Mono", Menlo, Consolas, "DejaVu Sans Mono", "Ubuntu Mono", monospace';

export const cmTheme = EditorView.theme({
  "&": { height: "100%", color: "var(--fg)", backgroundColor: "transparent", fontSize: "12.5px" },
  "&.cm-focused": { outline: "none" },
  ".cm-scroller": { fontFamily: MONO, lineHeight: "1.55" },
  ".cm-content": { caretColor: "var(--fg)", padding: "4px 0" },
  ".cm-cursor, .cm-dropCursor": { borderLeftColor: "var(--fg)" },
  "&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection": {
    backgroundColor: "var(--hl-selection) !important",
  },
  ".cm-activeLine": { backgroundColor: "transparent" },
  "&.cm-focused .cm-activeLine": { backgroundColor: "var(--hl-active-line)" },
  ".cm-selectionMatch": { backgroundColor: "var(--hl-match)" },
  ".cm-searchMatch": { backgroundColor: "var(--hl-search)", outline: "1px solid var(--warn)" },
  ".cm-searchMatch.cm-searchMatch-selected": { backgroundColor: "var(--hl-search-sel)" },
  "&.cm-focused .cm-matchingBracket": { backgroundColor: "var(--hl-match)", outline: "1px solid var(--muted)" },
  "&.cm-focused .cm-nonmatchingBracket": { color: "var(--danger)" },
  ".cm-gutters": { backgroundColor: "transparent", color: "var(--muted)", border: "none" },
  ".cm-lineNumbers .cm-gutterElement": { padding: "0 6px 0 12px", minWidth: "32px" },
  ".cm-activeLineGutter": { backgroundColor: "transparent", color: "var(--fg)" },
  ".cm-gutterElement.cm-err-line": { color: "var(--danger)", fontWeight: "700" },
  ".cm-foldGutter .cm-gutterElement": { padding: "0 4px 0 0", color: "var(--muted)" },
  ".cm-foldPlaceholder": { backgroundColor: "var(--bg-3)", border: "1px solid var(--line)", color: "var(--muted)", padding: "0 4px" },
  ".cm-placeholder": { color: "var(--muted)" },
  ".cm-tooltip": { backgroundColor: "var(--bg-2)", border: "1px solid var(--line)", color: "var(--fg)", borderRadius: "3px", boxShadow: "var(--shadow-float)" },
  ".cm-tooltip-lint": { padding: "0" },
  ".cm-diagnostic": { padding: "4px 8px", fontSize: "12px", fontFamily: "inherit" },
  ".cm-diagnostic-error": { borderLeft: "none", color: "var(--fg)" },
  ".cm-lintRange-error": { backgroundImage: "none", textDecoration: "underline wavy var(--danger)", textUnderlineOffset: "3px" },
  ".cm-lintPoint-error:after": { borderBottomColor: "var(--danger)" },
  ".cm-panels": { backgroundColor: "var(--bg-2)", color: "var(--fg)" },
  ".cm-panels.cm-panels-top": { borderBottom: "1px solid var(--line)" },
  ".cm-panels.cm-panels-bottom": { borderTop: "1px solid var(--line)" },
  ".cm-panel.cm-search": { padding: "6px 8px", fontSize: "12px" },
  ".cm-panel input[type=text], .cm-textfield": {
    backgroundColor: "var(--bg-1)", color: "var(--fg)", border: "1px solid var(--line)", borderRadius: "3px", padding: "3px 6px", fontSize: "12px",
  },
  ".cm-button": { backgroundImage: "none", backgroundColor: "var(--bg-3)", color: "var(--fg)", border: "1px solid var(--line)", borderRadius: "3px", padding: "2px 8px" },
  ".cm-panel.cm-search label": { color: "var(--muted)", fontSize: "12px" },
  ".cm-panel button[name=close]": { color: "var(--muted)", fontSize: "16px" },
});

const hl = HighlightStyle.define([
  { tag: [t.keyword, t.operatorKeyword, t.modifier, t.controlKeyword, t.definitionKeyword, t.moduleKeyword], color: "var(--hl-keyword)" },
  { tag: [t.string, t.special(t.string), t.regexp], color: "var(--hl-string)" },
  { tag: [t.number, t.bool, t.null, t.atom], color: "var(--hl-number)" },
  { tag: [t.comment, t.lineComment, t.blockComment, t.docComment], color: "var(--hl-comment)", fontStyle: "italic" },
  { tag: [t.function(t.variableName), t.function(t.propertyName)], color: "var(--hl-function)" },
  { tag: [t.typeName, t.className, t.namespace, t.standard(t.variableName)], color: "var(--hl-type)" },
  { tag: [t.propertyName], color: "var(--hl-property)" },
  { tag: [t.variableName, t.labelName], color: "var(--fg)" },
  { tag: [t.definition(t.variableName), t.definition(t.propertyName)], color: "var(--hl-def)" },
  { tag: [t.invalid], color: "var(--danger)" },
  { tag: [t.punctuation, t.separator, t.bracket], color: "var(--hl-punct)" },
]);

export const cmHighlight = syntaxHighlighting(hl);
