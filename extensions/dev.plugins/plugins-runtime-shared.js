export const PLUGINS_MANAGE_TOOL_NAME = "pluginsManage";

export const PLUGINS_MANAGE_RUNTIME_ACTIONS = Object.freeze([
  "list",
  "search",
  "listDev",
  "startDev",
  "stopDev"
]);

export function pluginsManageRuntimeToolDefinition() {
  return {
    name: PLUGINS_MANAGE_TOOL_NAME,
    description: [
      "Manage the account plugin catalog and registered development sources.",
      "Lists or searches Zioon packages; development source reads use an authorized ADC workspace.",
      "Workbench-local enable, disable, install, and uninstall state is not available headlessly."
    ].join(" "),
    inputSchema: {
      type: "object",
      properties: {
        action: {
          type: "string",
          enum: [...PLUGINS_MANAGE_RUNTIME_ACTIONS]
        },
        node_id: {
          type: "string",
          description: "Registered ADC workspace (adc:erb_…) for startDev, or the current Run resource."
        },
        query: {
          type: "string",
          description: "Search query for the search action."
        },
        limit: {
          type: "number",
          minimum: 1,
          maximum: 100
        },
        offset: {
          type: "number",
          minimum: 0
        },
        path: {
          type: "string",
          description: "Absolute plugin source directory for startDev."
        },
        devId: {
          type: "string",
          description: "Plugin ID from listDev for stopDev; omit to stop all registered sources."
        }
      },
      required: ["action"],
      additionalProperties: false
    }
  };
}
