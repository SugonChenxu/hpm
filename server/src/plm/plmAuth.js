/**
 * plmAuth — PLM（3DEXPERIENCE）自动登录
 *
 * 背景：PLM 走 CAS SSO（sso.sugon.com/ssoserver），登录后拿到
 *      JSESSIONID + afs 两个 cookie 才能调 3dspace 的页面接口。
 *      这两个 cookie 会过期，以前只能人工从浏览器 F12 复制。
 *
 * 现在：
 *   1. loginWithPassword() 直接 POST SSO 登录接口，跟随 CAS ticket 跳转，
 *      从 Set-Cookie 里收全 cookie —— 不需要浏览器。
 *   2. ensureSession() 在 Cookie 失效时用存好的账号密码自动重登一次，
 *      失败才回落到「一键浏览器登录」（滑块/改密码等人工场景）。
 *
 * 依赖：axios（已装）；不引入额外 cookie 库，自带轻量 cookie jar。
 */

import axios from "axios";
import https from "https";
import db from "../db.js";
import { seal, open } from "../utils/secretbox.js";

const httpsAgent = new https.Agent({ rejectUnauthorized: false });
const UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const DEFAULT_BASE = "https://plm.sugon.com/3dspace";
const SSO_ORIGIN = "https://sso.sugon.com";

// ═══════════════════════════════════════════════
// 轻量 cookie jar（按 domain + path 存，取用时取路径最长者）
// ═══════════════════════════════════════════════
class CookieJar {
  constructor() {
    this.items = []; // { name, value, domain, path, expires }
  }

  absorb(setCookie, reqHost, reqPath) {
    const list = Array.isArray(setCookie) ? setCookie : setCookie ? [setCookie] : [];
    for (const raw of list) {
      const parts = String(raw).split(";").map((s) => s.trim());
      const [pair, ...attrs] = parts;
      const eq = pair.indexOf("=");
      if (eq < 0) continue;
      const name = pair.slice(0, eq).trim();
      const value = pair.slice(eq + 1).trim();
      let domain = reqHost;
      let path = defaultPath(reqPath);
      let expires = null;
      for (const a of attrs) {
        const [k, v = ""] = a.split("=");
        const key = k.toLowerCase();
        if (key === "domain" && v) domain = v.replace(/^\./, "").toLowerCase();
        else if (key === "path" && v) path = v;
        else if (key === "max-age") expires = Date.now() + Number(v) * 1000;
        else if (key === "expires") {
          const t = Date.parse(v);
          if (!Number.isNaN(t)) expires = t;
        }
      }
      // 同名同域同路径：先删旧
      this.items = this.items.filter(
        (c) => !(c.name === name && c.domain === domain && c.path === path)
      );
      const gone = value === "" || (expires != null && expires <= Date.now());
      if (gone) continue;
      this.items.push({ name, value, domain, path, expires });
    }
  }

  header(urlStr) {
    let u;
    try {
      u = new URL(urlStr);
    } catch {
      return "";
    }
    const host = u.hostname.toLowerCase();
    const path = u.pathname || "/";
    const cand = this.items.filter((c) => {
      const hostOk = host === c.domain || host.endsWith("." + c.domain);
      const pathOk = path === c.path || path.startsWith(c.path.endsWith("/") ? c.path : c.path + "/") || c.path === "/";
      const alive = c.expires == null || c.expires > Date.now();
      return hostOk && pathOk && alive;
    });
    // 同名取路径最长（最具体）的那个
    const byName = new Map();
    for (const c of cand) {
      const prev = byName.get(c.name);
      if (!prev || c.path.length > prev.path.length) byName.set(c.name, c);
    }
    return [...byName.values()].map((c) => `${c.name}=${c.value}`).join("; ");
  }

  /** 导出成 PLMAdapter 需要的 Cookie 请求头（只保留 plm 主机的） */
  toHeader(host) {
    const h = host.toLowerCase();
    const byName = new Map();
    for (const c of this.items) {
      const hostOk = h === c.domain || h.endsWith("." + c.domain);
      if (!hostOk) continue;
      if (c.expires != null && c.expires <= Date.now()) continue;
      const prev = byName.get(c.name);
      if (!prev || c.path.length > prev.path.length) byName.set(c.name, c);
    }
    return [...byName.values()].map((c) => `${c.name}=${c.value}`).join("; ");
  }
}

function defaultPath(p) {
  if (!p || !p.startsWith("/")) return "/";
  const i = p.lastIndexOf("/");
  return i <= 0 ? "/" : p.slice(0, i);
}

