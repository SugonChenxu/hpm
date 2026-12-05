import { Router } from "express";
import db from "../db.js";
import {
  checkAuth,
  listEndedMeetings,
  getRecordList,
  getSmartMinutes,
  getYuanbaoMinutes,
  isPermissionError,
  isQuotaError,
} from "../adapters/tencent-meeting.js";

const router = Router();

// =====================================================
// GET /api/meetings — 会议列表（支持 ?search= 标题模糊搜索）
// =====================================================
router.get("/meetings", (req, res) => {
  const { project_id, platform, from, to, search } = req.query;
  let sql = "SELECT * FROM meetings WHERE 1=1";
  const params = [];
  sql += " AND owner_id = ?";
  params.push(req.userId);

  if (project_id) {
    sql += " AND project_id = ?";
    params.push(project_id);
  }
  if (platform) {
    sql += " AND platform = ?";
    params.push(platform);
  }
  if (from) {
    sql += " AND start_time >= ?";
    params.push(from);
  }
  if (to) {
    sql += " AND start_time <= ?";
    params.push(to);
  }
  if (search) {
    sql += " AND title LIKE ?";
    params.push(`%${search}%`);
  }

  sql += " ORDER BY start_time DESC";
  res.json({ ok: true, data: db.prepare(sql).all(...params) });
});

