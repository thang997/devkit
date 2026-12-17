// Cảnh: app Redis — vài kết nối, cây key gấp theo ":", một key JSON string đang xem.
const conns = [
  { id: "r1", name: "local", host: "127.0.0.1", port: 6379, db: 0, tls: false, env: "dev", savePw: true },
  { id: "r2", name: "cache-staging", host: "redis.staging.example.com", port: 6379, db: 0, tls: true, env: "staging", savePw: true },
  { id: "r3", name: "sessions-prod", host: "redis.example.com", port: 6380, db: 1, tls: true, env: "prod", savePw: true },
  { id: "r4", name: "queue-worker", host: "10.0.4.12", port: 6379, db: 2, tls: false, env: "dev", savePw: true },
];

export const scenes = [
  {
    name: "redis",
    query: "?app=redis",
    storage: { "devstation.redis.connections": conns },
    handlers: () => {
      window.isTauri = true;
      const keys = [
        "user:1001", "user:1002", "user:1003", "user:1004", "user:1005",
        "user:1001:settings", "user:1002:settings",
        "session:9f2c1a7e", "session:4b81d3c0", "session:e07a55f2",
        "cache:product:1042", "cache:product:1043", "cache:product:1077", "cache:product:2210",
        "cache:category:shoes", "cache:category:bags",
        "rate:api:203.0.113.7", "rate:api:198.51.100.23",
        "queue:emails", "leaderboard:weekly", "feature:flags", "stats:visits:2026-12-15",
      ];
      const product = {
        id: 1042, sku: "SHOE-RUN-42", name: "Trail Runner Pro", price: 129.9, currency: "USD", inStock: true,
        tags: ["running", "outdoor", "waterproof"],
        variants: [{ size: 41, stock: 12 }, { size: 42, stock: 7 }, { size: 43, stock: 0 }],
        rating: { average: 4.6, count: 318 }, updatedAt: "2026-12-14T09:21:07Z", seller: { id: 77, url: "https://shop.example.com/s/77" },
      };
      return {
        app_claim: true,
        redis_connect: () => "conn-1",
        redis_get_password: () => "",
        redis_databases: () => 16,
        redis_dbsize: () => 1284,
        redis_scan: () => ({
          cursor: 0, keys,
          types: keys.map((k) => k.startsWith("user:") && !k.endsWith("settings") ? "hash" : k === "queue:emails" ? "list" : k.startsWith("leaderboard") ? "zset" : k.startsWith("rate:") ? "string" : "string"),
          ttls: keys.map((k) => k.startsWith("session:") ? 3_542_000 : k.startsWith("cache:") ? 86_400_000 * 2 : k.startsWith("rate:") ? 42_000 : -1),
        }),
        redis_key: ({ key }) => key.startsWith("user:") && !key.endsWith("settings")
          ? { key, kind: "hash", ttl: -1, size: 6, mem: 184, columns: ["field", "value"], text: null,
              rows: [["id", "1001"], ["name", "Alex Morgan"], ["email", "alex@example.com"], ["plan", "pro"], ["createdAt", "2025-03-11T08:00:00Z"], ["lastLogin", "2026-12-15T07:42:19Z"]] }
          : { key, kind: "string", ttl: 172800, size: JSON.stringify(product).length, mem: 480, columns: [], rows: [], text: JSON.stringify(product) },
      };
    },
    run: `
      const it = await until(() => byText(".side-item", "local")); click(it); await sleep(100); dbl(it);
      await until(() => $$(".rkey").length > 0);
      click(byText(".rkey-folder", "cache"));
      await sleep(150);
      click(byText(".rkey-folder", "product"));
      await sleep(150);
      click(byText(".rkey-folder", "user"));
      await sleep(150);
      click(await until(() => $('.rkey[data-key="cache:product:1042"]')));
      await until(() => $(".rvkey"));
    `,
  },
];