// ═══════════════════════════════════════════════
// HTTP 骨架：不自动跟随重定向，逐跳收 cookie
// ═══════════════════════════════════════════════
async function step(jar, method, url, { body, headers } = {}) {
  const h = {
    "User-Agent": UA,
    Accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "Accept-Language": "zh-CN,zh;q=0.9",
    ...headers,
  };
  const cookie = jar.header(url);
  if (cookie) h.Cookie = cookie;

  const res = await axios.request({
    method,
    url,
    headers: h,
    data: body,
    timeout: 30000,
    httpsAgent,
    decompress: true,
    maxRedirects: 0,
    validateStatus: () => true,
    responseType: "text",
    transformResponse: [(d) => d],
  });
  const host = new URL(url).hostname;
  const path = new URL(url).pathname;
  jar.absorb(res.headers["set-cookie"], host, path);
  return res;
}

function textOf(html) {
  return String(html || "")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** 从登录失败页里提取一句人话 */
function extractLoginError(html) {
  const t = textOf(html);
  const known = [
    /用户不存在[！!]?/,
    /密码错误[！!]?/,
    /用户名或密码[^。]{0,10}/,
    /账号[^。]{0,6}(被锁|锁定|禁用)/,
    /验证码[^。]{0,10}/,
    /登录失败[^。]{0,10}/,
  ];
  for (const re of known) {
    const m = t.match(re);
    if (m) return m[0].trim();
  }
  return "";
}

// ═══════════════════════════════════════════════
// 1) 账号密码登录
// ═══════════════════════════════════════════════
/**
 * @param {object} p
 * @param {string} p.username  OA 账号（itcode）
 * @param {string} p.password  密码（仅内存中使用，落库前加密）
 * @param {string} [p.baseUrl] PLM 地址，默认 https://plm.sugon.com/3dspace
 * @returns {Promise<{cookie:string, username:string, steps:string[]}>}
 */
export async function loginWithPassword({ username, password, baseUrl }) {
  const user = String(username || "").trim();
  const pass = String(password || "");
  if (!user || !pass) {
    const e = new Error("账号和密码都不能为空");
    e.code = "bad_input";
    throw e;
  }
  const base = (baseUrl || DEFAULT_BASE).replace(/\/+$/, "");
  const origin = new URL(base).origin;
  const service = `${origin}/3dpassport/login?service=${origin}/3dspace`;
  const jar = new CookieJar();
  const steps = [];

  // ① 打开 SSO 登录页，拿 ssoserver 的 JSESSIONID
  const loginUrl = `${SSO_ORIGIN}/ssoserver/login?service=${encodeURIComponent(service)}`;
  let res;
  try {
    res = await step(jar, "GET", loginUrl);
    steps.push(`GET login page → ${res.status}`);
  } catch (e) {
    const err = new Error(`连不上 SSO 服务器（${SSO_ORIGIN}）：${e.message}`);
    err.code = "network";
    throw err;
  }

  // ② 提交账号密码
  const form = new URLSearchParams();
  form.set("service", service);
  form.set("action", "login");
  form.set("loginmode", "web");
  form.set("logintype", "0");
  form.set("username", user);
  form.set("password", pass);

  res = await step(jar, "POST", `${SSO_ORIGIN}/ssoserver/login`, {
    body: form.toString(),
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Referer: loginUrl,
      Origin: SSO_ORIGIN,
    },
  });
  steps.push(`POST login → ${res.status}`);

  // ③ 判定结果：3xx 带 ticket / 200 页面里塞了跳转脚本 / 200 错误页
  let next = "";
  const body = String(res.data || "");
  if (res.status >= 300 && res.status < 400 && res.headers.location) {
    next = new URL(res.headers.location, `${SSO_ORIGIN}/ssoserver/`).toString();
  } else {
    const errMsg = extractLoginError(body);
    if (errMsg) {
      const err = new Error(errMsg);
      err.code = "auth_failed";
      throw err;
    }
    const loc = body.match(/location(?:\.href)?\s*=\s*["']([^"']+)["']/i);
    const ticket = body.match(/(https?:\/\/[^\s"'<>]+\?[^\s"'<>]*ticket=[^\s"'<>]+)/i);
    if (ticket) next = ticket[1];
    else if (loc && /ticket=|3dpassport|\/3dspace/i.test(loc[1])) next = new URL(loc[1], `${origin}/`).toString();
    // 兜底：SSO 会话已建立时，直接用 service 地址换 ticket（浏览器也是这么跳的）
    else next = service;
  }

  // ④ 跟随 ticket 一路到底（3dpassport → 3dspace），把 cookie 收全
  let url = next;
  let bouncedToLogin = false;
  for (let i = 0; i < 10 && url; i++) {
    const r = await step(jar, "GET", url);
    steps.push(`GET ${shorten(url)} → ${r.status}`);
    if (/\/ssoserver\/login/.test(url)) bouncedToLogin = true;
    if (r.status >= 300 && r.status < 400 && r.headers.location) {
      url = new URL(r.headers.location, url).toString();
      continue;
    }
    url = "";
  }

  if (bouncedToLogin) {
    const err = new Error("SSO 仍在要求登录（密码不对，或账号需要滑块验证/二次认证）");
    err.code = "auth_failed";
    throw err;
  }

  const host = new URL(base).hostname;
  let cookie = jar.toHeader(host);
  if (!/(^|;\s*)JSESSIONID=/.test(cookie)) {
    const err = new Error("登录成功但没有拿到 JSESSIONID，可能是 SSO 策略变更");
    err.code = "auth_failed";
    throw err;
  }

  // ⑤ 用真实接口验一次，顺便确认 afs 也拿到了
  const probe = await probeCookie(base, cookie);
  if (!probe.ok) {
    // 有些部署需要先访问一次 3dspace 根路径才会下发 afs
    await step(jar, "GET", `${origin}/3dspace/`).catch(() => {});
    cookie = jar.toHeader(host);
    const again = await probeCookie(base, cookie);
    if (!again.ok) {
      const err = new Error(again.reason || "登录后 Cookie 仍不可用");
      err.code = "auth_failed";
      throw err;
    }
  }

  return { cookie, username: user, steps };
}

