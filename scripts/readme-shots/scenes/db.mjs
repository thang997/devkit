// Cảnh: app Database — vài kết nối (Postgres/MySQL, DEV/STAGING/PROD), một phiên Postgres đã mở với cây bảng,
// câu SELECT JOIN và lưới kết quả ~28 dòng, khung thông tin bảng bên phải. Dữ liệu giả.
const conns = [
  { id: "c1", name: "shop-dev", driver: "postgres", host: "localhost", port: 5432, user: "app", database: "shop", file: "", env: "dev", savePw: true },
  { id: "c2", name: "shop-stg", driver: "postgres", host: "db.staging.internal", port: 5432, user: "app", database: "shop", file: "", env: "staging", savePw: true },
  { id: "c3", name: "shop-prod", driver: "postgres", host: "db.prod.internal", port: 5432, user: "readonly", database: "shop", file: "", env: "prod", savePw: true },
  { id: "c4", name: "billing", driver: "mysql", host: "mysql.internal", port: 3306, user: "billing", database: "billing", file: "", env: "dev", savePw: true },
  { id: "c5", name: "analytics", driver: "mysql", host: "mysql-ro.internal", port: 3306, user: "report", database: "", file: "", env: "prod", savePw: true },
  { id: "c6", name: "local.sqlite", driver: "sqlite", host: "", user: "", database: "", file: "C:/data/local.sqlite", env: "dev", savePw: true },
];

const SQL = `SELECT o.id AS order_id, c.full_name AS customer, c.email,
       o.total_amount, o.status, o.created_at
FROM orders o
JOIN customers c ON c.id = o.customer_id
WHERE o.created_at >= now() - interval '30 days'
ORDER BY o.created_at DESC;`;

export const scenes = [
  {
    name: "db",
    query: "?app=db",
    storage: { "devstation.db.connections": conns, "split.sidebar": "236", "split.db.tables": "190", "split.db.tableInfo": "232", "split.db.sqlEditor": "130" },
    handlers: () => {
      window.isTauri = true;
      const tables = ["audit_log", "carts", "categories", "coupons", "customers", "inventory", "invoices", "order_items", "orders", "payments", "products", "refunds", "reviews", "shipments", "suppliers", "users", "warehouses"]
        .map((name) => ({ schema: "public", name, kind: "table" }))
        .concat([{ schema: "public", name: "v_daily_revenue", kind: "view" }, { schema: "public", name: "v_top_products", kind: "view" }]);
      const first = ["Alice", "Bruno", "Chen", "Dana", "Elena", "Farid", "Grace", "Hiro", "Isabel", "Jonas", "Kira", "Liam", "Maya", "Noah", "Olga", "Pedro", "Quinn", "Rosa", "Sam", "Tara", "Umar", "Vera", "Wei", "Yara", "Zoe", "Ivan", "Lena", "Omar"];
      const last = ["Martin", "Silva", "Wang", "Kim", "Rossi", "Haddad", "Lee", "Tanaka", "Garcia", "Berg", "Novak", "Murphy", "Patel", "Fischer", "Ivanova", "Costa", "Brooks", "Lopez", "Reed", "Singh", "Khan", "Petrova", "Zhang", "Nasser", "Clark", "Popov", "Weber", "Aziz"];
      const status = ["paid", "shipped", "delivered", "paid", "pending", "delivered", "refunded", "shipped", "delivered", "cancelled"];
            const rows = first.map((f, i) => {
        const d = new Date(Date.UTC(2026, 11, 14, 18, 42) - i * 3.7 * 3600e3 - (i * 7919 % 3600) * 1000);
        const ts = d.toISOString().replace("T", " ").slice(0, 16);
        const amt = ((i * 3779 % 48000) / 100 + 12.5).toFixed(2);
        return [String(10482 - i), `${f} ${last[i]}`, `${f.toLowerCase()}.${last[i].toLowerCase()}@example.com`, amt, status[i % 10], ts];
      });
      const out = (columns, rows, ms = 3) => ({ columns, rows, rowsAffected: 0, elapsedMs: ms, truncated: false });
      return {
        app_claim: true,
        db_connect: () => "mock-1",
        db_get_password: () => "x",
        db_columns: () => [],
        db_tables: () => tables,
        db_table_columns: () => [
          "id\u001fbigint\u001fNO\u001fnextval('orders_id_seq'::regclass)\u001fPRI",
          "customer_id\u001fbigint\u001fNO\u001f\u001f", "total_amount\u001fnumeric(12,2)\u001fNO\u001f\u001f", "currency\u001fchar(3)\u001fNO\u001f'USD'\u001f",
          "status\u001fvarchar(16)\u001fNO\u001f'pending'\u001f", "items\u001finteger\u001fNO\u001f\u001f", "created_at\u001ftimestamptz\u001fNO\u001fnow()\u001f", "updated_at\u001ftimestamptz\u001fYES\u001f\u001f",
        ],
        db_query: ({ sql }) => {
          if (/pg_class/.test(sql)) return out(["a", "b", "c", "d", "e"], [["184213", "38 MB", "12 MB", "51 MB", "Customer orders (one row per checkout)"]]);
          if (/pg_proc/.test(sql)) return out(["proname", "kind"], [["refresh_daily_revenue", "FUNCTION"], ["set_updated_at", "FUNCTION"], ["archive_old_orders", "PROCEDURE"]]);
          if (/count\(\*\)/i.test(sql)) return out(["count"], [["1284"]]);
          if (/FROM orders o/.test(sql)) {
            const r = { ...out(["order_id", "customer", "email", "total_amount", "status", "created_at"], rows, 42) };
            return r;
          }
          return out([], []);
        },
      };
    },
    run: `
      const conn = await until(() => byText(".side-item", "shop-dev"));
      click(conn); dbl(conn);
      const t = await until(() => byText(".side-item.tbl", "orders"));
      click(t);
      const ta = await until(() => $("textarea.db-editor-main") || $(".db-editor textarea") || $("textarea"));
      type(ta, ${JSON.stringify(SQL)});
      await sleep(200);
      click(await until(() => byText("button.primary", "Run")));
      await until(() => $$(".result-pane .grid tbody tr").length > 10);
    `,
    wait: 1200,
  },
];
