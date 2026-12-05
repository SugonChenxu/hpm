import { Router } from "express";
import db from "../db.js";
import {
  checkAuth,
  listEndedMeetings,
  getRecordList,
  getSmartMinutes,
  getYuanbaoMinutes,
  getParticipants,
  classifyError,
} from "../adapters/tencent-meeting.js";

const router = Router();

// =====================================================
// 腾讯会议同步：可拉取的字段与策略
// =====================================================
// 标题 / 会议时间 / 会议号 —— 1 次 list-ended 调用即可批量拿到（低成本）
// 参会人 —— 每场会 1 次 report participants 调用
// AI 纪要 —— 每场会 1 次 minutes get（元宝纪要，无需录制权限）；
//             失败再回退 record search + record content（2 次调用，需观看权限）
// 因此「详情」（参会人 + 纪要）按需拉取并落库缓存，二次打开不再消耗额度。

/** 拉取 AI 纪要：元宝纪要优先（1 次调用、不需录制权限），失败回退录制文件通道 */
function resolveMinutes(meeting, { force = false } = {}) {
  const cached = db.prepare("SELECT * FROM smart_minutes WHERE meeting_id = ?").get(meeting.id);
  if (cached && !force && cached.content) {
    return { minutes: cached, source: "cache", warning: null };
  }

  if (meeting.platform !== "tencent" || !meeting.external_id) {
    return {
      minutes: null,
      source: null,
      warning: {
        kind: "platform",
        reason: "该会议不是腾讯会议",
        hint: "仅腾讯会议支持自动拉取 AI 纪要。",
      },
    };
  }

  const warnings = [];
  let result = null;
  let source = null;
  let recordFileId = null;

  // ---- 通道 1：元宝纪要（minutes get）
  try {
    const yb = getYuanbaoMinutes(meeting.external_id, {
      subMeetingId: meeting.sub_meeting_id || undefined,
    });
    if (yb && yb.text) {
      result = yb;
      source = "yuanbao";
    }
  } catch (e) {
    console.warn(`[minutes] yuanbao failed (meeting ${meeting.id}):`, e.message);
    warnings.push(classifyError(e));
  }

  // ---- 通道 2：录制文件（record search + record content）
  if (!result) {
    try {
      const records = getRecordList(meeting.external_id);
      const meetDay = (meeting.start_time || "").slice(0, 10);
      let pool = records.filter((r) => r.record_file_id);
      if (meetDay) {
        const sameDay = pool.filter((r) => (r.record_start_time || "").slice(0, 10) === meetDay);
        if (sameDay.length > 0) pool = sameDay;
      }
      pool.sort((a, b) => Number(!!b.has_smart_minutes) - Number(!!a.has_smart_minutes));

      for (const rec of pool.slice(0, 3)) {
        try {
          const smart = getSmartMinutes(rec.record_file_id);
          if (smart && smart.text) {
            result = smart;
            source = "record";
            recordFileId = rec.record_file_id;
            break;
          }
        } catch (e) {
          console.warn(`[minutes] record ${rec.record_file_id} failed:`, e.message);
          warnings.push(classifyError(e));
        }
      }
      if (!result && records.length === 0) {
        warnings.push({
          kind: "no_record",
          reason: "该会议没有录制文件",
          hint: "未开启云录制或录制已过期，无法生成 AI 纪要。",
        });
      }
    } catch (e) {
      console.warn(`[minutes] record search failed (meeting ${meeting.id}):`, e.message);
      warnings.push(classifyError(e));
    }
  }

  if (!result || !result.text) {
    // 优先回传「额度」类告警，其次权限类，最后其它
    const pick =
      warnings.find((w) => w.kind === "quota") ||
      warnings.find((w) => w.kind === "permission") ||
      warnings[0] ||
      {
        kind: "empty",
        reason: "未取到 AI 纪要",
        hint: "该会议可能未开启 AI 纪要，或纪要已过期。",
      };
    return { minutes: null, source: null, warning: pick };
  }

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
  `).run(
    meeting.id,
    recordFileId,
    result.text,
    result.summary || "",
    JSON.stringify(result.todos || []),
    meeting.owner_id
  );

  const saved = db.prepare("SELECT * FROM smart_minutes WHERE meeting_id = ?").get(meeting.id);
  return { minutes: saved, source, warning: null };
}

/** 拉取参会人（report participants），落库缓存到 meetings.attendees_json */
function resolveAttendees(meeting, { force = false } = {}) {
  const cachedList = meeting.attendees_json ? JSON.parse(meeting.attendees_json || "[]") : [];
  if (!force && cachedList.length > 0) {
    return { list: cachedList, count: meeting.attendee_count || cachedList.length, warning: null };
  }

  if (meeting.platform !== "tencent" || !meeting.external_id) {
    return {
      list: cachedList,
      count: meeting.attendee_count || cachedList.length,
      warning: { kind: "platform", reason: "该会议不是腾讯会议", hint: "仅腾讯会议支持自动拉取参会人。" },
    };
  }

  try {
    const { list, total } = getParticipants(meeting.external_id, {
      subMeetingId: meeting.sub_meeting_id || undefined,
      start: meeting.start_time || undefined,
      end: meeting.end_time || undefined,
    });
    const count = total || list.length;
    if (list.length > 0) {
      db.prepare(
        "UPDATE meetings SET attendees_json = ?, attendee_count = ?, updated_at = datetime('now','localtime') WHERE id = ?"
      ).run(JSON.stringify(list), count, meeting.id);
    }
    return { list, count, warning: null };
  } catch (e) {
    console.warn(`[attendees] failed (meeting ${meeting.id}):`, e.message);
    return { list: cachedList, count: meeting.attendee_count || cachedList.length, warning: classifyError(e) };
  }
}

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
  const rows = db.prepare(sql).all(...params);

  // 标记是否已缓存 AI 纪要 / 参会人，前端据此决定是否需要「补全详情」
  const idsWithMinutes = new Set(
    db.prepare("SELECT meeting_id FROM smart_minutes").all().map((r) => r.meeting_id)
  );
  const data = rows.map((r) => ({
    ...r,
    has_minutes: idsWithMinutes.has(r.id),
    has_attendees: !!r.attendees_json && r.attendees_json.length > 2,
  }));

  res.json({ ok: true, data });
});

// =====================================================
// POST /api/meetings/fetch — 从腾讯会议拉取会议列表并入库
//   body: { days?: 30, with_detail?: false, detail_limit?: 10 }
//   只拉「标题 / 会议时间 / 会议号 / 场次」= 1 次 CLI 调用；
//   with_detail=true 时对新入库的会议补拉参会人 + AI 纪要（每场 2 次调用，慎用）。
// =====================================================
router.post("/meetings/fetch", async (req, res) => {
  try {
    if (!checkAuth()) {
      return res.status(401).json({
        ok: false,
        error: "tmeet 未登录",
        hint: "请在终端执行 tmeet auth login 完成登录后重试。",
        kind: "auth",
      });
    }

    const days = parseInt(req.body?.days ?? req.query?.days, 10) || 30;
    const withDetail = req.body?.with_detail === true;
    const detailLimit = Math.min(parseInt(req.body?.detail_limit, 10) || 10, 20);

    let meetings;
    try {
      meetings = listEndedMeetings({ days });
    } catch (e) {
      const info = classifyError(e);
      console.warn("[POST /meetings/fetch] list-ended failed:", e.message);
      return res.status(info.kind === "quota" ? 429 : 502).json({
        ok: false,
        error: info.reason,
        hint: info.hint,
        kind: info.kind,
        code: info.code,
      });
    }

    if (meetings.length === 0) {
      return res.json({
        ok: true,
        data: { new_count: 0, updated_count: 0, total: 0, message: `最近 ${days} 天没有已结束的腾讯会议` },
      });
    }

    // 去重键 = external_id + start_time
    // ⚠️ 周期性会议每场实例共享同一个 meeting_id，仅按 external_id 去重会把多场合并成一条
    const existingRows = db
      .prepare(
        "SELECT id, external_id, start_time, sub_meeting_id FROM meetings WHERE platform = 'tencent' AND external_id IS NOT NULL"
      )
      .all();
    const keyOf = (extId, startTime) => `${extId || ""}|${startTime || ""}`;
    const existingMap = new Map(existingRows.map((r) => [keyOf(r.external_id, r.start_time), r]));

    const insertStmt = db.prepare(`
      INSERT INTO meetings
        (platform, external_id, sub_meeting_id, meeting_code, title, start_time, end_time, duration_minutes, owner_id)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const updateStmt = db.prepare(`
      UPDATE meetings SET title = ?, meeting_code = ?, end_time = ?, duration_minutes = ?,
        sub_meeting_id = COALESCE(NULLIF(?, ''), sub_meeting_id), updated_at = datetime('now','localtime')
      WHERE id = ?
    `);

    let newCount = 0;
    let updatedCount = 0;
    const newIds = [];

    const syncBatch = db.transaction((items) => {
      for (const m of items) {
        const duration =
          m.start_time && m.end_time
            ? Math.round((new Date(m.end_time) - new Date(m.start_time)) / 60000)
            : null;
        const key = keyOf(m.meeting_id, m.start_time);
        const hit = existingMap.get(key);

        if (hit) {
          // 已存在：刷新标题/会议号/结束时间（会议可能被改名或延长）
          updateStmt.run(
            m.subject || "",
            m.meeting_code || "",
            m.end_time || null,
            duration,
            m.sub_meeting_id || "",
            hit.id
          );
          updatedCount++;
        } else {
          const r = insertStmt.run(
            "tencent",
            m.meeting_id,
            m.sub_meeting_id || "",
            m.meeting_code || "",
            m.subject || "（无标题）",
            m.start_time || null,
            m.end_time || null,
            duration,
            req.userId
          );
          if (r.changes > 0) {
            newCount++;
            newIds.push(r.lastInsertRowid);
          }
        }
      }
    });

    syncBatch(meetings);

    // 可选：为新入库会议补拉详情（参会人 + 纪要）
    let detailSynced = 0;
    const detailWarnings = [];
    if (withDetail) {
      const targets = db
        .prepare(
          `SELECT * FROM meetings WHERE id IN (${newIds.slice(0, detailLimit).map(() => "?").join(",") || "NULL"})`
        )
        .all(...newIds.slice(0, detailLimit));
      for (const mtg of targets) {
        const a = resolveAttendees(mtg, { force: false });
        const mi = resolveMinutes(mtg, { force: false });
        if (!a.warning || !mi.warning) detailSynced++;
        if (a.warning?.kind === "quota" || mi.warning?.kind === "quota") {
          const w = mi.warning?.kind === "quota" ? mi.warning : a.warning;
          detailWarnings.push({ meeting: mtg.title, ...w });
          break; // 额度用尽，停止后续调用
        }
      }
    }

    const total = db
      .prepare("SELECT COUNT(*) as cnt FROM meetings WHERE platform = 'tencent' AND owner_id = ?")
      .get(req.userId).cnt;

    const parts = [`新增 ${newCount} 场`];
    if (updatedCount) parts.push(`更新 ${updatedCount} 场`);
    if (withDetail) parts.push(`补全详情 ${detailSynced} 场`);
    parts.push(`共 ${total} 场`);

    res.json({
      ok: true,
      data: {
        new_count: newCount,
        updated_count: updatedCount,
        detail_synced: detailSynced,
        total,
        message: parts.join("，"),
        warnings: detailWarnings,
      },
    });
  } catch (e) {
    console.error("[POST /meetings/fetch]", e);
    const info = classifyError(e);
    res.status(500).json({ ok: false, error: info.reason, hint: info.hint, kind: info.kind });
  }
});

