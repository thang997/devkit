import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { loadScriptEngine } from "./scriptEngine";
import { getVars, removeVar, runPreScript, runScript, scriptSyntaxError, setVar, type FolderScope } from "./vars";

/** Giả lập hai thư mục lồng nhau: root (collection) → leaf (thư mục chứa request). */
function fakeScope() {
  const root: Record<string, string> = { baseUrl: "https://root", shared: "root" };
  const leaf: Record<string, string> = { shared: "leaf" };
  const scope: FolderScope = {
    folderVars: () => ({ ...root, ...leaf }),
    setFolder: (name, value, where) => {
      const f = where === "owner" ? (name in leaf ? leaf : name in root ? root : null) : where === "root" ? root : leaf;
      if (!f) return false;
      if (value === null) delete f[name];
      else f[name] = value;
      return true;
    },
  };
  return { root, leaf, scope };
}

const resp = { status: 200, headers: [] as [string, string][], body: '{"token":"t1"}' };

describe("script thấy biến thư mục", () => {
  beforeEach(() => { for (const k of Object.keys(getVars())) removeVar(k); });

  it("getVar / vars: biến thư mục đè biến chung, thư mục gần nhất thắng", async () => {
    setVar("shared", "global");
    setVar("onlyGlobal", "g");
    const { scope } = fakeScope();
    const r = await runPreScript(`setVar("out", getVar("shared") + "|" + vars.baseUrl + "|" + getVar("onlyGlobal"));`, { method: "GET", url: "", body: "", headers: {} }, scope);
    expect(r.ok).toBe(true);
    expect(getVars().out).toBe("leaf|https://root|g");
  });

  it("setVar ghi vào thư mục đang có biến, biến mới vào biến chung; setFolderVar vào thư mục gần nhất", async () => {
    const { root, leaf, scope } = fakeScope();
    await runScript(`setVar("baseUrl", "https://new"); setVar("token", json.token); setFolderVar("orderId", "o1");`, resp, scope);
    expect(root.baseUrl).toBe("https://new");
    expect(getVars().token).toBe("t1");
    expect(getVars().baseUrl).toBeUndefined();
    expect(leaf.orderId).toBe("o1");
  });

  it("pm.collectionVariables.set biến mới → thư mục gốc; unset xoá ở thư mục có biến", async () => {
    const { root, leaf, scope } = fakeScope();
    await runScript(`pm.collectionVariables.set("c", "1"); pm.environment.unset("shared"); pm.environment.set("e", pm.variables.get("baseUrl"));`, resp, scope);
    expect(root.c).toBe("1");
    expect("shared" in leaf).toBe(false);
    expect(root.shared).toBe("root");
    expect(getVars().e).toBe("https://root");
  });

  it("setGlobalVar luôn ghi biến chung, kể cả khi thư mục có biến cùng tên", async () => {
    const { root, scope } = fakeScope();
    await runScript(`setGlobalVar("baseUrl", "https://g");`, resp, scope);
    expect(getVars().baseUrl).toBe("https://g");
    expect(root.baseUrl).toBe("https://root");
  });

  it("không có thư mục → như cũ, dùng biến chung", async () => {
    await runScript(`setFolderVar("x", "1"); pm.collectionVariables.set("y", "2");`, resp);
    expect(getVars()).toMatchObject({ x: "1", y: "2" });
  });
});

describe("kiểm cú pháp script lúc gõ", () => {
  beforeAll(async () => { await loadScriptEngine(); });
  it("đúng cú pháp / trống → null, không chạy script", async () => {
    expect(scriptSyntaxError("")).toBeNull();
    expect(scriptSyntaxError(`setFolderVar("token", json.accessToken)`)).toBeNull();
    expect(scriptSyntaxError(`throw new Error("x")`)).toBeNull();
  });
  it("sai cú pháp → thông báo", async () => {
    expect(scriptSyntaxError(`setVar("token", json.accessToken`)).toBeTruthy();
    expect(scriptSyntaxError(`let let = 1`)).toBeTruthy();
  });
});

