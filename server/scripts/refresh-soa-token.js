/**
 * 获取 SOA 登录令牌（DP_Token）
 *
 * 由「价格查询」页面的「重新登录」按钮触发：
 *   1. 打开一个独立 Chrome（独立配置目录，不影响日常浏览器）
 *   2. 人工完成 OA 登录（滑动验证只能人工）
 *   3. 抓到 DP_Token 并验证可用后，写入数据库 price_query_config
 *
 * 之所以用持久化 profile：登录态可以留到下个月，令牌过期时往往直接就是已登录状态。
 */

import { chromium } from "playwright-core";
import path from "path";
import { fileURLToPath } from "url";
import { setToken, ENDPOINT } from "../src/price/soaPrice.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROFILE_DIR = path.resolve(__dirname, "../data/soa-chrome-profile");
const START_URL = "https://soa.com.cn/appForm/OpenForm?fromid=materialpurchase";
const TIMEOUT_MS = 10 * 60 * 1000;

async function validate(token) {
  try {
    const res = await fetch(ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json", token },
      body: JSON.stringify({
        functionName: "ZRFC_GET_MATNR",
        returnTable: "0",
        choice: "1",
        importTable: { ITAB: [{ MATNR: "33000435", WERKS: "1000" }] },
      }),
    });
    if (res.status !== 200) return false;
    const json = await res.json();
    return json.code === 200;
  } catch {
    return false;
  }
}

const log = (...a) => console.log("[soa-token]", ...a);

(async () => {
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
    await page.goto(START_URL, { waitUntil: "domcontentloaded", timeout: 45000 });
  } catch {
    /* 登录页加载慢不影响，继续轮询 cookie */
  }
  log("浏览器已打开，等待登录…");

  const deadline = Date.now() + TIMEOUT_MS;
  let saved = null;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 2000));
    let token = "";
    try {
      const cookies = await ctx.cookies("https://soa.com.cn");
      const c = cookies.find((x) => x.name === "DP_Token");
      token = c ? c.value : "";
    } catch {
      /* 浏览器已关闭 */
    }
    if (!token) continue;
    if (await validate(token)) {
      setToken(token);
      saved = token;
      log("令牌已保存：" + token.slice(0, 8) + "…");
      break;
    }
  }

  await ctx.close().catch(() => {});
  if (!saved) {
    log("超时未获取到有效令牌");
    process.exit(1);
  }
  process.exit(0);
})();