// =====================================================
// GET /api/meetings/:id/detail — 拉取单场会议详情（参会人 + AI 纪要）
//   ?force=1 强制刷新（忽略缓存，会消耗腾讯调用额度）
// =====================================================
router.get("/meetings/:id/detail", (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (isNaN(id)) return res.status(400).json({ ok: false, error: "无效的会议 ID" });

    const meeting = db.prepare("SELECT * FROM meetings WHERE id = ? AND owner_id = ?").get(id, req.userId);
    if (!meeting) return res.status(404).json({ ok: false, error: "会议不存在" });

    const force = req.query.force === "1" || req.query.force === "true";

    const a = resolveAttendees(meeting, { force });
    const mi = resolveMinutes(meeting, { force });

    const fresh = db.prepare("SELECT * FROM meetings WHERE id = ?").get(id);
    const warnings = [a.warning, mi.warning].filter(Boolean);

    res.json({
      ok: true,
      data: {
        meeting: fresh,
        attendees: a.list,
        attendee_count: a.count,
        minutes: mi.minutes,
        minutes_source: mi.source,
        warnings,
      },
      message: warnings.length ? warnings[0].hint : undefined,
    });
  } catch (e) {
    console.error("[GET /meetings/:id/detail]", e);
    const info = classifyError(e);
    res.status(500).json({ ok: false, error: info.reason, hint: info.hint, kind: info.kind });
  }
});

