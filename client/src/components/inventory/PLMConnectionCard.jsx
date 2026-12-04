/**
 * PLMConnectionCard — 库存管理页的 PLM 登录设置卡片
 *
 * 流程：账号密码 → 服务端直连 SSO 登录并抓 Cookie（不再手工复制）
 *      → 记住密码时 Cookie 过期自动续期
 *      → 兜底：浏览器登录（改密码/滑块/不想存密码时用）
 *      → 自动拉 PLM 项目列表，按名称匹配 Forge 项目
 */

import { useState, useEffect, useCallback } from "react";
import {
  Box, Card, CardContent, TextField, Button, Typography, Alert, Stack, Divider,
  MenuItem, IconButton, Tooltip, Dialog, DialogTitle, DialogContent, DialogActions,
  Link, Chip, FormControlLabel, Switch, Collapse,
} from "@mui/material";
import api from "../../api/client";

function norm(s) {
  return (s || "").trim().toLowerCase().replace(/\s+/g, " ");
}

export default function PLMConnectionCard({ onSaved, onClose }) {
  const [serverUrl, setServerUrl] = useState("https://plm.sugon.com/3dspace");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [remember, setRemember] = useState(true);
  const [saving, setSaving] = useState(false);
  const [msg, setMsg] = useState(null);
  const [helpOpen, setHelpOpen] = useState(false);
  const [advanced, setAdvanced] = useState(false);
  const [cookie, setCookie] = useState("");
  const [status, setStatus] = useState(null);
  const [checking, setChecking] = useState(false);

  const [plmProjects, setPlmProjects] = useState([]); // [{oid, code, name}]
  const [forgeProjects, setForgeProjects] = useState([]);
  // 每个 Forge 项目一个 link: { forge_id, forge_name, plm_oid, plm_code, plm_name, tree_label }
  const [links, setLinks] = useState({});
  const [loadingMeta, setLoadingMeta] = useState(false);

  const loadMeta = () => {
    setLoadingMeta(true);
    Promise.all([
      api.plm.projects().catch(() => ({ data: [], needsConfig: false })),
      api.projects.list({}).catch(() => ({ data: [] })),
      api.plm.connection().then((r) => r.data || {}).catch(() => ({})),
    ]).then(([pp, fp, conn]) => {
      const list = (pp.data || []).map((p) => ({ oid: p.oid || p.id, code: p.code || "", name: p.name || "" }));
      setPlmProjects(list);
      const fps = fp.data || [];
      setForgeProjects(fps);
      let prev = [];
      try { prev = Array.isArray(conn.project_links) ? conn.project_links : JSON.parse(conn.project_links || "[]"); } catch {}
      const m = {};
      (prev || []).forEach((x) => { if (x?.forge_id) m[x.forge_id] = x; });
      // 自动匹配：尚未关联的 Forge 项目按名称预选 PLM 项目
      fps.forEach((p) => {
        if (m[p.id]) return;
        const fn = norm(p.name);
        const hit = list.find(
          (lp) => norm(lp.code).includes(fn) || norm(lp.name).includes(fn) ||
            fn.includes(norm(lp.code)) || fn.includes(norm(lp.name))
        );
        if (hit) {
          m[p.id] = {
            forge_id: p.id, forge_name: p.name,
            plm_oid: hit.oid, plm_code: hit.code || "", plm_name: hit.name || hit.code,
          };
        }
      });
      setLinks(m);
      if (conn.server_url) setServerUrl(conn.server_url);
      if (conn.sso_username) setUsername(conn.sso_username);
      if (conn.auto_login != null) setRemember(Boolean(conn.auto_login));
    }).finally(() => setLoadingMeta(false));
  };

  const loadStatus = useCallback((force) => {
    setChecking(true);
    api.plm.authStatus(Boolean(force))
      .then((r) => setStatus(r))
      .catch(() => setStatus({ ok: false, configured: false, message: "无法获取登录状态" }))
      .finally(() => setChecking(false));
  }, []);

  useEffect(() => {
    loadMeta();
    loadStatus(false);
  }, []);

  const setField = (fid, field, value) => {
    setLinks((m) => ({
      ...m,
      [fid]: {
        forge_id: fid,
        forge_name: forgeProjects.find((p) => String(p.id) === String(fid))?.name || "",
        ...(m[fid] || {}),
        [field]: value,
      },
    }));
  };

  // 账号密码自动登录
  const doLogin = async () => {
    if (!username.trim() || !password) {
      setMsg({ type: "warning", text: "请填写 PLM 账号和密码" });
      return;
    }
    setSaving(true); setMsg(null);
    try {
      const r = await api.plm.login({
        username: username.trim(),
        password,
        remember,
        server_url: serverUrl,
      });
      setPassword("");
      setMsg({ type: "success", text: r.message || "登录成功" });
      loadStatus(true);
      loadMeta();
      if (onSaved) onSaved();
    } catch (e) {
      setMsg({
        type: "error",
        text: (e.message || "登录失败") + "　—　可改用「浏览器登录」",
      });
    } finally {
      setSaving(false);
    }
  };

  // 浏览器兜底登录
  const doBrowserLogin = async () => {
    setSaving(true); setMsg(null);
    try {
      await api.plm.browserLogin();
      setMsg({ type: "info", text: "浏览器已打开，请在弹出的窗口里登录；登录成功后本页会自动刷新状态。" });
      let tries = 0;
      const timer = setInterval(async () => {
        tries += 1;
        try {
          const st = await api.plm.authStatus(true);
          if (st.valid) {
            clearInterval(timer);
            setStatus(st);
            setMsg({ type: "success", text: "已通过浏览器登录，Cookie 已保存" });
            loadMeta();
            if (onSaved) onSaved();
          }
        } catch {}
        if (tries > 60) clearInterval(timer);
      }, 3000);
    } catch (e) {
      setMsg({ type: "error", text: e.message || "无法启动浏览器登录" });
    } finally {
      setSaving(false);
    }
  };

  // 用已存密码续期
  const doRefresh = async () => {
    setSaving(true); setMsg(null);
    try {
      const r = await api.plm.refresh();
      setMsg({ type: "success", text: r.message || "已重新登录" });
      loadStatus(true);
      loadMeta();
    } catch (e) {
      setMsg({ type: "error", text: e.message || "续期失败，请重新输入密码" });
    } finally {
      setSaving(false);
    }
  };

  // 高级：手动 Cookie 保存
  const saveCookie = async () => {
    if (!cookie.trim()) return;
    setSaving(true); setMsg(null);
    try {
      await api.plm.updateConnection({ server_url: serverUrl, cookie: cookie.trim() });
      setMsg({ type: "success", text: "Cookie 已保存" });
      loadStatus(true);
      loadMeta();
      if (onSaved) onSaved();
    } catch (e) {
      setMsg({ type: "error", text: e.message || "保存失败" });
    } finally {
      setSaving(false);
    }
  };

  const forget = async () => {
    await api.plm.forgetPassword().catch(() => {});
    setRemember(false);
    setMsg({ type: "info", text: "已清除保存的密码，之后需要手动登录" });
    loadStatus(true);
  };

  const save = async () => {
    setSaving(true); setMsg(null);
    const arr = Object.values(links).filter((x) => x.plm_oid);
    try {
      await api.plm.updateConnection({ server_url: serverUrl, project_links: arr });
      setMsg({ type: "success", text: `项目关联已保存（${arr.length} 个）` });
      if (onSaved) onSaved();
    } catch (e) {
      setMsg({ type: "error", text: e.message || "保存失败" });
    } finally {
      setSaving(false);
    }
  };

  const valid = Boolean(status && status.valid);

  return (
    <>
      <Card variant="outlined" sx={{ mb: 3 }}>
        <CardContent>
          <Box sx={{ display: "flex", justifyContent: "space-between", alignItems: "center", mb: 1.5 }}>
            <Stack direction="row" spacing={1.5} alignItems="center">
              <Typography variant="subtitle1">PLM 登录（每用户独立）</Typography>
              {checking ? (
                <Chip size="small" label="检查中…" variant="outlined" />
              ) : (
                <Chip
                  size="small"
                  label={valid ? "已登录" : status?.configured ? "登录已过期" : "未登录"}
                  color={valid ? "success" : status?.configured ? "warning" : "default"}
                  variant={valid ? "filled" : "outlined"}
                />
              )}
              {valid && status?.username && (
                <Typography variant="caption" color="text.secondary">账号：{status.username}</Typography>
              )}
            </Stack>
            {onClose && <Button size="small" onClick={onClose}>收起</Button>}
          </Box>

          {!valid && status?.message && (
            <Alert severity="warning" sx={{ mb: 1.5 }}>{status.message}</Alert>
          )}

          <Stack spacing={1.5}>
            <Stack direction={{ xs: "column", sm: "row" }} spacing={1.5}>
              <TextField
                label="PLM 账号" value={username} size="small" fullWidth
                onChange={(e) => setUsername(e.target.value)}
                placeholder="OA 账号（itcode）"
                autoComplete="username"
              />
              <TextField
                label="密码" type="password" value={password} size="small" fullWidth
                onChange={(e) => setPassword(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter") doLogin(); }}
                placeholder={status?.hasPassword ? "已保存，留空则沿用" : "SSO 密码"}
                autoComplete="current-password"
              />
            </Stack>

            <Box sx={{ display: "flex", alignItems: "center", justifyContent: "space-between", flexWrap: "wrap", gap: 1 }}>
              <FormControlLabel
                control={<Switch size="small" checked={remember} onChange={(e) => setRemember(e.target.checked)} />}
                label={
                  <Typography variant="body2">
                    记住密码（Cookie 过期自动续期，加密存储）
                  </Typography>
                }
              />
              <Stack direction="row" spacing={1}>
                <Button variant="contained" onClick={doLogin} disabled={saving || !username.trim() || !password}>
                  {saving ? "登录中…" : "登录并验证"}
                </Button>
                {status?.hasPassword && !valid && (
                  <Button onClick={doRefresh} disabled={saving}>自动续期</Button>
                )}
                <Button onClick={doBrowserLogin} disabled={saving}>浏览器登录</Button>
                <Tooltip title="三种登录方式与原理说明">
                  <Button onClick={() => setHelpOpen(true)} sx={{ minWidth: 40 }}>?</Button>
                </Tooltip>
              </Stack>
            </Box>

            {msg && <Alert severity={msg.type}>{msg.text}</Alert>}

            {status?.hasPassword && (
              <Typography variant="caption" color="text.secondary">
                已保存密码，登录态失效时会自动重登（后台每 25 分钟保活一次）。
                {" "}
                <Link component="button" type="button" onClick={forget} sx={{ cursor: "pointer" }}>
                  清除保存的密码
                </Link>
              </Typography>
            )}
            {status?.cookieUpdatedAt && (
              <Typography variant="caption" color="text.secondary">
                Cookie 更新于 {status.cookieUpdatedAt}
                {status.lastSyncAt ? ` · 上次同步 ${status.lastSyncAt}` : ""}
              </Typography>
            )}

            <Divider />
            <Link
              component="button" type="button" variant="body2"
              onClick={() => setAdvanced((v) => !v)} sx={{ alignSelf: "flex-start", cursor: "pointer" }}
            >
              {advanced ? "收起高级设置" : "高级设置（服务器地址 / 手动 Cookie）"}
            </Link>
            <Collapse in={advanced}>
              <Stack spacing={1.5} sx={{ pt: 1 }}>
                <TextField
                  label="PLM 服务器地址" value={serverUrl} size="small" fullWidth
                  onChange={(e) => setServerUrl(e.target.value)}
                />
                <TextField
                  label="手动 Cookie（备用）" value={cookie} size="small" fullWidth multiline minRows={2}
                  onChange={(e) => setCookie(e.target.value)}
                  placeholder="JSESSIONID=...; afs=..."
                  helperText="仅在自动登录不可用时使用；正常情况无需填写。"
                />
                <Box>
                  <Button size="small" onClick={saveCookie} disabled={saving || !cookie.trim()}>
                    保存 Cookie
                  </Button>
                </Box>
              </Stack>
            </Collapse>
          </Stack>

          <Divider sx={{ my: 2 }} />
          <Box sx={{ display: "flex", justifyContent: "space-between", alignItems: "center", mb: 1 }}>
            <Typography variant="subtitle2">
              项目关联（按 Forge 项目名自动匹配 PLM 项目，可手动改）
            </Typography>
            <Button size="small" variant="outlined" onClick={save} disabled={saving}>
              保存关联
            </Button>
          </Box>
          <Box sx={{ maxHeight: 400, overflowY: "auto", border: "1px solid", borderColor: "divider", borderRadius: 1 }}>
            {loadingMeta && <Typography variant="body2" sx={{ p: 2 }} color="text.secondary">加载中…</Typography>}
            {!loadingMeta && forgeProjects.length === 0 && (
              <Typography variant="body2" sx={{ p: 2 }} color="text.secondary">暂无 Forge 项目。</Typography>
            )}
            {!loadingMeta && forgeProjects.map((p) => {
              const l = links[p.id] || {};
              return (
                <Box key={p.id} sx={{ p: 1.5, borderBottom: "1px solid", borderColor: "divider" }}>
                  <Typography variant="body2" fontWeight={600}>{p.name}</Typography>
                  <Box sx={{ display: "flex", gap: 1, mt: 0.8, flexWrap: "wrap" }}>
                    <TextField select size="small" value={l.plm_oid || ""}
                      onChange={(e) => {
                        const hit = plmProjects.find((x) => x.oid === e.target.value);
                        setField(p.id, "plm_oid", e.target.value);
                        setField(p.id, "plm_code", hit?.code || "");
                        setField(p.id, "plm_name", hit?.name || "");
                      }}
                      sx={{ minWidth: 240, flex: 1 }} SelectProps={{ displayEmpty: true }}>
                      <MenuItem value="">不关联</MenuItem>
                      {plmProjects.map((x) => (
                        <MenuItem key={x.oid} value={x.oid}>
                          [{x.code}] {x.name}
                        </MenuItem>
                      ))}
                    </TextField>
                  </Box>
                </Box>
              );
            })}
          </Box>

        </CardContent>
      </Card>

      <Dialog open={helpOpen} onClose={() => setHelpOpen(false)} maxWidth="sm" fullWidth>
        <DialogTitle>
          三种登录方式
          <Tooltip title="关闭">
            <IconButton onClick={() => setHelpOpen(false)} sx={{ position: "absolute", right: 8, top: 8 }}>✕</IconButton>
          </Tooltip>
        </DialogTitle>
        <DialogContent dividers>
          <Typography variant="body2" sx={{ mb: 1 }}>
            <b>1. 账号密码（推荐）</b>：填 OA 账号与密码，服务端直接调 SSO 登录接口换取 Cookie。
            勾上「记住密码」后，Cookie 过期会自动续期，基本不用再管。
          </Typography>
          <Typography variant="body2" sx={{ mb: 1 }}>
            <b>2. 浏览器登录</b>：点按钮会弹出一个独立 Chrome，你手工登录一次即可，Cookie 自动回收。
            适合不想存密码、或改过密码的情况。
          </Typography>
          <Typography variant="body2" sx={{ mb: 1 }}>
            <b>3. 手动 Cookie</b>：高级设置里粘贴。仅在排查问题时用。
          </Typography>
          <Alert severity="info" sx={{ mt: 1 }}>
            密码用 AES-256-GCM 加密后存在本机数据库，密钥在 server/data/.secrets/plm.key。
            这是本机文件级保护，能读到这些文件的人也能解开 —— 介意的话用「浏览器登录」。
          </Alert>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setHelpOpen(false)} variant="contained">知道了</Button>
        </DialogActions>
      </Dialog>
    </>
  );
}
