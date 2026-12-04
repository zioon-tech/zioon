import { describe, expect, it } from "vitest";
import {
  isKnownFileToolFailure,
  mergeContextFileResources,
  normalizeContextResourcePath,
  resolveContextFileResource
} from "../extensions/dev.tools/context-file-resources.js";
import {
  buildBiographyContextSummary,
  buildFileTreeModel,
  normalizeContextBiographyEvents,
  readCatalogBackedContextFile
} from "../extensions/dev.tools/context-panel.js";
import {
  createTerminalToolExecutionContext,
  getTerminalSessionRequirementError
} from "../extensions/dev.tools/terminal-tool-context.js";

const terminalSessions = [
  { id: "local-1", type: "local", cwd: "/Users/bytedance" },
  { id: "local-2", type: "local", cwd: "/Users/bytedance/Downloads/zion-next" }
];

function flatten(nodes, out = []) {
  for (const node of nodes || []) {
    out.push(node);
    flatten(node.children, out);
  }
  return out;
}

describe("context file resources", () => {
  it("resolves relative paths against the execution terminal cwd", () => {
    expect(normalizeContextResourcePath(".zion-next/skills/../skills/fenjue/SKILL.md", {
      sourceId: "terminal:local-1",
      terminalSessions
    })).toMatchObject({
      canonicalPath: "/Users/bytedance/.zion-next/skills/fenjue/SKILL.md",
      resolved: true
    });
  });

  it("renders one logical local tree for duplicate Local and Terminal observations", () => {
    const paths = [
      "/Users/bytedance/.zion-next/skills/fenjue/SKILL.md",
      "/Users/bytedance/.zion-next/skills-external/superpowers/skills/brainstorming/SKILL.md",
      "/Users/bytedance/Downloads/zion-next/.worktrees/memory-panel/docs/architecture/HARNESS-MEMORY-SYSTEM-DESIGN.md"
    ];
    const resources = mergeContextFileResources(paths.flatMap((path, index) => [
      { kind: "file", path, sourceId: "local", source: "link" },
      { kind: "file", path, sourceId: `terminal:local-${index % 2 + 1}`, source: "read" }
    ]), { terminalSessions });

    expect(resources).toHaveLength(paths.length);
    expect(resources.every((item) => item.deviceKey === "local")).toBe(true);
    expect(resources.every((item) => item.sourceIds.includes("local"))).toBe(true);

    const model = buildFileTreeModel(resources);
    const nodes = flatten(model.roots);
    expect(model.roots.some((node) => node.key.startsWith("device:"))).toBe(false);
    expect(nodes.filter((node) => node.fullPath === "/Users/bytedance/.zion-next")).toHaveLength(1);
    expect(nodes.filter((node) => node.kind === "file").map(node => node.fullPath).sort()).toEqual(paths.sort());
    expect(nodes.some(node => node.name.startsWith("Downloads/zion-next/"))).toBe(true);
  });

  it("keeps an SSH path separate from the same local path", () => {
    const resources = mergeContextFileResources([
      { kind: "file", path: "/workspace/config.json", sourceId: "local" },
      { kind: "file", path: "/workspace/config.json", sourceId: "terminal:ssh-1" }
    ], {
      terminalSessions: [
        { id: "ssh-1", type: "ssh", ssh_user: "dev", ssh_host: "example.com", ssh_port: 22, cwd: "/workspace" }
      ]
    });

    expect(resources).toHaveLength(2);
    expect(resources.map((item) => item.deviceKey).sort()).toEqual([
      "local",
      "ssh:dev@example.com:22"
    ]);
  });

  it("uses the execution-time cwd after the live terminal changes directory", () => {
    const resources = mergeContextFileResources([{
      kind: "file",
      path: "src/index.js",
      sourceId: "terminal:local-1",
      executionContext: {
        sourceId: "terminal:local-1",
        terminalSession: { id: "local-1", type: "local", cwd: "/old/workspace" }
      }
    }], {
      terminalSessions: [{ id: "local-1", type: "local", cwd: "/new/workspace" }]
    });

    expect(resources[0].path).toBe("/old/workspace/src/index.js");
  });

  it("reconciles the full relative path from a successful tool with one located observation", () => {
    const options = { adcWorkspaces: [{ id: "w", resourceBindingId: "b", rootPath: "/private/tmp/workspace" }] };
    const inputs = [
      { path: "adc-acceptance/input/orders.csv", source: "read" },
      { path: "/private/tmp/workspace/adc-acceptance/input/orders.csv", sourceId: "adc:w" }
    ];
    for (const items of [inputs, [...inputs].reverse()]) {
      const resources = mergeContextFileResources(items, options);
      expect(resources).toHaveLength(1);
      expect(resources[0]).toMatchObject({
        path: inputs[1].path, sourceId: "adc:w", sourceExplicit: true, pathResolved: true, deviceKey: "adc:b"
      });
      expect(resources[0].observedPaths).toContain(inputs[0].path);
      expect(resolveContextFileResource(inputs[0], resources, options).path).toBe(inputs[1].path);
      expect(mergeContextFileResources(resources, options)).toEqual(resources);
    }
  });

  it("leaves a relative path unlocated when different devices contain the same suffix", () => {
    const options = { adcWorkspaces: [
      { id: "a", resourceBindingId: "a", rootPath: "/one" },
      { id: "b", resourceBindingId: "b", rootPath: "/two" }
    ] };
    const query = { path: "src/note.txt" };
    const peers = [
      { path: "/one/src/note.txt", sourceId: "adc:a" },
      { path: "/two/src/note.txt", sourceId: "adc:b" }
    ];
    expect(mergeContextFileResources([query, ...peers], options)).toHaveLength(3);
    expect(resolveContextFileResource(query, peers, options)).toMatchObject({ pathResolved: false, sourceExplicit: false });
  });

  it("uses an exact recorded relative alias before a different full suffix", () => {
    const resources = mergeContextFileResources([
      { path: "src/note.txt" },
      { path: "/one/src/note.txt", sourceId: "adc:a", observedPaths: ["src/note.txt"] },
      { path: "/two/src/note.txt", sourceId: "adc:b" }
    ]);
    expect(resources).toHaveLength(2);
    expect(resources.find(item => item.sourceId === "adc:a").sourceIds).toContain("local");
  });

  it("does not infer a file location from a basename or an explicit browser source", () => {
    const peers = [{ path: "/one/src/note.txt", sourceId: "adc:a" }];
    expect(mergeContextFileResources([{ path: "note.txt" }, ...peers])).toHaveLength(2);
    expect(mergeContextFileResources([{ path: "src/note.txt", sourceId: "local" }, ...peers])).toHaveLength(2);
    expect(mergeContextFileResources([{ path: "src/note.txt", sourceId: "terminal:missing" }, ...peers])).toHaveLength(2);
  });

  it("prefers a live ADC workspace when the same file's terminal has closed", () => {
    const resources = mergeContextFileResources([
      { path: "/project/note.txt", executionContext: {
        sourceId: "terminal:closed", terminalSession: { id: "closed", provider: "adc", resourceBindingId: "b", cwd: "/project" }
      } },
      { path: "/project/note.txt", sourceId: "adc:w" }
    ], { adcWorkspaces: [{ id: "w", resourceBindingId: "b", rootPath: "/project" }] });
    expect(resources).toHaveLength(1);
    expect(resources[0].sourceId).toBe("adc:w");
    expect(resources[0].sourceIds).toContain("terminal:closed");
  });

  it("resolves an ADC directory without any terminal or open file connection", () => {
    const resources = mergeContextFileResources([{ path: "src/note.txt", executionContext: {
      provider: "adc", sourceId: "adc-binding:b"
    } }], { adcDirectories: [{ id: "directory", resourceBindingId: "b", rootPath: "/project" }] });
    expect(resources[0]).toMatchObject({ path: "/project/src/note.txt", deviceKey: "adc:b", pathResolved: true });
  });

  it("retains a proven ADC binding after its original terminal or file session has closed", () => {
    for (const sourceId of ["terminal:closed", "adc:expired"]) {
      expect(mergeContextFileResources([{ path: "/project/note.txt", sourceId, deviceKey: "adc:b",
        pathResolved: true, rootPath: "/project" }])[0])
        .toMatchObject({ sourceId: "adc-binding:b", deviceKey: "adc:b", path: "/project/note.txt" });
    }
  });

  it("anchors files at their workspace and excludes folder observations from file counts", () => {
    const resources = mergeContextFileResources([
      { kind: "folder", path: "/private/tmp/workspace" },
      { path: "/private/tmp/workspace/project/input/orders.csv" },
      { path: "/private/tmp/workspace/project/notes.md" }
    ].map(item => ({ ...item, sourceId: "adc:w" })), {
      adcWorkspaces: [{ id: "w", resourceBindingId: "b", rootPath: "/private/tmp/workspace" }]
    });
    const model = buildFileTreeModel(resources);
    expect(model.roots).toHaveLength(1);
    expect(model.roots[0]).toMatchObject({ name: "workspace", fullPath: "/private/tmp/workspace", count: 2 });
    const nodes = flatten(model.roots);
    expect(nodes.filter(node => node.fullPath === "/private/tmp/workspace")).toHaveLength(1);
    expect(nodes.some(node => node.name === "private" || node.name === "tmp")).toBe(false);
    expect(nodes.filter(node => node.kind === "file")).toHaveLength(2);
  });

  it("filters failed file operations before they enter Context", () => {
    expect(isKnownFileToolFailure("HTTP 404: file not found")).toBe(true);
    expect(isKnownFileToolFailure("Read error: ENOENT: no such file")).toBe(true);
    expect(isKnownFileToolFailure({ ok: false, error: "permission denied" })).toBe(true);
    expect(isKnownFileToolFailure("// File: /tmp/errors.txt (1-1)\n     1 | ENOENT is documented here")).toBe(false);
  });

  it("opens Runtime-cached skill files from the catalog snapshot", () => {
    const path = "/srv/zion-plugin-data/plugins/dev.skills/cache/example/SKILL.md";
    expect(readCatalogBackedContextFile(path, [{
      id: "example",
      runtimeFile: path,
      body: "# Example\nCached instructions"
    }])).toEqual({
      kind: "text",
      content: "# Example\nCached instructions",
      size: 29
    });
  });

  it("requires an explicit terminal session before creating execution context", () => {
    expect(getTerminalSessionRequirementError("read", { path: "README.md" }, terminalSessions)).toContain("Missing session_id");
    expect(getTerminalSessionRequirementError("read", {
      path: "README.md",
      session_id: "local-1"
    }, terminalSessions)).toBe("");
    expect(getTerminalSessionRequirementError("Bash", {
      command: "pwd",
      session_id: "local"
    }, terminalSessions)).toContain("terminal session type");
    expect(getTerminalSessionRequirementError("Bash", {
      command: "pwd",
      session_id: "machine:local"
    }, terminalSessions)).toContain("is a machine_id");
    expect(getTerminalSessionRequirementError("Bash", {
      command: "pwd",
      session_id: "missing-session"
    }, terminalSessions)).toContain("Unknown session_id");
    expect(getTerminalSessionRequirementError("fsRead", { path: "README.md" })).toBe("");
    expect(createTerminalToolExecutionContext({
      path: "README.md",
      session_id: "local-1"
    }, terminalSessions)).toMatchObject({
      sourceId: "terminal:local-1",
      terminalSession: { id: "local-1", type: "local", cwd: "/Users/bytedance" }
    });
  });

    it("normalizes biography events for the context panel", () => {
      const events = normalizeContextBiographyEvents([
        {
          id: "session-1:run-2:0",
          at: "2026-08-12T10:10:00.000Z",
          kind: "lesson",
          summary: "成本大头是 review 输出 tokens",
          project: "Script Gen",
          topics: ["Cost", "model_usage"],
          confirmed: false,
          sessionId: "session-1",
          runId: "run-2"
        },
        {
          id: "session-1:run-1:0",
          at: "2026-08-12T10:00:00.000Z",
          kind: "outcome",
          summary: "完成 14 分钟视频成本估算",
          project: "script-gen",
          topics: ["cost"],
          confirmed: true,
          sessionId: "session-1",
          runId: "run-1"
        },
        { id: "invalid", kind: "chat", summary: "普通聊天" }
      ]);

      expect(events).toHaveLength(2);
      expect(events[0]).toMatchObject({
        kind: "lesson",
        project: "script-gen",
        topics: ["cost", "model-usage"]
      });
      expect(events[1]).toMatchObject({ confirmed: true });

      const summary = buildBiographyContextSummary(events);
      expect(summary.total).toBe(2);
      expect(summary.confirmed).toBe(1);
      expect(summary.projects.has("script-gen")).toBe(true);
      expect(summary.kinds).toMatchObject({ lesson: 1, outcome: 1 });
    });
});
