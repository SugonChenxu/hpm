/**
 * TencentMeetingAdapter — tmeet CLI 封装
 *
 * 通过 child_process.execSync 同步调用 tmeet CLI。
 *
 * ⚠️ CLI v1.1.x 接口已重构（2026-12 实测）：
 *   - 旧 `record list --meeting-id`   → 废弃，改为 `record search --meeting-id`
 *   - 旧 `record smart-minutes`        → 废弃，改为 `record content --action minutes --record-file-id`
 *   - 新增 `record content --action todos | transcript | paragraphs | timeline`
 * 因此本文件按新接口封装，勿再回退旧命令。
 *
 * 权限约束：录制文件的智能纪要 / 待办 / 时间轴需「观看权限」，
 * 无权限时腾讯接口返回 business err 500249「账号无该文件的观看权限」；
 * 逐字稿（transcript / paragraphs）一般可直接读取。
 */

import { execSync } from "child_process";

const TMEET_JS =
  "C:/Users/chenxu/.workbuddy/binaries/node/cli-connector-packages/node_modules/@tencentcloud/tmeet/scripts/tmeet.js";

// 直接用当前 node 进程执行 tmeet.js，避免依赖 .cmd/.sh 包装脚本与 PATH
const NODE = process.execPath || "node";

/** 无观看权限的业务错误码 */
const ERR_NO_PERMISSION = "500249";
/** MCP/CLI 使用次数超限的业务错误码 */
const ERR_QUOTA = "500246";

/**
 * 执行 tmeet CLI 子命令并返回解析后的 JSON 对象
 * @param {string} args - 子命令及参数（不含 CLI 路径）
 * @returns {object} 解析后的 JSON
 */
function run(args) {
  const cmd = `"${NODE}" "${TMEET_JS}" ${args}`;
  try {
    const stdout = execSync(cmd, {
      encoding: "utf-8",
      timeout: 120000,
      maxBuffer: 50 * 1024 * 1024,
    });
    if (!stdout.trim()) return {};
    return JSON.parse(stdout);
  } catch (e) {
    // tmeet 有时将 JSON 输出到 stdout 但仍以非零码退出
    if (e.stdout && e.stdout.trim()) {
      try {
        return JSON.parse(e.stdout);
      } catch (_) {
        /* fall through */
      }
    }
    const msg = (e.stderr && e.stderr.trim()) || e.message || "";
    throw new Error(`tmeet CLI 错误 [${args}]: ${msg}`);
  }
}

/**
 * 校验 ID 参数仅包含字母、数字、下划线和连字符，防止命令注入
 * @param {string} id
 * @param {string} label
 */
function validateId(id, label) {
  if (!id || typeof id !== "string") {
    throw new Error(`${label} 不能为空`);
  }
  if (!/^[a-zA-Z0-9_-]+$/.test(id)) {
    throw new Error(`${label} 包含非法字符: ${id}`);
  }
}

/** 是否为「无观看权限」错误 */
export function isPermissionError(err) {
  const msg = (err && err.message) || "";
  return msg.includes(ERR_NO_PERMISSION) || msg.includes("观看权限");
}

/** 是否为「CLI 使用次数超限」错误 */
export function isQuotaError(err) {
  const msg = (err && err.message) || "";
  return msg.includes(ERR_QUOTA) || msg.includes("使用次数已达上限");
}

/**
 * 从 CLI 错误信息中解析腾讯业务错误码
 * @param {Error|string} err
 * @returns {string} 业务码（解析不到返回 ""）
 */
