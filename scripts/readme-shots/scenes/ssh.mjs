// Cảnh: app SSH — cây host theo thư mục, một phiên terminal (output có màu), dải thống kê, panel SFTP.
// Dữ liệu giả hoàn toàn; output terminal đẩy qua Channel giả (mock.js `__mockChannel`).
const folders = [
  { id: "f-dev", name: "Development", open: true },
  { id: "f-stg", name: "Staging", open: true },
  { id: "f-prod", name: "Production", open: true },
];
const H = (id, name, host, user, folderId, env) => ({ id, name, host, port: 22, user, keyPath: "", prod: env === "prod", env, folderId });
const hosts = [
  H("h1", "web-01", "10.0.1.11", "deploy", "f-dev", "dev"),
  H("h2", "api-01", "10.0.1.21", "deploy", "f-dev", "dev"),
  H("h3", "db-01", "10.0.1.31", "ubuntu", "f-dev", "dev"),
  H("h4", "web-01", "stg-web-01.example.com", "deploy", "f-stg", "staging"),
  H("h5", "worker-01", "stg-worker-01.example.com", "deploy", "f-stg", "staging"),
  H("h6", "bastion", "10.0.9.2", "ops", "f-prod", "prod"),
  H("h7", "web-01", "10.0.9.11", "deploy", "f-prod", "prod"),
  H("h8", "db-01", "10.0.9.31", "ubuntu", "f-prod", "prod"),
  H("h9", "build-runner", "10.0.4.50", "ci", "", "dev"),
];
const tunnels = [
  { id: "t1", name: "Postgres (dev)", host: "10.0.1.31", port: 22, user: "ubuntu", keyPath: "", kind: "L", localPort: 15432, remoteHost: "localhost", remotePort: 5432, autostart: true, folderId: "" },
  { id: "t2", name: "Redis (staging)", host: "stg-worker-01.example.com", port: 22, user: "deploy", keyPath: "", kind: "L", localPort: 16379, remoteHost: "localhost", remotePort: 6379, folderId: "" },
  { id: "t3", name: "SOCKS via bastion", host: "10.0.9.2", port: 22, user: "ops", keyPath: "", kind: "D", localPort: 1080, remoteHost: "", remotePort: 0, folderId: "" },
];