function shorten(u) {
  try {
    const x = new URL(u);
    return x.hostname + x.pathname;
  } catch {
    return u;
  }
}

// ═══════════════════════════════════════════════
// 2) Cookie 有效性探测（用 CSRF 页面，最轻量）
// ═══════════════════════════════════════════════
export async function probeCookie(baseUrl, cookie) {
  const base = (baseUrl || DEFAULT_BASE).replace(/\/+$/, "");
  try {
    const res = await axios.get(`${base}/common/emxUIConstantsJavaScriptInclude.jsp`, {
      headers: {
        "User-Agent": UA,
        Accept: "*/*",
        // 这三个头不能省：PLM 服务端缺 Accept-Language 会直接 500（实测）
        "Accept-Language": "zh-CN,zh;q=0.9",
        charset: "UTF-8",
        Cookie: cookie,
      },
      timeout: 20000,
      httpsAgent,
      decompress: true,
      validateStatus: () => true,
      responseType: "text",
      transformResponse: [(d) => d],
    });
    if (res.status === 401 || res.status === 403) {
      return { ok: false, reason: "登录态已过期（HTTP " + res.status + "）" };
    }
    const body = String(res.data || "");
    if (/CSRF_TOKEN_VALUE/.test(body)) return { ok: true, reason: "" };
    // SSO 登录页特征：说明会话已经没了
    if (/云协作办公平台|向右滑动登录|ssoserver|login_form/.test(body)) {
      return { ok: false, reason: "登录态已过期，需要重新登录" };
    }
    const t = textOf(body).slice(0, 120);
    return { ok: false, reason: "PLM 返回了异常页面" + (t ? "：" + t : "") };
  } catch (e) {
    const code = e.code === "ECONNABORTED" ? "timeout" : "network";
    return { ok: false, reason: code === "timeout" ? "PLM 服务器响应超时" : "无法连接 PLM：" + e.message };
  }
}

// ═══════════════════════════════════════════════
// 3) 数据库中的连接配置读写
// ═══════════════════════════════════════════════
export function readConn(ownerId) {
  return db
    .prepare(
      `SELECT id, server_url, cookie, project_links, last_sync_at, last_sync_status,
              sso_username, sso_password_enc, auto_login, auth_status, auth_message,
              auth_checked_at, cookie_updated_at
         FROM plm_connection WHERE owner_id = ? LIMIT 1`
    )
    .get(ownerId);
}

function ensureRow(ownerId) {
  const conn = readConn(ownerId);
  if (conn) return conn;
  db.prepare(
    "INSERT INTO plm_connection (server_url, cookie, project_links, owner_id) VALUES (?, '', '[]', ?)"
  ).run(DEFAULT_BASE, ownerId);
  return readConn(ownerId);
}

export function saveCookie(ownerId, cookie, { username, encPassword, autoLogin } = {}) {
  ensureRow(ownerId);
  db.prepare(
    `UPDATE plm_connection SET
       cookie = ?,
       cookie_updated_at = datetime('now','localtime'),
       auth_status = 'ok',
       auth_message = '',
       auth_checked_at = datetime('now','localtime'),
       sso_username = COALESCE(?, sso_username),
       sso_password_enc = COALESCE(?, sso_password_enc),
       auto_login = COALESCE(?, auto_login),
       updated_at = datetime('now','localtime')
     WHERE owner_id = ?`
  ).run(cookie, username ?? null, encPassword ?? null, autoLogin ?? null, ownerId);
  dropValidCache(ownerId);
}

