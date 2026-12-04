import { useState, useEffect, useCallback, useRef } from "react";
import {
  Box,
  Paper,
  Typography,
  TextField,
  Button,
  Table,
  TableHead,
  TableRow,
  TableCell,
  TableBody,
  Alert,
  Chip,
  Stack,
  CircularProgress,
  Snackbar,
} from "@mui/material";
import api from "../api/client";
import PageHeader from "../components/common/PageHeader";

const fmtMoney = (n) =>
  "¥" + Number(n || 0).toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/**
 * 价格查询（快速工具）
 * 输入料号（支持 C 开头的临时料号，可批量粘贴）→ 返回含税单价
 */
export default function PriceQueryPage() {
  const [codes, setCodes] = useState("");
  const [rows, setRows] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const [status, setStatus] = useState(null); // { ok, hasToken, reason, masked }
  const [refreshing, setRefreshing] = useState(false);
  const [toast, setToast] = useState("");
  const pollRef = useRef(null);
  const inputRef = useRef(null);

  const loadStatus = useCallback(async (force = false) => {
    try {
      const r = await api.priceQuery.status(force);
      setStatus(r);
      return r;
    } catch (e) {
      setStatus({ ok: false, hasToken: false, reason: e.message });
      return null;
    }
  }, []);

  useEffect(() => {
    loadStatus();
    return () => clearInterval(pollRef.current);
  }, [loadStatus]);

  const doQuery = useCallback(async () => {
    if (!/\d{6,}/.test(codes)) {
      setError("没识别到料号（6 位以上数字，临时料号以 C 开头）");
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const r = await api.priceQuery.query(codes);
      setRows(r.rows || []);
      if (!r.rows?.length) setError("没有查询结果");
    } catch (e) {
      setError(e.message || "查询失败");
      setRows([]);
      if (e.needLogin) loadStatus(true);
    } finally {
      setLoading(false);
    }
  }, [codes, loadStatus]);

  const handleRefresh = async () => {
    setRefreshing(true);
    setToast("已打开浏览器，请在弹出的窗口完成登录（含滑动验证），登录后本页自动恢复");
    try {
      await api.priceQuery.refresh();
    } catch (e) {
      setToast("启动登录失败：" + e.message);
      setRefreshing(false);
      return;
    }
    let n = 0;
    clearInterval(pollRef.current);
    pollRef.current = setInterval(async () => {
      n += 1;
      const s = await loadStatus(true);
      if (s && s.ok) {
        clearInterval(pollRef.current);
        setRefreshing(false);
        setToast("登录成功，令牌已更新");
      } else if (n > 150) {
        clearInterval(pollRef.current);
        setRefreshing(false);
      }
    }, 2000);
  };

  const handleKeyDown = (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
      e.preventDefault();
      doQuery();
    }
  };

  const copyResult = () => {
    const lines = ["料号\t物料描述\t含税单价\t标准价\t备注"];
    rows.forEach((r) =>
      lines.push(
        [
          r.matnr,
          r.desc || r.msg,
          r.state === "ok" ? r.netpr.toFixed(2) : "",
          r.state === "ok" ? r.stprs.toFixed(2) : "",
          r.state === "ok" ? "" : r.msg,
        ].join("\t")
      )
    );
    navigator.clipboard.writeText(lines.join("\n")).then(() => setToast("已复制，可直接粘进 Excel"));
  };

  const exportCsv = () => {
    const lines = ["料号,物料描述,含税单价,标准价,备注"];
    rows.forEach((r) =>
      lines.push(
        [
          r.matnr,
          '"' + String(r.desc || r.msg).replace(/"/g, '""') + '"',
          r.state === "ok" ? r.netpr.toFixed(2) : "",
          r.state === "ok" ? r.stprs.toFixed(2) : "",
          r.state === "ok" ? "" : r.msg,
        ].join(",")
      )
    );
    const blob = new Blob(["\ufeff" + lines.join("\n")], { type: "text/csv;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "物料价格_" + new Date().toISOString().slice(0, 10) + ".csv";
    a.click();
  };

  const successCount = rows.filter((r) => r.state === "ok").length;
  const noPriceCount = rows.filter((r) => r.state === "no_price").length;
  const notFoundCount = rows.filter((r) => r.state === "not_found").length;

  return (
    <Box>
      <PageHeader
        title="价格查询"
        subtitle="输入料号直接查含税单价 · 兼容 33000435 / C306447 / 71401-013700-001 · 可批量粘贴"
      >
        <Stack direction="row" spacing={1} alignItems="center">
          {status && (
            <Chip
              size="small"
              label={
                status.ok
                  ? "令牌有效 " + (status.masked || "")
                  : status.hasToken
                  ? "令牌已失效"
                  : "未配置令牌"
              }
              color={status.ok ? "success" : "default"}
              variant={status.ok ? "filled" : "outlined"}
            />
          )}
          <Button size="small" variant="outlined" onClick={handleRefresh} disabled={refreshing}>
            {refreshing ? "等待登录…" : "重新登录"}
          </Button>
        </Stack>
      </PageHeader>

      {error && (
        <Alert severity="error" sx={{ mb: 2 }} onClose={() => setError(null)}>
          {error}
        </Alert>
      )}
      {status && !status.ok && !error && (
        <Alert severity="warning" sx={{ mb: 2 }}>
          {status.reason || "令牌不可用"}，点右上角「重新登录」后重新查询。
        </Alert>
      )}

      <Paper variant="outlined" sx={{ p: 2, mb: 2 }}>
        <TextField
          inputRef={inputRef}
          multiline
          minRows={5}
          maxRows={14}
          fullWidth
          placeholder={
            "粘贴料号，每行一个，也可用空格 / 逗号分隔，或从 Excel 整列直接粘贴\n普通料号 33000435　临时料号 C306447　电子料号 71401-013700-001"
          }
          value={codes}
          onChange={(e) => setCodes(e.target.value)}
          onKeyDown={handleKeyDown}
          sx={{ "& textarea": { fontSize: 14, lineHeight: 1.8, letterSpacing: 0.2 } }}
        />
        <Stack direction="row" spacing={1.5} alignItems="center" sx={{ mt: 1.5 }}>
          <Typography variant="caption" color="text.secondary">
            Ctrl + Enter 查询
          </Typography>
          <Box sx={{ flex: 1 }} />
          <Button
            onClick={() => {
              setCodes("");
              setRows([]);
              setError(null);
              inputRef.current?.focus();
            }}
          >
            清空
          </Button>
          <Button variant="contained" onClick={doQuery} disabled={loading}>
            {loading ? <CircularProgress size={18} color="inherit" /> : "查询价格"}
          </Button>
        </Stack>
      </Paper>

      <Paper variant="outlined">
        {rows.length === 0 ? (
          <Box sx={{ py: 6, textAlign: "center", color: "text.secondary" }}>
            <Typography variant="body2">还没有查询结果</Typography>
          </Box>
        ) : (
          <>
            <Table size="small">
              <TableHead>
                <TableRow>
                  <TableCell sx={{ width: 48, color: "text.secondary" }}>#</TableCell>
                  <TableCell sx={{ width: 170, color: "text.secondary" }}>料号</TableCell>
                  <TableCell sx={{ color: "text.secondary" }}>物料描述</TableCell>
                  <TableCell align="right" sx={{ width: 160, color: "text.secondary" }}>
                    含税单价
                  </TableCell>
                  <TableCell align="right" sx={{ width: 140, color: "text.secondary" }}>
                    标准价
                  </TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {rows.map((r, i) => (
                  <TableRow key={r.matnr} hover>
                    <TableCell sx={{ color: "text.secondary" }}>{i + 1}</TableCell>
                    <TableCell sx={{ fontSize: 13.5, whiteSpace: "nowrap", fontVariantNumeric: "tabular-nums" }}>
                      {r.matnr}
                    </TableCell>
                    <TableCell sx={{ color: r.state === "not_found" ? "text.disabled" : "text.primary" }}>
                      {r.state === "not_found" ? r.msg : r.desc}
                    </TableCell>
                    <TableCell align="right">
                      {r.state === "ok" ? (
                        <Typography
                          component="span"
                          sx={{ fontWeight: 600, fontSize: 15, fontVariantNumeric: "tabular-nums" }}
                        >
                          {fmtMoney(r.netpr)}
                        </Typography>
                      ) : r.state === "no_price" ? (
                        <Typography component="span" sx={{ color: "warning.dark", fontSize: 12.5 }}>
                          未维护
                        </Typography>
                      ) : (
                        <Typography component="span" color="text.disabled">
                          —
                        </Typography>
                      )}
                    </TableCell>
                    <TableCell
                      align="right"
                      sx={{ color: "text.secondary", fontVariantNumeric: "tabular-nums", fontSize: 13.5 }}
                    >
                      {r.ok ? Number(r.stprs).toLocaleString("zh-CN", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : "—"}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            <Stack direction="row" spacing={2} alignItems="center" sx={{ px: 2, py: 1.5 }}>
              <Typography variant="caption" color="text.secondary">
                共 {rows.length} 条 · 成功 {successCount} 条
                {noPriceCount > 0 && ` · 未维护价格 ${noPriceCount} 条`}
                {notFoundCount > 0 && ` · 无此料号 ${notFoundCount} 条`}
              </Typography>
              <Box sx={{ flex: 1 }} />
              <Button size="small" onClick={copyResult}>
                复制结果
              </Button>
              <Button size="small" onClick={exportCsv}>
                导出 CSV
              </Button>
            </Stack>
          </>
        )}
      </Paper>

      <Snackbar
        open={!!toast}
        autoHideDuration={4000}
        onClose={() => setToast("")}
        message={toast}
        anchorOrigin={{ vertical: "bottom", horizontal: "center" }}
      />
    </Box>
  );
}
