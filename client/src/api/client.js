const BASE = "/api";

// 未授权（会话过期）回调，由 AuthContext 注册，用于自动跳回登录页
let unauthorizedHandler = null;
export function setUnauthorizedHandler(fn) {
  unauthorizedHandler = fn;
}

async function request(url, options = {}) {
  const res = await fetch(BASE + url, {
    headers: { "Content-Type": "application/json", ...options.headers },
    ...options,
  });
  const json = await res.json();
  if (!res.ok) {
    if (res.status === 401 && json.code === "UNAUTHENTICATED" && unauthorizedHandler) {
      unauthorizedHandler();
    }
    const err = new Error(json.error || "请求失败");
    // 透传业务标记（如价格查询令牌失效 needLogin），供页面区分处理
    err.status = res.status;
    if (json.needLogin) err.needLogin = true;
    // 会议等模块会带 kind/hint 说明失败根因（quota/permission/auth...）
    if (json.kind) err.kind = json.kind;
    if (json.hint) err.hint = json.hint;
    if (json.code) err.code = json.code;
    throw err;
  }
  return json;
}

export const api = {
  // 项目管理
  projects: {
    list: (params) => request(`/projects?${new URLSearchParams(params)}`),
    create: (data) => request("/projects", { method: "POST", body: JSON.stringify(data) }),
    get: (id) => request(`/projects/${id}`),
    update: (id, data) => request(`/projects/${id}`, { method: "PUT", body: JSON.stringify(data) }),
    archive: (id) => request(`/projects/${id}`, { method: "DELETE" }),
    reorder: (orderedIds) => request("/projects/reorder", { method: "PUT", body: JSON.stringify({ orderedIds }) }),
    kanbanStats: (projectId) => request(`/projects/${projectId}/kanban-stats`),
    faults: (projectId) => request(`/projects/${projectId}/faults`),
  },
  templates: {
    list: () => request("/templates"),
  },
  phases: {
    list: (projectId) => request(`/projects/${projectId}/phases`),
    update: (projectId, phaseId, data) =>
      request(`/projects/${projectId}/phases/${phaseId}`, { method: "PUT", body: JSON.stringify(data) }),
  },
  // 待办任务
  tasks: {
    list: (params) => request(`/tasks?${new URLSearchParams(params)}`),
    create: (data) => request("/tasks", { method: "POST", body: JSON.stringify(data) }),
    get: (id) => request(`/tasks/${id}`),
    update: (id, data) => request(`/tasks/${id}`, { method: "PUT", body: JSON.stringify(data) }),
    remove: (id) => request(`/tasks/${id}`, { method: "DELETE" }),
    batch: (data) => request("/tasks/batch", { method: "PUT", body: JSON.stringify(data) }),
    overdue: () => request("/tasks/overdue"),
    reorder: (id, data) => request(`/tasks/${id}/reorder`, { method: "PUT", body: JSON.stringify(data) }),
    toggleComplete: (id) => request(`/tasks/${id}/toggle-complete`, { method: "PUT" }),
    subtasks: {
      list: (taskId) => request(`/tasks/${taskId}/subtasks`),
      create: (taskId, data) =>
        request(`/tasks/${taskId}/subtasks`, { method: "POST", body: JSON.stringify(data) }),
      update: (id, data) => request(`/subtasks/${id}`, { method: "PUT", body: JSON.stringify(data) }),
      remove: (id) => request(`/subtasks/${id}`, { method: "DELETE" }),
    },
  },
  kanban: {
    columns: () => request("/kanban-columns"),
    updateColumns: (data) => request("/kanban-columns", { method: "PUT", body: JSON.stringify(data) }),
  },
  // 故障管理
  issues: {
    list: (params) => request(`/issues?${new URLSearchParams(params)}`),
    create: (data) => request("/issues", { method: "POST", body: JSON.stringify(data) }),
    get: (id) => request(`/issues/${id}`),
    update: (id, data) => request(`/issues/${id}`, { method: "PUT", body: JSON.stringify(data) }),
    diSummary: (projectId) => request(`/issues/di-summary?project_id=${projectId}`),
    diTrend: (projectId) => request(`/issues/di-trend?project_id=${projectId}`),
    categoryStats: (projectId, type) => request(`/issues/category-stats?project_id=${projectId}${type ? "&type=" + type : ""}`),
    summary: (projectId) => request(`/issues/summary?project_id=${projectId}`),
    report: (projectId) => request(`/issues/report?project_id=${projectId}`),
  },
  // 物料管理
  materials: {
    list: (params) => request(`/materials?${new URLSearchParams(params)}`),
    create: (data) => request("/materials", { method: "POST", body: JSON.stringify(data) }),
    get: (id) => request(`/materials/${id}`),
    update: (id, data) => request(`/materials/${id}`, { method: "PUT", body: JSON.stringify(data) }),
    remove: (id) => request(`/materials/${id}`, { method: "DELETE" }),
    batchImport: (data) => request("/materials/batch", { method: "POST", body: JSON.stringify(data) }),
    batchRemove: (data) => request("/materials/batch", { method: "DELETE", body: JSON.stringify(data) }),
    batchUpdateStatus: (data) =>
      request("/materials/batch-status", { method: "PUT", body: JSON.stringify(data) }),
    importSnapshot: (projectId) =>
      request(`/materials/import-snapshot?project_id=${projectId}`),
    importUndo: (projectId) =>
      request("/materials/import-undo", { method: "POST", body: JSON.stringify({ project_id: projectId }) }),
  },
  // 前期物料需求清单（与实际采购清单相互独立，可切换）
  requirements: {
    list: (params) => request(`/requirements?${new URLSearchParams(params)}`),
    create: (data) => request("/requirements", { method: "POST", body: JSON.stringify(data) }),
    get: (id) => request(`/requirements/${id}`),
    update: (id, data) => request(`/requirements/${id}`, { method: "PUT", body: JSON.stringify(data) }),
    remove: (id) => request(`/requirements/${id}`, { method: "DELETE" }),
    batchImport: (data) => request("/requirements/batch", { method: "POST", body: JSON.stringify(data) }),
    batchRemove: (data) => request("/requirements/batch", { method: "DELETE", body: JSON.stringify(data) }),
    batchUpdateStatus: (data) =>
      request("/requirements/batch-status", { method: "PUT", body: JSON.stringify(data) }),
  },
  // 会议纪要
  meetings: {
    list: (params) => request(`/meetings?${new URLSearchParams(params)}`),
    fetch: (data) => request("/meetings/fetch", { method: "POST", body: JSON.stringify(data || {}) }),
    getDetail: (id, force) => request(`/meetings/${id}/detail${force ? "?force=1" : ""}`),
    getMinutes: (id, force) => request(`/meetings/${id}/minutes${force ? "?force=1" : ""}`),
    tencentStatus: () => request("/meetings-tencent-status"),
    create: (data) => request("/meetings", { method: "POST", body: JSON.stringify(data) }),
    get: (id) => request(`/meetings/${id}`),
    update: (id, data) => request(`/meetings/${id}`, { method: "PUT", body: JSON.stringify(data) }),
    addActionItem: (id, data) =>
      request(`/meetings/${id}/action-items`, { method: "POST", body: JSON.stringify(data) }),
    updateActionItem: (id, aid, data) =>
      request(`/meetings/${id}/action-items/${aid}`, { method: "PUT", body: JSON.stringify(data) }),
    convertToTask: (id, aid) => request(`/meetings/${id}/action-items/${aid}/convert`, { method: "POST" }),
  },
  // 周报
  weeklyReports: {
    generate: (data) => request("/weekly-reports/generate", { method: "POST", body: JSON.stringify(data) }),
    list: (params) => request(`/weekly-reports?${new URLSearchParams(params)}`),
    get: (id) => request(`/weekly-reports/${id}`),
    update: (id, data) => request(`/weekly-reports/${id}`, { method: "PUT", body: JSON.stringify(data) }),
  },
  // 排期计划
  schedule: {
    list: (projectId) => request(`/projects/${projectId}/schedule`),
    generate: (projectId, templateName) =>
      request(`/projects/${projectId}/schedule/generate`, {
        method: "POST",
        body: JSON.stringify({ template_name: templateName }),
      }),
    update: (id, data) =>
      request(`/schedule-tasks/${id}`, { method: "PUT", body: JSON.stringify(data) }),
    remove: (id) => request(`/schedule-tasks/${id}`, { method: "DELETE" }),
    insert: (projectId, data) =>
      request(`/projects/${projectId}/schedule/insert`, {
        method: "POST",
        body: JSON.stringify(data),
      }),
    indent: (projectId, taskId) =>
      request(`/projects/${projectId}/schedule/${taskId}/indent`, { method: "PUT" }),
    outdent: (projectId, taskId) =>
      request(`/projects/${projectId}/schedule/${taskId}/outdent`, { method: "PUT" }),
    updatePredecessors: (id, predecessorIds) =>
      request(`/schedule-tasks/${id}/predecessors`, {
        method: "PUT",
        body: JSON.stringify({ predecessor_ids: predecessorIds }),
      }),
    templates: () => request("/templates/schedule"),
    versions: (projectId) => request(`/projects/${projectId}/schedule/versions`),
    saveVersion: (projectId) =>
      request(`/projects/${projectId}/schedule/save`, { method: "POST" }),
    getVersion: (projectId, vid) =>
      request(`/projects/${projectId}/schedule/versions/${vid}`),
    restoreVersion: (projectId, vid) =>
      request(`/projects/${projectId}/schedule/versions/${vid}/restore`, { method: "POST" }),
    exportUrl: (projectId) => `${BASE}/projects/${projectId}/schedule/export`,
    // 一键清空当前项目所有计划
    clearAll: (projectId) =>
      request(`/projects/${projectId}/schedule`, { method: "DELETE" }),
    // 本地/解析后批量导入
    importTasks: (projectId, tasks) =>
      request(`/projects/${projectId}/schedule/import`, {
        method: "POST",
        body: JSON.stringify({ tasks }),
      }),
    // 模板导入（Forge 导出 Excel 反灌）：替换式写入
    importTemplate: (projectId, tasks) =>
      request(`/projects/${projectId}/schedule/import-template`, {
        method: "POST",
        body: JSON.stringify({ tasks }),
      }),
  },
  // Mantis 集成
  mantis: {
    projects: () => request("/mantis/projects"),
    watchedProjects: () => request("/mantis/watched-projects"),
    recentProjects: () => request("/mantis/recent-projects"),
    sync: (projectId) =>
      request("/mantis/sync", { method: "POST", body: JSON.stringify({ project_id: projectId }) }),
    connection: () => request("/mantis/connection"),
    updateConnection: (data) =>
      request("/mantis/connection", { method: "PUT", body: JSON.stringify(data) }),
  },
  // 会议计划
  weekMeetings: {
    list: (week) => request(`/week-meetings?week=${week}`),
    create: (data) => request("/week-meetings", { method: "POST", body: JSON.stringify(data) }),
    update: (id, data) => request(`/week-meetings/${id}`, { method: "PUT", body: JSON.stringify(data) }),
    remove: (id) => request(`/week-meetings/${id}`, { method: "DELETE" }),
    meetingOutputs: {
      add: (data) => request("/week-meetings/outputs", { method: "POST", body: JSON.stringify(data) }),
      update: (id, data) => request(`/week-meetings/outputs/${id}`, { method: "PUT", body: JSON.stringify(data) }),
      remove: (id) => request(`/week-meetings/outputs/${id}`, { method: "DELETE" }),
      cycleInstance: (data) => request("/week-meetings/outputs/cycle-instance", { method: "POST", body: JSON.stringify(data) }),
    },
  },
  // 库存管理（PLM）
  plm: {
    connection: () => request("/plm/connection"),
    updateConnection: (data) =>
      request("/plm/connection", { method: "PUT", body: JSON.stringify(data) }),
    // 登录态与自动登录
    authStatus: (force) => request(`/plm/auth/status${force ? "?force=1" : ""}`),
    login: (data) => request("/plm/auth/login", { method: "POST", body: JSON.stringify(data) }),
    refresh: () => request("/plm/auth/refresh", { method: "POST", body: "{}" }),
    browserLogin: () => request("/plm/auth/browser", { method: "POST", body: "{}" }),
    browserLog: () => request("/plm/auth/browser/log"),
    forgetPassword: () => request("/plm/auth/forget", { method: "POST", body: "{}" }),
    projects: () => request("/plm/projects"),
    link: (projectId) => request(`/plm/link?project_id=${projectId}`),
    sync: (data) => request("/plm/sync", { method: "POST", body: JSON.stringify(data) }),
    inventory: (projectId, lgort) =>
      request(`/plm/inventory?project_id=${projectId}${lgort ? "&lgort=" + encodeURIComponent(lgort) : ""}`),
  },
  // 快速笔记
  quickNotes: {
    list: () => request("/quick-notes"),
    get: (id) => request(`/quick-notes/${id}`),
    create: (data) => request("/quick-notes", { method: "POST", body: JSON.stringify(data || {}) }),
    update: (id, data) =>
      request(`/quick-notes/${id}`, { method: "PUT", body: JSON.stringify(data) }),
    remove: (id) => request(`/quick-notes/${id}`, { method: "DELETE" }),
  },
  // 快速排期
  quickSchedules: {
    list: () => request("/quick-schedules"),
    get: (id) => request(`/quick-schedules/${id}`),
    create: (data) => request("/quick-schedules", { method: "POST", body: JSON.stringify(data) }),
    update: (id, data) =>
      request(`/quick-schedules/${id}`, { method: "PUT", body: JSON.stringify(data) }),
    remove: (id) => request(`/quick-schedules/${id}`, { method: "DELETE" }),
    duplicate: (id) =>
      request(`/quick-schedules/${id}/duplicate`, { method: "POST" }),
    tracks: {
      create: (scheduleId, data) =>
        request(`/quick-schedules/${scheduleId}/tracks`, { method: "POST", body: JSON.stringify(data) }),
      update: (scheduleId, trackId, data) =>
        request(`/quick-schedules/${scheduleId}/tracks/${trackId}`, { method: "PUT", body: JSON.stringify(data) }),
      remove: (scheduleId, trackId) =>
        request(`/quick-schedules/${scheduleId}/tracks/${trackId}`, { method: "DELETE" }),
    },
    bars: {
      create: (scheduleId, data) =>
        request(`/quick-schedules/${scheduleId}/bars`, { method: "POST", body: JSON.stringify(data) }),
      update: (scheduleId, barId, data) =>
        request(`/quick-schedules/${scheduleId}/bars/${barId}`, { method: "PUT", body: JSON.stringify(data) }),
      remove: (scheduleId, barId) =>
        request(`/quick-schedules/${scheduleId}/bars/${barId}`, { method: "DELETE" }),
    },
    milestones: {
      create: (scheduleId, data) =>
        request(`/quick-schedules/${scheduleId}/milestones`, { method: "POST", body: JSON.stringify(data) }),
      update: (scheduleId, milestoneId, data) =>
        request(`/quick-schedules/${scheduleId}/milestones/${milestoneId}`, { method: "PUT", body: JSON.stringify(data) }),
      remove: (scheduleId, milestoneId) =>
        request(`/quick-schedules/${scheduleId}/milestones/${milestoneId}`, { method: "DELETE" }),
    },
    vlines: {
      create: (scheduleId, data) =>
        request(`/quick-schedules/${scheduleId}/vlines`, { method: "POST", body: JSON.stringify(data) }),
      update: (scheduleId, vlineId, data) =>
        request(`/quick-schedules/${scheduleId}/vlines/${vlineId}`, { method: "PUT", body: JSON.stringify(data) }),
      remove: (scheduleId, vlineId) =>
        request(`/quick-schedules/${scheduleId}/vlines/${vlineId}`, { method: "DELETE" }),
    },
  },
  // 腾讯文档关联（项目计划 → 在线表格；同步动作由 WorkBuddy 手动触发）
  tencentDocs: {
    link: (projectId) => request(`/tencent-docs/link?project_id=${projectId}`),
    saveLink: (data) =>
      request("/tencent-docs/link", { method: "PUT", body: JSON.stringify(data) }),
    removeLink: (projectId) =>
      request(`/tencent-docs/link?project_id=${projectId}`, { method: "DELETE" }),
  },
  // 缓存管理
  cache: {
    invalidate: (projectId) =>
      request("/cache/invalidate", { method: "POST", body: JSON.stringify({ project_id: projectId }) }),
  },
  // 快速工具 → 价格查询
  priceQuery: {
    status: (force) => request(`/price-query/status${force ? "?force=1" : ""}`),
    query: (codes) => request("/price-query", { method: "POST", body: JSON.stringify({ codes }) }),
    refresh: () => request("/price-query/refresh", { method: "POST" }),
  },
  // 认证
  auth: {
    login: (username, password) =>
      request("/auth/login", { method: "POST", body: JSON.stringify({ username, password }) }),
    me: () => request("/auth/me"),
    logout: () => request("/auth/logout", { method: "POST" }),
  },
  // 用户管理
  users: {
    list: () => request("/users"),
    create: (data) => request("/users", { method: "POST", body: JSON.stringify(data) }),
    resetPassword: (id, password) =>
      request(`/users/${id}/password`, { method: "PUT", body: JSON.stringify({ password }) }),
    setRole: (id, role) =>
      request(`/users/${id}/role`, { method: "PUT", body: JSON.stringify({ role }) }),
    remove: (id) => request(`/users/${id}`, { method: "DELETE" }),
    changeOwnPassword: (oldPassword, newPassword) =>
      request("/users/me/password", {
        method: "POST",
        body: JSON.stringify({ oldPassword, newPassword }),
      }),
  },
};

export default api;