export const scenes = [
  {
    name: "ssh",
    query: "?app=ssh",
    storage: {
      "devstation.ssh.folders": folders,
      "devstation.ssh.hosts": hosts,
      "devstation.ssh.tunnels": tunnels,
      "devstation.ssh.tunnelFolders": [],
      "devstation.ssh.snippets": [
        { id: "sn1", label: "", cmd: "docker ps" },
        { id: "sn2", label: "", cmd: "tail -f logs/api.log" },
        { id: "sn3", label: "", cmd: "systemctl status nginx" },
        { id: "sn4", label: "", cmd: "df -h" },
      ],
      "split.sidebar": "310",
      "split.ssh-files": "340",
    },
    handlers: () => {
      window.isTauri = true; // api.ts kiểm isTauri() trước khi gọi lệnh
      // "Gần đây" cần mốc giờ tương đối với lúc chụp → ghi ở đây (chạy trong trang trước khi app nạp).
      const now = Date.now();
      localStorage.setItem("devstation.ssh.recent", JSON.stringify([
        { hostId: "h1", user: "deploy", host: "10.0.1.11", port: 22, keyPath: "", ts: now - 2 * 60e3 },
        { hostId: "h8", user: "ubuntu", host: "10.0.9.31", port: 22, keyPath: "", ts: now - 3 * 3600e3 },
        { hostId: "adhoc:root@203.0.113.7:22", user: "root", host: "203.0.113.7", port: 22, keyPath: "", ts: now - 26 * 3600e3 },
      ]));
      const d = (name, size, mtime, perms = "drwxr-xr-x") => ({ name, kind: "dir", size, mtime, perms, linkTarget: null });
      const f = (name, size, mtime, perms = "-rw-r--r--") => ({ name, kind: "file", size, mtime, perms, linkTarget: null });
      return {
        app_claim: true,
        tunnel_bg_list: [{ id: "t1", status: "running", msg: "", secs: 0, attempt: 0 }],
        ssh_connect: (a) => { window.__termCh = a.onData; return "s1"; },
        ssh_stat_start: "st1",
        ssh_has_password: false,
        sftp_open: "sf1",
        sftp_home: "/home/deploy",
        sftp_list: () => [
          d(".cache", 4096, "2026/12/10 09:12"),
          d(".config", 4096, "2026/11/28 14:03"),
          d(".ssh", 4096, "2026/10/02 08:44", "drwx------"),
          d("app", 4096, "2026/12/15 10:21"),
          d("backups", 4096, "2026/12/14 02:00"),
          d("logs", 4096, "2026/12/15 10:24"),
          d("releases", 4096, "2026/12/15 10:20"),
          f(".bash_history", 18432, "2026/12/15 10:24", "-rw-------"),
          f(".bashrc", 3771, "2026/10/02 08:40"),
          f(".profile", 807, "2026/10/02 08:40"),
          f("deploy.sh", 2214, "2026/12/12 16:37", "-rwxr-xr-x"),
          f("docker-compose.yml", 1873, "2026/12/15 10:19"),
          f(".env", 512, "2026/12/15 10:19", "-rw-------"),
          f("nginx.conf", 4096, "2026/12/01 11:05"),
          f("README.md", 1290, "2026/11/20 09:30"),
        ],
      };
    },
    load: 3000,
    run: `
      const row = await until(() => $$(".side-item.ssh-host").find((e) => e.textContent.includes("10.0.1.11") || e.title?.includes("10.0.1.11")));
      click(row); dbl(row);
      await until(() => window.__termCh, 8000);
      await until(() => document.querySelector(".xterm-screen"), 8000);
      await sleep(400);
      const enc = new TextEncoder();
      let i = 0;
      const out = (s) => window.__mockChannel(window.__termCh, [...enc.encode(s.replace(/\\n/g, "\\r\\n"))], i++);
      const E = "\\x1b[";
      const P = E + "1;32mdeploy@web-01" + E + "0m:" + E + "1;34m~" + E + "0m$ ";
      out("Welcome to Ubuntu 24.04.1 LTS (GNU/Linux 6.8.0-49-generic x86_64)\\n\\n");
      out("  System load:  0.42               Processes:             187\\n");
      out("  Usage of /:   41.3% of 77.35GB   Users logged in:       1\\n");
      out("  Memory usage: 38%                IPv4 address for eth0: 10.0.1.11\\n\\n");
      out("Last login: Mon Dec 15 09:58:12 2026 from 10.0.0.5\\n");
      out(P + "ls -la\\n");
      out("total 64\\n");
      out("drwxr-x--- 9 deploy deploy 4096 Dec 15 10:24 " + E + "1;34m." + E + "0m\\n");
      out("drwxr-xr-x 4 root   root   4096 Oct  2 08:40 " + E + "1;34m.." + E + "0m\\n");
      out("drwxrwxr-x 6 deploy deploy 4096 Dec 15 10:21 " + E + "1;34mapp" + E + "0m\\n");
      out("drwxrwxr-x 2 deploy deploy 4096 Dec 14 02:00 " + E + "1;34mbackups" + E + "0m\\n");
      out("-rwxr-xr-x 1 deploy deploy 2214 Dec 12 16:37 " + E + "1;32mdeploy.sh" + E + "0m\\n");
      out("-rw-rw-r-- 1 deploy deploy 1873 Dec 15 10:19 docker-compose.yml\\n");
      out("drwxrwxr-x 3 deploy deploy 4096 Dec 15 10:24 " + E + "1;34mlogs" + E + "0m\\n");
      out("lrwxrwxrwx 1 deploy deploy   22 Dec 15 10:20 " + E + "1;36mcurrent" + E + "0m -> " + E + "1;34mreleases/2026-12-15" + E + "0m\\n");
      out(P + "docker ps --format 'table {{.Names}}\\\\t{{.Image}}\\\\t{{.Status}}'\\n");
      const ok = " " + E + "32m(healthy)" + E + "0m";
      out(E + "1mNAMES          IMAGE                             STATUS" + E + "0m\\n");
      out("app-web-1      registry.example.com/web:1.14.2   Up 2 hours" + ok + "\\n");
      out("app-api-1      registry.example.com/api:3.8.0    Up 2 hours" + ok + "\\n");
      out("app-worker-1   registry.example.com/api:3.8.0    Up 2 hours\\n");
      out("app-nginx-1    nginx:1.27-alpine                 Up 6 days\\n");
      out("app-redis-1    redis:7.4                         Up 6 days" + ok + "\\n");
      out(P + "git -C app log --oneline -4\\n");
      out(E + "33ma3f9c21" + E + "0m (" + E + "1;36mHEAD -> " + E + "1;32mmain" + E + "0m, " + E + "1;31morigin/main" + E + "0m) Add rate limiting to public API\\n");
      out(E + "33m7be0d54" + E + "0m Bump web image to 1.14.2\\n");
      out(E + "33m19c4e8f" + E + "0m Fix health check path for worker\\n");
      out(E + "33m0d2a6b7" + E + "0m (" + E + "33mtag: v3.8.0" + E + "0m) Release 3.8.0\\n");
      out(P + "tail -n 3 logs/api.log\\n");
      out("2026-12-15T10:24:01Z " + E + "32mINFO " + E + "0m GET /api/orders 200 18ms\\n");
      out("2026-12-15T10:24:03Z " + E + "33mWARN " + E + "0m slow query (412ms) on orders_by_customer\\n");
      out("2026-12-15T10:24:05Z " + E + "32mINFO " + E + "0m POST /api/orders 201 42ms\\n");
      out(P + "systemctl is-active nginx docker\\n");
      out(E + "32mactive" + E + "0m\\n" + E + "32mactive" + E + "0m\\n");
      out(P + "df -h /\\n");
      out("Filesystem      Size  Used Avail Use% Mounted on\\n/dev/sda1        78G   32G   46G  41% /\\n");
      out(P);
      await sleep(300);
      window.__mockEmit("ssh-stat", { id: "st1", cpu: 23, memUsed: 6.1 * 1024 ** 3, memTotal: 16 * 1024 ** 3, netRx: 182 * 1024, netTx: 47 * 1024, diskUsed: 31.9 * 1024 ** 3, diskTotal: 77.35 * 1024 ** 3, load: 0.42, uptime: 2754000 });
      // Sidebar tự thu khi có tab → mở lại để thấy cây host.
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "b", code: "KeyB", ctrlKey: true, bubbles: true }));
      await sleep(400);
      if (document.activeElement) document.activeElement.blur();
    `,
    wait: 1200,
  },
];
