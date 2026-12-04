#!/usr/bin/env node
/**
 * 价格查询命令行（复用 HPM「价格查询」模块的令牌与逻辑）
 *
 *   node scripts/price-cli.js 33000435
 *   node scripts/price-cli.js 33000435 C306447 C306448
 *   node scripts/price-cli.js --file codes.txt
 *   node scripts/price-cli.js 33000435 --json
 *
 * 说明：令牌与网页模块共用 price_query_config 表，
 * 网页上点过「重新登录」后这里立即可用，无需另外配置。
 */

import fs from "fs";

// 动态导入：屏蔽 src/db.js 初始化时的迁移日志，保持命令行输出干净
const _log = console.log;
console.log = () => {};
const { queryPrices, parseCodes, getToken } = await import("../src/price/soaPrice.js");
console.log = _log;

const argv = process.argv.slice(2);
let json = false;
let file = null;
const args = [];

for (let i = 0; i < argv.length; i++) {
  if (argv[i] === "--json") json = true;
  else if (argv[i] === "--file") file = argv[++i];
  else if (argv[i] === "-h" || argv[i] === "--help") {
    console.log("用法: node scripts/price-cli.js <料号...> [--file codes.txt] [--json]");
    console.log("料号：常规 33000435；临时料号带 C 前缀 C306447");
    process.exit(0);
  } else args.push(argv[i]);
}

let codes = [...args];
if (file) codes = codes.concat(parseCodes(fs.readFileSync(file, "utf8")));
codes = parseCodes(codes.join(" "));

if (!codes.length) {
  console.error("没识别到料号（6 位以上数字，临时料号以 C 开头）");
  process.exit(1);
}

const { token } = getToken();
if (!token) {
  console.error("尚未配置令牌，请先打开 HPM → 快速工具 → 价格查询 → 重新登录");
  process.exit(2);
}

try {
  const r = await queryPrices(codes);
  if (json) {
    console.log(JSON.stringify(r, null, 2));
    process.exit(0);
  }

  const dispWidth = (s) => [...String(s)].reduce((a, ch) => a + (ch.charCodeAt(0) > 255 ? 2 : 1), 0);
  const pad = (s, n) => String(s) + " ".repeat(Math.max(0, n - dispWidth(s)));

  console.log("");
  console.log(pad("料号", 18) + pad("含税单价", 13) + pad("标准价", 13) + "物料描述");
  console.log("─".repeat(92));
  for (const row of r.rows) {
    if (row.state === "ok") {
      console.log(
        pad(row.matnr, 18) + pad(row.netpr.toFixed(2), 13) + pad(row.stprs.toFixed(2), 13) + row.desc
      );
    } else if (row.state === "no_price") {
      console.log(pad(row.matnr, 18) + pad("未维护", 13) + pad("—", 13) + row.desc);
    } else {
      console.log(pad(row.matnr, 18) + pad("—", 13) + pad("—", 13) + "✗ " + row.msg);
    }
  }
  console.log("─".repeat(92));
  const extra = [];
  if (r.noPrice) extra.push(`未维护价格 ${r.noPrice} 条`);
  if (r.notFound) extra.push(`无此料号 ${r.notFound} 条`);
  console.log(`共 ${r.total} 条，成功 ${r.success} 条` + (extra.length ? "，" + extra.join("，") : ""));
  console.log("");
} catch (e) {
  if (e.needLogin) {
    console.error("令牌已失效：" + e.message);
    process.exit(2);
  }
  console.error("查询失败：" + e.message);
  process.exit(1);
}
