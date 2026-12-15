// Cảnh: app Editor — vài tab file (khôi phục phiên), file TypeScript đang mở có tô màu cú pháp.
const ROOT = "C:\\Projects\\shop-api\\";
const files = {
  "src\\orders\\service.ts": `import { db } from "../db";
import type { Order, OrderItem, OrderStatus } from "./types";

const TAX_RATE = 0.08;
const FREE_SHIPPING_FROM = 50;

export interface CreateOrderInput {
  customerId: string;
  items: OrderItem[];
  coupon?: string;
}

/** Calculates totals and stores a new order in "pending" state. */
export async function createOrder(input: CreateOrderInput): Promise<Order> {
  if (input.items.length === 0) {
    throw new Error("An order needs at least one item");
  }

  const subtotal = input.items.reduce((sum, it) => sum + it.price * it.qty, 0);
  const discount = input.coupon ? await couponValue(input.coupon, subtotal) : 0;
  const shipping = subtotal >= FREE_SHIPPING_FROM ? 0 : 4.99;
  const tax = round((subtotal - discount) * TAX_RATE);

  const order = await db.orders.insert({
    customerId: input.customerId,
    items: input.items,
    status: "pending" satisfies OrderStatus,
    total: round(subtotal - discount + shipping + tax),
    createdAt: new Date(),
  });
  console.info(\`order \${order.id} created (\${input.items.length} items)\`);
  return order;
}

export async function markShipped(id: string, tracking: string): Promise<void> {
  const order = await db.orders.findById(id);
  if (!order) throw new Error(\`Order \${id} not found\`);
  if (order.status !== "paid") {
    throw new Error(\`Cannot ship an order in state "\${order.status}"\`);
  }
  await db.orders.update(id, { status: "shipped", tracking, shippedAt: new Date() });
}

async function couponValue(code: string, subtotal: number): Promise<number> {
  const coupon = await db.coupons.findByCode(code.toUpperCase());
  if (!coupon || coupon.expiresAt < new Date()) return 0;
  return coupon.kind === "percent" ? round(subtotal * coupon.value / 100) : Math.min(coupon.value, subtotal);
}

const round = (n: number) => Math.round(n * 100) / 100;
`,
  "package.json": `{
  "name": "shop-api",
  "version": "2.4.0",
  "private": true,
  "type": "module",
  "scripts": {
    "dev": "tsx watch src/main.ts",
    "build": "tsc -p .",
    "test": "vitest run"
  },
  "dependencies": {
    "fastify": "^5.2.0",
    "pg": "^8.13.1",
    "zod": "^3.24.1"
  }
}
`,
  "docker-compose.yml": `services:
  api:
    build: .
    ports: ["8080:8080"]
    environment:
      DATABASE_URL: postgres://app:app@db:5432/shop
  db:
    image: postgres:17
    volumes: ["pgdata:/var/lib/postgresql/data"]
volumes:
  pgdata: {}
`,
  "README.md": "# shop-api\n\nOrders and products service for the example shop.\n",
};
const tab = (id, rel, lang) => ({ id, path: ROOT + rel, name: rel.split("\\").pop(), lang, langManual: false, encoding: "utf-8", bom: false, eol: "\n", dirty: false });
const session = [
  tab("e1", "package.json", "json"),
  tab("e2", "docker-compose.yml", "yaml"),
  tab("e3", "README.md", "markdown"),
  tab("e4", "src\\orders\\service.ts", "typescript"),
];

export const scenes = [
  {
    name: "editor",
    query: "?app=editor",
    load: 3500,
    storage: { "devstation.editor.session": session },
    handlers: `(() => {
      window.isTauri = true;
      const files = ${JSON.stringify(Object.fromEntries(Object.entries(files).map(([k, v]) => [ROOT + k, v])))};
      return {
        app_claim: true,
        editor_take_pending: [],
        editor_read: ({ path }) => ({ text: files[path] ?? "", encoding: "utf-8", bom: false, eol: "\\n", size: (files[path] ?? "").length, lossy: false }),
      };
    })`,
    run: `
      await until(() => $(".cm-content") && $(".cm-content").textContent.includes("createOrder"));
      await sleep(800);
      document.activeElement?.blur();
    `,
  },
];
