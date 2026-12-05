import { useEffect, useState } from "react";
import {
  Drawer,
  Box,
  Typography,
  IconButton,
  Button,
  Divider,
  Chip,
  Snackbar,
  Alert,
  Stack,
  AvatarGroup,
  Avatar,
  Tooltip,
} from "@mui/material";
import { Close, ContentCopy, OpenInNew } from "@mui/icons-material";
import api from "../../api/client";
import SmartMinutesViewer from "./SmartMinutesViewer";

const PLATFORM_META = {
  tencent: { label: "腾讯会议", color: "primary" },
  quanshi: { label: "全时会议", color: "secondary" },
  manual: { label: "手动登记", color: "default" },
};

/** 告警严重级别映射：额度/权限问题给 warning，其余给 info */
function warnSeverity(kind) {
  if (kind === "quota" || kind === "permission" || kind === "auth") return "warning";
  return "info";
}

/**
 * MeetingDrawer — 右侧滑出面板，展示会议详情、参会人与 AI 智能纪要
 *
 * Props:
 *   open    — Drawer 是否打开
 *   onClose — 关闭回调
 *   meeting — 会议对象（含 id, title, start_time, end_time, meeting_code 等）
 *
 * 打开时调用 /api/meetings/:id/detail 一次性拉取「参会人 + AI 纪要」，
 * 后端命中缓存则不消耗腾讯会议调用额度；点「重新拉取」强制刷新（force=1）。
 */