export function markAuth(ownerId, status, message) {
  ensureRow(ownerId);
  db.prepare(
    `UPDATE plm_connection SET auth_status=?, auth_message=?, auth_checked_at=datetime('now','localtime')
      WHERE owner_id=?`
  ).run(status, message || "", ownerId);
}

export function clearCredentials(ownerId) {
  db.prepare(
    "UPDATE plm_connection SET sso_password_enc='', auto_login=0 WHERE owner_id=?"
  ).run(ownerId);
}

export function storedPassword(conn) {
  if (!conn || !conn.sso_password_enc) return "";
  return open(conn.sso_password_enc);
}

export function encryptPassword(pw) {
  return seal(pw);
}

// ═══════════════════════════════════════════════
// 4) ensureSession —— 核心：Cookie 失效就自动重登
// ═══════════════════════════════════════════════
const validCache = new Map(); // ownerId → { at, ok }
const VALID_TTL = 3 * 60 * 1000;
let lastAutoLogin = { ownerId: null, at: 0, ok: false, reason: "" };

function dropValidCache(ownerId) {
  validCache.delete(ownerId);
}

export function lastAutoLoginInfo() {
  return { ...lastAutoLogin };
}

/**
 * 确保当前用户有一份可用 Cookie。
 * @param {number} ownerId
 * @param {object} [opts]
 * @param {boolean} [opts.force] 忽略缓存，强制验证/重登
 * @returns {Promise<{cookie:string, conn:object, relogged:boolean}>}
 */
export async function ensureSession(ownerId, opts = {}) {
  let conn = readConn(ownerId);
  if (!conn) {
    const e = new Error("还没有配置 PLM 连接");
    e.code = "auth_failed";
    throw e;
  }
  const base = conn.server_url || DEFAULT_BASE;

  // 缓存命中直接返回
  if (!opts.force && conn.cookie) {
    const c = validCache.get(ownerId);
    if (c && Date.now() - c.at < VALID_TTL) {
      return { cookie: conn.cookie, conn, relogged: false };
    }
  }

  // ① 先验现有 Cookie
  if (conn.cookie) {
    const p = await probeCookie(base, conn.cookie);
    if (p.ok) {
      validCache.set(ownerId, { at: Date.now(), ok: true });
      if (conn.auth_status !== "ok") markAuth(ownerId, "ok", "");
      return { cookie: conn.cookie, conn, relogged: false };
    }
    markAuth(ownerId, "expired", p.reason || "登录态已过期");
  }

  // ② 自动重登（需要已保存密码）
  const pw = storedPassword(conn);
  const auto = Boolean(conn.auto_login) && Boolean(conn.sso_username) && Boolean(pw);
  if (auto) {
    try {
      const r = await loginWithPassword({
        username: conn.sso_username,
        password: pw,
        baseUrl: base,
      });
      saveCookie(ownerId, r.cookie);
      validCache.set(ownerId, { at: Date.now(), ok: true });
      lastAutoLogin = { ownerId, at: Date.now(), ok: true, reason: "", username: r.username };
      console.log(`[plm-auth] 自动登录成功：${conn.sso_username}`);
      return { cookie: r.cookie, conn: readConn(ownerId), relogged: true };
    } catch (e) {
      lastAutoLogin = { ownerId, at: Date.now(), ok: false, reason: e.message, username: conn.sso_username };
      markAuth(ownerId, "failed", "自动登录失败：" + e.message);
      const reason = String(e.message || "").replace(/[。．.!！\s]+$/, "");
      const err = new Error(`自动登录失败：${reason}　—　请在库存管理页点「浏览器登录」，或更新账号密码`);
      err.code = "auth_failed";
      throw err;
    }
  }

  const e = new Error(
    conn.sso_username
      ? "登录态已过期，且没有保存密码，请输入密码重新登录一次"
      : "还没有登录过 PLM，请先用账号密码登录"
  );
  e.code = "auth_failed";
  throw e;
}

/** 后台预热：启动时/定时调用，别让用户等 */
export async function warmUp() {
  // 自动登录刚失败过的账号先冷却 1 小时，避免反复撞密码把账号锁掉
  const rows = db
    .prepare(
      `SELECT owner_id FROM plm_connection
        WHERE auto_login = 1 AND sso_username != ''
          AND NOT (auth_status = 'failed'
                   AND auth_checked_at > datetime('now','localtime','-1 hour'))`
    )
    .all();
  for (const { owner_id } of rows) {
    try {
      await ensureSession(owner_id, { force: true });
    } catch (e) {
      console.warn(`[plm-auth] 预热失败 owner=${owner_id}: ${e.message}`);
    }
  }
  return rows.length;
}
