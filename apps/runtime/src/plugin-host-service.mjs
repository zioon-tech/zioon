function boundedInteger(value, fallback, min, max) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.max(min, Math.min(max, Math.floor(number))) : fallback;
}

// Kept as the Runtime plugin service contract name; no device HTTP service.
export function createPluginHostService({ marketplace, development }) {
  const catalog = async context => {
    const userId = development.userFor(context);
    if (!marketplace) throw Object.assign(new Error("Account plugin catalog is unavailable"), { statusCode: 503 });
    const value = await marketplace.snapshot(userId);
    return value.entries.filter(entry => entry.kind === "plugin" || entry.components?.some(component => component.kind === "plugin"));
  };
  const listDev = async ({ runContext = {} } = {}) => ({
    sessions: (await development.snapshot(runContext)).entries.map(record => ({
      ...record, devId: record.pluginId, dir: record.directory, active: true
    }))
  });
  return Object.freeze({
    async list({ limit, offset, runContext = {} } = {}) {
      const safeLimit = boundedInteger(limit, 50, 1, 100);
      const safeOffset = boundedInteger(offset, 0, 0, Number.MAX_SAFE_INTEGER);
      const [entries, { sessions }] = await Promise.all([catalog(runContext), listDev({ runContext })]);
      return { plugins: entries.slice(safeOffset, safeOffset + safeLimit), total: entries.length,
        limit: safeLimit, offset: safeOffset, devSessions: sessions };
    },
    async search({ query, limit, runContext = {} } = {}) {
      const text = String(query || "").trim();
      if (!text) throw new Error("pluginsManage search requires query");
      const entries = (await catalog(runContext)).filter(entry =>
        [entry.id, entry.name, entry.summary, entry.description].some(value => String(value || "").toLowerCase().includes(text.toLowerCase())));
      return { query: text, plugins: entries.slice(0, boundedInteger(limit, 20, 1, 100)), count: entries.length };
    },
    listDev,
    async startDev({ path, nodeId, runContext = {} } = {}) {
      if (!String(path || "").trim()) throw new Error("pluginsManage startDev requires path");
      const binding = runContext.target?.resourceBindingId;
      return development.start(runContext, path, nodeId || (binding ? `adc:${binding}` : ""));
    },
    async stopDev({ devId, runContext = {} } = {}) {
      let current = await development.snapshot(runContext);
      const records = devId ? current.entries.filter(record => record.pluginId === devId) : current.entries;
      if (devId && !records.length) throw new Error(`Development plugin not found: ${devId}`);
      const stopped = [];
      for (const record of records) {
        if (record.nodeId.startsWith("adc:"))
          await development.sourceOperation(runContext, record.pluginId, "watch-stop");
        current = await development.remove(runContext, record.pluginId, current.revision);
        stopped.push(record.pluginId);
      }
      return { stopped };
    }
  });
}
