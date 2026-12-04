/**
 * PLM 浏览器登录（兜底通道）
 *
 * 什么时候用：账号密码自动登录被拒（改过密码、SSO 加了滑块/验证码、
 * 账号状态异常），或者你就是不想把密码存在本机。
 *
 * 做的事：
 *   1. 打开一个独立 Chrome（独立配置目录，不碰日常浏览器）
 *   2. 你手工登录 SSO，进到 PLM 任意页面
 *   3. 脚本轮询 JSESSIONID + afs，验证可用后写进数据库
 *
 * 用法：node scripts/plm-browser-login.js [ownerId]
 */

import { chromium } from "playwright-core";
import path from "path";
import { fileURLToPath } from "url";
import db from "../src/db.js";
import { probeCookie, saveCookie, readConn } from "../src/plm/plmAuth.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROFILE_DIR = path.resolve(__dirname, "../data/plm-chrome-profile");
const timeoutMs = 10 * 60 * 1000;
const ownerId = Number(process.argv[2] || 1);

const log = (...a) => console.log("[plm-login]", ...a);

function baseUrlOf() {
  const conn = readConn(ownerId);
  return (conn && conn.server_url) || "https://plm.sugon.com/3dspace";
}

(async () => {
  const base = baseUrlOf();
  const origin = new URL(base).origin;
  let ctx;
  try {
    ctx = await chromium.launchPersistentContext(PROFILE_DIR, {
      channel: "chrome",
      headless: false,
      viewport: null,
      ignoreHTTPSErrors: true,
      args: ["--start-maximized", "--disable-blink-features=AutomationControlled"],
    });
  } catch (e) {
    log("启动 Chrome 失败：", e.message);
    process.exit(1);
  }

  const page = ctx.pages()[0] || (await ctx.newPage());
  try {
    await page.goto(origin + "/3dspace", { waitUntil: "domcontentloaded", timeout: 45000 });
  } catch {
    /* 登录页慢无所谓，靠轮询 cookie */
  }
  log("浏览器已打开，请登录 SSO…");

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 2500));
    let cookie = "";
    try {
      const cookies = await ctx.cookies(origin);
      const pick = (n) => (cookies.find((c) => c.name === n) || {}).value || "";
      const jsid = pick("JSESSIONID");
      const afs = pick("afs");
      if (jsid) cookie = `JSESSIONID=${jsid}` + (afs ? `; afs=${afs}` : "");
    } catch {
      break; // 浏览器被关
    }
    if (!cookie) continue;

    const p = await probeCookie(base, cookie);
    if (!p.ok) continue;

    saveCookie(ownerId, cookie);
    log("已获取并验证 Cookie，写入数据库完成");
    try {
      await ctx.close();
    } catch {}
    process.exit(0);
  }

  log("超时未获取到有效 Cookie");
  try {
    await ctx.close();
  } catch {}
  process.exit(2);
})();
