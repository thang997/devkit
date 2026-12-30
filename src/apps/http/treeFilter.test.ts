import { describe, expect, it } from "vitest";
import { filterTree } from "./treeFilter";
import type { TreeNode } from "./collections";

const req = (id: string, name: string, url = ""): TreeNode => ({ kind: "req", id, name, req: { method: "GET", url, headers: [], body: "", insecure: false } });
const tree: TreeNode[] = [
  { kind: "folder", id: "f1", name: "Người dùng", open: false, children: [req("r1", "Lấy token", "https://x/auth/token"), req("r2", "Danh sách", "https://x/users")] },
  { kind: "folder", id: "f2", name: "Orders", open: false, children: [req("r3", "Create order", "https://x/orders")] },
  req("r4", "Ping", "https://x/ping"),
];

describe("filterTree", () => {
  it("ô trống giữ nguyên cây", () => {
    expect(filterTree(tree, "  ").nodes).toBe(tree);
  });
  it("khớp tên request bỏ dấu, thư mục cha mở ra", () => {
    const r = filterTree(tree, "lay tok");
    expect(r.matched).toBe(1);
    expect(r.total).toBe(4);
    expect(r.nodes).toHaveLength(1);
    const f = r.nodes[0];
    expect(f.kind === "folder" && f.open && f.children.map((c) => c.id)).toEqual(["r1"]);
  });
  it("khớp theo URL", () => {
    expect(filterTree(tree, "/users").nodes.map((n) => n.id)).toEqual(["f1"]);
  });
  it("thư mục khớp tên giữ cả nhánh", () => {
    const r = filterTree(tree, "orders");
    expect(r.matched).toBe(1);
    expect(r.nodes.map((n) => n.id)).toEqual(["f2"]);
  });
  it("không khớp gì", () => {
    expect(filterTree(tree, "zzz")).toEqual({ nodes: [], matched: 0, total: 4 });
  });
});
