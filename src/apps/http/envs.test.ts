import { beforeEach, describe, expect, it } from "vitest";
import { activeEnvVars, addEnv, asEnvState, getEnvState, lookupLayers, mergeLayers, removeEnv, setActiveEnv, setEnvVar, type VarLayer } from "./envs";
import { getVars, removeVar, runPreScript, runScript, setVar } from "./vars";
import { shortPath } from "./label";
import { jsonIssue, scriptIssue } from "./codeLint";
import { suggestVarName } from "./extract";

const resp = { status: 200, headers: [] as [string, string][], body: '{"token":"t1"}' };
const noReq = { method: "GET", url: "", body: "", headers: {} };

function reset() {
  for (const e of getEnvState().list) removeEnv(e.id);
  for (const k of Object.keys(getVars())) removeVar(k);
}

describe("environment: thứ tự ưu tiên biến", () => {
  it("lớp sau đè lớp trước: global ‹ env ‹ thư mục gốc ‹ thư mục gần nhất", () => {
    const layers: VarLayer[] = [
      { source: "G", vars: { a: "g", b: "g", c: "g", d: "g" } },
      { source: "E", vars: { b: "e", c: "e", d: "e" } },
      { source: "F1", vars: { c: "f1", d: "f1" } },
      { source: "F2", vars: { d: "f2" } },
    ];
    expect(mergeLayers(layers)).toEqual({ a: "g", b: "e", c: "f1", d: "f2" });
    expect(lookupLayers(layers, "b")).toEqual({ value: "e", source: "E" });
    expect(lookupLayers(layers, "d")).toEqual({ value: "f2", source: "F2" });
    expect(lookupLayers(layers, "zz")).toBeNull();
    // Biến rỗng vẫn là "có khai báo".
    expect(lookupLayers([{ source: "E", vars: { e: "" } }], "e")).toEqual({ value: "", source: "E" });
  });

  it("asEnvState bỏ dữ liệu hỏng, active trỏ env không tồn tại → null", () => {
    expect(asEnvState(null)).toEqual({ list: [], active: null });
    const s = asEnvState({ list: [{ id: "x", name: "Dev", kind: "weird", vars: { a: 1 } }, { nope: 1 }], active: "missing" });
    expect(s.list).toEqual([{ id: "x", name: "Dev", kind: "dev", vars: { a: "1" } }]);
    expect(s.active).toBeNull();
  });
});

describe("script thấy environment đang chọn", () => {
  beforeEach(reset);

  it("getVar: env đè biến chung; pm.environment.set ghi vào env; setVar biến mới → biến chung", async () => {
    setVar("host", "global");
    const id = addEnv("Staging", "staging");
    setEnvVar(id, "host", "staging.local");
    setActiveEnv(id);
    await runPreScript(`setVar("seen", getVar("host")); pm.environment.set("token", "abc");`, noReq);
    expect(getVars().seen).toBe("staging.local");
    expect(activeEnvVars().token).toBe("abc");
    expect(getVars().token).toBeUndefined();
  });

  it("setVar biến env đang có → cập nhật env (không bị env che); unset xoá ở env", async () => {
    const id = addEnv("Dev");
    setEnvVar(id, "token", "old");
    setActiveEnv(id);
    await runScript(`setVar("token", json.token);`, resp);
    expect(activeEnvVars().token).toBe("t1");
    expect(getVars().token).toBeUndefined();
    await runScript(`pm.environment.unset("token");`, resp);
    expect("token" in activeEnvVars()).toBe(false);
  });

  it("không chọn environment → pm.environment.set như setVar (biến chung)", async () => {
    addEnv("Unused");
    setActiveEnv(null);
    await runScript(`pm.environment.set("x", "1");`, resp);
    expect(getVars().x).toBe("1");
  });
});

describe("tiện ích nhỏ", () => {
  it("shortPath: đoạn cuối đường dẫn", () => {
    expect(shortPath("https://rsreg.a.vn/api/Auth/Token?x=1")).toBe("…/Auth/Token");
    expect(shortPath("{{baseUrl}}/profile/{id}")).toBe("/profile/{id}");
    expect(shortPath("https://a.com")).toBe("a.com");
    expect(shortPath("")).toBe("");
  });

  it("suggestVarName: khoá cuối không phải chỉ số", () => {
    expect(suggestVarName("data.accessToken")).toBe("accessToken");
    expect(suggestVarName("items[0]")).toBe("items");
    expect(suggestVarName('data["full name"]')).toBe("full_name");
    expect(suggestVarName("")).toBe("value");
  });

  it("jsonIssue: {{biến}} không báo lỗi; lỗi trỏ đúng vị trí", () => {
    expect(jsonIssue('{"a": {{n}}, "b": "{{s}}"}')).toBeNull();
    expect(jsonIssue("a=1&b=2")).toBeNull();
    const e = jsonIssue('{\n  "a": 1\n  "b": 2\n}');
    expect(e).not.toBeNull();
    expect(e!.from).toBe('{\n  "a": 1\n  '.length);
  });

  it("scriptIssue: gạch dòng báo trong lỗi", () => {
    const src = "const a = 1;\n  setVar(\"x\"\nfoo();";
    const i = scriptIssue(src, "expecting ')' (line 2)");
    expect(src.slice(i!.from, i!.to)).toBe('setVar("x"');
    expect(i!.message).toBe("expecting ')'");
    expect(scriptIssue(src, null)).toBeNull();
  });
});
