import {
  DEFAULT_WORKBENCH_RUNTIME_BASE_URL,
  readWorkbenchRuntimeConfig
} from "../../src/runtime/workbench-runtime-config.ts";

function readRuntimeBaseUrl() {
  return readWorkbenchRuntimeConfig({
    state: window.zion?.state,
    storage: globalThis.localStorage
  }).baseUrl || DEFAULT_WORKBENCH_RUNTIME_BASE_URL;
}

async function request(baseUrl, path, options = {}) {
  const response = await fetch(`${baseUrl}${path}`, {
    ...options,
    credentials: "include",
    headers: { "Content-Type": "application/json", ...(options.headers || {}) }
  });
  if (response.status === 204) return null;
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error(data?.error || data?.detail || `Scheduler service HTTP ${response.status}`);
  }
  return data;
}

function runtimeRequest(path, options = {}) {
  return request(readRuntimeBaseUrl(), `/v1/scheduler${path}`, options);
}

function taskPayload(task) {
  return {
    taskType: task.taskType || "agent",
    title: task.title,
    prompt: task.prompt || "",
    command: task.command || "",
    cwd: task.cwd || "",
    note: task.note || "",
    nodeId: task.nodeId || "",
    interactionProfileId: task.interactionProfileId || "scheduled.default",
    modelProfileId: task.modelProfileId || "",
    schedule: {
      ...task.schedule,
      timeZone: task.schedule?.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone || "local",
      misfirePolicy: task.schedule?.misfirePolicy || "run-once",
      overlapPolicy: "forbid"
    },
    capability: task.capability,
    timeoutSeconds: task.timeoutSeconds,
    enabled: task.enabled,
    clientTaskId: task.id
  };
}

export class SchedulerServiceClient {
  async listNodes() {
    return (await request(readRuntimeBaseUrl(), "/v1/device-nodes"))?.nodes || [];
  }

  async listModelProfiles() {
    return (await request(readRuntimeBaseUrl(), "/v1/models"))?.profiles || [];
  }

  async listTasks() {
    return (await runtimeRequest("/tasks"))?.tasks || [];
  }

  async createTask(task) {
    return runtimeRequest("/tasks", { method: "POST", body: JSON.stringify(taskPayload(task)) });
  }

  async updateTask(task) {
    return runtimeRequest(`/tasks/${encodeURIComponent(task.remoteTaskId)}`, {
      method: "PUT",
      body: JSON.stringify({ revision: task.remoteRevision, ...taskPayload(task) })
    });
  }

  async deleteTask(task) {
    if (!task.remoteTaskId) return;
    await runtimeRequest(`/tasks/${encodeURIComponent(task.remoteTaskId)}`, { method: "DELETE" });
  }

  async runNow(task) {
    return runtimeRequest(`/tasks/${encodeURIComponent(task.remoteTaskId)}/run`, { method: "POST" });
  }

  async listRuns(taskId = "", { limit = 50, offset = 0, includeDetails = false } = {}) {
    const query = new window.URLSearchParams({
      limit: String(Math.max(1, Math.min(200, Number(limit) || 50))),
      offset: String(Math.max(0, Number(offset) || 0)),
      include_details: includeDetails ? "true" : "false"
    });
    if (taskId) query.set("task_id", taskId);
    return (await runtimeRequest(`/runs?${query.toString()}`))?.runs || [];
  }

  async getRun(runId) {
    const run = await runtimeRequest(
      `/runs/${encodeURIComponent(runId)}?event_limit=50`
    );
    return run ? { ...run, isSummary: false } : null;
  }

  async cancel(runId, reason = "user") {
    return runtimeRequest(`/runs/${encodeURIComponent(runId)}/cancel`, {
      method: "POST",
      body: JSON.stringify({ reason })
    });
  }

  async executeCommand({ command, cwd = "", timeoutSeconds = 300 } = {}) {
    throw new Error("旧浏览器命令任务已停止执行。请在定时任务中选择已连接设备并保存，再通过 Runtime 运行。");
  }
}
