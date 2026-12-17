// Cảnh: app Git với repo giả "web-shop" (Changes + diff, History + commit). Xem đầu shoot.mjs về cách viết cảnh.
const ROOT = "D:/work/acme";
const storage = {
  "devstation.git.repos": [
    { path: `${ROOT}/api-gateway`, name: "api-gateway" },
    { path: `${ROOT}/design-system`, name: "design-system" },
    { path: `${ROOT}/infra`, name: "infra" },
    { path: `${ROOT}/web-shop`, name: "web-shop" },
  ],
};

// Chạy TRONG trang → không dùng biến bên ngoài hàm.
const handlers = () => {
  window.isTauri = true;
  const now = Math.floor(Date.now() / 1000);
  const H = 3600, D = 86400;
  const hex = (i) => { let s = ""; let x = (i + 7) * 2654435761; for (let k = 0; k < 40; k++) { x = (x * 1103515245 + 12345) >>> 0; s += "0123456789abcdef"[x >>> 28]; } return s; };

  const files = [
    { path: "src/cart/CartSummary.tsx", orig: null, x: ".", y: "M", kind: "changed" },
    { path: "src/cart/useCart.ts", orig: null, x: ".", y: "M", kind: "changed" },
    { path: "src/checkout/PromoCode.tsx", orig: null, x: "?", y: "?", kind: "untracked" },
    { path: "src/checkout/promo.test.ts", orig: null, x: "?", y: "?", kind: "untracked" },
    { path: "src/api/orders.ts", orig: null, x: ".", y: "M", kind: "changed" },
    { path: "src/styles/checkout.css", orig: null, x: ".", y: "M", kind: "changed" },
    { path: "src/utils/currency.ts", orig: null, x: ".", y: "D", kind: "changed" },
    { path: "src/utils/money.ts", orig: null, x: "?", y: "?", kind: "untracked" },
    { path: "package.json", orig: null, x: ".", y: "M", kind: "changed" },
    { path: "CHANGELOG.md", orig: null, x: ".", y: "M", kind: "changed" },
  ];
  const status = { branch: "feature/promo-codes", head: hex(0), upstream: "origin/feature/promo-codes", ahead: 2, behind: 0, files, conflicted: false, merging: false, stashCount: 1, fetchedAt: now - 120 };

  const cartDiff = `diff --git a/src/cart/CartSummary.tsx b/src/cart/CartSummary.tsx
index 3f2a9c1..b81e4d0 100644
--- a/src/cart/CartSummary.tsx
+++ b/src/cart/CartSummary.tsx
@@ -1,12 +1,15 @@
 import { useMemo } from "react";
 import { useCart } from "./useCart";
-import { formatCurrency } from "../utils/currency";
+import { formatMoney } from "../utils/money";
+import { PromoCode } from "../checkout/PromoCode";
+import type { Promo } from "../api/orders";

 interface Props {
   currency: string;
+  onApplyPromo?: (code: string) => Promise<Promo | null>;
 }

-export function CartSummary({ currency }: Props) {
-  const { items, shipping } = useCart();
+export function CartSummary({ currency, onApplyPromo }: Props) {
+  const { items, shipping, promo } = useCart();
   const subtotal = useMemo(
     () => items.reduce((sum, it) => sum + it.price * it.qty, 0),
     [items],
@@ -18,21 +21,34 @@ export function CartSummary({ currency }: Props) {
   const tax = Math.round(subtotal * 0.08);
-  const total = subtotal + shipping + tax;
+  const discount = promo ? Math.min(subtotal, promo.kind === "percent"
+    ? Math.round((subtotal * promo.value) / 100)
+    : promo.value) : 0;
+  const total = subtotal - discount + shipping + tax;

   return (
     <section className="cart-summary">
       <h2>Order summary</h2>
       <dl>
         <dt>Subtotal</dt>
-        <dd>{formatCurrency(subtotal, currency)}</dd>
+        <dd>{formatMoney(subtotal, currency)}</dd>
+        {discount > 0 && (
+          <>
+            <dt>Discount ({promo!.code})</dt>
+            <dd className="discount">-{formatMoney(discount, currency)}</dd>
+          </>
+        )}
         <dt>Shipping</dt>
-        <dd>{shipping ? formatCurrency(shipping, currency) : "Free"}</dd>
+        <dd>{shipping ? formatMoney(shipping, currency) : "Free"}</dd>
         <dt>Tax</dt>
-        <dd>{formatCurrency(tax, currency)}</dd>
+        <dd>{formatMoney(tax, currency)}</dd>
       </dl>
+      {onApplyPromo && <PromoCode onApply={onApplyPromo} />}
       <div className="total">
         <span>Total</span>
-        <strong>{formatCurrency(total, currency)}</strong>
+        <strong>{formatMoney(total, currency)}</strong>
       </div>
     </section>
   );
`;
  const genericDiff = (f) => `diff --git a/${f} b/${f}
index 1a2b3c4..5d6e7f8 100644
--- a/${f}
+++ b/${f}
@@ -10,7 +10,9 @@
 export async function placeOrder(cart: Cart): Promise<Order> {
-  const res = await http.post("/orders", cart);
+  const res = await http.post("/orders", { ...cart, promo: cart.promo?.code ?? null }, {
+    headers: { "Idempotency-Key": crypto.randomUUID() },
+  });
   if (!res.ok) throw new OrderError(res.status, await res.text());
   return res.json();
 }
`;

  const subjects = [
    ["Add promo code input to checkout", "Alex Morgan", "HEAD -> feature/promo-codes"],
    ["Validate promo codes against the orders API", "Alex Morgan", ""],
    ["Merge pull request #418 from acme/fix/tax-rounding", "Jordan Lee", "origin/main, main"],
    ["Fix tax rounding for multi-currency carts", "Sam Rivera", ""],
    ["Bump vite from 6.2.1 to 6.3.0", "dependabot[bot]", ""],
    ["Show estimated delivery date on product page", "Taylor Kim", ""],
    ["Refactor useCart into a zustand store", "Alex Morgan", ""],
    ["Add skeleton loading state to product grid", "Casey Nguyen", "v2.14.0"],
    ["Release v2.14.0", "Jordan Lee", ""],
    ["Fix image lazy loading on Safari", "Sam Rivera", ""],
    ["Add wishlist button to product cards", "Taylor Kim", ""],
    ["Translate checkout flow to German and French", "Casey Nguyen", ""],
    ["Cache category tree in localStorage", "Alex Morgan", ""],
    ["Remove legacy jQuery carousel", "Jordan Lee", ""],
    ["Add e2e tests for guest checkout", "Sam Rivera", ""],
    ["Improve search relevance for SKU queries", "Taylor Kim", ""],
    ["Fix layout shift in header on mobile", "Casey Nguyen", ""],
    ["Add Apple Pay to payment methods", "Alex Morgan", ""],
    ["Update README with local setup steps", "Jordan Lee", ""],
    ["Paginate order history", "Sam Rivera", ""],
    ["Fix currency symbol for JPY", "Taylor Kim", ""],
    ["Add structured data for products (SEO)", "Casey Nguyen", ""],
    ["Bump react from 19.0.0 to 19.1.0", "dependabot[bot]", ""],
    ["Extract Button and Input into design-system", "Alex Morgan", ""],
    ["Release v2.13.0", "Jordan Lee", "v2.13.0"],
    ["Add rate limiting to newsletter signup", "Sam Rivera", ""],
    ["Fix broken link in footer", "Taylor Kim", ""],
    ["Add dark mode toggle", "Casey Nguyen", ""],
  ];
  const offs = [0.4 * H, 2 * H, 5 * H, 6 * H, 20 * H, D + 3 * H, 2 * D, 2 * D + 5 * H, 3 * D, 4 * D, 5 * D, 6 * D, 8 * D, 9 * D, 10 * D, 12 * D, 13 * D, 15 * D, 16 * D, 18 * D, 20 * D, 22 * D, 25 * D, 27 * D, 30 * D, 33 * D, 36 * D, 40 * D];
  const log = subjects.map(([subject, author, refs], i) => {
    const hash = hex(i);
    return { hash, short: hash.slice(0, 7), author, time: now - offs[i], refs, subject };
  });

  const branches = [
    { name: "feature/promo-codes", remote: false, upstream: "origin/feature/promo-codes", current: true, time: now - 0.4 * H, subject: subjects[0][0] },
    { name: "main", remote: false, upstream: "origin/main", current: false, time: now - 5 * H, subject: subjects[2][0] },
    { name: "fix/tax-rounding", remote: false, upstream: "", current: false, time: now - 6 * H, subject: subjects[3][0] },
    { name: "origin/main", remote: true, upstream: "", current: false, time: now - 5 * H, subject: subjects[2][0] },
    { name: "origin/feature/promo-codes", remote: true, upstream: "", current: false, time: now - 2 * H, subject: subjects[1][0] },
  ];

  const show = (hash) => {
    const c = log.find((x) => x.hash === hash) ?? log[1];
    return `commit ${c.hash}
Author:     ${c.author} <${c.author.toLowerCase().replace(/[^a-z]+/g, ".")}@example.com>
AuthorDate: ${new Date(c.time * 1000).toString()}
Commit:     ${c.author} <${c.author.toLowerCase().replace(/[^a-z]+/g, ".")}@example.com>
CommitDate: ${new Date(c.time * 1000).toString()}

    ${c.subject}

    Calls POST /promos/validate before applying a code and caches the
    result for the session. Invalid or expired codes show an inline error.

 src/api/orders.ts          | 28 ++++++++++++++++++++++++----
 src/cart/useCart.ts        | 12 +++++++++---
 2 files changed, 33 insertions(+), 7 deletions(-)

diff --git a/src/api/orders.ts b/src/api/orders.ts
index 9c1d2e3..4f5a6b7 100644
--- a/src/api/orders.ts
+++ b/src/api/orders.ts
@@ -1,9 +1,16 @@
 import { http } from "./http";
-import type { Cart, Order } from "./types";
+import type { Cart, Order, Money } from "./types";
+
+export interface Promo {
+  code: string;
+  kind: "percent" | "fixed";
+  value: Money;
+  expiresAt: string;
+}

 export class OrderError extends Error {
   constructor(public status: number, message: string) {
     super(message);
   }
 }
@@ -24,6 +31,23 @@ export async function getOrder(id: string): Promise<Order> {
   return res.json();
 }

+const promoCache = new Map<string, Promo | null>();
+
+export async function validatePromo(code: string): Promise<Promo | null> {
+  const key = code.trim().toUpperCase();
+  if (promoCache.has(key)) return promoCache.get(key)!;
+  const res = await http.post("/promos/validate", { code: key });
+  if (res.status === 404) {
+    promoCache.set(key, null);
+    return null;
+  }
+  if (!res.ok) throw new OrderError(res.status, await res.text());
+  const promo: Promo = await res.json();
+  promoCache.set(key, promo);
+  return promo;
+}
+
 export async function listOrders(page = 1): Promise<Order[]> {
-  const res = await http.get(\`/orders?page=\${page}\`);
+  const res = await http.get(\`/orders?page=\${page}&size=20\`);
   return res.json();
 }
diff --git a/src/cart/useCart.ts b/src/cart/useCart.ts
index 7e8f9a0..1b2c3d4 100644
--- a/src/cart/useCart.ts
+++ b/src/cart/useCart.ts
@@ -3,12 +3,18 @@ import { create } from "zustand";
 interface CartState {
   items: CartItem[];
   shipping: number;
+  promo: Promo | null;
   add: (item: CartItem) => void;
   remove: (sku: string) => void;
+  applyPromo: (code: string) => Promise<boolean>;
 }

 export const useCart = create<CartState>((set) => ({
   items: [],
   shipping: 0,
-  add: (item) => set((s) => ({ items: [...s.items, item] })),
+  promo: null,
+  add: (item) => set((s) => ({ items: mergeItem(s.items, item) })),
   remove: (sku) => set((s) => ({ items: s.items.filter((i) => i.sku !== sku) })),
+  applyPromo: async (code) => {
+    const promo = await validatePromo(code);
+    set({ promo });
+    return !!promo;
+  },
 }));
`;
  };

  const summary = (path) => {
    if (path.endsWith("web-shop")) return status;
    const b = { "api-gateway": "main", "design-system": "develop", infra: "main" }[path.split("/").pop()] ?? "main";
    return { ...status, branch: b, upstream: `origin/${b}`, ahead: 0, behind: path.endsWith("infra") ? 3 : 0, files: path.endsWith("design-system") ? files.slice(0, 2) : [], stashCount: 0 };
  };

  return {
    app_claim: true,
    git_status: ({ path }) => summary(path),
    git_branches: branches,
    git_log: ({ skip }) => (skip ? [] : log),
    git_head_pushed: false,
    git_file_diff: ({ file }) => (file === "src/cart/CartSummary.tsx" ? cartDiff : genericDiff(file)),
    git_show: ({ hash }) => show(hash),
  };
};

export const scenes = [
  {
    name: "git",
    query: "?app=git",
    storage,
    handlers,
    run: `
      click(await until(() => byText(".empty-repo", "web-shop")));
      const row = await until(() => byText(".file-row, [data-i]", "CartSummary.tsx"));
      click(row);
      await until(() => document.querySelector(".dv"));
      const box = $(".commit-summary input"); if (box) type(box, "Apply promo discount in cart summary");
    `,
    wait: 1000,
  },
  {
    name: "git-history",
    query: "?app=git",
    storage,
    handlers,
    run: `
      click(await until(() => byText(".empty-repo", "web-shop")));
      click(await until(() => byText(".git-left-tabs button", "History")));
      const row = await until(() => byText(".history-row", "Validate promo codes"));
      click(row);
      await until(() => document.querySelector(".cv-split, .dv"));
    `,
    wait: 1000,
  },
];