export function extractErrCode(err) {
  const msg = typeof err === "string" ? err : (err && err.message) || "";
  const m = msg.match(/error_code"?\s*[:=]\s*(\d+)/);
  return m ? m[1] : "";
}

/**
 * 把腾讯业务错误翻译成「人话」，供接口与前端直接展示
 * @param {Error|string} err
 * @returns {{code: string, reason: string, hint: string, kind: string}}
 */
export function classifyError(err) {
  const msg = typeof err === "string" ? err : (err && err.message) || "";
  const code = extractErrCode(err);

  if (code === ERR_QUOTA || msg.includes("使用次数已达上限")) {
    return {
      code,
      kind: "quota",
      reason: "腾讯会议 CLI 调用次数已达上限",
      hint: "该账号的腾讯会议 AI 服务（MCP/CLI）额度已用完。需购买 AI 服务席位，或更换有额度的账号重新执行 tmeet auth login，或等额度重置后再拉取。",
    };
  }
  if (code === ERR_NO_PERMISSION || msg.includes("观看权限")) {
    return {
      code,
      kind: "permission",
      reason: "账号无该会议录制文件的观看权限",
      hint: "请在腾讯会议中对相应录制申请观看权限，或请主持人开放共享后再拉取。",
    };
  }
  if (code === "500294" || msg.includes("会议套餐不支持")) {
    return {
      code,
      kind: "plan",
      reason: "当前会议套餐不支持该功能",
      hint: "需要升级腾讯会议专业版/企业版后才能使用该接口。",
    };
  }
  if (msg.includes("Logged in") === false && /token|unauthor|401/i.test(msg)) {
    return {
      code,
      kind: "auth",
      reason: "腾讯会议登录凭证失效",
      hint: "请重新执行 tmeet auth login 登录后再试。",
    };
  }
  return { code, kind: "unknown", reason: "腾讯会议接口调用失败", hint: msg.slice(0, 300) };
}

/**
 * 检查 tmeet 登录状态
 * @returns {boolean}
 */
export function checkAuth() {
  try {
    const stdout = execSync(`"${NODE}" "${TMEET_JS}" auth status`, {
      encoding: "utf-8",
      timeout: 15000,
      maxBuffer: 1 * 1024 * 1024,
    });
    return stdout.includes("Logged in");
  } catch (e) {
    return false;
  }
}

/** 获取登录详情（用于前端提示 token 状态） */
export function getAuthStatus() {
  try {
    const stdout = execSync(`"${NODE}" "${TMEET_JS}" auth status`, {
      encoding: "utf-8",
      timeout: 15000,
      maxBuffer: 1 * 1024 * 1024,
    });
    return { ok: stdout.includes("Logged in"), raw: stdout.trim() };
  } catch (e) {
    return { ok: false, raw: (e.stdout || e.message || "").trim() };
  }
}

/**
 * 拉取已结束会议列表（自动翻页）
 * @param {object} [opts]
 * @param {number} [opts.days=30] - 回溯天数（CLI 默认仅 30 天，需要更长历史须显式传时间范围）
 * @returns {Array<object>} meeting_info_list 中的会议对象数组
 */
export function listEndedMeetings(opts = {}) {
  const days = Number.isFinite(opts.days) && opts.days > 0 ? Math.min(opts.days, 3650) : 30;
  const all = [];
  let pageToken = "";
  let hasMore = true;
  let page = 0;
  const MAX_PAGES = 40; // 安全上限，防止无限循环

  // 显式时间范围：CLI 不传时只返回最近 30 天
  const end = new Date();
  const start = new Date(end.getTime() - days * 24 * 3600 * 1000);
  const fmt = (d) => {
    const p = (n) => String(n).padStart(2, "0");
    const off = -d.getTimezoneOffset() / 60;
    const sign = off >= 0 ? "+" : "-";
    const abs = Math.abs(off);
    const offStr = abs === 0 ? "+00:00" : `${sign}${p(Math.floor(abs))}:${p(Math.round((abs % 1) * 60))}`;
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:00${offStr}`;
  };
  const range = `--start "${fmt(start)}" --end "${fmt(end)}"`;

  while (hasMore && page < MAX_PAGES) {
    page++;
    const args = pageToken
      ? `meeting list-ended --compact ${range} --page-token "${pageToken}"`
      : `meeting list-ended --compact ${range}`;
    const result = run(args);
    const data = result && result.data ? result.data : result;

    if (Array.isArray(data.meeting_info_list)) {
      all.push(...data.meeting_info_list);
    }

    hasMore = data.has_more === true && !!data.next_page_token;
    pageToken = hasMore ? data.next_page_token : "";
  }

  console.log(`[tmeet] listEndedMeetings(${days}d): ${all.length} meetings across ${page} pages`);
  return all;
}

/**
 * 查询某场会议的录制文件列表（新接口：record search）
 * @param {string} meetingId - 腾讯会议 ID
 * @returns {Array<object>} records（含 record_file_id / has_smart_minutes / has_transcript_content）
 */
export function getRecordList(meetingId) {
  validateId(meetingId, "meetingId");
  const result = run(`record search --meeting-id ${meetingId} --compact`);
  const data = result && result.data ? result.data : result;
  const records = Array.isArray(data.records) ? data.records : [];
  console.log(`[tmeet] getRecordList(${meetingId}): ${records.length} recordings`);
  return records;
}

/**
 * 获取元宝纪要（minutes get）—— 按 meeting-id 拉「全局纪要」
 * 相比 record content，无需录制文件观看权限，是拉取会议纪要的首选通道。
 * @param {string} meetingId - 腾讯会议 ID（周期性会议传周期级 ID）
 * @param {object} [opts]
 * @param {string} [opts.subMeetingId] - 子会议 ID（周期会议实例）
 * @returns {{text: string, summary: string, todos: Array, raw: object}}
 */
export function getYuanbaoMinutes(meetingId, opts = {}) {
  validateId(meetingId, "meetingId");
  let extra = "";
  if (opts.subMeetingId) {
    validateId(opts.subMeetingId, "subMeetingId");
    extra += ` --sub-meeting-id ${opts.subMeetingId}`;
  }
  const result = run(`minutes get --meeting-id ${meetingId}${extra}`);
  const data = result && result.data ? result.data : result;

  // 字段命名未固定（overview / summary_points / todos / minutes...），做宽容归一化
  const pickText = () => {
    const cands = [
      data.minute,
      data.minutes_text,
      data.content,
      data.summary,
      data.overview && data.overview.content,
      data.text,
    ];
    for (const c of cands) {
      if (typeof c === "string" && c.trim().length > 40) return c;
    }
    return "";
  };

  let text = pickText();
  let summary =
    (typeof data.summary === "string" && data.summary) ||
    (data.overview && typeof data.overview.summary === "string" && data.overview.summary) ||
    "";

  const todos = Array.isArray(data.todos)
    ? data.todos
    : Array.isArray(data.todo)
      ? data.todo
      : [];

  if (!text) {
    text = JSON.stringify(data, null, 2);
  }
  if (!summary) {
    const m = text.match(/会议摘要[：:]\s*([\s\S]*?)(?:\n\s*-{5,}|\n\s*\n\s*\n)/);
    if (m) summary = m[1].trim().replace(/\s+/g, " ").slice(0, 400);
  }

  console.log(`[tmeet] getYuanbaoMinutes(${meetingId}): ${text.length} chars, ${todos.length} todos`);
  return { text, summary, todos, raw: data };
}

/**
 * 搜索元宝纪要（按关键词 / 时间范围，默认回溯 1 年）
 * @param {object} opts
 * @param {string} [opts.query]
 * @param {string} [opts.start] - ISO 8601
 * @param {string} [opts.end] - ISO 8601
 * @param {string} [opts.pageToken]
 * @param {number} [opts.pageSize]
 * @returns {{items: Array, hasMore: boolean, nextPageToken: string}}
 */
export function searchYuanbaoMinutes(opts = {}) {
  let args = "minutes search";
  if (opts.query) args += ` --query "${String(opts.query).slice(0, 50)}"`;
  if (opts.start) args += ` --start "${opts.start}"`;
  if (opts.end) args += ` --end "${opts.end}"`;
  if (opts.pageSize) args += ` --page-size ${parseInt(opts.pageSize, 10) || 20}`;
  if (opts.pageToken) args += ` --page-token "${opts.pageToken}"`;

  const result = run(`${args} --compact`);
  const data = result && result.data ? result.data : result;
  const items =
    (Array.isArray(data.minute_list) && data.minute_list) ||
    (Array.isArray(data.minutes) && data.minutes) ||
    (Array.isArray(data.list) && data.list) ||
    [];
  return {
    items,
    hasMore: data.has_more === true,
    nextPageToken: data.next_page_token || "",
  };
}

/**
 * 获取参会人列表（report participants）
 * @param {string} meetingId
 * @param {object} [opts]
 * @param {string} [opts.subMeetingId] - 周期会议实例 ID
 * @param {string} [opts.start] - ISO 8601，精确到某场
 * @param {string} [opts.end] - ISO 8601
 * @returns {{list: Array<object>, total: number}} 归一化后的参会人
 */
export function getParticipants(meetingId, opts = {}) {
  validateId(meetingId, "meetingId");
  let extra = "";
  if (opts.subMeetingId) {
    validateId(opts.subMeetingId, "subMeetingId");
    extra += ` --sub-meeting-id ${opts.subMeetingId}`;
  }
  if (opts.start) extra += ` --start "${opts.start}"`;
  if (opts.end) extra += ` --end "${opts.end}"`;

  const result = run(`report participants --meeting-id ${meetingId}${extra} --page-size 100`);
  const data = result && result.data ? result.data : result;

  const raw =
    (Array.isArray(data.participants) && data.participants) ||
    (Array.isArray(data.participant_list) && data.participant_list) ||
    (Array.isArray(data.list) && data.list) ||
    (Array.isArray(data.users) && data.users) ||
    [];

  // 字段名随接口版本略有差异，统一归一化
  const list = raw.map((p) => ({
    name:
      p.user_name || p.nickname || p.userid || p.user_id || p.name || p.display_name || "未知",
    join_time: p.join_time || p.joinTime || p.enter_time || "",
    leave_time: p.left_time || p.leave_time || p.leaveTime || "",
    role: p.role || p.user_role || "",
    raw: p,
  }));

  console.log(`[tmeet] getParticipants(${meetingId}): ${list.length} participants`);
  return { list, total: data.total_count || data.total || list.length, raw: data };
}

/**
 * 获取 AI 智能纪要正文（新接口：record content --action minutes）
 * @param {string} recordFileId
 * @returns {{text: string, summary: string, todos: Array}} 纪要正文 / 摘要 / 待办
 */
export function getSmartMinutes(recordFileId) {
  validateId(recordFileId, "recordFileId");
  const result = run(`record content --action minutes --record-file-id ${recordFileId}`);
  const data = result && result.data ? result.data : result;

  // 无权限时腾讯只回 access_url，不含正文
  if (!data || !data.meeting_minute) {
    if (data && data.access_url) {
      const err = new Error(
        `账号无该录制文件的观看权限（腾讯返回申请链接：${data.access_url}）`
      );
      err.code = "NO_PERMISSION";
      throw err;
    }
    throw new Error("智能纪要为空或接口返回格式异常");
  }

  const mm = data.meeting_minute;
  const text = typeof mm.minute === "string" ? mm.minute : "";
  const todos = Array.isArray(mm.todos) ? mm.todos : Array.isArray(mm.todo) ? mm.todo : [];

  // 摘要：从纪要正文中截取「会议摘要：」段落
  let summary = "";
  const m = text.match(/会议摘要[：:]\s*([\s\S]*?)(?:\n\s*-{5,}|\n\s*\n\s*\n)/);
  if (m) summary = m[1].trim().replace(/\s+/g, " ").slice(0, 400);

  console.log(`[tmeet] getSmartMinutes(${recordFileId}): ${text.length} chars, ${todos.length} todos`);
  return { text, summary, todos, raw: mm };
}

/**
 * 获取 AI 待办清单（新接口：record content --action todos）
 * @param {string} recordFileId
 * @returns {Array<object>}
 */
export function getTodos(recordFileId) {
  validateId(recordFileId, "recordFileId");
  const result = run(`record content --action todos --record-file-id ${recordFileId}`);
  const data = result && result.data ? result.data : result;
  return Array.isArray(data.todos) ? data.todos : [];
}

/**
 * 获取 AI 智能时间轴（新接口：record content --action timeline）
 * @param {string} recordFileId
 * @returns {Array<object>}
 */
export function getTimeline(recordFileId) {
  validateId(recordFileId, "recordFileId");
  const result = run(`record content --action timeline --record-file-id ${recordFileId}`);
  const data = result && result.data ? result.data : result;
  return Array.isArray(data.timeline) ? data.timeline : [];
}

/**
 * 获取逐字稿（新接口：record content --action transcript）
 * @param {string} recordFileId
 * @param {string} [meetingId]
 * @returns {object} 原始 transcript data
 */
export function getTranscript(recordFileId, meetingId) {
  validateId(recordFileId, "recordFileId");
  let mid = "";
  if (meetingId) {
    validateId(meetingId, "meetingId");
    mid = ` --meeting-id ${meetingId}`;
  }
  const result = run(`record content --action transcript --record-file-id ${recordFileId}${mid}`);
  return result && result.data ? result.data : result;
}
