import { currentAccountSession } from "../../../packages/account-ui/src/client";
import { createAdcWorkspaceBrowser } from "../../../src/runtime/adc-workspace-client.mjs";
import { runtimeBaseUrl } from "./api";

const identity = () => {
  const account = currentAccountSession();
  return `${account?.space.id || ""}:${account?.user.id || ""}`;
};
let browser: ReturnType<typeof createAdcWorkspaceBrowser> | undefined;
let key = "";
const pending = new Map<string, Promise<AdcWorkspaceMetadata>>();
export function mobileAdcWorkspace() {
  const next = identity();
  if (!browser || key !== next) {
    browser?.dispose();
    pending.clear();
    key = next;
    browser = createAdcWorkspaceBrowser({ runtimeBaseUrl, identity });
  }
  return browser;
}
export type AdcWorkspaceMetadata = {
  id: string; label: string; rootPath: string; resourceBindingId: string;
  generation: string; mode: "read-only" | "read-write";
};
export async function listAdcWorkspaces(): Promise<AdcWorkspaceMetadata[]> {
  const value = await mobileAdcWorkspace().api("/v1/adc-workspaces");
  return value.sessions || [];
}

export function openMobileAdcWorkspace(resourceBindingId: string, mode: "read-only" | "read-write") {
  const transport = mobileAdcWorkspace();
  const requestKey = JSON.stringify([key, resourceBindingId, mode]);
  if (pending.has(requestKey)) return pending.get(requestKey)!;
  const work = (async () => {
    const result = await transport.reuse(resourceBindingId, { mode, terminal: false })
      || await transport.open({ resourceBindingId, terminal: false, mode });
    transport.assert();
    return result.metadata as AdcWorkspaceMetadata;
  })();
  pending.set(requestKey, work);
  work.finally(() => { if (pending.get(requestKey) === work) pending.delete(requestKey); }).catch(() => {});
  return work;
}
