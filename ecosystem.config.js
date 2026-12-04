// PM2 进程守护配置 — Forge 全栈应用（单进程生产模式）
// 特性：崩溃自动重启、内存超限重启、系统启动自动拉起
// 生产模式下 Express 直接托管前端静态文件，无需 Vite dev server
//
// 【重要】interpreter 必须用绝对路径，不能写裸 "node"。
// 2026-10-09 事故：Node 目录由 22.22.2 改名为 22.22.2-6 后，
// PM2 daemon 里残留的旧 PATH 命中失效路径，spawn node 报 ENOENT，
// daemon 与业务进程反复被丢弃。绝对路径彻底绕开 PATH 依赖。

const fs = require("fs");
const path = require("path");

// 依次探测可用的 node.exe，返回第一个真实存在的绝对路径
function resolveNodeExe() {
  const candidates = [
    // 优先：当前进程自身的 node（PM2 由哪个 node 启动就用哪个）
    process.execPath,
    // 其次：WorkBuddy 托管 node，容忍版本目录后缀变化（22.22.2 / 22.22.2-6 / ...）
    ...(() => {
      const base = "C:/Users/chenxu/.workbuddy/binaries/node/versions";
      try {
        return fs
          .readdirSync(base)
          .filter((d) => d.startsWith("22."))
          .sort()
          .reverse()
          .map((d) => path.join(base, d, "node.exe"));
      } catch {
        return [];
      }
    })(),
  ];
  for (const p of candidates) {
    try {
      if (p && fs.existsSync(p)) return p;
    } catch {
      /* ignore */
    }
  }
  return process.execPath; // 兜底
}

const NODE_EXE = resolveNodeExe();

module.exports = {
  apps: [
    {
      name: "forge",
      script: "src/index.js",
      cwd: "D:/HPM/server",
      interpreter: NODE_EXE,
      instances: 1,
      exec_mode: "fork",
      autorestart: true,
      watch: false,
      max_memory_restart: "512M",
      env: {
        NODE_ENV: "production",
        PORT: 3000,
        // 【2026-11-18】显式清空 NODE_OPTIONS：
        // WorkBuddy 会在工具会话里注入 --require .../node-language-shim.cjs，
        // 且 WorkBuddy 升级后该 shim 路径会变（曾从 cli/vendor/shim/ 挪到
        // cli/vendor/sandbox-center-runtime-kit/shim/）。PM2 会把启动时的
        // 环境变量连同 dump.pm2 一起持久化，路径一变应用就在 preload 阶段
        // 崩溃循环。Forge 是常驻服务，不依赖该 shim，必须清空。
        NODE_OPTIONS: "",
      },
      log_date_format: "YYYY-MM-DD HH:mm:ss",
      error_file: "D:/HPM/server/pm2-error.log",
      out_file: "D:/HPM/server/pm2-out.log",
      merge_logs: true,
      kill_timeout: 5000,
    },
  ],
};