// =====================================================
// POST /api/meetings/fetch — 从腾讯会议拉取并入库
// =====================================================
router.post("/meetings/fetch", async (req, res) => {
  try {
    // 1. 检查登录状态
    const authed = checkAuth();
    if (!authed) {
      return res.status(401).json({
        ok: false,
        error: "tmeet 未登录，请在终端执行 tmeet auth login 后重试",
      });
    }

    // 2. 拉取会议（CLI 默认仅最近 30 天，可按 days 扩大回溯范围）
    const days = parseInt(req.body?.days ?? req.query?.days, 10) || 30;
    let meetings;
    try {
      meetings = listEndedMeetings({ days });
    } catch (e) {
      if (isQuotaError(e)) {
        return res.status(429).json({
          ok: false,
          error:
            "腾讯会议 CLI 调用次数已达上限（免费 AI 服务额度用完）。需购买腾讯会议 AI 服务席位，或等待额度重置后重试。",
          quota_exceeded: true,
        });
      }
      throw e;
    }
    if (meetings.length === 0) {
      return res.json({
        ok: true,
        data: { new_count: 0, total: 0, message: "未拉取到任何会议" },
      });
    }

    // 3. 去重键 = external_id + start_time
    //    ⚠️ 周期性会议的每场实例共享同一个 meeting_id（external_id），
    //    仅按 external_id 去重会把同一周会的多场记录合并成一条，必须叠加 start_time。
    const existingRows = db
      .prepare(
        "SELECT external_id, start_time FROM meetings WHERE platform = 'tencent' AND external_id IS NOT NULL"
      )
      .all();
    const keyOf = (extId, startTime) => `${extId || ""}|${startTime || ""}`;
    const existingIds = new Set(existingRows.map((r) => keyOf(r.external_id, r.start_time)));

    // 4. 筛选新增会议
    const newItems = meetings.filter((m) => !existingIds.has(keyOf(m.meeting_id, m.start_time)));

    // 5. 批量入库
    const insertStmt = db.prepare(`
      INSERT INTO meetings
        (platform, external_id, sub_meeting_id, meeting_code, title, start_time, end_time, duration_minutes, owner_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    let newCount = 0;
    const insertBatch = db.transaction((items) => {
      for (const m of items) {
        const duration =
          m.start_time && m.end_time
            ? Math.round(
                (new Date(m.end_time).getTime() - new Date(m.start_time).getTime()) / 60000
              )
            : null;
        const result = insertStmt.run(
          "tencent",
          m.meeting_id,
          m.sub_meeting_id || "",
          m.meeting_code || "",
          m.subject,
          m.start_time || null,
          m.end_time || null,
          duration,
          req.userId
        );
        if (result.changes > 0) newCount++;
      }
    });

    if (newItems.length > 0) {
      insertBatch(newItems);
    }

    const total = db
      .prepare("SELECT COUNT(*) as cnt FROM meetings WHERE platform = 'tencent'")
      .get().cnt;

    res.json({
      ok: true,
      data: {
        new_count: newCount,
        total,
        message: `新增 ${newCount} 场会议，共 ${total} 场`,
      },
    });
  } catch (e) {
    console.error("[POST /meetings/fetch]", e);
    res.status(500).json({ ok: false, error: e.message });
  }
});

// =====================================================
// GET /api/meetings/:id/minutes — 获取 AI 智能纪要
// =====================================================
router.get("/meetings/:id/minutes", async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (isNaN(id)) {
      return res.status(400).json({ ok: false, error: "Invalid meeting ID" });
    }

    const meeting = db.prepare("SELECT * FROM meetings WHERE id = ? AND owner_id = ?").get(id, req.userId);
    if (!meeting) {
      return res.status(404).json({ ok: false, error: "会议不存在" });
    }

    // 优先返回缓存
    const cached = db.prepare("SELECT * FROM smart_minutes WHERE meeting_id = ?").get(id);
    if (cached) {
      return res.json({ ok: true, data: cached, source: "cache" });
    }

    // 全时会议：纪要通过分享链接查看
    if (meeting.platform === "quanshi" && meeting.minutes_url) {
      return res.json({
        ok: true,
        data: {
          source: "link",
          platform: "quanshi",
          url: meeting.minutes_url,
        },
        message: "全时会议纪要通过分享链接查看",
      });
    }

    // 非腾讯会议或无 external_id → 无纪要
    if (meeting.platform !== "tencent" || !meeting.external_id) {
      return res.json({
        ok: true,
        data: null,
        message: "该会议非腾讯会议，暂无智能纪要",
      });
    }

    // 获取录制文件列表（新 CLI：record search --meeting-id）
    let records;
    try {
      records = getRecordList(meeting.external_id);
    } catch (e) {
      console.warn(`[minutes] getRecordList failed for meeting ${id}:`, e.message);
      return res.json({
        ok: true,
        data: null,
        message: `获取录制列表失败：${e.message}`,
      });
    }

    if (!records || records.length === 0) {
      return res.json({
        ok: true,
        data: null,
        message: "该会议暂无录制，无法生成智能纪要",
      });
    }

    // 优先取有智能纪要的录制文件，逐个尝试（最多 3 个），规避单个文件无观看权限
    // ⚠️ 周期会议的 external_id 是周期级 ID，record search 会带回多个场次的录制，
    // 需按开会日期过滤，避免把别的场次纪要错配到本场。
    const meetDay = (meeting.start_time || "").slice(0, 10);
    let pool = records.filter((r) => r.record_file_id);
    if (meetDay) {
      const sameDay = pool.filter((r) => (r.record_start_time || "").slice(0, 10) === meetDay);
      if (sameDay.length > 0) pool = sameDay;
    }
    const candidates = pool
      .sort((a, b) => Number(!!b.has_smart_minutes) - Number(!!a.has_smart_minutes))
      .slice(0, 3);

    let minutes = null;
    let usedRecordFileId = null;
    let permErr = null;
    for (const rec of candidates) {
      try {
        minutes = getSmartMinutes(rec.record_file_id);
        if (minutes && minutes.text) {
          usedRecordFileId = rec.record_file_id;
          break;
        }
      } catch (e) {
        console.warn(
          `[minutes] getSmartMinutes(${rec.record_file_id}) failed for meeting ${id}:`,
          e.message
        );
        if (isPermissionError(e)) permErr = e;
      }
    }

    if (!minutes || !minutes.text) {
      // 兜底：走元宝纪要（minutes get），该通道不受录制文件观看权限限制
      try {
        minutes = getYuanbaoMinutes(meeting.external_id, {
          subMeetingId: meeting.sub_meeting_id || undefined,
        });
        if (minutes && minutes.text) usedRecordFileId = null;
      } catch (e) {
        console.warn(`[minutes] getYuanbaoMinutes failed for meeting ${id}:`, e.message);
        if (isQuotaError(e)) {
          return res.json({
            ok: true,
            data: null,
            message:
              "腾讯会议 CLI 调用次数已达上限（免费 AI 服务额度用完）：需购买腾讯会议 AI 服务席位，或等待额度重置后再拉取",
            quota_exceeded: true,
          });
        }
      }
    }

    if (!minutes || !minutes.text) {
      return res.json({
        ok: true,
        data: null,
        message: permErr
          ? "该会议录制文件的智能纪要需「观看权限」：请在腾讯会议中申请录制权限，或让主持人开放共享后再拉取"
          : "该会议暂无 AI 智能纪要（可能录制未开启 AI 纪要，或已过期）",
        permission_required: !!permErr,
      });
    }

    const content = minutes.text;
    const summary = minutes.summary || "";
    const actionItems = minutes.todos || [];
    const recordFileId = usedRecordFileId;

    // 缓存入库
    db.prepare(`
      INSERT INTO smart_minutes
        (meeting_id, record_file_id, content, summary, action_items_json, owner_id, fetched_at)
      VALUES (?, ?, ?, ?, ?, ?, datetime('now','localtime'))
      ON CONFLICT(meeting_id) DO UPDATE SET
        record_file_id = excluded.record_file_id,
        content = excluded.content,
        summary = excluded.summary,
        action_items_json = excluded.action_items_json,
        owner_id = excluded.owner_id,
        fetched_at = datetime('now','localtime')
    `).run(id, recordFileId, content, summary, JSON.stringify(actionItems), req.userId);

    const saved = db.prepare("SELECT * FROM smart_minutes WHERE meeting_id = ?").get(id);
    res.json({ ok: true, data: saved, source: "fetched" });
  } catch (e) {
    console.error("[GET /meetings/:id/minutes]", e);
    res.status(500).json({ ok: false, error: e.message });
  }
});

// =====================================================
// POST /api/meetings — 手动登记会议（保留原有功能）
// =====================================================
router.post("/meetings", (req, res) => {
  const {
    project_id,
    phase_id,
    title,
    start_time,
    end_time,
    attendee_count,
    attendees_json,
    platform,
    external_id,
    meeting_code,
    minutes_url,
  } = req.body;
  if (!title) return res.status(400).json({ ok: false, error: "title 必填" });
  if (project_id) {
    const proj = db.prepare("SELECT owner_id FROM projects WHERE id = ?").get(Number(project_id));
    if (!proj || proj.owner_id !== req.userId) return res.status(403).json({ ok: false, error: "无权访问该项目" });
  }
  const duration =
    start_time && end_time
      ? Math.round((new Date(end_time) - new Date(start_time)) / 60000)
      : null;
  const result = db
    .prepare(
      "INSERT INTO meetings (project_id, phase_id, platform, external_id, meeting_code, title, start_time, end_time, duration_minutes, attendee_count, attendees_json, minutes_url, owner_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)"
    )
    .run(
      project_id || null,
      phase_id || null,
      platform || "manual",
      external_id || null,
      meeting_code || null,
      title,
      start_time || null,
      end_time || null,
      duration,
      attendee_count || null,
      attendees_json ? JSON.stringify(attendees_json) : null,
      minutes_url || null,
      req.userId
    );
  res.status(201).json({
    ok: true,
    data: db.prepare("SELECT * FROM meetings WHERE id = ?").get(result.lastInsertRowid),
  });
});

// =====================================================
// GET /api/meetings/:id — 单条会议详情（保留原有功能）
// =====================================================
router.get("/meetings/:id", (req, res) => {
  const meeting = db.prepare("SELECT * FROM meetings WHERE id = ? AND owner_id = ?").get(req.params.id, req.userId);
  if (!meeting) return res.status(404).json({ ok: false, error: "会议不存在" });
  const actionItems = db
    .prepare("SELECT * FROM meeting_action_items WHERE meeting_id = ?")
    .all(req.params.id);
  res.json({ ok: true, data: { ...meeting, action_items: actionItems } });
});

// =====================================================
// PUT /api/meetings/:id — 更新会议（保留原有功能）
// =====================================================
router.put("/meetings/:id", (req, res) => {
  const { title, minutes_text, minutes_status, start_time, end_time, minutes_url } = req.body;
  const m = db.prepare("SELECT * FROM meetings WHERE id = ? AND owner_id = ?").get(req.params.id, req.userId);
  if (!m) return res.status(404).json({ ok: false, error: "会议不存在" });
  db.prepare(
    "UPDATE meetings SET title=COALESCE(?,title), minutes_text=COALESCE(?,minutes_text), minutes_status=COALESCE(?,minutes_status), start_time=COALESCE(?,start_time), end_time=COALESCE(?,end_time), minutes_url=COALESCE(?,minutes_url), updated_at=datetime('now','localtime') WHERE id=? AND owner_id = ?"
  ).run(title, minutes_text, minutes_status, start_time, end_time, minutes_url, req.params.id, req.userId);
  res.json({
    ok: true,
    data: db.prepare("SELECT * FROM meetings WHERE id = ?").get(req.params.id),
  });
});

// =====================================================
// 会议决议项（保留原有功能）
// =====================================================
router.post("/meetings/:id/action-items", (req, res) => {
  const { content, assignee, due_date } = req.body;
  if (!content) return res.status(400).json({ ok: false, error: "content 必填" });
  const meeting = db.prepare("SELECT owner_id FROM meetings WHERE id = ?").get(req.params.id);
  if (!meeting || meeting.owner_id !== req.userId) return res.status(403).json({ ok: false, error: "无权访问该项目" });
  const result = db
    .prepare(
      "INSERT INTO meeting_action_items (meeting_id, content, assignee, due_date) VALUES (?, ?, ?, ?)"
    )
    .run(req.params.id, content, assignee || "", due_date || null);
  res.status(201).json({
    ok: true,
    data: db.prepare("SELECT * FROM meeting_action_items WHERE id = ?").get(result.lastInsertRowid),
  });
});

router.put("/meetings/:id/action-items/:aid", (req, res) => {
  const { content, assignee, due_date, status } = req.body;
  const meeting = db.prepare("SELECT owner_id FROM meetings WHERE id = ?").get(req.params.id);
  if (!meeting || meeting.owner_id !== req.userId) return res.status(403).json({ ok: false, error: "无权访问该项目" });
  db.prepare(
    "UPDATE meeting_action_items SET content=COALESCE(?,content), assignee=COALESCE(?,assignee), due_date=COALESCE(?,due_date), status=COALESCE(?,status), completed_at=CASE WHEN ?='已完成' THEN datetime('now','localtime') ELSE completed_at END WHERE id=? AND meeting_id=?"
  ).run(content, assignee, due_date, status, status, req.params.aid, req.params.id);
  res.json({ ok: true });
});

router.post("/meetings/:id/action-items/:aid/convert", (req, res) => {
  const ai = db.prepare("SELECT * FROM meeting_action_items WHERE id = ?").get(req.params.aid);
  if (!ai) return res.status(404).json({ ok: false, error: "决议项不存在" });
  const meeting = db.prepare("SELECT owner_id FROM meetings WHERE id = ?").get(ai.meeting_id);
  if (!meeting || meeting.owner_id !== req.userId) return res.status(403).json({ ok: false, error: "无权访问该项目" });
  const result = db
    .prepare(
      "INSERT INTO tasks (project_id, title, description, assignee, due_date, priority, kanban_column, owner_id) VALUES (?, ?, ?, ?, ?, 'P1', '待开始', ?)"
    )
    .run(null, ai.content, `来自会议决议 #${ai.id}`, ai.assignee, ai.due_date, req.userId);
  db.prepare("UPDATE meeting_action_items SET linked_task_id = ? WHERE id = ?").run(
    result.lastInsertRowid,
    req.params.aid
  );
  res.status(201).json({
    ok: true,
    data: db.prepare("SELECT * FROM tasks WHERE id = ?").get(result.lastInsertRowid),
  });
});

// =====================================================
// 会议平台配置（保留原有功能）
// =====================================================
router.get("/meeting-config", (req, res) => {
  res.json({ ok: true, data: db.prepare("SELECT * FROM meeting_platform_config").all() });
});

router.put("/meeting-config", (req, res) => {
  const { platform, app_id, secret, enterprise_id, is_active } = req.body;
  db.prepare(
    "UPDATE meeting_platform_config SET app_id=COALESCE(?,app_id), secret=COALESCE(?,secret), enterprise_id=COALESCE(?,enterprise_id), is_active=COALESCE(?,is_active) WHERE platform=?"
  ).run(app_id, secret, enterprise_id, is_active, platform);
  res.json({ ok: true });
});

export default router;
