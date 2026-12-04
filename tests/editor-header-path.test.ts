import { describe, expect, it, vi } from "vitest";
import { mountEditorHeaderPathNavigation, renderEditorHeaderPath } from "../src/ui/editor-header";

function createPath(parts: string[]) {
  const path = document.createElement("div");
  path.className = "zion-editor-session-path";
  renderEditorHeaderPath(path, parts);
  const open = vi.fn();
  mountEditorHeaderPathNavigation(path, open);
  return { path, open };
}

describe("editor header path", () => {
  it("preserves slashes in folder and session titles and exposes the full path", () => {
    const { path } = createPath(["Team / planning", "2026", "Review / next step"]);
    expect(Array.from(path.querySelectorAll(".zion-editor-session-path-parent"), el => el.textContent))
      .toEqual(["Team / planning", "2026"]);
    expect(path.querySelector(".zion-editor-session-path-current")?.textContent).toBe("Review / next step");
    expect(path.title).toBe("Team / planning / 2026 / Review / next step");
    expect(path.getAttribute("aria-label")).toContain(path.title);
    renderEditorHeaderPath(path, ["<new title>"]);
    expect(path.querySelector(".zion-editor-session-path-parents")).toBeNull();
    expect(path.querySelector(".zion-editor-session-path-current")?.textContent).toBe("<new title>");
    expect(path.title).toBe("<new title>");
  });

  it("keeps the nearest folders visible in deep paths without adding navigation targets", () => {
    const { path, open } = createPath(["Company", "Team / planning", "2026", "Design", "Current"]);
    expect(Array.from(path.querySelectorAll(".zion-editor-session-path-parent"), el => el.textContent))
      .toEqual(["2026", "Design"]);
    expect(path.querySelector<HTMLElement>(".zion-editor-session-path-collapsed")?.title).toBe("Company / Team / planning");
    expect(path.title).toBe("Company / Team / planning / 2026 / Design / Current");
    path.querySelector<HTMLElement>(".zion-editor-session-path-parent")!.click();
    expect(open).toHaveBeenCalledOnce();
    expect(path.querySelectorAll("button, [tabindex]")).toHaveLength(0);
  });

  it("retains the rendered path when unrelated metadata updates leave its titles unchanged", () => {
    const { path } = createPath(["Folder", "Current"]);
    const content = path.firstElementChild;
    renderEditorHeaderPath(path, ["Folder", "Current"]);
    expect(path.firstElementChild).toBe(content);
    renderEditorHeaderPath(path, ["Folder", "Renamed"]);
    expect(path.firstElementChild).not.toBe(content);
    expect(path.querySelector(".zion-editor-session-path-current")?.textContent).toBe("Renamed");
  });

  it("opens the session list from click, Enter and Space", () => {
    const { path, open } = createPath(["Current"]);
    expect(path.getAttribute("role")).toBe("button");
    expect(path.tabIndex).toBe(0);
    path.querySelector<HTMLElement>(".zion-editor-session-path-current")!.click();
    for (const key of ["Enter", " "]) {
      const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
      path.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(true);
    }
    expect(open).toHaveBeenCalledTimes(3);
  });

  it("leaves rename input keys alone and disables navigation when no tab is active", () => {
    const { path, open } = createPath(["Current"]);
    path.classList.add("is-renaming");
    const input = document.createElement("input");
    path.replaceChildren(input);
    input.click();
    for (const key of ["Enter", " "]) {
      const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
      input.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(false);
    }
    expect(open).not.toHaveBeenCalled();
    path.classList.remove("is-renaming");
    renderEditorHeaderPath(path, []);
    expect(path.tabIndex).toBe(-1);
    expect(path.title).toBe("");
    path.click();
    path.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    expect(open).not.toHaveBeenCalled();
  });
});
