/**
 * SOA 物料价格查询（快速工具 → 价格查询）
 *
 * 数据来源：OA「测试物料采购申请」表单背后的 SAP RFC 接口
 *   POST https://msp.soa.com.cn/api/sap/sap/sendDataSap
 *   Header: token: <DP_Token>
 *   Body:   { functionName: "ZRFC_GET_MATNR", returnTable: "0", choice: "1",
 *             importTable: { ITAB: [{ MATNR, WERKS }] } }
 *
 * 返回字段：
 *   NETPR  含税单价（= 标准价 × 1.13）
 *   STPRS  标准价（不含税）
 *   MAKTX  物料描述
 *   E_STATU / E_MESS 状态与错误信息
 *
 * 料号规则：常规料号为纯数字（如 33000435），
 * 临时料号带 C 前缀（如 C306447），必须连 C 一起送 SAP。
 */

import db from "../db.js";

export const ENDPOINT =
  process.env.SOA_PRICE_ENDPOINT || "https://msp.soa.com.cn/api/sap/sap/sendDataSap";
const FUNCTION_NAME = "ZRFC_GET_MATNR";
const DEFAULT_WERKS = process.env.SOA_PRICE_WERKS || "1000";
const CHUNK_SIZE = 50;

// ═══════════════════════════════════════════════
// 令牌读写
// ═══════════════════════════════════════════════

export function getToken() {
  try {
    const row = db.prepare("SELECT token, updated_at FROM price_query_config WHERE id = 1").get();
    return row ? { token: row.token || "", updatedAt: row.updated_at } : { token: "", updatedAt: null };
  } catch {
    return { token: "", updatedAt: null };
  }
}

export function setToken(token) {
  const t = String(token || "").trim();
  db.prepare(
    `INSERT INTO price_query_config (id, token, updated_at)
     VALUES (1, ?, datetime('now','localtime'))
     ON CONFLICT(id) DO UPDATE SET token = excluded.token, updated_at = excluded.updated_at`
  ).run(t);
  return getToken();
}

// ═══════════════════════════════════════════════
// 料号解析
// ═══════════════════════════════════════════════
/**
 * 从任意文本中抽取料号，支持三种格式混排：
 *   1. 常规料号：6~20 位纯数字            33000435
 *   2. 临时料号：C + 数字（保留 C）        C306447
 *   3. 电子料号：带横线的分段编码          71401-013700-001
 * 支持换行 / 空格 / 逗号 / Tab（Excel 整列）混排，自动去重并保持原顺序。
 */
const CODE_RE = /\b\d{3,6}-\d{3,6}-\d{2,4}\b|[Cc]?\s?\d{6,20}/g;

export function parseCodes(text) {
  const raw = String(text || "");
  const hits = raw.match(CODE_RE) || [];
  const out = [];
  const seen = new Set();
  for (const h of hits) {
    const code = h.replace(/\s+/g, "").toUpperCase();
    if (!seen.has(code)) {
      seen.add(code);
      out.push(code);
    }
  }
  return out;
}

export function isValidCode(code) {
  return /^(?:C?\d{6,20}|\d{3,6}-\d{3,6}-\d{2,4})$/.test(String(code || "").toUpperCase());
}

// ═══════════════════════════════════════════════
// 接口调用
// ═══════════════════════════════════════════════
function toNumber(v) {
  const n = parseFloat(v);
  return Number.isFinite(n) ? n : 0;
}

async function callSap(codes, token, werks, timeoutMs = 20000) {
  const body = {
    functionName: FUNCTION_NAME,
    returnTable: "0",
    choice: "1",
    importTable: { ITAB: codes.map((c) => ({ MATNR: String(c), WERKS: String(werks) })) },
  };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let res;
  try {
    res = await fetch(ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json", token },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
  } catch (e) {
    if (e.name === "AbortError") throw new Error("接口超时（20 秒），请检查网络或 OA 是否可用");
    throw new Error("无法连接价格接口：" + e.message);
  } finally {
    clearTimeout(timer);
  }

  if (res.status === 401) {
    const err = new Error("登录令牌已失效，请点右上角「重新登录」");
    err.needLogin = true;
    throw err;
  }

  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error("接口返回非 JSON：" + text.slice(0, 200));
  }
  if (json.code !== 200) throw new Error(json.message || "接口返回异常 code=" + json.code);

  return (json.data && json.data.ITAB) || [];
}

// ═══════════════════════════════════════════════
// 主查询
// ═══════════════════════════════════════════════
export async function queryPrices(codes, { werks = DEFAULT_WERKS, token } = {}) {
  const list = [...new Set((codes || []).map((c) => String(c).toUpperCase()))];
  if (!list.length) return { rows: [], total: 0, success: 0, noPrice: 0, notFound: 0 };

  const useToken = token || getToken().token;
  if (!useToken) {
    const err = new Error("尚未配置登录令牌，请点右上角「重新登录」");
    err.needLogin = true;
    throw err;
  }

  const rows = [];
  for (let i = 0; i < list.length; i += CHUNK_SIZE) {
    const part = list.slice(i, i + CHUNK_SIZE);
    const raw = await callSap(part, useToken, werks);
    const byCode = new Map();
    for (const r of raw) byCode.set(String(r.MATNR || "").trim().toUpperCase(), r);

    for (const code of part) {
      const r = byCode.get(code);
      if (!r) {
        rows.push({
          matnr: code,
          desc: "",
          netpr: 0,
          stprs: 0,
          ok: false,
          state: "not_found",
          msg: "接口未返回该料号",
        });
        continue;
      }
      const desc = String(r.MAKTX || "").trim();
      const netpr = toNumber(r.NETPR);
      const stprs = toNumber(r.STPRS);
      const hasPrice = netpr > 0 || stprs > 0;

      // 三种状态需要区分开：查不到料号 ≠ 物料存在但没维护价格
      let state = "ok";
      let msg = "";
      if (!desc) {
        state = "not_found";
        msg = "料号不存在或未扩充工厂数据";
      } else if (!hasPrice) {
        state = "no_price";
        msg = "物料存在，但未维护价格";
      }

      rows.push({ matnr: code, desc, netpr, stprs, ok: state === "ok", state, msg });
    }
  }

  // 保持用户输入顺序
  const order = new Map(list.map((c, i) => [c, i]));
  rows.sort((a, b) => (order.get(a.matnr) ?? 1e9) - (order.get(b.matnr) ?? 1e9));

  return {
    rows,
    total: rows.length,
    success: rows.filter((r) => r.state === "ok").length,
    noPrice: rows.filter((r) => r.state === "no_price").length,
    notFound: rows.filter((r) => r.state === "not_found").length,
    werks,
  };
}

/** 令牌是否可用（用固定料号探活） */
export async function checkToken() {
  const { token, updatedAt } = getToken();
  if (!token) return { ok: false, reason: "未配置令牌", updatedAt };
  try {
    await callSap(["33000435"], token, DEFAULT_WERKS, 8000);
    return { ok: true, updatedAt };
  } catch (e) {
    return { ok: false, reason: e.needLogin ? "令牌已失效" : e.message, updatedAt };
  }
}
