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
  var neg = false;
  var show = function (x) { try { return JSON.stringify(x); } catch (e) { return String(x); } };
  var deepEq = function (a, b) { return show(a) === show(b); };
  // ok = điều kiện khi KHÔNG có .not; có .not thì đảo lại.
  var check = function (ok, what) { if (ok === neg) throw new Error("expected " + show(actual) + (neg ? " not " : " ") + what); };
  var typeOf = function (x) { return x === null ? "null" : Array.isArray(x) ? "array" : typeof x; };
  var len = function () { return actual == null ? undefined : actual.length !== undefined ? actual.length : typeOf(actual) === "object" ? Object.keys(actual).length : undefined; };
  var api = {
    equal: function (x) { check(actual === x, "to equal " + show(x)); return chain; },
    eql: function (x) { check(deepEq(actual, x), "to deeply equal " + show(x)); return chain; },
    include: function (x) {
      var ok = typeof actual === "string" ? actual.indexOf(String(x)) >= 0
        : Array.isArray(actual) ? actual.some(function (v) { return deepEq(v, x); })
        : actual && typeof x === "object" ? Object.keys(x).every(function (k) { return deepEq(actual[k], x[k]); }) : false;
      check(ok, "to include " + show(x));
      return chain;
    },
    above: function (n) { check(Number(actual) > n, "to be above " + n); return chain; },
    below: function (n) { check(Number(actual) < n, "to be below " + n); return chain; },
    least: function (n) { check(Number(actual) >= n, "to be at least " + n); return chain; },
    most: function (n) { check(Number(actual) <= n, "to be at most " + n); return chain; },
    within: function (lo, hi) { check(Number(actual) >= lo && Number(actual) <= hi, "to be within " + lo + ".." + hi); return chain; },
    property: function (p, v) {
      var has = actual != null && p in Object(actual);
      if (v === undefined) check(has, "to have property " + p);
      else check(has && deepEq(actual[p], v), "to have property " + p + " = " + show(v));
      return chain;
    },
    lengthOf: function (n) { check(len() === n, "to have length " + n); return chain; },
    match: function (re) { check(re.test(String(actual)), "to match " + re); return chain; },
    oneOf: function (list) { check(list.some(function (v) { return deepEq(v, actual); }), "to be one of " + show(list)); return chain; },
    keys: function () {
      var ks = Array.isArray(arguments[0]) ? arguments[0] : Array.prototype.slice.call(arguments);
      check(actual != null && ks.every(function (k) { return k in Object(actual); }), "to have keys " + show(ks));
      return chain;
    },
    status: function (code) { check(actual && actual.code === code, "to have status " + code); return chain; },
  };
  api.equals = api.eq = api.equal; api.eqls = api.eql; api.includes = api.contain = api.contains = api.include;
  api.gt = api.greaterThan = api.above; api.lt = api.lessThan = api.below; api.gte = api.least; api.lte = api.most;
  api.length = api.lengthOf; api.matches = api.match; api.key = api.keys;
  var flags = {
    ok: function () { check(!!actual, "to be truthy"); },
    true: function () { check(actual === true, "to be true"); },
    false: function () { check(actual === false, "to be false"); },
    null: function () { check(actual === null, "to be null"); },
    undefined: function () { check(actual === undefined, "to be undefined"); },
    exist: function () { check(actual != null, "to exist"); },
    empty: function () { check(len() === 0, "to be empty"); },
    NaN: function () { check(actual !== actual, "to be NaN"); },
  };
  var words = ["to", "be", "been", "is", "that", "which", "and", "has", "have", "with", "at", "of", "same", "deep", "does", "still", "also"];
  // Gắn ngữ pháp chai lên một đối tượng (dùng cho chain và cho hàm a/an — vừa gọi được .a("string") vừa đi tiếp .an.instanceof…).
  var decorate = function (o) {
    // defineProperty: hàm a/an có sẵn length/name chỉ đọc — gán thường sẽ lỗi.
    Object.keys(api).forEach(function (k) { Object.defineProperty(o, k, { value: api[k], configurable: true, writable: true }); });
    words.forEach(function (w) { Object.defineProperty(o, w, { get: function () { return chain; } }); });
    Object.keys(flags).forEach(function (k) { Object.defineProperty(o, k, { get: function () { flags[k](); return chain; } }); });
    Object.defineProperty(o, "not", { get: function () { neg = !neg; return chain; } });
    return o;
  };
  var chain = decorate({});
  ["a", "an"].forEach(function (w) {
    Object.defineProperty(chain, w, { get: function () {
      return decorate(function (type) { check(typeOf(actual) === String(type).toLowerCase(), "to be " + (/^[aeiou]/i.test(type) ? "an " : "a ") + type); return chain; });
    } });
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
