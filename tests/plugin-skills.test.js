import { describe, expect, it } from "vitest";
import {
  collectPluginSkillContributions,
  normalizePluginSkillPath
} from "../extensions/dev.skills/plugin-skills.js";

function plugin(overrides = {}) {
  return {
    id: "dev.identity",
    path: "/extensions/dev.identity",
    enabled: true,
    manifest: {
      zion: {
        id: "dev.identity",
        contributes: {
          skills: ["./skills/biography-memory"]
        }
      }
    },
    ...overrides
  };
}

describe("plugin skill contributions", () => {
  it("accepts only plugin-relative skill directories and namespaces ids", () => {
    expect(normalizePluginSkillPath("./skills/biography-memory")).toBe("skills/biography-memory");
    expect(normalizePluginSkillPath("../outside")).toBe("");
    expect(normalizePluginSkillPath("/absolute/path")).toBe("");

    const contributions = collectPluginSkillContributions([
      plugin(),
      plugin({
        id: "dev.remote",
        path: "https://plugins.example/dev.remote",
        manifest: {
          zion: {
            id: "dev.remote",
            contributes: { skills: ["skills/search"] }
          }
        }
      })
    ]);

    expect(contributions).toEqual(expect.arrayContaining([
      expect.objectContaining({
        id: "dev.identity/biography-memory",
        sourceFile: "/extensions/dev.identity/skills/biography-memory/SKILL.md"
      }),
      expect.objectContaining({
        id: "dev.remote/search",
        sourceFile: "https://plugins.example/dev.remote/skills/search/SKILL.md"
      })
    ]));
  });

});