export default function MeetingDrawer({ open, onClose, meeting }) {
  const [loading, setLoading] = useState(false);
  const [detail, setDetail] = useState(null); // { meeting, attendees, attendee_count, minutes, warnings }
  const [error, setError] = useState(null);
  const [snackOpen, setSnackOpen] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    if (!meeting || !open) {
      setDetail(null);
      setError(null);
      return;
    }

    let alive = true;
    setLoading(true);
    setError(null);

    api.meetings
      .getDetail(meeting.id, reloadKey > 0)
      .then((res) => {
        if (!alive) return;
        setDetail(res.data);
      })
      .catch((e) => {
        if (!alive) return;
        setError(e.hint ? `${e.message}：${e.hint}` : e.message);
      })
      .finally(() => {
        if (alive) setLoading(false);
      });

    return () => {
      alive = false;
    };
  }, [meeting, open, reloadKey]);

  /** 复制纪要全文到剪贴板 */
  const handleCopy = () => {
    const content = detail?.minutes?.content;
    if (content) navigator.clipboard.writeText(content).then(
      () => setSnackOpen(true),
      () => setSnackOpen(true)
    );
  };

  /** 格式化 ISO 时间为可读字符串 */
  const formatTime = (iso) => {
    if (!iso) return "-";
    try {
      return new Date(iso).toLocaleString("zh-CN", {
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
      });
    } catch {
      return iso;
    }
  };

  const attendees = detail?.attendees || [];
  const attendeeCount = detail?.attendee_count || attendees.length;
  const warnings = detail?.warnings || [];
  const minutes = detail?.minutes || null;

  return (
    <>
      <Drawer
        anchor="right"
        open={open}
        onClose={onClose}
        PaperProps={{ sx: { width: { xs: "100%", sm: 640 } } }}
      >
        <Box sx={{ p: 3, height: "100%", overflow: "auto" }}>
          {/* ===== 标题区 ===== */}
          <Box sx={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", mb: 2 }}>
            <Box sx={{ flex: 1, mr: 2 }}>
              <Typography variant="h6" fontWeight={700}>
                {meeting?.title || "-"}
              </Typography>

              {/* 基本信息标签 */}
              <Box sx={{ display: "flex", gap: 1, mt: 1.5, flexWrap: "wrap" }}>
                <Chip label={formatTime(meeting?.start_time)} size="small" variant="outlined" color="primary" />
                {meeting?.meeting_code && (
                  <Chip label={`会议号: ${meeting.meeting_code}`} size="small" variant="outlined" />
                )}
                {meeting?.duration_minutes && (
                  <Chip label={`${meeting.duration_minutes} 分钟`} size="small" variant="outlined" />
                )}
                {(() => {
                  const meta = PLATFORM_META[meeting?.platform] || PLATFORM_META.manual;
                  return <Chip label={meta.label} size="small" color={meta.color} variant="outlined" />;
                })()}
              </Box>
            </Box>

            {/* 操作按钮组 */}
            <Box sx={{ display: "flex", gap: 0.5, flexShrink: 0 }}>
              {meeting?.platform === "quanshi" && meeting?.minutes_url && (
                <Button
                  size="small"
                  variant="contained"
                  color="secondary"
                  startIcon={<OpenInNew />}
                  href={meeting.minutes_url}
                  target="_blank"
                  rel="noopener"
                >
                  打开全时纪要
                </Button>
              )}
              {minutes?.content && (
                <Button size="small" variant="outlined" startIcon={<ContentCopy />} onClick={handleCopy}>
                  一键复制
                </Button>
              )}
              <IconButton onClick={onClose} size="small">
                <Close />
              </IconButton>
            </Box>
          </Box>

          <Divider sx={{ mb: 2 }} />

          {/* ===== 参会人 ===== */}
          <Box sx={{ mb: 2.5 }}>
            <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", mb: 1 }}>
              <Typography variant="subtitle1" fontWeight={600}>
                参会人{attendeeCount ? `（${attendeeCount}）` : ""}
              </Typography>
              <Button
                size="small"
                onClick={() => setReloadKey((k) => k + 1)}
                disabled={loading}
                sx={{ textTransform: "none" }}
              >
                {loading ? "拉取中..." : "重新拉取"}
              </Button>
            </Box>

            {loading && !attendees.length ? (
              <Typography variant="body2" color="text.secondary">
                正在从腾讯会议拉取参会人...
              </Typography>
            ) : attendees.length === 0 ? (
              <Typography variant="body2" color="text.secondary">
                暂无参会人数据
              </Typography>
            ) : (
              <>
                <AvatarGroup max={12} sx={{ justifyContent: "flex-start", mb: 1 }}>
                  {attendees.map((a, i) => (
                    <Tooltip key={i} title={`${a.name}${a.join_time ? ` · ${formatTime(a.join_time)} 入会` : ""}`}>
                      <Avatar sx={{ width: 30, height: 30, fontSize: 13, bgcolor: "primary.main" }}>
                        {String(a.name || "?").slice(0, 1)}
                      </Avatar>
                    </Tooltip>
                  ))}
                </AvatarGroup>
                <Stack direction="row" spacing={0.75} useFlexGap flexWrap="wrap">
                  {attendees.map((a, i) => (
                    <Chip key={i} size="small" variant="outlined" label={a.name} />
                  ))}
                </Stack>
              </>
            )}
          </Box>

          <Divider sx={{ mb: 2 }} />

          {/* ===== 拉取告警（额度/权限等，明确告知为什么拉不到） ===== */}
          {warnings.length > 0 && (
            <Stack spacing={1} sx={{ mb: 2 }}>
              {warnings.map((w, i) => (
                <Alert key={i} severity={warnSeverity(w.kind)} variant="outlined" sx={{ py: 0.5 }}>
                  <Typography variant="body2" fontWeight={600}>
                    {w.reason}
                  </Typography>
                  {w.hint && (
                    <Typography variant="caption" color="text.secondary">
                      {w.hint}
                    </Typography>
                  )}
                </Alert>
              ))}
            </Stack>
          )}

          {/* ===== 纪要内容区 ===== */}
          <Box>
            <Box sx={{ display: "flex", alignItems: "center", gap: 1, mb: 1.5 }}>
              <Typography variant="subtitle1" fontWeight={600}>
                AI 智能纪要
              </Typography>
              {detail?.minutes_source === "yuanbao" && <Chip size="small" label="元宝纪要" />}
              {detail?.minutes_source === "record" && <Chip size="small" label="录制纪要" />}
              {detail?.minutes_source === "cache" && <Chip size="small" label="缓存" variant="outlined" />}
            </Box>
            <SmartMinutesViewer loading={loading} error={error} data={minutes} />
          </Box>
        </Box>
      </Drawer>

      {/* 复制成功提示 */}
      <Snackbar
        open={snackOpen}
        autoHideDuration={2000}
        onClose={() => setSnackOpen(false)}
        anchorOrigin={{ vertical: "bottom", horizontal: "center" }}
      >
        <Alert severity="success" variant="filled" onClose={() => setSnackOpen(false)}>
          已复制到剪贴板
        </Alert>
      </Snackbar>
    </>
  );
}
