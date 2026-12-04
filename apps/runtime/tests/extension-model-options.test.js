import { describe, expect, it } from "vitest";
import { AccountExtensionModelEngine } from "../src/marketplace/model-engine.mjs";

describe("extension request options", () => {
  const engine = new AccountExtensionModelEngine({ engine: { id: "fixture" } });
  it("keeps explicit options when an older Provider omits capability metadata", () => {
    expect(engine.modelOptions({ model: {} }, {
      modelOptions: { thinkingMode: "on", thinkingEffort: "medium" }
    })).toEqual({ thinkingMode: "on", thinkingEffort: "medium" });
  });
  it("uses saved account settings over the per-Run defaults", () => {
    expect(engine.modelOptions({ model: {}, settings: { thinkingMode: "off" } }, {
      modelOptions: { thinkingMode: "on", thinkingEffort: "medium" }
    })).toEqual({ thinkingMode: "off", thinkingEffort: "medium" });
  });
});