// =====================================================
// GET /api/meetings/:id/minutes — 仅获取 AI 纪要（兼容旧调用）
// =====================================================
router.get("/meetings/:id/minutes", (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    if (isNaN(id)) return res.status(400).json({ ok: false, error: "Invalid meeting ID" });

    const meeting = db.prepare("SELECT * FROM meetings WHERE id = ? AND owner_id = ?").get(id, req.userId);
    if (!meeting) return res.status(404).json({ ok: false, error: "会议不存在" });

    // 全时会议：纪要通过分享链接查看
    if (meeting.platform === "quanshi" && meeting.minutes_url) {
      return res.json({
        ok: true,
        data: { source: "link", platform: "quanshi", url: meeting.minutes_url },
        message: "全时会议纪要通过分享链接查看",
      });
    }

    const force = req.query.force === "1" || req.query.force === "true";
    const { minutes, source, warning } = resolveMinutes(meeting, { force });

    if (!minutes) {
      return res.json({
        ok: true,
        data: null,
        message: warning ? `${warning.reason}：${warning.hint}` : "该会议暂无 AI 纪要",
        warning,
      });
    }

    res.json({ ok: true, data: minutes, source });
  } catch (e) {
    console.error("[GET /meetings/:id/minutes]", e);
    const info = classifyError(e);
    res.status(500).json({ ok: false, error: info.reason, hint: info.hint, kind: info.kind });
  }
});

// =====================================================
// GET /api/meetings/tencent/status — 腾讯会议通道自检（登录态 / 可拉取性）
// =====================================================
router.get("/meetings-tencent-status", (req, res) => {
  const authed = checkAuth();
  res.json({
    ok: true,
    data: {
      logged_in: authed,
      hint: authed ? "已登录，可执行拉取" : "未登录，请执行 tmeet auth login",
    },
  });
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
