// Cảnh: app HTTP Client — cây collection (có thư mục PROD), request POST đang mở, đã gửi và hiện response JSON.
const H = (name, value, on = true) => ({ name, value, on });
const JSON_H = H("Content-Type", "application/json");
const AUTH = { type: "bearer", token: "{{token}}", username: "", password: "", key: "", value: "" };
const req = (id, name, method, url, extra = {}) => ({
  kind: "req", id, name,
  req: { method, url, headers: [], body: "", insecure: false, auth: { ...AUTH }, preScript: "", script: "", ...extra },
});
const orderBody = JSON.stringify({
  customerId: "cus_8f2a41",
  currency: "USD",
  items: [
    { sku: "KB-MX-104", name: "Mechanical keyboard", qty: 1, price: 129.0 },
    { sku: "MS-WL-220", name: "Wireless mouse", qty: 2, price: 39.5 },
  ],
  shipping: { method: "express", address: { city: "Berlin", country: "DE", zip: "10115" } },
  note: "Leave at the front desk",
}, null, 2);

const collections = [
  {
    kind: "folder", id: "f-shop", name: "Shop API", open: true, env: "dev", children: [
      {
        kind: "folder", id: "f-orders", name: "Orders", open: true, children: [
          req("r-orders-list", "List orders", "GET", "{{baseUrl}}/v1/orders?status=paid&limit=20"),
          req("r-orders-create", "Create order", "POST", "https://api.example.com/v1/orders", {
            headers: [JSON_H, H("Accept", "application/json"), H("Idempotency-Key", "{{$guid}}"), H("X-Request-Source", "devkit")],
            body: orderBody,
            script: "setVar(\"orderId\", json.id);",
          }),
          req("r-orders-get", "Get order", "GET", "{{baseUrl}}/v1/orders/{{orderId}}"),
          req("r-orders-patch", "Update status", "PATCH", "{{baseUrl}}/v1/orders/{{orderId}}", { headers: [JSON_H], body: "{\n  \"status\": \"shipped\"\n}" }),
          req("r-orders-del", "Cancel order", "DELETE", "{{baseUrl}}/v1/orders/{{orderId}}"),
        ],
      },
      {
        kind: "folder", id: "f-products", name: "Products", open: true, children: [
          req("r-prod-search", "Search products", "GET", "{{baseUrl}}/v1/products?q=keyboard"),
          req("r-prod-put", "Replace product", "PUT", "{{baseUrl}}/v1/products/KB-MX-104", { headers: [JSON_H] }),
        ],
      },
      { kind: "folder", id: "f-users", name: "Users", open: false, children: [req("r-me", "Current user", "GET", "{{baseUrl}}/v1/me")] },
    ],
  },
  {
    kind: "folder", id: "f-auth", name: "Auth", open: true, env: "staging", children: [
      req("r-login", "Login", "POST", "https://auth.example.com/oauth/token", { headers: [JSON_H], auth: { ...AUTH, type: "none", token: "" } }),
      req("r-refresh", "Refresh token", "POST", "https://auth.example.com/oauth/refresh", { headers: [JSON_H] }),
    ],
  },
  {
    kind: "folder", id: "f-prod", name: "Production", open: true, env: "prod", prod: true, children: [
      req("r-health", "Health check", "GET", "https://api.example.com/healthz"),
      req("r-metrics", "Metrics", "GET", "https://api.example.com/v1/metrics"),
    ],
  },
  { kind: "folder", id: "f-hooks", name: "Webhooks", open: false, children: [req("r-hook", "Test webhook", "POST", "https://hooks.example.com/test")] },
];

export const scenes = [
  {
    name: "http",
    query: "?app=http",
    storage: {
      "devstation.http.collections": collections,
      "devstation.http.envs": {
        list: [
          { id: "env-local", name: "Local", kind: "dev", vars: { baseUrl: "http://localhost:8080" } },
          { id: "env-stg", name: "Staging", kind: "staging", vars: { baseUrl: "https://stg.api.example.com" } },
          { id: "env-prod", name: "Production", kind: "prod", vars: { baseUrl: "https://api.example.com" } },
        ],
        active: "env-stg",
      },
      "devstation.http.vars": { baseUrl: "https://api.example.com", token: "eyJhbGciOiJIUzI1NiJ9.demo.signature", orderId: "ord_7Kq2xM9p" },
    },
    handlers: () => {
      window.isTauri = true;
      const body = {
        id: "ord_7Kq2xM9p",
        object: "order",
        status: "pending_payment",
        customerId: "cus_8f2a41",
        currency: "USD",
        items: [
          { sku: "KB-MX-104", name: "Mechanical keyboard", qty: 1, unitPrice: 129.0, total: 129.0 },
          { sku: "MS-WL-220", name: "Wireless mouse", qty: 2, unitPrice: 39.5, total: 79.0 },
        ],
        subtotal: 208.0,
        shipping: { method: "express", fee: 12.0, eta: "2026-12-18" },
        tax: 41.6,
        total: 261.6,
        payment: { url: "https://pay.example.com/c/ord_7Kq2xM9p", expiresAt: "2026-12-15T10:42:07Z" },
        createdAt: "2026-12-15T10:12:07Z",
        links: { self: "/v1/orders/ord_7Kq2xM9p", cancel: "/v1/orders/ord_7Kq2xM9p/cancel" },
      };
      const text = JSON.stringify(body);
      return {
        app_claim: true,
        http_send: () => new Promise((r) => setTimeout(() => r({
          status: 201,
          statusText: "Created",
          headers: [
            ["content-type", "application/json; charset=utf-8"],
            ["location", "/v1/orders/ord_7Kq2xM9p"],
            ["x-request-id", "req_3b91c7e0a5d4"],
            ["x-ratelimit-remaining", "4987"],
            ["cache-control", "no-store"],
            ["date", "Tue, 15 Dec 2026 10:12:07 GMT"],
          ],
          body: text,
          bodyBytes: text.length,
          timeMs: 142,
          truncated: false,
        }), 200)),
      };
    },
    run: `
      const row = (t) => until(() => $$(".tree-row.req").find((e) => e.textContent.includes(t)));
      dbl(await row("List orders")); await sleep(300);
      dbl(await row("Health check")); await sleep(300);
      const r = await row("Create order");
      click(r); dbl(r); await sleep(600);
      const vis = (q) => $$(q).filter((e) => e.checkVisibility());
      click(vis(".subtabs button").find((b) => b.textContent.trim() === "Body"));
      await sleep(200);
      const send = await until(() => vis("button.primary").find((b) => /Send/.test(b.textContent)));
      click(send);
      await until(() => vis(".res-badge").length);
    `,
    wait: 800,
  },
];
