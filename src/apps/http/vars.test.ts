import { beforeEach, describe, expect, it } from "vitest";
import { getVars, removeVar, runPreScript, runScript, setVar, type FolderScope } from "./vars";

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

  it("getVar / vars: biến thư mục đè biến chung, thư mục gần nhất thắng", () => {
    setVar("shared", "global");
    setVar("onlyGlobal", "g");
    const { scope } = fakeScope();
    const r = runPreScript(`setVar("out", getVar("shared") + "|" + vars.baseUrl + "|" + getVar("onlyGlobal"));`, { method: "GET", url: "", body: "", headers: {} }, scope);
    expect(r.ok).toBe(true);
    expect(getVars().out).toBe("leaf|https://root|g");
  });

  it("setVar ghi vào thư mục đang có biến, biến mới vào biến chung; setFolderVar vào thư mục gần nhất", () => {
    const { root, leaf, scope } = fakeScope();
    runScript(`setVar("baseUrl", "https://new"); setVar("token", json.token); setFolderVar("orderId", "o1");`, resp, scope);
    expect(root.baseUrl).toBe("https://new");
    expect(getVars().token).toBe("t1");
    expect(getVars().baseUrl).toBeUndefined();
    expect(leaf.orderId).toBe("o1");
  });

  it("pm.collectionVariables.set biến mới → thư mục gốc; unset xoá ở thư mục có biến", () => {
    const { root, leaf, scope } = fakeScope();
    runScript(`pm.collectionVariables.set("c", "1"); pm.environment.unset("shared"); pm.environment.set("e", pm.variables.get("baseUrl"));`, resp, scope);
    expect(root.c).toBe("1");
    expect("shared" in leaf).toBe(false);
    expect(root.shared).toBe("root");
    expect(getVars().e).toBe("https://root");
  });

  it("không có thư mục → như cũ, dùng biến chung", () => {
    runScript(`setFolderVar("x", "1"); pm.collectionVariables.set("y", "2");`, resp);
    expect(getVars()).toMatchObject({ x: "1", y: "2" });
  });
});
