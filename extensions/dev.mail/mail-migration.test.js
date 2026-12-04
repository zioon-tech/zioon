import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const fixture = vi.hoisted(() => ({ account: null }));
vi.mock("../../packages/account-ui/src/client", () => ({ currentAccountSession: () => fixture.account }));
vi.mock("../../src/runtime/workbench-space.ts", () => ({
  workbenchStorage: { getItem: key => localStorage.getItem(key),
    setItem: (key, value) => localStorage.setItem(key, value), removeItem: key => localStorage.removeItem(key) }
}));
vi.mock("../../src/runtime/workbench-runtime-config.ts", () => ({
  readWorkbenchRuntimeConfig: () => ({ baseUrl: location.origin })
}));
import { loadMailSettings, saveMailSettings, legacyMailSnapshot, readLegacyMailSettings } from "./mail-settings-store.js";
import { installMailConfigPanel } from "./mail-config.js";

const actor = id => ({ user: { id }, space: { id: `space:${id}`, kind: "personal" }, sessionId: `session:${id}` });
const response = (value, status = 200) => ({ ok: status === 200, status, json: async () => value });
beforeEach(() => {
  localStorage.clear(); fixture.account = actor("alice");
  localStorage.setItem("zion.mail.smtp.host", "smtp.fixture.test");
  localStorage.setItem("zion.mail.smtp.password", "browser-fixture-secret");
});
afterEach(() => { vi.unstubAllGlobals(); document.body.replaceChildren(); });

describe("explicit browser mail configuration migration", () => {
  it("retains legacy data after a policy sync failure and retries using the committed revision", async () => {
    const snapshot = legacyMailSnapshot();
    const fetchImpl = vi.fn().mockResolvedValueOnce(response({ revision: 1, policyUpdated: false, warning: "请重试" }))
      .mockResolvedValueOnce(response({ revision: 2, policyUpdated: true }));
    vi.stubGlobal("fetch", fetchImpl);
    const partial = await saveMailSettings({ revision: 0 }, { legacySnapshot: snapshot });
    expect(partial.revision).toBe(1);
    expect(localStorage.getItem("zion.mail.smtp.password")).toBe("browser-fixture-secret");
    await saveMailSettings({ revision: partial.revision }, { legacySnapshot: snapshot });
    expect(JSON.parse(fetchImpl.mock.calls[1][1].body).revision).toBe(1);
    expect(localStorage.getItem("zion.mail.smtp.password")).toBeNull();
  });

  it("keeps old data on a rejected save and removes it only after a successful explicit migration", async () => {
    const snapshot = legacyMailSnapshot(), draft = { ...readLegacyMailSettings(snapshot), revision: 0 };
    const fetchImpl = vi.fn().mockResolvedValueOnce(response({ error: "保存失败" }, 503))
      .mockResolvedValueOnce(response({ revision: 1, passwordConfigured: true }));
    vi.stubGlobal("fetch", fetchImpl);
    await expect(saveMailSettings(draft, { legacySnapshot: snapshot })).rejects.toThrow("保存失败");
    expect(localStorage.getItem("zion.mail.smtp.password")).toBe("browser-fixture-secret");
    await expect(saveMailSettings(draft, { legacySnapshot: snapshot })).resolves.toMatchObject({ revision: 1 });
    expect(localStorage.getItem("zion.mail.smtp.password")).toBeNull();
    expect(fetchImpl.mock.calls.every(([url]) => url === `${location.origin}/v1/mail/config`)).toBe(true);
    expect(draft.notifyAlways).toBe(false);
  });
  it("does not erase an old setting changed in another tab during migration", async () => {
    const snapshot = legacyMailSnapshot();
    localStorage.setItem("zion.mail.smtp.password", "newer-fixture-secret");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response({ revision: 1 })));
    await saveMailSettings({ revision: 0 }, { legacySnapshot: snapshot });
    expect(localStorage.getItem("zion.mail.smtp.password")).toBe("newer-fixture-secret");
  });
  it("rejects an in-flight response after an account switch and retains the migration source", async () => {
    const snapshot = legacyMailSnapshot();
    let finish;
    vi.stubGlobal("fetch", () => new Promise(resolve => { finish = resolve; }));
    const saving = saveMailSettings({ revision: 0 }, { legacySnapshot: snapshot });
    fixture.account = actor("bob"); finish(response({ revision: 1 }));
    await expect(saving).rejects.toThrow("账号已变化");
    expect(localStorage.getItem("zion.mail.smtp.password")).toBe("browser-fixture-secret");
  });
  it("loads the compact form without exposing old secrets, and clears drafts on close or account change", async () => {
    HTMLDialogElement.prototype.showModal = function () { this.setAttribute("open", ""); };
    HTMLDialogElement.prototype.close = function () { this.removeAttribute("open"); this.dispatchEvent(new Event("close")); };
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(response({ revision: 3, smtpHost: "smtp.current.test",
      smtpPort: 465, smtpUsername: "", recipients: [], passwordConfigured: true })));
    const panel = installMailConfigPanel();
    await panel.open();
    expect(document.querySelector('input[type="password"]').value).toBe("");
    expect(document.querySelector('input[type="password"]').placeholder).toContain("已保存");
    [...document.querySelectorAll("button")].find(button => button.textContent === "读取旧配置").click();
    expect(document.querySelector('input[type="password"]').value).toBe("browser-fixture-secret");
    fixture.account = actor("bob"); globalThis.dispatchEvent(new Event("zion-account-changed"));
    expect(document.querySelector('input[type="password"]').value).toBe("");
    expect(document.querySelector("dialog").open).toBe(false);
    panel.dispose();
  });
});
