// Giả lập window.__TAURI_INTERNALS__ để chạy giao diện trong trình duyệt thường (chụp ảnh README).
// Handler theo lệnh nằm ở window.__mockHandlers (cảnh trong scenes.mjs đặt trước khi trang tải).
(() => {
  const app = new URLSearchParams(location.search).get("app");
  const label = app ? `app-${app}` : "main";
  const cbs = new Map();
  const listeners = {};
  let next = 1;
  window.__mockCalls = [];
  window.__mockHandlers = { app_claim: true, ...(window.__mockHandlers || {}) };
  window.isTauri = true; // isTauri() của @tauri-apps/api đọc cờ này
  window.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label }, currentWebview: { windowLabel: label, label } },
    plugins: {},
    transformCallback(cb, once) {
      const id = next++;
      cbs.set(id, (x) => { if (once) cbs.delete(id); return cb && cb(x); });
      return id;
    },
    unregisterCallback(id) { cbs.delete(id); },
    convertFileSrc(p) { return p; },
    async invoke(cmd, args = {}) {
      window.__mockCalls.push(cmd);
      if (cmd === "plugin:event|listen") { (listeners[args.event] ||= []).push(args.handler); return args.handler; }
      if (cmd.startsWith("plugin:event|")) return null;
      const h = window.__mockHandlers[cmd];
      if (h === undefined) return null;
      return typeof h === "function" ? h(args) : structuredClone(h);
    },
  };
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
  window.__mockEmit = (event, payload) => (listeners[event] || []).forEach((id) => cbs.get(id)?.({ event, id: 0, payload }));
  window.__mockChannel = (ch, message, index) => cbs.get(ch.id ?? ch)?.({ message, index });
})();
