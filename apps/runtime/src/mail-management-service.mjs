import { CancellationController } from "../../../packages/runtime/dist/index.js";

export function createMailManagementPluginService({ interactionProfiles, mailService, getBroker }) {
  return Object.freeze({
    async notifyRun(run, notifyOnce = false) {
      if (run.status !== "completed" || !run.policy?.allowedTools?.includes("sendMail")) return false;
      const config = await mailService.get(run);
      const profile = interactionProfiles.get(run.request?.interactionProfileId || "interactive.default");
      const preferences = profile?.metadata?.mail || config;
      const recipient = preferences.defaultRecipient || config.defaultRecipient;
      if (!config.configured || !recipient || !preferences.notifyAlways && !notifyOnce) return false;
      const allowed = run.policy.allowedRecipients || [];
      if (!allowed.includes("*") && !allowed.map(v => v.toLowerCase()).includes(recipient)) return false;
      const result = await getBroker().invoke({
        ...run.request, runId: run.runId, attemptId: run.attemptId, sessionId: run.sessionId,
        principal: run.principal, policy: run.policy,
        invocationId: `${run.runId}:mail-notification`,
        toolCall: { id: `${run.runId}:mail-notification`, name: "sendMail", arguments: {
          to: [recipient], subject: `[Zioon] ${String(run.title || "任务完成").replace(/[\r\n\0]/g, " ").slice(0, 200)}`,
          body: String(run.output || "任务已完成。").slice(0, 16000)
        } }
      }, new CancellationController().signal);
      return result.ok === true;
    },
    getProfile(profileId) {
      return interactionProfiles.get(String(profileId || ""));
    },
    patchProfile(profileId, patch = {}) {
      return interactionProfiles.patch(String(profileId || ""), patch);
    }
  });
}