describe("máy script QuickJS (không eval, không thấy app)", () => {
  beforeEach(() => { for (const k of Object.keys(getVars())) removeVar(k); });

  it("pm.test / pm.expect / pm.response, kết quả gộp vào thông báo", async () => {
    const r = await runScript(`
      pm.test("status", () => pm.response.to.have.status(200));
      pm.test("token", () => pm.expect(pm.response.json().token).to.equal("t1"));
      pm.test("sai", () => pm.expect(1).to.be.above(5));
      pm.environment.set("tk", pm.response.json().token);
      console.log("hi", { a: 1 });
    `, resp);
    expect(r.ok).toBe(false);
    expect(r.message).toContain("expected 1 to be above 5");
    expect(getVars().tk).toBe("t1");
  });

  it("không có window / localStorage / __TAURI_INTERNALS__", async () => {
    await runScript(`setVar("w", typeof window + "," + typeof localStorage + "," + typeof __TAURI_INTERNALS__ + "," + typeof fetch);`, resp);
    expect(getVars().w).toBe("undefined,undefined,undefined,undefined");
  });

  it("lỗi lúc chạy báo kèm dòng; vòng lặp vô hạn bị dừng", async () => {
    const e = await runScript(`const a = 1;\nnull.x;`, resp);
    expect(e.ok).toBe(false);
    expect(e.message).toMatch(/line 2/);
    const loop = await runPreScript("while (true) {}", { method: "GET", url: "", body: "", headers: {} });
    expect(loop.ok).toBe(false);
    expect(loop.message).toContain("3s");
  }, 10000);

  it("btoa / atob như trình duyệt", async () => {
    await runScript(`setVar("b", btoa("user:pa ss")); setVar("a", atob(btoa("xy")));`, resp);
    expect(getVars().b).toBe("dXNlcjpwYSBzcw==");
    expect(getVars().a).toBe("xy");
  });

  it("replaceIn dùng biến + biến động; return giữa script vẫn được", async () => {
    setVar("host", "a.com");
    await runPreScript(`setVar("u", pm.variables.replaceIn("https://{{host}}/{{$timestamp}}")); return; setVar("no", "1");`, { method: "GET", url: "", body: "", headers: {} });
    expect(getVars().u).toMatch(/^https:\/\/a\.com\/\d{10}$/);
    expect(getVars().no).toBeUndefined();
  });
});

describe("pm.expect kiểu chai", () => {
  beforeAll(async () => { await loadScriptEngine(); });
  const run = async (code: string) => (await runScript(code, { status: 200, headers: [], body: '{"items":[1,2],"name":"An","n":5}' })).tests;

  it("a/an, not, lengthOf, match, oneOf, keys, empty, exist, at.least", async () => {
    const tests = await run(`
      pm.test("a", () => pm.expect(json.items).to.be.an("array"));
      pm.test("a2", () => pm.expect(json.name).to.be.a("string").and.to.equal("An"));
      pm.test("not", () => pm.expect(json.n).to.not.equal(4));
      pm.test("len", () => pm.expect(json.items).to.have.lengthOf(2));
      pm.test("match", () => pm.expect(json.name).to.match(/^A/));
      pm.test("oneOf", () => pm.expect(json.n).to.be.oneOf([4, 5]));
      pm.test("keys", () => pm.expect(json).to.have.keys("items", "name"));
      pm.test("empty", () => pm.expect([]).to.be.empty);
      pm.test("exist", () => pm.expect(json.name).to.exist);
      pm.test("least", () => pm.expect(json.n).to.be.at.least(5));
      pm.test("status", () => pm.expect(pm.response).to.have.status(200));
    `);
    expect(tests.filter((x) => !x.ok)).toEqual([]);
    expect(tests).toHaveLength(11);
  });
  it("trượt có thông báo rõ, kể cả với not", async () => {
    const tests = await run(`
      pm.test("type", () => pm.expect(json.n).to.be.a("string"));
      pm.test("neg", () => pm.expect(json.n).to.not.equal(5));
    `);
    expect(tests.map((x) => x.msg)).toEqual(["expected 5 to be a string", "expected 5 not to equal 5"]);
  });
});
