import { fold } from "../../shell/Highlight";
import type { TreeNode } from "./collections";

/**
 * Lọc cây collection theo ô tìm (thuần — có test). Mọi từ của `q` phải có trong tên (bỏ dấu, không phân biệt hoa thường);
 * request còn khớp theo URL. Thư mục khớp tên → giữ cả nhánh; thư mục có con khớp → giữ, chỉ còn các con khớp.
 * Thư mục được giữ luôn MỞ (bản sao `open: true`, không đổi store). `matched` = số request còn hiện, `total` = tổng request.
 */
export function filterTree(nodes: TreeNode[], q: string): { nodes: TreeNode[]; matched: number; total: number } {
  const words = fold(q).split(/\s+/).filter(Boolean);
  let matched = 0, total = 0;
  const hit = (s: string) => { const f = fold(s); return words.every((w) => f.includes(w)); };
  const countReqs = (n: TreeNode): number => (n.kind === "req" ? 1 : n.children.reduce((a, c) => a + countReqs(c), 0));
  const openAll = (n: TreeNode): TreeNode => (n.kind === "req" ? n : { ...n, open: true, children: n.children.map(openAll) });
  const walk = (list: TreeNode[]): TreeNode[] => {
    const out: TreeNode[] = [];
    for (const n of list) {
      if (n.kind === "req") {
        total++;
        if (hit(n.name) || hit(n.req.url)) { matched++; out.push(n); }
        continue;
      }
      if (hit(n.name)) {
        const c = countReqs(n);
        total += c; matched += c;
        out.push(openAll(n));
        continue;
      }
      const kids = walk(n.children);
      if (kids.length) out.push({ ...n, open: true, children: kids });
    }
    return out;
  };
  if (!words.length) return { nodes, matched: 0, total: 0 };
  return { nodes: walk(nodes), matched, total };
}
