// Chạy BÊN TRONG máy QuickJS (scriptEngine.ts) trước script của người dùng — không có window/Tauri, chỉ có
// hàm `__host(op, a, b)` do vars.ts cấp (đọc/ghi biến, biến động, log) và chuỗi `__ctx` (JSON request/response).
// Dựng lại đúng các hàm script dùng: setVar/getVar/setFolderVar/setGlobalVar, vars, req/resp/json, pm.*, postman.*.
/* eslint-disable */
"use strict";
var __c = JSON.parse(__ctx);
var __tests = [];
var __str = function (v) { return v == null ? "" : String(v); };
var __merged = function () { return JSON.parse(__host("merged")); };
var getVar = function (n) { return __host("get", String(n)); };
var setVar = function (n, v) { __host("set", String(n), __str(v)); };
var setFolderVar = function (n, v) { __host("setFolder", String(n), __str(v)); };
var setGlobalVar = function (n, v) { __host("setGlobal", String(n), __str(v)); };
var __setEnv = function (n, v) { __host("setEnv", String(n), __str(v)); };
var __setCollection = function (n, v) { __host("setCollection", String(n), __str(v)); };
var __unset = function (n) { __host("unset", String(n)); };
var vars = __merged();
var __substitute = function (t, v) {
  return String(t).replace(/\{\{\s*([\w.$-]+)\s*\}\}/g, function (_, name) {
    if (Object.prototype.hasOwnProperty.call(v, name)) return v[name];
    return __host("dyn", name);
  });
};
var console = (function () {
  var out = function () {
    var parts = [];
    for (var i = 0; i < arguments.length; i++) {
      var a = arguments[i];
      if (typeof a === "string") parts.push(a);
      else { try { parts.push(JSON.stringify(a)); } catch (e) { parts.push(String(a)); } }
    }
    __host("log", parts.join(" "));
  };
  return { log: out, info: out, warn: out, error: out, debug: out };
})();

// btoa / atob (QuickJS không có sẵn) — chuỗi Latin-1 như trình duyệt (Basic auth, chữ ký…).
var __B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
function btoa(s) {
  s = String(s); var out = "";
  for (var i = 0; i < s.length; i += 3) {
    var a = s.charCodeAt(i), b = s.charCodeAt(i + 1), c = s.charCodeAt(i + 2);
    if (a > 255 || b > 255 || c > 255) throw new Error("btoa: character out of Latin-1 range");
    var n = (a << 16) | ((b || 0) << 8) | (c || 0);
    out += __B64[(n >> 18) & 63] + __B64[(n >> 12) & 63] + (i + 1 < s.length ? __B64[(n >> 6) & 63] : "=") + (i + 2 < s.length ? __B64[n & 63] : "=");
  }
  return out;
}
function atob(s) {
  s = String(s).replace(/[\s=]/g, ""); var out = "", bits = 0, acc = 0;
  for (var i = 0; i < s.length; i++) {
    var v = __B64.indexOf(s[i]);
    if (v < 0) throw new Error("atob: invalid base64");
    acc = (acc << 6) | v; bits += 6;
    if (bits >= 8) { bits -= 8; out += String.fromCharCode((acc >> bits) & 255); }
  }
  return out;
}

function __expect(actual) {
  var fail = function (m) { throw new Error(m); };
  var show = function (x) { try { return JSON.stringify(x); } catch (e) { return String(x); } };
  var deepEq = function (a, b) { return show(a) === show(b); };
  var api = {
    equal: function (x) { if (actual !== x) fail("expected " + show(actual) + " to equal " + show(x)); return api; },
    eql: function (x) { if (!deepEq(actual, x)) fail("expected " + show(actual) + " to deeply equal " + show(x)); return api; },
    include: function (x) {
      var ok = typeof actual === "string" ? actual.indexOf(String(x)) >= 0 : Array.isArray(actual) ? actual.some(function (v) { return deepEq(v, x); }) : false;
      if (!ok) fail("expected " + show(actual) + " to include " + show(x));
      return api;
    },
    above: function (n) { if (!(Number(actual) > n)) fail("expected " + show(actual) + " to be above " + n); return api; },
    below: function (n) { if (!(Number(actual) < n)) fail("expected " + show(actual) + " to be below " + n); return api; },
    property: function (p, v) {
      if (actual == null || !(p in Object(actual))) fail("expected object to have property " + p);
      if (v !== undefined && !deepEq(actual[p], v)) fail("expected property " + p + " to be " + show(v));
      return api;
    },
  };
  var flags = {
    ok: function () { if (!actual) fail("expected " + show(actual) + " to be truthy"); },
    true: function () { if (actual !== true) fail("expected " + show(actual) + " to be true"); },
    false: function () { if (actual !== false) fail("expected " + show(actual) + " to be false"); },
    null: function () { if (actual !== null) fail("expected " + show(actual) + " to be null"); },
    undefined: function () { if (actual !== undefined) fail("expected " + show(actual) + " to be undefined"); },
  };
  // Chuỗi ngữ pháp kiểu chai: pm.expect(x).to.be.equal(1), .to.have.property('a'), .to.be.ok…
  var chain = {};
  Object.keys(api).forEach(function (k) { chain[k] = api[k]; });
  ["to", "be", "been", "is", "that", "which", "and", "has", "have", "with", "at", "of", "same", "a", "an", "deep"].forEach(function (w) {
    Object.defineProperty(chain, w, { get: function () { return chain; } });
  });
  Object.keys(flags).forEach(function (k) {
    Object.defineProperty(chain, k, { get: function () { flags[k](); return chain; } });
  });
  return chain;
}

var __scope = function (set) {
  return {
    get: getVar,
    set: set,
    unset: __unset,
    has: function (n) { return String(n) in __merged(); },
    replaceIn: function (t) { return __substitute(t, __merged()); },
    toObject: __merged,
  };
};

var req = __c.req;
var resp = __c.resp;
var responseBody = resp ? resp.body : undefined;
var json = null;
if (resp) { try { json = JSON.parse(resp.body); } catch (e) { json = null; } }

var pm = (function () {
  var scope = __scope(setVar);
  var r = resp;
  var rq = req || { method: "", url: "", headers: {}, body: "" };
  var response = r && {
    code: r.status,
    status: String(r.status),
    responseTime: 0,
    json: function () { if (json === null) throw new Error("response body is not JSON"); return json; },
    text: function () { return r.body; },
    headers: {
      get: function (n) { return r.headers[String(n).toLowerCase()]; },
      has: function (n) { return String(n).toLowerCase() in r.headers; },
    },
    to: { have: { status: function (code) { if (r.status !== code) throw new Error("expected status " + code + " but got " + r.status); } } },
  };
  return {
    environment: __scope(__setEnv),
    collectionVariables: __scope(__setCollection),
    globals: scope,
    variables: scope,
    request: {
      method: rq.method, body: rq.body,
      url: { toString: function () { return rq.url; } },
      headers: { get: function (n) { return rq.headers[n]; } },
    },
    response: response,
    test: function (name, fn) {
      try { fn(); __tests.push({ name: String(name), ok: true }); }
      catch (e) { __tests.push({ name: String(name), ok: false, msg: e && e.message ? e.message : String(e) }); }
    },
    expect: __expect,
  };
})();

// API cũ của Postman.
var postman = {
  setEnvironmentVariable: setVar, getEnvironmentVariable: getVar, setGlobalVariable: setVar, getGlobalVariable: getVar,
  clearEnvironmentVariable: __unset, clearGlobalVariable: __unset,
};
