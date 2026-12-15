// Cảnh: app Tools (theme sáng) — tool JWT giải header/payload + kiểm chữ ký HS256 bằng secret.
import { createHmac } from "node:crypto";

const b64u = (s) => Buffer.from(s).toString("base64url");
const secret = "your-256-bit-secret";
const header = { alg: "HS256", typ: "JWT", kid: "2026-12" };
const payload = {
  sub: "user_1001",
  name: "Alex Morgan",
  email: "alex@example.com",
  roles: ["admin", "billing:read"],
  scope: "openid profile orders:write",
  tenant: { id: "acme", region: "eu-west-1" },
  iss: "https://auth.example.com",
  aud: "api.example.com",
  iat: 1797292800, // 2026-12-15
  nbf: 1797292800,
  exp: 1828828800, // 2027-12-15
};
const signing = `${b64u(JSON.stringify(header))}.${b64u(JSON.stringify(payload))}`;
const jwt = `${signing}.${createHmac("sha256", secret).update(signing).digest("base64url")}`;

export const scenes = [
  {
    name: "tools",
    query: "?app=tools",
    theme: "light",
    handlers: () => {
      window.isTauri = true;
      return { app_claim: true };
    },
    run: `
      click(await until(() => byText(".side-item", "JWT")));
      const ta = await until(() => $$("textarea.io")[0]);
      type(ta, ${JSON.stringify(jwt)});
      await sleep(100);
      type(await until(() => $("textarea.jwt-key")), ${JSON.stringify(secret)});
      await until(() => $(".jwt-status.ok"));
      document.activeElement?.blur();
    `,
  },
];
