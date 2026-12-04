import { workbenchAdcConnection } from "./workbench-adc-connection.mjs";

const callbacks = new WeakMap();

/** Complete ADC login after the account gate, independently of optional plugins. */
export function finishWorkbenchAdcOAuthCallback(zion = window.zion) {
  if (callbacks.has(zion)) return callbacks.get(zion);
  const callback = new URL(location.href);
  const state = callback.searchParams.get("state");
  if (!state?.startsWith("adc_")) return Promise.resolve(false);
  const code = callback.searchParams.get("code");
  const error = callback.searchParams.get("error");
  for (const name of ["code", "state", "error", "error_description", "iss"])
    callback.searchParams.delete(name);
  history.replaceState(history.state, "", callback.href);
  const completion = Promise.resolve().then(async () => {
    try {
      if (error === "access_denied") throw new Error("ADC 授权已取消，请重新登录。");
      if (error || !code) throw new Error("ADC 登录未完成，请重新连接。");
      const result = await workbenchAdcConnection(zion).finish(code, state);
      if (!result.connected) throw new Error("ADC 登录未完成，请重新连接。");
      return true;
    } catch (error) {
      zion.notification?.error?.(error?.message || "ADC 登录失败，请重新连接。");
      return false;
    }
  });
  callbacks.set(zion, completion);
  return completion;
}
