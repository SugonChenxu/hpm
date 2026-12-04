# Forge 项目 — 常驻记忆（精简版 2026-11-25）

> 详细运维 SOP 见 `C:\Users\chenxu\.workbuddy\skills\forge-server-recovery\SKILL.md`；逐日复盘见本目录 `YYYY-MM-DD.md`。

## 项目概览
- **Forge（代号 HPM）**：硬件研发全生命周期 Web 项目管理工具；`D:\HPM`；多用户（局域网集中部署，各自独立管理）。
- 技术栈：Vite + React + MUI 前端 / Node.js + Express + better-sqlite3 后端；生产模式单进程 `forge`（端口 3000，Express 托管前端静态文件）；PM2 守护（本地 7.0.4）。
- 访问：http://localhost:3000；局域网 `http://10.2.44.173:3000`（WLAN，可能变化）。管理：`bash start.sh [dev|start|stop|restart|status|logs|build]`。
- GitHub: SugonChenxu/hpm（SSH push；HTTPS 非交互下不可用）。

## 工程约束（必须遵守）
1. 代码迭代完成立即 git push；每次提交同步标准化 CHANGELOG。
2. 顶层 PRD + 模块 PRD：模块验收后迭代对应 `docs/modules/*.md`。
3. 先全局基础架构，后分模块串行开发；前后端分离同步迭代。
4. 设计决策以本 memory + `hardware-pm-knowledge-base.md` 为基准。

## 模块（docs/modules/ 编号对应）
M1 项目进度 / M2 待办 Kanban / M3 故障(Mantis对接+DI) / M4 物料(BOM+OA导入+备料跟踪) / M5 会议纪要 / M6 周报(聚合) / M9 库存(PLM对接,已实现) / M10 快速笔记。

## 关键用户决策
- 多用户：Session 认证（30 天/记住我）；不开放注册，手动建账号；全表 owner_id 隔离；无角色权限。
- 部署：本机办公电脑常开 → 后续整包迁公司内网服务器（SQLite 拷贝即迁移）。
- 对接：Mantis 必须（per-user Token）；OA 导入选装（Chrome 扩展 inject.js 提取→`/api/materials/oa-import`，免登录白名单）；腾讯会议不做；PLM 库存已实现（`adapters/plm.js` + SSO Cookie 抓 sgDevelopmentWarehouse.jsp）。
- 阶段模板可自定义，曙光标准流程为默认；文档导出不做；移动端 MVP 不做（PWA 可安装）。
- 物料管理：备料跟踪（交期状态+逾期预警）；OA 导入支持采购单与**内部领用单（fromid=materialconsume，无厂家列，物料描述→型号，状态默认"已入库"）**，含申请单号/申请日期提取（`oa_form_no` 字段）。扩展改码后须 chrome://extensions 重载。

## 运维铁律（详见 forge-server-recovery skill）
1. **绝不硬编码 node 版本目录**——统一 `scripts\find-node.bat` 运行时解析（NODE/PM2 变量）；`ecosystem.config.js` interpreter 用绝对路径。
2. **工具会话进程命令结束即被杀**——只有计划任务启动的进程长存；判断死活必须 `curl 127.0.0.1:3000`，不能只看 `pm2 list`（PID N/A = 死）。
3. **恢复单通道 = 看门狗**（计划任务 `Forge-Health-Watchdog` 每 2 分钟 → watchdog-hidden.vbs → health-watchdog.bat）。HKCU\Run 自启已删除（双 daemon 抢管道教训）。pm2-resurrect.bat 仅手动兜底。
4. **计划任务 bat 里禁用 PowerShell/WMI**（会无限挂死成僵尸任务）。bat 只用 curl/ping/node/pm2；curl 写全路径；延时用 `ping -n N`。
5. 看 502 = 外层代理报错；用 `127.0.0.1` 而非 localhost 探测。
6. 修完 PM2 后 `pm2 save` 覆盖 dump（dump 会持久化启动环境变量，NODE_OPTIONS 污染用 ecosystem env `NODE_OPTIONS:""` 免疫）。
7. 改 `.bat` 用 Write/Edit，禁 `sed -i`（吃反斜杠）；`schtasks` 在 Git Bash 加 `MSYS_NO_PATHCONV=1`，且可能被安全策略拦截。

## 历史 Bug 速查
- Vite 8：禁 @mui/icons-material（React #130，已全量 Unicode 替代）；@mui/x-date-pickers 需 vite.config alias 守护；禁 `--force`；禁 fastRefresh:false。
- NODE_ENV：client=development，server=production。
- 11-18 事故：NODE_OPTIONS 污染崩溃循环（↺5735），err 日志特征 `requireStack: internal/preload`。
- 11-23 事故：重启后双恢复通道抢跑卡死 71 分钟 → 删自启收敛单通道。
- react-dom 包损坏：重装 + 删 `node_modules/.vite` 缓存。

## 近期任务线（2026-11-25）
- OA 导入申请单号 + 内部领用流程适配已完成（提交 8c74a79），待真实 OA 页面实测。
