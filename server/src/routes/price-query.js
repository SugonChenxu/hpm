/**
 * 价格查询路由（快速工具）
 *
 * 端点：
 *   GET  /price-query/status   — 令牌状态（是否配置 / 是否可用）
 *   POST /price-query          — 批量查价 { codes: "33000435\nC306447" }
 *   POST /price-query/refresh  — 打开浏览器重新登录并抓取令牌（后台进程）
 *   PUT  /price-query/token    — 手动写入令牌（备用通道）
 */

import { Router } from "express";
import path from "path";
import { spawn } from "child_process";
import { fileURLToPath } from "url";
import {
  parseCodes,
  queryPrices,
  checkToken,
  getToken,
  setToken,
} from "../price/soaPrice.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const router = Router();

const REFRESH_SCRIPT = path.resolve(__dirname, "../../scripts/refresh-soa-token.js");

// 状态缓存，避免每次打开页面都打一次 SAP 接口
let statusCache = { at: 0, value: null };

// GET /price-query/status
router.get("/price-query/status", async (req, res) => {
  const force = req.query.force === "1";
  if (!force && statusCache.value && Date.now() - statusCache.at < 60000) {
    return res.json(statusCache.value);
  }
  const { token } = getToken();
  let result;
  if (!token) {
    result = { ok: false, hasToken: false, reason: "未配置令牌" };
  } else {
    const c = await checkToken();
    result = {
      ok: c.ok,
      hasToken: true,
      reason: c.reason || "",
      updatedAt: c.updatedAt,
      masked: token.slice(0, 8) + "…" + token.slice(-4),
    };
  }
  statusCache = { at: Date.now(), value: result };
  res.json(result);
});

// POST /price-query
router.post("/price-query", async (req, res) => {
  const codes = parseCodes(req.body && req.body.codes);
  if (!codes.length) {
    return res.status(400).json({ error: "没识别到料号（6 位以上数字，临时料号以 C 开头）" });
  }
  if (codes.length > 500) {
    return res.status(400).json({ error: "单次最多 500 个料号，请分批查询" });
  }
  try {
    const r = await queryPrices(codes);
    res.json(r);
  } catch (e) {
    if (e.needLogin) {
      statusCache = { at: 0, value: null };
      return res.status(401).json({ error: e.message, needLogin: true });
    }
    res.status(500).json({ error: e.message });
  }
});

// POST /price-query/refresh
router.post("/price-query/refresh", (req, res) => {
  try {
    const child = spawn(process.execPath, [REFRESH_SCRIPT], {
      detached: true,
      stdio: "ignore",
      cwd: path.resolve(__dirname, "../.."),
    });
    child.unref();
    statusCache = { at: 0, value: null };
    res.json({ started: true });
  } catch (e) {
    res.status(500).json({ error: "无法启动登录进程：" + e.message });
  }
});

// PUT /price-query/token
router.put("/price-query/token", (req, res) => {
  const token = String((req.body && req.body.token) || "").trim();
  if (!/^[0-9a-zA-Z-]{8,}$/.test(token)) {
    return res.status(400).json({ error: "令牌格式不正确" });
  }
  setToken(token);
  statusCache = { at: 0, value: null };
  res.json({ ok: true });
});

export default router;
