import { createExtensionsClient } from "../../packages/runtime-client/src/extensions.mjs";
import { createPluginDevelopmentClient } from "../../packages/runtime-client/src/plugin-development.mjs";

/** One account API for UI and browser tool consumers; no device URL settings. */
export function createDevelopmentController({ baseUrl, manager, refresh = async () => {}, fetchImpl }) {
  const options = { baseUrl, credentials: "include", ...(fetchImpl ? { fetchImpl } : {}) };
  const client = createPluginDevelopmentClient(options);
  const transport = createExtensionsClient(options);
  return Object.freeze({
    list: () => client.snapshot(),
    async resources() {
      const value = await transport.request("execution-resources", { runtime: true });
      return (value.resources || []).filter(resource => resource.provider === "adc" && resource.state === "active");
    },
    legacySources() {
      return Object.entries(manager.listDevSessionRecords?.() || {}).map(([pluginId, record]) => ({ pluginId, ...record }));
    },
    async start(directory, nodeId) {
      if (!/^adc:erb_[a-f0-9]{32}$/.test(nodeId || ""))
        throw new Error("请选择已连接设备的目录。");
      const result = await client.start(directory, nodeId);
      // A verified account build is the migration commit point. Failed reads
      // and builds leave browser records intact for another attempt.
      const old = manager.listDevSessionRecords?.()[result.source.pluginId];
      if (old?.dir === directory) manager.removeDevSessionRecord?.({ pluginId: result.source.pluginId });
      await refresh();
      return result;
    },
    async stop(pluginId) {
      const current = await client.snapshot();
      const records = pluginId ? current.entries.filter(record => record.pluginId === pluginId) : current.entries;
      if (pluginId && !records.length) throw new Error(`未找到开发插件：${pluginId}`);
      const stopped = [];
      for (const record of records) {
        // Snapshot-based ADC development has no long-running source watcher.
        // Unregistering remains possible while the source computer is offline.
        await client.stop(record.pluginId);
        stopped.push(record.pluginId);
      }
      await refresh();
      return { stopped };
    }
  });
}
