import { workbenchStorage as localStorage, currentWorkbenchSpace } from "../../src/runtime/workbench-space.ts";
/* global CSS, atob */
import { adcRelativePath, createAdcFileProvider } from "../../src/runtime/adc-file-provider.mjs";
import { readTerminalServiceBaseUrl } from "../dev.terminal-manager/terminal-service.js";
import { workbenchAdcWorkspace, openAdcWorkspace } from "../../src/runtime/workbench-adc-workspace.mjs";
import { workbenchAdcConnection } from "../../src/runtime/workbench-adc-connection.mjs";
import { adcFileReferencePath, resolveAdcFileBinding } from "../../src/runtime/adc-file-source-identity.mjs";
import { filePreviews, invalidateFilePreviews, openFilePreview } from "./file-preview.js";
import { createSandboxFileProvider, sandboxFileApi } from "../../src/runtime/sandbox-file-provider.mjs";
import { fileReferencePath, fileReferenceSource, sandboxFileReference } from "../../packages/runtime-client/src/file-reference.mjs";
import { createPreviewReader, filePreviewFormat, readPreviewFile, previewStream } from "../../src/runtime/file-preview-source.mjs";
import { terminalPreviewCommand } from "./terminal-preview-commands.mjs";
import { parseTerminalReference } from "../../packages/node-protocol/src/resource-references.mjs";
export { createFilesCodeEditor, createFilesCodeViewer, createFilesMarkdownPreview, isMarkdownTab, shouldShowMarkdownPreview } from "./file-content.js";
const adcProviders = new Map();
const sandboxProviders = new Map();
let sandboxDiscovery;
async function ensureSandboxFileSource(source = "", reference) {
  const scope = JSON.stringify(currentWorkbenchSpace());
  const known = window.zion?.state?.get?.("sandbox.files.workspace");
  let metadata = known?.scope === scope ? known : null;
  if (!metadata) {
    if (!sandboxDiscovery || sandboxDiscovery.scope !== scope) {
      const promise = sandboxFileApi("workspace").then(value => {
        if (scope !== JSON.stringify(currentWorkbenchSpace())) throw new Error("账户或工作区已切换。");
        if (!fileReferenceSource(sandboxFileReference(value, "/workspace"))) throw new Error("云工作区来源返回无效。");
        const entry = { ...value, scope };
        window.zion?.state?.set?.("sandbox.files.workspace", entry);
        return entry;
      }).finally(() => { if (sandboxDiscovery?.promise === promise) sandboxDiscovery = null; });
      sandboxDiscovery = { scope, promise };
    }
    metadata = await sandboxDiscovery.promise;
  }
  const identity = fileReferenceSource(sandboxFileReference(metadata, "/workspace"));
  if ((source && source !== identity) || (reference && (reference.accountId !== metadata.accountId
    || reference.workspaceId !== metadata.workspaceId))) throw new Error("文件原账户或工作区已变化，请从原工作区打开。");
  if (!sandboxProviders.has(identity) || sandboxProviders.get(identity).scope !== scope) {
    sandboxProviders.get(identity)?.provider.dispose();
    sandboxProviders.set(identity, { scope, provider: createSandboxFileProvider(metadata, {
      assert() { if (scope !== JSON.stringify(currentWorkbenchSpace())) throw new Error("账户或工作区已切换。"); }
    }) });
  }
  return identity;
}
const adcFileViews = new Set();
let syncingAdcFiles = false;

function syncAdcFileProviders() {
  if (syncingAdcFiles) return;
  syncingAdcFiles = true;
  try {
    const available = new Set((window.zion?.state?.get?.("adc.workspaces") || []).map(s => s.id));
    const used = new Set();
    for (const view of adcFileViews) {
      const id = adcSessionForSource(view());
      if (id) used.add(id);
    }
    invalidateFilePreviews(available);
    for (const record of filePreviews.values()) {
      if (record.node.provider === "adc" && !record.connectionClosed) used.add(record.node.workspaceSessionId);
    }
    for (const [id, entry] of adcProviders) {
      if (!available.has(id) || !used.has(id)) {
        entry.provider.dispose(); adcProviders.delete(id);
      }
    }
  } finally { syncingAdcFiles = false; }
}

export const FILES_VIEW_ID = "dev.tools.files";

const I18N_NS = "dev.tools";
const LS_EXPANDED = "zion.devTools.files.expanded";
const LS_SORT = "zion.devTools.files.sort";
const LS_SOURCE = "zion.devTools.files.source";
const LS_ADC_FOLDERS = "zion.devTools.files.adcFolders.";
const LS_TREE_CACHE_PREFIX = "zion.devTools.files.treeCache.";
const MAX_TEXT_PREVIEW_BYTES = 1024 * 1024;
const MAX_IMAGE_PREVIEW_BYTES = 20 * 1024 * 1024;
const MAX_PDF_PREVIEW_BYTES = 20 * 1024 * 1024;
const MAX_HTML_PREVIEW_BYTES = 10 * 1024 * 1024;
const TERMINAL_READ_CHUNK_BYTES = 12 * 1024;
const SORT_OPTIONS = ["name", "modified", "size"];
const PREFETCH_MAX_DIRS_PER_BATCH = 8;
const PREFETCH_MAX_CONCURRENCY = 2;
const PREFETCH_DEPTH = 1;
const TREE_CACHE_MAX_DIRS = 120;
const TERMINAL_LIST_PAGE_SIZE = 120;
const terminalHomeCache = new Map();

let pendingRevealCommandPayload = null;
const TREE_CACHE_MAX_CHILDREN_PER_DIR = 400;

function createPanelIcon(codiconName, className) {
  const span = document.createElement("span");
  span.className = className || "";
  span.setAttribute("aria-hidden", "true");
  const name = String(codiconName || "").replace(/^codicon-/, "");
  if (!name) return span;
  try {
    const icon = window.zionIcons?.createFromCodicon?.(name);
    if (icon) {
      span.appendChild(icon);
      return span;
    }
  } catch {}
  span.className = `${className || ""} codicon codicon-${name}`.trim();
  return span;
}

function setPanelIcon(target, codiconName) {
  target.textContent = "";
  target.appendChild(createPanelIcon(codiconName, ""));
}

const IGNORE_NAMES = new Set([
  ".git",
  ".hg",
  ".svn",
  "node_modules",
  "dist",
  "build",
  ".next",
  ".turbo",
  ".cache",
  "coverage"
]);

export function registerFilesPanel(ctx) {
  const disposables = [];
  const initialWorkspaces = window.zion?.state?.get?.("adc.workspaces");
  void ensureSandboxFileSource().catch(() => {});
  disposables.push(window.zion.commands.registerCommand("tools.files.listSources", async () => {
    await ensureSandboxFileSource().catch(() => {});
    return buildSourceOptions();
  }));
  disposables.push(window.zion.state.onDidChange("adc.workspaces", syncAdcFileProviders));
  disposables.push(window.zion.events.on("dev.tools.filePreview/changed", syncAdcFileProviders));
  void Promise.resolve().then(() => workbenchAdcWorkspace().api("/v1/adc-workspaces")).then(value => {
    if (window.zion?.state?.get?.("adc.workspaces") === initialWorkspaces)
      window.zion?.state?.set?.("adc.workspaces", value.sessions || []);
  }).catch(() => {});

  const openCommand = window.zion.commands.registerCommand("tools.openFiles", () => {
    try { window.zion.auxiliaryBar?.setWidth?.(Math.max(360, window.zion.state?.get?.("ui.auxiliaryBar.width") || 0)); } catch {}
    try { window.zion.auxiliaryBar?.activateView?.(FILES_VIEW_ID); } catch {}
  });
  disposables.push(openCommand);

  const addFolderCommand = window.zion.commands.registerCommand("tools.files.addFolder", async () => {
    try { window.zion.auxiliaryBar?.setWidth?.(Math.max(360, window.zion.state?.get?.("ui.auxiliaryBar.width") || 0)); } catch {}
    try { window.zion.auxiliaryBar?.activateView?.(FILES_VIEW_ID); } catch {}
    await window.zion.commands?.executeCommand?.("fs.addFolder");
  });
  disposables.push(addFolderCommand);

  const addFolderSourceCommand = window.zion.commands.registerCommand("tools.files.addFolderSource", async (payload = {}) => {
    const path = typeof payload === "string" ? payload : payload?.path;
    const sourceId = typeof payload === "object" ? payload?.sourceId : "";
    const rawPath = normalizeRevealPath(path);
    if (!rawPath) return false;
    try { window.zion.auxiliaryBar?.setWidth?.(Math.max(360, window.zion.state?.get?.("ui.auxiliaryBar.width") || 0)); } catch {}
    try { window.zion.auxiliaryBar?.activateView?.(FILES_VIEW_ID); } catch {}
    const resolved = await ensureDirectorySourceForPath(rawPath, sourceId, payload);
    if (!resolved) return false;
    const metadata = adcMetadataForSource(resolved);
    if (metadata) {
      adcRelativePath(metadata.rootPath, rawPath);
      const folders = loadAdcFolders(metadata);
      if (!folders.includes(rawPath)) {
        localStorage.setItem(adcFoldersKey(metadata), JSON.stringify([...folders, rawPath]));
      }
    }
    saveSourceId(resolved);
    try { window.zion.events?.emit?.("dev.tools.files/sourceChanged", { sourceId: resolved }); } catch {}
    return resolved;
  });
  disposables.push(addFolderSourceCommand);

  const openFilesPickerCommand = window.zion.commands.registerCommand("tools.files.open", () => {
    try { window.zion.commands?.executeCommand?.("commandPalette.openFilesPicker"); } catch {}
  });
  disposables.push(openFilesPickerCommand);

  const openSourceCommand = window.zion.commands.registerCommand("tools.files.openSource", (nextSourceId) => {
    const resolved = resolveSourceId(nextSourceId);
    saveSourceId(resolved);
    try { window.zion.auxiliaryBar?.setWidth?.(Math.max(360, window.zion.state?.get?.("ui.auxiliaryBar.width") || 0)); } catch {}
    try { window.zion.auxiliaryBar?.activateView?.(FILES_VIEW_ID); } catch {}
    try { window.zion.events?.emit?.("dev.tools.files/sourceChanged", { sourceId: resolved }); } catch {}
  });
  disposables.push(openSourceCommand);

  const revealPathCommand = window.zion.commands.registerCommand("tools.files.revealPath", async (payload = {}) => {
    const path = normalizeRevealPath(typeof payload === "string" ? payload : payload?.path);
    if (!path) return false;
    const sourceId = typeof payload === "object" ? payload?.sourceId : "";
    const open = typeof payload === "object" ? payload?.open !== false : true;
    try { window.zion.auxiliaryBar?.setWidth?.(Math.max(360, window.zion.state?.get?.("ui.auxiliaryBar.width") || 0)); } catch {}
    try { window.zion.auxiliaryBar?.activateView?.(FILES_VIEW_ID); } catch {}
    try { window.zion.events?.emit?.("dev.tools.files/revealStatus", { message: t("files.revealPreparing", "Preparing project and locating file...") }); } catch {}
    const resolved = await ensureRevealSourceForPath(path, sourceId, payload);
    const metadata = adcMetadataForSource(resolved);
    if (metadata) adcRelativePath(metadata.rootPath, path);
    saveSourceId(resolved);
    const revealPayload = { path, sourceId: resolved, open };
    pendingRevealCommandPayload = revealPayload;
    try { window.zion.events?.emit?.("dev.tools.files/revealPath", revealPayload); } catch {}
    return true;
  });
  disposables.push(revealPathCommand);

  const viewDisposable = window.zion.auxiliaryBar?.registerView?.({
    id: FILES_VIEW_ID,
    pluginId: "dev.tools",
    title: "Files",
    titleKey: "dev.tools.files.title",
    icon: "$(folder)",
    order: 10,
    keepWhenActive: true,
    component: {
      render: (container) => createFilesPanel(container)
    }
  });
  if (viewDisposable) disposables.push(viewDisposable);

  const disposable = {
    dispose() {
      for (const d of disposables.splice(0)) {
        try { d?.dispose?.(); } catch {}
      }
      for (const entry of adcProviders.values()) entry.provider.dispose();
      adcProviders.clear();
      for (const entry of sandboxProviders.values()) entry.provider.dispose();
      sandboxProviders.clear();
    }
  };
  try { ctx?.subscriptions?.push?.(disposable); } catch {}
  return disposable;
}

function createFilesPanel(container) {
  const root = document.createElement("div");
  root.className = "zion-files-panel";
  container.appendChild(root);


  const expanded = loadExpanded();
  const dirCache = new Map();
  const dirPageState = new Map();
  const loadingKeys = new Set();
  const directoryLoads = new Map();
  const loadingMoreKeys = new Set();
  const loadingRenderTimers = new Map();
  const prefetchingKeys = new Set();
  const prefetchPromises = new Map();
  const prefetchQueue = [];
  const failedKeys = new Map();
  const pageFailedKeys = new Map();
  const disposables = [];

  let roots = [];
  let selectedKey = "";
  let sortBy = loadSort();
  let sourceId = loadSourceId();
  let disposed = false;
  let renderTimer = 0;
  let rootsLoading = false;
  let rootsError = "";
  let refreshSeq = 0;
  let prefetchSeq = 0;
  let prefetchTimer = 0;
  let activePrefetchCount = 0;
  let lastTerminalSessionIds = terminalSessionIdsSignature();
  let lastActiveTerminalSessionId = getActiveTerminalSessionId();
  let revealStatus = "";
  let hydratedFromTreeCache = false;
  disposables.push(window.zion.state.onDidChange("sandbox.files.workspace", () => scheduleRender()));
  let saveTreeCacheTimer = 0;
  let refreshExpandedTimer = 0;
  let contextMenuEl = null;
  let pendingReveal = null;
  const adcView = () => sourceId;
  adcFileViews.add(adcView);

  const scheduleRender = () => {
    if (disposed) return;
    if (renderTimer) window.cancelAnimationFrame(renderTimer);
    renderTimer = requestAnimationFrame(() => {
      renderTimer = 0;
      render();
    });
  };

  try { disposables.push(window.zion.state.onDidChange("fs.allowed", () => refreshRoots({ keepCache: true }))); } catch {}
  try { disposables.push(window.zion.state.onDidChange("adc.workspaces", () => refreshRoots({ keepCache: false }))); } catch {}
  try { disposables.push(window.zion.state.onDidChange("adc.directories", scheduleRender)); } catch {}
  try { disposables.push(window.zion.state.onDidChange("adc.fileBindingAliases", scheduleRender)); } catch {}
  try { disposables.push(window.zion.state.onDidChange("terminal.sessions", () => handleTerminalSessionsChanged())); } catch {}
  try { disposables.push(window.zion.state.onDidChange("terminal.activeSessionId", () => {
    const nextActive = getActiveTerminalSessionId();
    const changed = nextActive !== lastActiveTerminalSessionId;
    lastActiveTerminalSessionId = nextActive;
    if (sourceId === "terminal:active" && changed) refreshRoots({ keepCache: false, preserveSource: true });
    else scheduleRender();
  })); } catch {}
  try { disposables.push(window.zion.events.on("dev.tools.files/sourceChanged", (payload) => {
    const next = resolveSourceId(payload?.sourceId || "local");
    if (next === sourceId) {
      refreshRoots({ keepCache: false, preserveSource: true });
      return;
    }
    sourceId = next;
    selectedKey = "";
    refreshRoots({ keepCache: false, preserveSource: true });
  })); } catch {}
  try { disposables.push(window.zion.events.on("dev.tools.files/revealPath", async (payload) => {
    const rawPath = String(payload?.path || "").trim();
    if (!rawPath) return;
    pendingRevealCommandPayload = null;
    const nextSource = resolveSourceId(payload?.sourceId || sourceId);
    revealStatus = t("files.revealLoading", "Loading project and locating file...");
    pendingReveal = {
      path: stripLineSuffix(rawPath),
      sourceId: nextSource,
      open: payload?.open !== false
    };
    sourceId = nextSource;
    selectedKey = "";
    refreshRoots({ keepCache: false, preserveSource: true }).then(() => processPendingReveal());
  })); } catch {}
  try { disposables.push(window.zion.events.on("dev.tools.files/revealStatus", (payload) => {
    revealStatus = String(payload?.message || "").trim();
    scheduleRender();
  })); } catch {}
  try { disposables.push(window.zion.events.on("i18n/changed", scheduleRender)); } catch {}

  setTimeout(() => {
    if (disposed || !pendingRevealCommandPayload) return;
    const payload = pendingRevealCommandPayload;
    try { window.zion.events?.emit?.("dev.tools.files/revealPath", payload); } catch {}
  }, 0);

  hydratedFromTreeCache = hydrateTreeCache();
  refreshRoots({ keepCache: hydratedFromTreeCache, background: hydratedFromTreeCache });

  return {
    dispose() {

      disposed = true;
      adcFileViews.delete(adcView);
      syncAdcFileProviders();
      if (renderTimer) window.cancelAnimationFrame(renderTimer);
      for (const timer of loadingRenderTimers.values()) window.clearTimeout(timer);
      loadingRenderTimers.clear();
      if (prefetchTimer) window.clearTimeout(prefetchTimer);
      prefetchTimer = 0;
      if (saveTreeCacheTimer) window.clearTimeout(saveTreeCacheTimer);
      saveTreeCacheTimer = 0;
      if (refreshExpandedTimer) window.clearTimeout(refreshExpandedTimer);
      refreshExpandedTimer = 0;
      closeContextMenu();
      prefetchQueue.length = 0;
      prefetchingKeys.clear();
      prefetchPromises.clear();
      dirPageState.clear();
      loadingMoreKeys.clear();
      pageFailedKeys.clear();
      for (const d of disposables.splice(0)) {
        try { d?.dispose?.(); } catch {}
      }
      try { root.remove(); } catch {}
    }
  };

  async function refreshRoots(opts = {}) {
    const seq = ++refreshSeq;
    const background = !!opts.background && roots.length > 0;
    rootsLoading = !background;
    rootsError = "";
    sourceId = resolveFilesPanelSource(sourceId);
    syncAdcFileProviders();
    if (!opts.preserveSource) saveSourceId(sourceId);
    if (!opts.keepCache && !background) {
      dirCache.clear();
      dirPageState.clear();
      failedKeys.clear();
      pageFailedKeys.clear();
      loadingMoreKeys.clear();
      resetPrefetch();
    }
    if (!background) scheduleRender();
    try {
      if (sourceId.startsWith("sandbox:")) {
        await ensureSandboxFileSource(sourceId);
        if (seq !== refreshSeq || disposed) return;
      }
      if (sourceId.startsWith("adc-binding:")) {
        await ensureAdcFileSource(sourceId);
        if (seq !== refreshSeq || disposed) return;
      }
      const provider = getProvider(sourceId);
      const metadata = adcMetadataForSource(sourceId);
      let paths = metadata ? loadAdcFolders(metadata) : [];
      // Reveal may target a sibling of an explicitly added folder. Show the
      // authorized root for this operation without changing saved folders.
      if (pendingReveal && paths.length && !paths.some(path =>
        pendingReveal.path === path || pendingReveal.path.startsWith(`${path.replace(/\/$/, "")}/`))) paths = [];
      const nextRoots = await provider.listRoots({ paths });
      if (seq !== refreshSeq || disposed) return;
      roots = nextRoots;
      if (selectedKey && !roots.some((item) => isNodeWithinRootKey(selectedKey, item))) {
        selectedKey = "";
      }
      saveTreeCacheSoon();
      scheduleDirectoryPrefetch(roots, PREFETCH_DEPTH);
      refreshExpandedDirectoriesSoon();
    } catch (e) {
      if (seq !== refreshSeq || disposed) return;
      if (!background) roots = [];
      rootsError = e?.message || String(e || "");
    } finally {
      if (seq === refreshSeq && !disposed) {
        rootsLoading = false;
        scheduleRender();
        if (pendingReveal && !rootsError) void processPendingReveal();
      }
    }
  }

  function handleTerminalSessionsChanged() {
    const nextIds = terminalSessionIdsSignature();
    const structuralChange = nextIds !== lastTerminalSessionIds;
    lastTerminalSessionIds = nextIds;

    if (!sourceId.startsWith("terminal:")) {
      if (structuralChange) scheduleRender();
      return;
    }

    const concreteSessionId = getSourceConcreteSessionId(sourceId);
    const stillExists = !concreteSessionId || getTerminalSessions().some((session) => String(session?.id || "") === concreteSessionId);
    if (structuralChange || !stillExists) {
      refreshRoots({ keepCache: !structuralChange && stillExists, preserveSource: true });
      return;
    }

    // terminal.executeCommand syncs cwd back into terminal.sessions. That should not
    // reset or repaint the file tree while a directory expansion is in flight.
  }

  function hydrateTreeCache() {
    const snapshot = loadTreeCache(sourceId);
    if (!snapshot?.roots?.length) return false;
    roots = snapshot.roots.map(markCachedNode).filter(Boolean);
    dirCache.clear();
      dirPageState.clear();
      pageFailedKeys.clear();
      loadingMoreKeys.clear();
    for (const [key, children] of Object.entries(snapshot.dirs || {})) {
      if (!Array.isArray(children)) continue;
      dirCache.set(key, children.map(markCachedNode).filter(Boolean));
    }
    rootsError = "";
    rootsLoading = false;
    scheduleRender();
    return true;
  }

  function saveTreeCacheSoon() {
    if (disposed) return;
    if (saveTreeCacheTimer) window.clearTimeout(saveTreeCacheTimer);
    saveTreeCacheTimer = window.setTimeout(() => {
      saveTreeCacheTimer = 0;
      saveTreeCache(sourceId, roots, dirCache);
    }, 180);
  }

  function refreshExpandedDirectoriesSoon() {
    if (disposed || refreshExpandedTimer) return;
    refreshExpandedTimer = window.setTimeout(() => {
      refreshExpandedTimer = 0;
      refreshExpandedDirectories();
    }, 80);
  }

  async function refreshExpandedDirectories() {
    const provider = getProvider(sourceId);
    const queue = sortNodes(roots, sortBy).filter((node) => expanded.has(node.key));
    const seen = new Set();
    while (queue.length && !disposed) {
      const node = queue.shift();
      if (!node || node.kind !== "directory" || seen.has(node.key)) continue;
      seen.add(node.key);
      try {
        const hadMore = hasMoreDirectoryChildren(node);
        const page = await loadDirectoryChildren(node, provider, {
          offset: 0,
          limit: getDirectoryReloadLimit(node)
        });
        const children = page.children;
        const changed = !sameNodeList(dirCache.get(node.key), children);
        dirCache.set(node.key, children);
        updateDirectoryPageState(node, page);
        const pageStateChanged = hadMore !== hasMoreDirectoryChildren(node);
        failedKeys.delete(node.key);
        saveTreeCacheSoon();
        if (changed || pageStateChanged) {
          if (findRowByKey(node.key)) insertDirectoryChildren(node);
          else scheduleRender();
        }
        for (const child of sortNodes(children, sortBy)) {
          if (child.kind === "directory" && expanded.has(child.key)) queue.push(child);
        }
      } catch (e) {
        failedKeys.set(node.key, e?.message || String(e || ""));
        if (findRowByKey(node.key)) insertDirectoryChildren(node);
      }
    }
  }

  function render() {
    const previousScrollTop = root.querySelector(".zion-files-scroll")?.scrollTop || 0;

    const body = document.createElement("div");
    body.className = "zion-files-scroll";
    const mount = () => {
      const workspace = document.createElement("div");
      workspace.className = "zion-files-workspace";
      const explorer = document.createElement("div");
      explorer.className = "zion-files-explorer";
      explorer.append(renderSourceBar(), body);
      workspace.appendChild(explorer);
      root.replaceChildren(workspace);
    };
    const restoreScroll = () => {
      if (!previousScrollTop) return;
      requestAnimationFrame(() => {
        if (disposed || !body.isConnected) return;
        body.scrollTop = previousScrollTop;
      });
    };

    if (rootsError) {
      body.appendChild(renderEmptyState(
        t("files.errorTitle", "Unable to load files"),
        rootsError,
        [{ label: t("files.retry", "Retry"), action: () => refreshRoots() }]
      ));
      mount();
      restoreScroll();
      return;
    }

    if (rootsLoading && roots.length === 0) {
      body.appendChild(renderEmptyState(t("files.loading", "Loading files..."), "", []));
      mount();
      restoreScroll();
      return;
    }

    if (roots.length === 0) {
      const provider = getProvider(sourceId);
      body.appendChild(renderEmptyState(
        provider.emptyTitle(),
        provider.emptyDescription(),
        provider.emptyActions()
      ));
      mount();
      restoreScroll();
      return;
    }

    const tree = document.createElement("div");
    tree.className = "zion-files-tree";
    tree.setAttribute("role", "tree");
    body.appendChild(tree);

    for (const item of sortNodes(roots, sortBy)) {
      renderNode(tree, item, 0);
    }
    mount();
    restoreScroll();
  }

  function renderSourceBar() {
    const header = document.createElement("div");
    header.className = "zion-files-source-bar";
    const source = document.createElement("select");
    source.className = "zion-files-source-select";
    source.title = t("files.source", "Source");
    const selectedSource = resolveFilesPanelSource(sourceId);
    for (const option of buildSourceOptions()) {
      const opt = document.createElement("option");
      opt.value = option.id;
      opt.textContent = option.label;
      opt.title = option.title || option.label;
      opt.selected = option.id === selectedSource || option.sourceIds?.includes(selectedSource);
      source.appendChild(opt);
    }
    source.onchange = () => {
      sourceId = resolveSourceId(source.value || "local");
      saveSourceId(sourceId);
      selectedKey = "";
      refreshRoots({ keepCache: false, preserveSource: true });
    };

    header.appendChild(source);
    if (revealStatus) {
      const status = document.createElement("div");
      status.className = "zion-files-reveal-status";
      const spinner = createPanelIcon("loading", "zion-files-reveal-spinner");
      const text = document.createElement("span");
      text.textContent = revealStatus;
      status.appendChild(spinner);
      status.appendChild(text);
      header.appendChild(status);
    }
    return header;
  }

  function renderNode(parent, node, depth) {
    const isDirectory = node.kind === "directory";
    const isExpanded = expanded.has(node.key);
    const isLoading = loadingKeys.has(node.key);
    const error = failedKeys.get(node.key);

    const row = document.createElement("div");
    row.className = `zion-files-row${selectedKey === node.key ? " is-active" : ""}${isDirectory ? " is-directory" : " is-file"}`;
    row.setAttribute("role", "treeitem");
    row.setAttribute("aria-selected", selectedKey === node.key ? "true" : "false");
    if (isDirectory) row.setAttribute("aria-expanded", isExpanded ? "true" : "false");
    row.tabIndex = 0;
    row.dataset.key = node.key;
    row.dataset.depth = String(depth);
    row.style.setProperty("--depth", String(depth));
    row.title = node.displayPath || node.name;

    const main = document.createElement("button");
    main.type = "button";
    main.className = "zion-files-row-main";
    main.onclick = () => {
      if (node.kind === "file") openFile(node);
      else selectOrToggle(node);
    };
    main.ondblclick = (e) => {
      e.preventDefault();
      if (node.kind === "directory") toggleDirectory(node);
    };

    const chevron = createPanelIcon(isDirectory ? (isExpanded ? "chevron-down" : "chevron-right") : "", "zion-files-chevron");

    const icon = createPanelIcon(isDirectory ? (isExpanded ? "folder-opened" : "folder") : iconForFile(node.name), "zion-files-icon");

    const label = document.createElement("span");
    label.className = "zion-files-name";
    label.textContent = node.name;

    main.appendChild(chevron);
    main.appendChild(icon);
    main.appendChild(label);

    row.appendChild(main);
      row.appendChild(renderRowActionsMenu(node));
    row.oncontextmenu = (e) => {
      e.preventDefault();
      selectedKey = node.key;
      syncActiveRows();
      showContextMenu(node, e.clientX, e.clientY);
    };
    row.onkeydown = (e) => handleRowKey(e, node);
    parent.appendChild(row);

    if (error) {
      const errorRow = document.createElement("div");
      errorRow.className = "zion-files-message-row";
      errorRow.dataset.depth = String(depth + 1);
      errorRow.dataset.parentKey = node.key;
      errorRow.style.setProperty("--depth", String(depth + 1));
      errorRow.textContent = error;
      parent.appendChild(errorRow);
    }

    if (isDirectory && isExpanded) {
      if (isLoading) {
        const loading = document.createElement("div");
        loading.className = "zion-files-message-row";
        loading.dataset.depth = String(depth + 1);
        loading.dataset.parentKey = node.key;
        loading.style.setProperty("--depth", String(depth + 1));
        loading.textContent = t("files.loading", "Loading files...");
        parent.appendChild(loading);
      } else {
        if (!dirCache.has(node.key) && !failedKeys.has(node.key)) {
          ensureDirectoryLoaded(node, { incremental: true });
          const loading = document.createElement("div");
          loading.className = "zion-files-message-row";
          loading.dataset.depth = String(depth + 1);
          loading.dataset.parentKey = node.key;
          loading.style.setProperty("--depth", String(depth + 1));
          loading.textContent = t("files.loading", "Loading files...");
          parent.appendChild(loading);
          return;
        }
        const children = dirCache.get(node.key) || [];
        const hasMore = hasMoreDirectoryChildren(node);
        if (children.length === 0 && dirCache.has(node.key) && !hasMore && !loadingMoreKeys.has(node.key)) {
          const empty = document.createElement("div");
          empty.className = "zion-files-message-row";
          empty.dataset.depth = String(depth + 1);
          empty.dataset.parentKey = node.key;
          empty.style.setProperty("--depth", String(depth + 1));
          empty.textContent = t("files.emptyFolder", "Empty folder");
          parent.appendChild(empty);
        } else {
          renderDirectoryChildren(parent, node, depth + 1);
        }
      }
    }
  }

    function renderRowActionsMenu(node) {
      const details = document.createElement("details");
      details.className = "zion-files-actions-menu";
      details.onclick = (event) => event.stopPropagation();
      details.onkeydown = (event) => event.stopPropagation();

      const summary = document.createElement("summary");
      summary.className = "zion-files-actions-trigger";
      setPanelIcon(summary, "ellipsis");
      summary.title = t("files.moreActions", "More actions");
      summary.setAttribute("aria-label", t("files.moreActions", "More actions"));
      details.appendChild(summary);

      const popover = document.createElement("div");
      popover.className = "zion-files-actions-popover";
      if (node.kind === "file") {
        popover.appendChild(menuItem(t("files.open", "Open Preview"), () => { details.open = false; openFile(node); }));
      }
      popover.appendChild(menuItem(t("files.openInFolder", "Open in Folder"), () => { details.open = false; revealNodeInFolder(node); }));
      if (node.kind === "file") {
        popover.appendChild(menuItem(t("files.download", "Download"), () => { details.open = false; downloadFile(node); }));
      } else {
        popover.appendChild(menuItem(t("files.refreshFolder", "Refresh Folder"), () => { details.open = false; refreshDirectory(node); }));
        if (node.provider === "adc") popover.appendChild(menuItem("上传文件…", () => { details.open = false; uploadAdcFile(node); }));
      }
      popover.appendChild(menuItem(t("files.copyPath", "Copy Path"), () => { details.open = false; copyPath(node); }));
      details.appendChild(popover);
      return details;
    }

  function showContextMenu(node, x, y) {
    closeContextMenu();
    const popover = document.createElement("div");
    popover.className = "zion-files-actions-popover zion-files-context-popover";
    popover.appendChild(renderMenuMeta(node));
    if (node.kind === "file") {
      popover.appendChild(menuItem(t("files.open", "Open Preview"), () => { closeContextMenu(); openFile(node); }));
      popover.appendChild(menuItem(t("files.download", "Download"), () => { closeContextMenu(); downloadFile(node); }));
    } else {
      popover.appendChild(menuItem(t("files.refreshFolder", "Refresh Folder"), () => { closeContextMenu(); refreshDirectory(node); }));
      if (node.provider === "adc") popover.appendChild(menuItem("上传文件…", () => { closeContextMenu(); uploadAdcFile(node); }));
    }
      popover.appendChild(menuItem(t("files.openInFolder", "Open in Folder"), () => { closeContextMenu(); revealNodeInFolder(node); }));
    popover.appendChild(menuItem(t("files.copyPath", "Copy Path"), () => { closeContextMenu(); copyPath(node); }));
    popover.oncontextmenu = (event) => event.preventDefault();
    document.body.appendChild(popover);
    contextMenuEl = popover;
    positionContextMenu(popover, x, y);
    requestAnimationFrame(() => {
      if (contextMenuEl !== popover) return;
      window.addEventListener("pointerdown", handleContextMenuPointerDown, { capture: true });
      window.addEventListener("keydown", handleContextMenuKeydown, { capture: true });
    });
  }

  function positionContextMenu(popover, x, y) {
    const rect = popover.getBoundingClientRect();
    const margin = 6;
    const left = Math.max(margin, Math.min(x, window.innerWidth - rect.width - margin));
    const top = Math.max(margin, Math.min(y, window.innerHeight - rect.height - margin));
    popover.style.left = `${Math.round(left)}px`;
    popover.style.top = `${Math.round(top)}px`;
  }

  function closeContextMenu() {
    window.removeEventListener("pointerdown", handleContextMenuPointerDown, { capture: true });
    window.removeEventListener("keydown", handleContextMenuKeydown, { capture: true });
    try { contextMenuEl?.remove?.(); } catch {}
    contextMenuEl = null;
  }

  function handleContextMenuPointerDown(event) {
    if (contextMenuEl?.contains?.(event.target)) return;
    closeContextMenu();
  }

  function handleContextMenuKeydown(event) {
    if (event.key === "Escape") closeContextMenu();
  }

  function renderMenuMeta(node) {
    const block = document.createElement("div");
    block.className = "zion-files-context-meta";
    block.appendChild(renderMenuMetaRow(t("files.kind", "Kind"), node.kind === "directory" ? t("files.kindFolder", "Folder") : t("files.kindFile", "File")));
    if (node.kind === "file") {
      block.appendChild(renderMenuMetaRow(t("files.size", "Size"), typeof node.size === "number" ? formatBytes(node.size) : "-"));
      block.appendChild(renderMenuMetaRow(t("files.modified", "Modified"), node.modified ? formatDateTime(node.modified) : "-"));
    }
    const divider = document.createElement("div");
    divider.className = "zion-files-menu-divider";
    block.appendChild(divider);
    return block;
  }

  function renderMenuMetaRow(label, value) {
    const row = document.createElement("div");
    row.className = "zion-files-context-meta-row";
    const labelEl = document.createElement("span");
    labelEl.className = "zion-files-context-meta-label";
    labelEl.textContent = label;
    const valueEl = document.createElement("span");
    valueEl.className = "zion-files-context-meta-value";
    valueEl.textContent = value;
    row.appendChild(labelEl);
    row.appendChild(valueEl);
    return row;
  }

  function renderEmptyState(title, description, actions) {
    const empty = document.createElement("div");
    empty.className = "zion-files-empty";
    const titleEl = document.createElement("div");
    titleEl.className = "zion-files-empty-title";
    titleEl.textContent = title;
    empty.appendChild(titleEl);
    if (description) {
      const desc = document.createElement("div");
      desc.className = "zion-files-empty-description";
      desc.textContent = description;
      empty.appendChild(desc);
    }
    if (actions.length) {
      const row = document.createElement("div");
      row.className = "zion-files-empty-actions";
      for (const action of actions) {
        const btn = document.createElement("button");
        btn.className = "zion-files-action";
        btn.type = "button";
        btn.textContent = action.label;
        btn.onclick = action.action;
        row.appendChild(btn);
      }
      empty.appendChild(row);
    }
    return empty;
  }

  function selectOrToggle(node) {
    selectedKey = node.key;
    syncActiveRows();
    if (node.kind === "directory") toggleDirectory(node);
  }

  async function toggleDirectory(node) {
    if (expanded.has(node.key)) {
      expanded.delete(node.key);
      saveExpanded(expanded);
      updateDirectoryRowState(node, false);
      removeRenderedDescendants(node);
      return;
    }
    expanded.add(node.key);
    saveExpanded(expanded);
    updateDirectoryRowState(node, true);
    if (dirCache.has(node.key) || failedKeys.has(node.key)) {
      insertDirectoryChildren(node);
      revalidateDirectory(node);
      return;
    }
    await ensureDirectoryLoaded(node, { incremental: true });
  }

  function ensureDirectoryLoaded(node, opts = {}) {
    if (node.kind !== "directory" || dirCache.has(node.key)) return Promise.resolve();
    if (directoryLoads.has(node.key)) return directoryLoads.get(node.key);
    const work = loadDirectory(node, opts).finally(() => {
      if (directoryLoads.get(node.key) === work) directoryLoads.delete(node.key);
    });
    directoryLoads.set(node.key, work);
    return work;
  }

  async function loadDirectory(node, opts) {
    loadingKeys.add(node.key);
    failedKeys.delete(node.key);
    pageFailedKeys.delete(node.key);
    scheduleLoadingRender(node, !!opts.incremental);
    try {
      const provider = getProvider(node.sourceId || sourceId);
      const page = await loadDirectoryChildren(node, provider);
      const children = page.children;
      dirCache.set(node.key, children);
      updateDirectoryPageState(node, page);
      saveTreeCacheSoon();
      scheduleDirectoryPrefetch(children, PREFETCH_DEPTH);
    } catch (e) {
      failedKeys.set(node.key, e?.message || String(e || ""));
      dirCache.set(node.key, []);
      dirPageState.delete(node.key);
    } finally {
      clearLoadingRender(node.key);
      loadingKeys.delete(node.key);
      if (opts.incremental) insertDirectoryChildren(node);
      else scheduleRender();
    }
  }

  async function revalidateDirectory(node) {
    if (node.kind !== "directory" || loadingKeys.has(node.key)) return;
    loadingKeys.add(node.key);
    failedKeys.delete(node.key);
    pageFailedKeys.delete(node.key);
    try {
      const provider = getProvider(node.sourceId || sourceId);
      const hadMore = hasMoreDirectoryChildren(node);
      const page = await loadDirectoryChildren(node, provider, {
        offset: 0,
        limit: getDirectoryReloadLimit(node)
      });
      const children = page.children;
      const changed = !sameNodeList(dirCache.get(node.key), children);
      dirCache.set(node.key, children);
      updateDirectoryPageState(node, page);
      const pageStateChanged = hadMore !== hasMoreDirectoryChildren(node);
      saveTreeCacheSoon();
      scheduleDirectoryPrefetch(children, PREFETCH_DEPTH);
      if (expanded.has(node.key) && (changed || pageStateChanged)) {
        if (findRowByKey(node.key)) insertDirectoryChildren(node);
        else scheduleRender();
      }
    } catch (e) {
      failedKeys.set(node.key, e?.message || String(e || ""));
      if (expanded.has(node.key) && findRowByKey(node.key)) insertDirectoryChildren(node);
    } finally {
      loadingKeys.delete(node.key);
    }
  }

  function scheduleLoadingRender(node, incremental) {
    const key = node.key;
    if (loadingRenderTimers.has(key)) return;
    const timer = window.setTimeout(() => {
      loadingRenderTimers.delete(key);
      if (!loadingKeys.has(key)) return;
      if (incremental) insertDirectoryLoading(node);
      else scheduleRender();
    }, 140);
    loadingRenderTimers.set(key, timer);
  }

  function clearLoadingRender(key) {
    const timer = loadingRenderTimers.get(key);
    if (!timer) return;
    window.clearTimeout(timer);
    loadingRenderTimers.delete(key);
  }

  function getTreeEl() {
    return root.querySelector(".zion-files-tree");
  }

  function findRowByKey(key) {
    const tree = getTreeEl();
    if (!tree) return null;
    for (const row of tree.querySelectorAll(".zion-files-row")) {
      if (row.dataset.key === key) return row;
    }
    return null;
  }

  function rowDepth(row) {
    const n = Number(row?.dataset?.depth);
    return Number.isFinite(n) ? n : 0;
  }

  function syncActiveRows() {
    const tree = getTreeEl();
    if (!tree) return;
    for (const row of tree.querySelectorAll(".zion-files-row")) {
      const active = row.dataset.key === selectedKey;
      row.classList.toggle("is-active", active);
      row.setAttribute("aria-selected", active ? "true" : "false");
    }
  }

  function updateDirectoryRowState(node, isExpanded) {
    const row = findRowByKey(node.key);
    if (!row) return;
    row.setAttribute("aria-expanded", isExpanded ? "true" : "false");
    const chevron = row.querySelector(".zion-files-chevron");
    if (chevron) {
      setPanelIcon(chevron, isExpanded ? "chevron-down" : "chevron-right");
    }
    const icon = row.querySelector(".zion-files-icon");
    if (icon) {
      setPanelIcon(icon, isExpanded ? "folder-opened" : "folder");
    }
  }

  function removeRenderedDescendants(node) {
    const row = findRowByKey(node.key);
    if (!row) return;
    const depth = rowDepth(row);
    let next = row.nextElementSibling;
    while (next) {
      const nextDepth = Number(next.dataset?.depth);
      if (!Number.isFinite(nextDepth) || nextDepth <= depth) break;
      const remove = next;
      next = next.nextElementSibling;
      remove.remove();
    }
  }

  function insertDirectoryLoading(node) {
    if (!expanded.has(node.key)) return;
    const row = findRowByKey(node.key);
    if (!row) return;
    removeRenderedDescendants(node);
    row.after(renderMessageRow(node, t("files.loading", "Loading files...")));
  }

  function insertDirectoryChildren(node) {
    if (!expanded.has(node.key)) return;
    const row = findRowByKey(node.key);
    if (!row) {
      scheduleRender();
      return;
    }
    removeRenderedDescendants(node);
    const fragment = document.createDocumentFragment();
    const error = failedKeys.get(node.key);
    if (error) {
      fragment.appendChild(renderMessageRow(node, error));
    } else {
      const children = dirCache.get(node.key) || [];
      const hasMore = hasMoreDirectoryChildren(node);
      if (children.length === 0 && dirCache.has(node.key) && !hasMore && !loadingMoreKeys.has(node.key)) {
        fragment.appendChild(renderMessageRow(node, t("files.emptyFolder", "Empty folder")));
      } else {
        renderDirectoryChildren(fragment, node, rowDepth(row) + 1);
      }
    }
    row.after(fragment);
  }

  function renderMessageRow(parentNode, text) {
    const parentRow = findRowByKey(parentNode.key);
    const depth = rowDepth(parentRow) + 1;
    const row = document.createElement("div");
    row.className = "zion-files-message-row";
    row.dataset.depth = String(depth);
    row.dataset.parentKey = parentNode.key;
    row.style.setProperty("--depth", String(depth));
    row.textContent = text;
    return row;
  }

  function renderDirectoryChildren(parent, node, depth) {
    const children = dirCache.get(node.key) || [];
    for (const child of sortNodes(children, sortBy)) renderNode(parent, child, depth);
    const pageError = pageFailedKeys.get(node.key);
    if (pageError) parent.appendChild(renderMessageRowAtDepth(node, pageError, depth));
    if (hasMoreDirectoryChildren(node) || loadingMoreKeys.has(node.key)) {
      parent.appendChild(renderLoadMoreRow(node, depth));
    }
  }

  function renderMessageRowAtDepth(parentNode, text, depth) {
    const row = document.createElement("div");
    row.className = "zion-files-message-row";
    row.dataset.depth = String(depth);
    row.dataset.parentKey = parentNode.key;
    row.style.setProperty("--depth", String(depth));
    row.textContent = text;
    return row;
  }

  function renderLoadMoreRow(parentNode, depth) {
    const row = document.createElement("div");
    row.className = "zion-files-message-row zion-files-load-more-row";
    row.dataset.depth = String(depth);
    row.dataset.parentKey = parentNode.key;
    row.style.setProperty("--depth", String(depth));
    const button = document.createElement("button");
    button.type = "button";
    button.className = "zion-files-load-more";
    const loading = loadingMoreKeys.has(parentNode.key);
    button.disabled = loading;
    button.textContent = loading ? t("files.loadingMore", "Loading more...") : t("files.loadMore", "Load more");
    button.onclick = (event) => {
      event.preventDefault();
      event.stopPropagation();
      loadMoreDirectoryChildren(parentNode);
    };
    row.appendChild(button);
    return row;
  }

  async function loadDirectoryChildren(node, provider = getProvider(node.sourceId || sourceId), opts = {}) {
    const offset = Number(opts?.offset || 0);
    const prefetchPromise = offset > 0 ? null : prefetchPromises.get(node.key);
    const result = prefetchPromise ? await prefetchPromise : await provider.listChildren(node, opts);
    return normalizeDirectoryListResult(result);
  }

  function normalizeDirectoryListResult(result) {
    if (Array.isArray(result)) {
      const children = result.filter(Boolean);
      return { children, hasMore: false, nextOffset: children.length };
    }
    const children = (Array.isArray(result?.children) ? result.children : []).filter(Boolean);
    const nextOffset = Number(result?.nextOffset);
    return {
      children,
      hasMore: result?.hasMore === true,
      nextOffset: Number.isFinite(nextOffset) ? nextOffset : children.length
    };
  }

  function updateDirectoryPageState(node, page) {
    if (!node?.key) return;
    if (page?.hasMore === true) {
      const nextOffset = Number(page.nextOffset);
      dirPageState.set(node.key, {
        hasMore: true,
        nextOffset: Number.isFinite(nextOffset) ? nextOffset : (dirCache.get(node.key) || []).length
      });
    } else {
      dirPageState.delete(node.key);
    }
    pageFailedKeys.delete(node.key);
  }

  function hasMoreDirectoryChildren(node) {
    return dirPageState.get(node?.key || "")?.hasMore === true;
  }

  function getDirectoryReloadLimit(node) {
    return Math.max(TERMINAL_LIST_PAGE_SIZE, (dirCache.get(node?.key || "") || []).length);
  }

  async function loadMoreDirectoryChildren(node, opts = {}) {
    if (!node?.key || !hasMoreDirectoryChildren(node) || loadingMoreKeys.has(node.key) || loadingKeys.has(node.key)) return false;
    const renderAfter = opts.render !== false;
    const state = dirPageState.get(node.key) || {};
    const offset = Number.isFinite(Number(state.nextOffset)) ? Number(state.nextOffset) : (dirCache.get(node.key) || []).length;
    loadingMoreKeys.add(node.key);
    pageFailedKeys.delete(node.key);
    if (renderAfter && expanded.has(node.key)) insertDirectoryChildren(node);
    try {
      const provider = getProvider(node.sourceId || sourceId);
      const page = await loadDirectoryChildren(node, provider, {
        offset,
        limit: TERMINAL_LIST_PAGE_SIZE
      });
      const current = dirCache.get(node.key) || [];
      const merged = mergeDirectoryChildren(current, page.children);
      dirCache.set(node.key, merged);
      updateDirectoryPageState(node, page);
      saveTreeCacheSoon();
      scheduleDirectoryPrefetch(page.children, PREFETCH_DEPTH);
      return page.children.length > 0 || page.hasMore === true;
    } catch (e) {
      pageFailedKeys.set(node.key, e?.message || String(e || ""));
      return false;
    } finally {
      loadingMoreKeys.delete(node.key);
      if (renderAfter && expanded.has(node.key)) insertDirectoryChildren(node);
    }
  }

  function mergeDirectoryChildren(current, incoming) {
    const out = [];
    const indexByKey = new Map();
    for (const item of Array.isArray(current) ? current : []) {
      if (!item?.key || indexByKey.has(item.key)) continue;
      indexByKey.set(item.key, out.length);
      out.push(item);
    }
    for (const item of Array.isArray(incoming) ? incoming : []) {
      if (!item?.key) continue;
      const index = indexByKey.get(item.key);
      if (Number.isInteger(index)) out[index] = item;
      else {
        indexByKey.set(item.key, out.length);
        out.push(item);
    }
    }
    return out;
  }

  function resetPrefetch() {
    prefetchSeq += 1;
    if (prefetchTimer) window.clearTimeout(prefetchTimer);
    prefetchTimer = 0;
    activePrefetchCount = 0;
    prefetchQueue.length = 0;
    prefetchingKeys.clear();
    prefetchPromises.clear();
  }

  function scheduleDirectoryPrefetch(nodes, depth) {
      if (disposed || depth <= 0 || sourceId.startsWith("terminal:")) return;
    const generation = prefetchSeq;
    const dirs = (Array.isArray(nodes) ? nodes : [])
      .filter((node) => shouldPrefetchDirectory(node))
      .slice(0, PREFETCH_MAX_DIRS_PER_BATCH);
    if (!dirs.length) return;
    for (const node of dirs) {
      prefetchingKeys.add(node.key);
      prefetchQueue.push({ node, depth, generation });
    }
    pumpPrefetchQueueSoon();
  }

  function shouldPrefetchDirectory(node) {
    return node?.kind === "directory"
      && node.provider === "terminal"
      && !dirCache.has(node.key)
      && !loadingKeys.has(node.key)
      && !prefetchingKeys.has(node.key)
      && !failedKeys.has(node.key);
  }

  function pumpPrefetchQueueSoon() {
    if (prefetchTimer || disposed) return;
    prefetchTimer = window.setTimeout(() => {
      prefetchTimer = 0;
      pumpPrefetchQueue();
    }, 220);
  }

  function pumpPrefetchQueue() {
    if (disposed) return;
    while (activePrefetchCount < PREFETCH_MAX_CONCURRENCY && prefetchQueue.length) {
      const task = prefetchQueue.shift();
      if (!task || task.generation !== prefetchSeq || !shouldPrefetchDirectory(task.node)) {
        if (task?.node?.key) prefetchingKeys.delete(task.node.key);
        continue;
      }
      activePrefetchCount += 1;
      runPrefetchTask(task).finally(() => {
        activePrefetchCount = Math.max(0, activePrefetchCount - 1);
        if (prefetchQueue.length) pumpPrefetchQueueSoon();
      });
    }
  }

  async function runPrefetchTask(task) {
    const { node, depth, generation } = task;
    const provider = getProvider(node.sourceId || sourceId);
    const promise = provider.listChildren(node, { offset: 0, limit: TERMINAL_LIST_PAGE_SIZE });
    prefetchPromises.set(node.key, promise);
    try {
      const page = normalizeDirectoryListResult(await promise);
      const children = page.children;
      if (disposed || generation !== prefetchSeq || dirCache.has(node.key)) return;
      dirCache.set(node.key, children);
      updateDirectoryPageState(node, page);
      if (depth > 1) scheduleDirectoryPrefetch(children, depth - 1);
    } catch {
      // Background prefetch is opportunistic; surface errors only when the user expands.
    } finally {
      prefetchPromises.delete(node.key);
      prefetchingKeys.delete(node.key);
    }
  }

  async function refreshDirectory(node, details) {
    try { details.open = false; } catch {}
    if (node.kind !== "directory") return;
    dirCache.delete(node.key);
      dirPageState.delete(node.key);
    failedKeys.delete(node.key);
      pageFailedKeys.delete(node.key);
      loadingMoreKeys.delete(node.key);
    expanded.add(node.key);
    saveExpanded(expanded);
    updateDirectoryRowState(node, true);
    await ensureDirectoryLoaded(node, { incremental: true });
  }

  function uploadAdcFile(directory) {
    const input = document.createElement("input");
    input.type = "file";
    input.onchange = async () => {
      const file = input.files?.[0];
      if (!file) return;
      try {
        await getProvider(directory.sourceId).writeFile({
          ...directory, name: file.name, path: `${directory.path.replace(/\/$/, "")}/${file.name}`
        }, file, { createOnly: true, onProgress: (bytes, total) => {
          revealStatus = `正在上传 ${file.name}：${Math.round(bytes * 100 / Math.max(1, total))}%`;
          scheduleRender();
        } });
        revealStatus = `${file.name} 上传完成`;
        await refreshDirectory(directory);
      } catch (error) { revealStatus = `上传未完成。${error.message}`; }
      scheduleRender();
    };
    input.click();
  }

  async function openFile(node, details) {
    if (details) details.open = false;
    selectedKey = node.key;
    syncActiveRows();
    if (node.provider === "local" && !node.handle) {
      window.showToast?.(t("files.refreshingTree", "Refreshing file tree..."));
      refreshExpandedDirectoriesSoon();
      return;
    }
    try { await openFileInInspector(node); }
    catch (error) { window.showToast?.(error.message); }
  }

  async function downloadFile(node, details) {
    try { details.open = false; } catch {}
    if (node.kind !== "file") return;
    try {
      const provider = getProvider(node.sourceId || sourceId);
      const file = await provider.downloadFile(node);
      const url = URL.createObjectURL(file);
      const a = document.createElement("a");
      a.href = url;
      a.download = node.name || file.name || "download";
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => {
        try { URL.revokeObjectURL(url); } catch {}
      }, 1000);
    } catch (e) {
      window.showToast?.(e?.message || String(e || t("files.downloadFailed", "Failed to download file")));
    }
  }

  async function processPendingReveal() {
    const reveal = pendingReveal;
    try { await performPendingReveal(); }
    catch (error) {
      if (pendingReveal !== reveal || disposed) return;
      pendingReveal = null;
      revealStatus = "";
      window.zion.notification?.show?.(error.message || "目录定位失败，请重试。", { type: "error" });
      scheduleRender();
    }
  }

  async function performPendingReveal() {
    const reveal = pendingReveal;
    if (!reveal?.path || disposed || rootsLoading) return;
    const target = normalizeRevealPath(reveal.path);
    if (!target) return;
    for (const rootNode of roots) {
      const node = await findNodeForReveal(rootNode, target);
      if (pendingReveal !== reveal || disposed) return;
      if (!node) continue;
      pendingReveal = null;
      revealStatus = "";
      selectedKey = node.key;
      expanded.add(node.key);
      saveExpanded(expanded);
      scheduleRender();
      requestAnimationFrame(() => scrollRevealedNode(node.key));
      if (reveal.open && node.kind === "file") openFile(node);
      return;
    }
    revealStatus = "";
    pendingReveal = null;
    window.zion.notification?.show?.(t("files.revealNotFound", "File not found in current explorer source"), { type: "error" });
    scheduleRender();
  }

  async function findNodeForReveal(node, target) {
    if (!node) return null;
    if (nodeMatchesReveal(node, target)) return node;
    if (node.kind !== "directory" || !isRevealPathInside(node, target)) return null;
    expanded.add(node.key);
    saveExpanded(expanded);
    await ensureDirectoryLoaded(node, { incremental: false });
    if (failedKeys.has(node.key)) throw new Error(failedKeys.get(node.key));
    let guard = 0;
    while (!disposed && guard < 200) {
      const children = sortNodes(dirCache.get(node.key) || [], sortBy);
      for (const child of children) {
        const found = await findNodeForReveal(child, target);
        if (found) return found;
      }
      if (!hasMoreDirectoryChildren(node)) break;
      guard += 1;
      const loaded = await loadMoreDirectoryChildren(node, { render: false });
      if (!loaded) break;
    }
    return null;
  }

  function scrollRevealedNode(key) {
    if (!key || disposed) return;
    const row = findRowByKey(key);
    if (!row) return;
    syncActiveRows();
    try { row.scrollIntoView({ block: "center", inline: "nearest" }); } catch {}
    try { row.focus?.({ preventScroll: true }); } catch {}
  }

    function revealNodeInFolder(node) {
      const path = buildNodeAbsolutePath(node) || node?.full_path || node?.fullPath || node?.path || node?.displayPath || node?.name || "";
      if (!path) return;
      const payload = {
        path,
        sourceId: node?.sourceId || sourceId
      };
      void Promise.resolve().then(() => window.zion.commands.executeCommand("tools.files.revealPath", {
        ...payload, open: false
      })).catch(error => window.zion.notification?.show?.(error.message || "目录打开失败。", { type: "error" }));
    }

  function nodeMatchesReveal(node, target) {
    const candidates = [
      node.path,
      node.displayPath,
      buildNodeAbsolutePath(node),
      node.name
    ].map(normalizeRevealPath).filter(Boolean);
    return candidates.some((candidate) => candidate === target);
  }

  function isRevealPathInside(node, target) {
    const candidates = [
      node.path,
      node.displayPath,
      buildNodeAbsolutePath(node),
      node.rootPath
    ].map(normalizeRevealPath).filter(Boolean);
    return candidates.some((candidate) => isSameOrChildPath(target, candidate));
  }

  function buildNodeAbsolutePath(node) {
    const root = String(node?.rootPath || "").replace(/[\\/]+$/, "");
    if (!root) return node?.path || node?.displayPath || "";
    const parts = Array.isArray(node?.segments) ? node.segments : [];
    return parts.length ? `${root}/${parts.join("/")}` : root;
  }

  function handleRowKey(e, node) {
    if (e.key === "Enter") {
      e.preventDefault();
      if (node.kind === "directory") toggleDirectory(node);
      else openFile(node);
      return;
    }
    if ((e.key === "ContextMenu") || (e.key === "F10" && e.shiftKey)) {
      e.preventDefault();
      const rect = findRowByKey(node.key)?.getBoundingClientRect?.();
      showContextMenu(node, rect ? rect.left + 24 : 24, rect ? rect.top + 18 : 24);
      return;
    }
    if (e.key === "ArrowRight" && node.kind === "directory" && !expanded.has(node.key)) {
      e.preventDefault();
      toggleDirectory(node);
      return;
    }
    if (e.key === "ArrowLeft" && node.kind === "directory" && expanded.has(node.key)) {
      e.preventDefault();
      expanded.delete(node.key);
      saveExpanded(expanded);
      updateDirectoryRowState(node, false);
      removeRenderedDescendants(node);
    }
  }

}

function adcSessionForSource(source) {
  const terminal = source.startsWith("terminal:")
    ? getTerminalSessions().find(s => s.id === getSourceConcreteSessionId(source)) : null;
  const binding = source.startsWith("adc-binding:")
    ? resolveAdcFileBinding(source.slice("adc-binding:".length), window.zion?.state?.get?.("adc.fileBindingAliases")) : null;
  const candidates = binding ? (window.zion?.state?.get?.("adc.workspaces") || []).filter(workspace =>
    workspace.resourceBindingId === binding && (!workspace.expiresAt || Number(workspace.expiresAt) > Date.now())) : [];
  const id = binding ? (candidates.find(workspace => workspace.terminal !== true) || candidates[0])?.id
    : source.startsWith("adc:") ? source.slice(4) : terminal?.provider === "adc" ? terminal.workspaceSessionId : null;
  return id;
}

function adcMetadataForSource(source) {
  const id = adcSessionForSource(source);
  return (window.zion?.state?.get?.("adc.workspaces") || []).find(workspace => workspace.id === id);
}

function adcFoldersKey(metadata) {
  const binding = resolveAdcFileBinding(metadata.resourceBindingId, window.zion?.state?.get?.("adc.fileBindingAliases"));
  return `${LS_ADC_FOLDERS}${encodeURIComponent(JSON.stringify([binding, metadata.rootPath]))}`;
}

function loadAdcFolders(metadata) {
  try {
    const saved = JSON.parse(localStorage.getItem(adcFoldersKey(metadata)) || "[]");
    if (!Array.isArray(saved)) return [];
    return [...new Set(saved.filter(path => {
      if (typeof path !== "string") return false;
      try { adcRelativePath(metadata.rootPath, path); return true; } catch { return false; }
    }))];
  } catch { return []; }
}

export async function ensureAdcFileSource(source, node = {}) {
  const id = adcSessionForSource(source);
  const metadata = (window.zion?.state?.get?.("adc.workspaces") || []).find(workspace => workspace.id === id);
  const terminal = source.startsWith("terminal:")
    ? getTerminalSessions().find(session => session.id === getSourceConcreteSessionId(source)) : null;
  const originalBinding = source.startsWith("adc-binding:") ? source.slice("adc-binding:".length)
    : metadata?.resourceBindingId || node.resourceBindingId || node.executionContext?.adcWorkspace?.resourceBindingId
      || (terminal?.provider === "adc" ? terminal.resourceBindingId : "");
  const binding = resolveAdcFileBinding(originalBinding, window.zion?.state?.get?.("adc.fileBindingAliases"));
  if (!binding) {
    if (source.startsWith("adc:")) throw new Error("ADC 文件工作区已失效，请从原设备目录重新打开。");
    return source;
  }
  if (metadata && metadata.terminal !== true && (!metadata.expiresAt || Number(metadata.expiresAt) > Date.now()))
    return `adc:${metadata.id}`;
  const filesWorkspace = (window.zion?.state?.get?.("adc.workspaces") || []).find(workspace =>
    workspace.resourceBindingId === binding && workspace.terminal === false
    && (!workspace.expiresAt || Number(workspace.expiresAt) > Date.now()));
  if (filesWorkspace) return `adc:${filesWorkspace.id}`;
  let opened;
  try { opened = await openAdcWorkspace(binding, { terminal: false, mode: "read-only" }); }
  catch (error) {
    if (error.code !== "adc_connection_generation_changed") throw error;
    const current = await workbenchAdcConnection().recoverFileResource(binding);
    opened = await openAdcWorkspace(current.id, { terminal: false, mode: "read-only" });
    const state = window.zion.state;
    state.set("adc.fileBindingAliases", [
      ...(state.get("adc.fileBindingAliases") || []).filter(alias => alias.from !== binding),
      { from: binding, to: current.id, generation: opened.metadata.generation }
    ]);
  }
  return `adc:${opened.metadata.id}`;
}

function matchesFileReference(workspace, reference) {
  return workspace?.rootPath === reference.rootPath
    && workspace.target?.providerNodeId === reference.providerNodeId && workspace.target?.rootId === reference.rootId;
}

async function resolveFilePreviewNode(node) {
  if (node.provider === "sandbox" || node.sourceId?.startsWith("sandbox:") || node.fileReference?.provider === "sandbox") {
    const sourceId = await ensureSandboxFileSource(node.sourceId, node.fileReference);
    return { ...getProvider(sourceId).node(node.path, node), sourceId };
  }
  const sourceId = await ensureAdcFileSource(node.sourceId || "", node);
  node = { ...node, sourceId };
  const id = adcSessionForSource(node.sourceId || "");
  if (id) {
    const metadata = window.zion?.state?.get?.("adc.workspaces")?.find(workspace => workspace.id === id);
    if (!metadata) throw new Error("ADC 工作区已失效，请重新打开。");
    if (node.fileReference && !matchesFileReference(metadata, node.fileReference))
      throw new Error("文件原设备或目录已变化，无法从当前连接打开。");
    const raw = adcFileReferencePath(node.fileReference) || stripLineSuffix(String(node.path || node.displayPath || ""));
    const path = raw.startsWith("/") ? raw : `${metadata.rootPath.replace(/\/$/, "")}/${raw}`;
    node = { ...node, provider: "adc", sourceId: `adc:${id}`, workspaceSessionId: id,
      resourceBindingId: metadata.resourceBindingId, generation: metadata.generation,
      target: metadata.target,
      path, displayPath: path, name: node.name || basenameFromPath(path) };
  }
  return node;
}

export async function openFileInInspector(node, options = {}) {
  const deps = {
    providerFor: getProvider, openWorkspace: openAdcWorkspace,
    assert: () => workbenchAdcWorkspace().assert(), languageFromFilename
  };
  if (node.fileReference) {
    const id = adcSessionForSource(node.sourceId);
    const workspace = (window.zion.state.get("adc.workspaces") || []).find(current =>
      current.id === id && matchesFileReference(current, node.fileReference));
    // Publish loading before acquiring the independent file connection.
    return openFilePreview({ ...node, generation: workspace?.generation }, deps, {
      ...options, resolveNode: resolveFilePreviewNode
    });
  }
  return openFilePreview(await resolveFilePreviewNode(node), deps, options);
}

export async function openPathInInspector(path, sourceHint = "", options = {}) {
  const fileReference = options.fileReference;
  if (fileReference) {
    const confirmedPath = fileReferencePath(fileReference);
    if (!confirmedPath) throw new Error("文件的设备来源无效，请从原设备目录打开。");
    return openFileInInspector({ provider: fileReference.provider, sourceId: fileReferenceSource(fileReference),
      resourceBindingId: fileReference.resourceBindingId, path: confirmedPath, displayPath: confirmedPath,
      kind: "file", name: basenameFromPath(confirmedPath), fileReference }, options);
  }
  path = normalizeRevealPath(path);
  const node = { kind: "file", name: basenameFromPath(path), path, displayPath: path };
  if (sourceHint.startsWith("sandbox:"))
    return openFilePreview({ ...node, path: path.startsWith("/") ? path : `/workspace/${path}`, provider: "sandbox", sourceId: sourceHint }, {
      providerFor: getProvider, assert: () => {}, languageFromFilename
    }, { ...options, resolveNode: resolveFilePreviewNode });
  if (options.readFile) return openFileInInspector({ ...node, sourceId: "local", provider: "local" }, options);
  if (/^(?:adc:|adc-binding:)/.test(sourceHint) || adcSessionForSource(sourceHint))
    return openFileInInspector({ ...node, sourceId: sourceHint, provider: "adc" }, options);
  if (!sourceHint || sourceHint === "local") {
    // A path can open in the browser only when a real picked handle exists.
    for (const root of await getProvider("local").listRoots()) {
      const rootPath = normalizeRevealPath(root.displayPath || root.name);
      if (path === rootPath && root.kind === "file") return openFileInInspector({ ...node, ...root, path }, options);
      if (root.kind !== "directory" || !path.startsWith(`${rootPath}/`)) continue;
      const parts = path.slice(rootPath.length + 1).split("/");
      if (parts.some(part => !part || part === "." || part === "..")) continue;
      let handle = root.handle;
      try {
        for (const part of parts.slice(0, -1)) handle = await handle.getDirectoryHandle(part);
        handle = await handle.getFileHandle(parts.at(-1));
      } catch (error) {
        if (["NotFoundError", "TypeMismatchError"].includes(error.name)) continue;
        throw error;
      }
      return openFileInInspector({ ...node, provider: "local", sourceId: "local", handle }, options);
    }
  }
  throw new Error("文件位置未确认，请从原设备目录打开，或让模型重新读取此文件。");
}

export function getProvider(sourceId) {
  const source = resolveSourceId(sourceId), id = adcSessionForSource(source);
  if (source.startsWith("sandbox:")) {
    const entry = sandboxProviders.get(source);
    if (!entry || entry.scope !== JSON.stringify(currentWorkbenchSpace())) throw new Error("云工作区文件来源尚未确认，请重新打开。");
    return entry.provider;
  }
  if (source.startsWith("adc-binding:") && !id) throw new Error("ADC 文件工作区尚未连接，请重新打开文件。");
  if (id) {
    const metadata = window.zion?.state?.get?.("adc.workspaces")?.find(w => w.id === id);
    if (!metadata) throw new Error("ADC 工作区已失效，请重新打开。");
    const browser = workbenchAdcWorkspace(), existing = adcProviders.get(id);
    if (!existing || existing.browser !== browser) {
      existing?.provider.dispose();
      adcProviders.set(id, { browser, provider: createAdcFileProvider(metadata, source, { browser }) });
    }
    return adcProviders.get(id).provider;
  }
  if (source.startsWith("terminal:")) return createTerminalProvider(source);
  return createLocalProvider();
}

function createLocalProvider() {
  return {
    async openPreview(node) {
      if (!node?.handle || !await ensurePermission(node.handle, "read")) throw new Error("文件读取权限不可用。");
      const file = await node.handle.getFile();
      const version = `${file.lastModified}:${file.size}`;
      const reader = createPreviewReader({ size: file.size, version, blob: file }, async (offset, length) => {
        const current = await node.handle.getFile();
        if (`${current.lastModified}:${current.size}` !== version) throw new Error("文件已变化，请重新打开。");
        return new Uint8Array(await current.slice(offset, offset + length).arrayBuffer());
      });
      return readPreviewFile(node.name, reader);
    },
    async listRoots() {
      const entries = await Promise.resolve(window.zion.commands?.executeCommand?.("fs.getEntries"));
      return normalizeRootEntries(Array.isArray(entries) ? entries : []);
    },
    async listChildren(node) {
      if (!node?.handle) throw new Error(t("files.handleUnavailable", "File handle unavailable"));
      const ok = await ensurePermission(node.handle, "read");
      if (!ok) throw new Error(t("files.permissionDenied", "Permission denied"));
      const children = [];
      for await (const [name, handle] of node.handle.entries()) {
        if (shouldIgnoreName(name)) continue;
        children.push(await normalizeChildNode(node, name, handle));
      }
      return children;
    },
    async readFile(node) {
      if (!node?.handle) throw new Error(t("files.handleUnavailable", "File handle unavailable"));
      const ok = await ensurePermission(node.handle, "read");
      if (!ok) throw new Error(t("files.permissionDenied", "Permission denied"));
      const file = await node.handle.getFile();
        if (isImageFile(file, node.name)) {
          if (file.size > MAX_IMAGE_PREVIEW_BYTES) throw new Error(t("files.tooLarge", "File is too large to preview"));
          return { kind: "image", blob: file };
        }
        if (isPdfFile(file, node.name)) {
          if (file.size > MAX_PDF_PREVIEW_BYTES) throw new Error(t("files.tooLarge", "File is too large to preview"));
          return { kind: "pdf", blob: file, size: file.size };
        }
      if (!isTextLikeFile(file, node.name)) return { kind: "binary", size: file.size };
        const truncated = file.size > MAX_TEXT_PREVIEW_BYTES;
        const preview = truncated ? file.slice(0, MAX_TEXT_PREVIEW_BYTES) : file;
        return {
          kind: "text",
          content: await preview.text(),
          size: file.size,
          truncated,
          loadedBytes: preview.size,
          loadFullContent: truncated && isHtmlFileName(node.name) && file.size <= MAX_HTML_PREVIEW_BYTES
            ? async () => await file.text()
            : undefined
        };
    },
    async downloadFile(node) {
      if (!node?.handle) throw new Error(t("files.handleUnavailable", "File handle unavailable"));
      const ok = await ensurePermission(node.handle, "read");
      if (!ok) throw new Error(t("files.permissionDenied", "Permission denied"));
      return await node.handle.getFile();
    },
    emptyTitle() {
      return t("files.emptyTitle", "No folders added");
    },
    emptyDescription() {
      return t("files.emptyDescription", "Add a folder or file from File System Access Manager to browse it here.");
    },
    emptyActions() {
      return [
        { label: t("files.addFolder", "Add Folder"), action: () => window.zion.commands?.executeCommand?.("fs.addFolder") },
        { label: t("files.openManager", "Open Manager"), action: () => window.zion.commands?.executeCommand?.("fs.showManager") }
      ];
    }
  };
}

function createTerminalProvider(sourceId) {
  const requestedSessionId = sourceId === "terminal:active" ? getActiveTerminalSessionId() : sourceId.slice("terminal:".length);
  const session = getTerminalSessions().find((item) => String(item?.id || "") === requestedSessionId) || null;
  const sessionId = String(session?.id || requestedSessionId || "").trim();

  return {
    async openPreview(node) {
      const reference = parseTerminalReference(sessionId);
      if (reference?.nodeId.startsWith("managed:")) {
        const input = { path: node.path, session_id: sessionId, node_id: reference.nodeId, stream: "1" };
        const stat = await sandboxFileApi("stat", input);
        const scope = JSON.stringify(currentWorkbenchSpace());
        const reader = createPreviewReader({ ...stat, version: stat.stream_version }, async (offset, length, { version, signal }) => {
          const part = await sandboxFileApi("bytes", { ...input, file_reference: stat.fileReference,
            byte_offset: offset, byte_limit: length, version }, { signal });
          return { data: Uint8Array.from(atob(part.data || ""), ch => ch.charCodeAt(0)), version: part.stream_version };
        }, { assert() { if (scope !== JSON.stringify(currentWorkbenchSpace())) throw new Error("账户或工作区已切换。"); } });
        return readPreviewFile(node.name, reader);
      }
      const meta = await runTerminalJson(sessionId, terminalPreviewCommand(node.path, 0, 0));
      if (!meta?.ok) throw new Error(meta?.error || "无法读取文件。");
      const scope = JSON.stringify(currentWorkbenchSpace());
      const reader = createPreviewReader(meta, async (offset, length, { version }) => {
        const part = await runTerminalJson(sessionId, terminalPreviewCommand(node.path, offset, length, version));
        if (!part?.ok) throw new Error(part?.error || "文件读取失败。");
        return { data: Uint8Array.from(atob(part.base64 || ""), ch => ch.charCodeAt(0)), version: part.version };
      }, { maxChunk: TERMINAL_READ_CHUNK_BYTES, assert() {
        if (scope !== JSON.stringify(currentWorkbenchSpace())) throw new Error("账户或工作区已切换。");
      } });
      return readPreviewFile(node.name, reader);
    },
    async listRoots() {
      if (!sessionId) return [];
      const cwd = await getTerminalCwd(sessionId, session);
      if (!cwd) return [];
      const key = terminalNodeKey(sessionId, cwd);
      return [{
        key,
        sourceId,
        provider: "terminal",
        sessionId,
        kind: "directory",
        name: cwd === "/" ? "/" : cwd.split("/").filter(Boolean).pop() || cwd,
        path: cwd,
        displayPath: `${getTerminalSessionLabel(session)}:${cwd}`,
        size: null,
        modified: null
      }];
    },
    async listChildren(node, opts = {}) {
      const offset = Math.max(0, Number(opts?.offset || 0));
      const limit = Math.max(1, Math.min(1000, Number(opts?.limit || TERMINAL_LIST_PAGE_SIZE)));
      const data = await runTerminalJson(sessionId, buildTerminalListCommand(node.path, offset, limit));
      const entries = Array.isArray(data?.entries) ? data.entries : [];
      const children = entries
        .filter((entry) => {
          const name = Array.isArray(entry) ? entry[0] : entry?.name;
          return entry && !shouldIgnoreName(name);
        })
        .map((entry) => normalizeTerminalNode(sourceId, sessionId, entry, node.path));
      const nextOffset = Number(data?.nextOffset);
      return {
        children,
        hasMore: data?.hasMore === true,
        nextOffset: Number.isFinite(nextOffset) ? nextOffset : offset + entries.length
      };
    },
    async readFile(node) {
      return await readTerminalFileChunked(sessionId, node.path);
    },
    async downloadFile(node) {
      const data = await runTerminalJson(sessionId, buildTerminalDownloadCommand(node.path, 10 * 1024 * 1024));
      if (!data?.ok || !data.base64) throw new Error(data?.error || t("files.downloadFailed", "Failed to download file"));
      const blob = base64ToBlob(data.base64, data.mime || "application/octet-stream");
      try { Object.defineProperty(blob, "name", { value: node.name }); } catch {}
      return blob;
    },
    emptyTitle() {
      return t("files.noTerminalTitle", "No terminal session");
    },
    emptyDescription() {
      return t("files.noTerminalDescription", "Create or select a local/SSH terminal session to browse files through it.");
    },
    emptyActions() {
      return [
        { label: t("files.openTerminalManager", "Open Terminal Manager"), action: () => window.zion.commands?.executeCommand?.("terminal.openManager") },
        { label: t("files.refresh", "Refresh"), action: () => window.zion.commands?.executeCommand?.("terminal.refreshSessions") }
      ];
    }
  };
}

function normalizeRootEntries(entries) {
  return entries
    .filter((entry) => entry?.handle && (entry.kind === "directory" || entry.kind === "file"))
    .map((entry) => {
      const name = String(entry.name || entry.handle?.name || "Untitled");
      const key = `root:${entry.id || name}`;
      return {
        key,
        sourceId: "local",
        provider: "local",
        entryId: entry.id || key,
        kind: entry.kind,
        name,
        handle: entry.handle,
        segments: [],
        rootPath: String(entry.path || "").trim(),
        displayPath: String(entry.path || name).trim() || name,
        size: null,
        modified: null
      };
    });
}

async function normalizeChildNode(parent, name, handle) {
  const segments = [...(parent.segments || []), name];
  const key = `${parent.key}/${encodeURIComponent(name)}`;
  const base = {
    key,
    sourceId: parent.sourceId || "local",
    provider: parent.provider || "local",
    entryId: parent.entryId,
    kind: handle.kind,
    name,
    handle,
    segments,
    rootPath: parent.rootPath || "",
    displayPath: buildDisplayPath(parent.rootPath || parent.name, segments),
    size: null,
    modified: null
  };
  if (handle.kind === "file") {
    try {
      const file = await handle.getFile();
      base.size = file.size;
      base.modified = file.lastModified || null;
    } catch {}
  }
  return base;
}

function normalizeTerminalNode(sourceId, sessionId, entry, parentPath = "") {
  const compact = Array.isArray(entry);
  const name = compact ? String(entry[0] || "") : String(entry.name || "");
  const kind = compact
    ? (entry[1] === "d" || entry[1] === "directory" ? "directory" : "file")
    : (entry.kind === "directory" ? "directory" : "file");
  const path = compact ? joinTerminalPath(parentPath, name) : String(entry.path || "");
  const size = compact ? Number(entry[2]) : entry.size;
  const modified = compact ? Number(entry[3]) : entry.modified;
  return {
    key: terminalNodeKey(sessionId, path),
    sourceId,
    provider: "terminal",
    sessionId,
    kind,
    name: name || path.split("/").filter(Boolean).pop() || path || "untitled",
    path,
    displayPath: path,
    size: Number.isFinite(size) ? size : null,
    modified: Number.isFinite(modified) ? modified : null
  };
}

function joinTerminalPath(parentPath, name) {
  const base = String(parentPath || "").replace(/\/+$/, "");
  const leaf = String(name || "").replace(/^\/+/, "");
  if (!base || base === "/") return `/${leaf}`;
  return leaf ? `${base}/${leaf}` : base;
}

function buildDisplayPath(rootPath, segments) {
  const suffix = segments.join("/");
  const root = String(rootPath || "").replace(/\/+$/, "");
  return suffix ? `${root}/${suffix}` : root;
}

function sortNodes(nodes, sortBy = "name") {
  const arr = nodes.slice();
  arr.sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === "directory" ? -1 : 1;
    if (sortBy === "type") {
      const ea = extensionOf(a.name);
      const eb = extensionOf(b.name);
      if (ea !== eb) return ea.localeCompare(eb);
    } else if (sortBy === "modified") {
      const da = Number(a.modified || 0);
      const db = Number(b.modified || 0);
      if (da !== db) return db - da;
    } else if (sortBy === "size") {
      const sa = Number(a.size || 0);
      const sb = Number(b.size || 0);
      if (sa !== sb) return sb - sa;
    }
    return String(a.name || "").localeCompare(String(b.name || ""), undefined, { sensitivity: "base", numeric: true });
  });
  return arr;
}

function treeCacheKey(sourceId) {
  return `${LS_TREE_CACHE_PREFIX}${encodeURIComponent(resolveSourceId(sourceId))}`;
}

function loadTreeCache(sourceId) {
  try {
    const data = JSON.parse(localStorage.getItem(treeCacheKey(sourceId)) || "null");
    if (!data || !Array.isArray(data.roots) || !data.dirs || typeof data.dirs !== "object") return null;
    return data;
  } catch {
    return null;
  }
}

function saveTreeCache(sourceId, roots, dirCache) {
  try {
    const dirs = {};
    let count = 0;
    for (const [key, children] of dirCache.entries()) {
      if (count >= TREE_CACHE_MAX_DIRS) break;
      if (!Array.isArray(children)) continue;
      dirs[key] = children.slice(0, TREE_CACHE_MAX_CHILDREN_PER_DIR).map(serializeTreeNode).filter(Boolean);
      count += 1;
    }
    localStorage.setItem(treeCacheKey(sourceId), JSON.stringify({
      version: 1,
      sourceId: resolveSourceId(sourceId),
      savedAt: Date.now(),
      roots: (Array.isArray(roots) ? roots : []).map(serializeTreeNode).filter(Boolean),
      dirs
    }));
  } catch {}
}

function serializeTreeNode(node) {
  if (!node?.key) return null;
  const out = {
    key: String(node.key),
    sourceId: node.sourceId ? String(node.sourceId) : undefined,
    provider: node.provider ? String(node.provider) : undefined,
    entryId: node.entryId ? String(node.entryId) : undefined,
    sessionId: node.sessionId ? String(node.sessionId) : undefined,
    kind: node.kind === "directory" ? "directory" : "file",
    name: String(node.name || ""),
    path: node.path ? String(node.path) : undefined,
    displayPath: node.displayPath ? String(node.displayPath) : undefined,
    rootPath: node.rootPath ? String(node.rootPath) : undefined,
    segments: Array.isArray(node.segments) ? node.segments.map(String) : undefined,
    size: typeof node.size === "number" ? node.size : null,
    modified: typeof node.modified === "number" ? node.modified : null
  };
  return out;
}

function markCachedNode(node) {
  if (!node?.key || (node.kind !== "directory" && node.kind !== "file")) return null;
  return { ...node, cached: true };
}

function sameNodeList(a, b) {
  const left = Array.isArray(a) ? a : [];
  const right = Array.isArray(b) ? b : [];
  if (left.length !== right.length) return false;
  for (let i = 0; i < left.length; i++) {
    const x = left[i] || {};
    const y = right[i] || {};
    if (x.key !== y.key || x.kind !== y.kind || x.name !== y.name) return false;
    if (Number(x.size || 0) !== Number(y.size || 0)) return false;
    if (Number(x.modified || 0) !== Number(y.modified || 0)) return false;
  }
  return true;
}

function menuItem(label, action) {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "zion-files-menu-item";
  btn.textContent = label;
  btn.onclick = (e) => {
    e.stopPropagation();
    action();
  };
  return btn;
}

function cssEscape(value) {
  try {
    if (typeof CSS !== "undefined" && CSS.escape) return CSS.escape(String(value));
  } catch {}
  return String(value).replace(/["\\]/g, "\\$&");
}

function loadExpanded() {
  try {
    const raw = JSON.parse(localStorage.getItem(LS_EXPANDED) || "[]");
    return new Set(Array.isArray(raw) ? raw.map(String) : []);
  } catch {
    return new Set();
  }
}

function saveExpanded(expanded) {
  try { localStorage.setItem(LS_EXPANDED, JSON.stringify(Array.from(expanded).slice(0, 500))); } catch {}
}

function loadSort() {
  try {
    const value = String(localStorage.getItem(LS_SORT) || "name");
    return SORT_OPTIONS.includes(value) ? value : "name";
  } catch {
    return "name";
  }
}

function loadSourceId() {
  try {
    return resolveSourceId(localStorage.getItem(LS_SOURCE) || "local");
  } catch {
    return "local";
  }
}

function saveSourceId(value) {
  try { localStorage.setItem(LS_SOURCE, resolveSourceId(value)); } catch {}
}

function resolveSourceId(value) {
  const raw = String(value || "local");
  if (raw === "local") return "local";
  if (raw.startsWith("sandbox:")) return raw;
  if (raw.startsWith("adc-binding:")) return raw;
  if (raw.startsWith("adc:")) return raw;
  if (raw === "terminal:active") return "terminal:active";
  if (raw.startsWith("terminal:")) {
    const id = raw.slice("terminal:".length);
    if (getTerminalSessions().some((session) => String(session?.id || "") === id)) return raw;
    return getActiveTerminalSessionId() ? "terminal:active" : "local";
  }
  return "local";
}

function inferSourceFromPath(path) {
  const raw = String(path || "").trim();
  if (raw.startsWith("/") || raw.startsWith("~/")) return "terminal:active";
  return "local";
}

export async function ensureRevealSourceForPath(path, sourceHint = "", resource = {}) {
  const rawPath = normalizeRevealPath(path);
  if (resource.fileReference?.provider === "sandbox" || sourceHint.startsWith("sandbox:"))
    return ensureSandboxFileSource(sourceHint || fileReferenceSource(resource.fileReference), resource.fileReference);
  if (sourceHint.startsWith("adc:") || sourceHint.startsWith("adc-binding:") || adcSessionForSource(sourceHint))
    return ensureAdcFileSource(sourceHint, resource);
  if (!sourceHint || sourceHint === "local") return "local";
  throw new Error("文件位置未确认，请从原设备目录打开。");
}

export async function ensureDirectorySourceForPath(path, sourceHint = "", resource = {}) {
  return ensureRevealSourceForPath(path, sourceHint, resource);
}

export async function detectPathKindForContext(path, sourceHint = "") {
  const rawPath = normalizeRevealPath(path);
  if (sourceHint.startsWith("sandbox:")) {
    await ensureSandboxFileSource(sourceHint);
    try { return { kind: (await getProvider(sourceHint).statFile({ path: rawPath })).kind, sourceId: sourceHint }; }
    catch { return { kind: "unknown", sourceId: sourceHint }; }
  }
  sourceHint = await ensureAdcFileSource(sourceHint);
  const adcId = adcSessionForSource(sourceHint || "");
  if (adcId) {
    const metadata = window.zion?.state?.get?.("adc.workspaces")?.find(workspace => workspace.id === adcId);
    if (!metadata) return { kind: "unknown", sourceId: `adc:${adcId}` };
    const absolutePath = rawPath.startsWith("/") ? rawPath : `${metadata.rootPath.replace(/\/$/, "")}/${rawPath}`;
    try {
      const stat = await getProvider(`adc:${adcId}`).statFile({ path: absolutePath });
      return { kind: stat.kind || (absolutePath === metadata.rootPath ? "directory" : "file"), sourceId: `adc:${adcId}` };
    } catch { return { kind: "unknown", sourceId: `adc:${adcId}` }; }
  }
  return { kind: "unknown", sourceId: sourceHint || "local" };
}

function isTerminalPath(path) {
  const raw = String(path || "").trim();
  return raw.startsWith("/") || raw.startsWith("~/");
}

function isLiteralTildePath(path) {
  const raw = String(path || "").trim();
  return raw === "~" || raw.startsWith("~/");
}

function hasLiteralTildeCwd(session) {
  return isLiteralTildePath(normalizeRevealPath(session?.cwd || session?.initial_cwd || ""));
}

function getUsableTerminalSessionsForPath(path, sessions = getTerminalSessions()) {
  const list = Array.isArray(sessions) ? sessions : [];
  if (!isLiteralTildePath(normalizeRevealPath(path))) return list;
  return list.filter((session) => !hasLiteralTildeCwd(session));
}

async function getTerminalSessionsFresh() {
  let sessions = getTerminalSessions();
  if (!sessions.length) {
    try {
      const refreshed = await window.zion.commands?.executeCommand?.("terminal.refreshSessions");
      if (Array.isArray(refreshed)) sessions = refreshed;
    } catch {}
  }
  return Array.isArray(sessions) ? sessions : [];
}

function getTerminalSessionFromSource(sourceId, sessions = getTerminalSessions()) {
  const source = String(sourceId || "").trim();
  const sessionId = source === "terminal:active"
    ? getActiveTerminalSessionId()
    : source.startsWith("terminal:") ? source.slice("terminal:".length) : "";
  if (!sessionId) return null;
  return sessions.find((session) => String(session?.id || "") === sessionId) || null;
}

function findBestTerminalSessionForPath(path, sessions = getTerminalSessions(), hintSession = null) {
  const normalizedPath = normalizeRevealPath(path);
  const candidates = getUsableTerminalSessionsForPath(normalizedPath, sessions);
  const sameDevice = hintSession ? candidates.filter((session) => isSameTerminalDevice(session, hintSession)) : candidates;
  return pickBestSessionByCwd(normalizedPath, sameDevice) || (!hintSession ? null : pickBestSessionByCwd(normalizedPath, candidates));
}

function findExactTerminalSessionForPath(path, sessions = getTerminalSessions(), hintSession = null) {
  const normalizedPath = normalizeRevealPath(path);
  const candidates = hintSession
    ? getUsableTerminalSessionsForPath(normalizedPath, sessions).filter((session) => isSameTerminalDevice(session, hintSession))
    : getUsableTerminalSessionsForPath(normalizedPath, sessions);
  return candidates.find((session) => normalizeRevealPath(session?.cwd || session?.initial_cwd || "") === normalizedPath) || null;
}

function pickBestSessionByCwd(path, sessions) {
  let best = null;
  let bestLength = -1;
  for (const session of sessions || []) {
    const cwd = normalizeRevealPath(session?.cwd || session?.initial_cwd || "");
    if (!cwd || !isSameOrChildPath(path, cwd)) continue;
    if (cwd.length > bestLength) {
      best = session;
      bestLength = cwd.length;
    }
  }
  return best;
}

function isSameTerminalDevice(a, b) {
  if ((a?.nodeId || b?.nodeId) && a?.nodeId !== b?.nodeId) return false;
  if (!a || !b) return false;
  const typeA = String(a?.type || "local").trim() || "local";
  const typeB = String(b?.type || "local").trim() || "local";
  if (typeA !== typeB) return false;
  if (typeA !== "ssh") return true;
  return String(a?.ssh_host || a?.host || "").trim() === String(b?.ssh_host || b?.host || "").trim()
    && String(a?.ssh_user || a?.user || "").trim() === String(b?.ssh_user || b?.user || "").trim()
    && String(a?.ssh_port || a?.port || "22").trim() === String(b?.ssh_port || b?.port || "22").trim();
}

async function createTerminalProjectForPath(path, hintSession = null) {
  const initial_cwd = dirnameForRevealPath(path);
  if (!initial_cwd) return null;
  const payload = buildTerminalCreatePayload(initial_cwd, hintSession);
  try {
    const created = await window.zion.commands?.executeCommand?.("terminal.createSession", payload);
    if (created && typeof created === "object" && created.id) return created;
    return findBestTerminalSessionForPath(path, getTerminalSessions(), hintSession);
  } catch (e) {
    try { window.showToast?.(`Failed to create Files project: ${e?.message || String(e)}`); } catch {}
    return null;
  }
}

async function createTerminalProjectForDirectory(path, hintSession = null) {
  const initial_cwd = normalizeRevealPath(path);
  if (!initial_cwd) return null;
  const payload = buildTerminalCreatePayload(initial_cwd, hintSession);
  try {
    const created = await window.zion.commands?.executeCommand?.("terminal.createSession", payload);
    if (created && typeof created === "object" && created.id) return created;
    return findExactTerminalSessionForPath(initial_cwd, getTerminalSessions(), hintSession);
  } catch (e) {
    try { window.showToast?.(`Failed to create Files project: ${e?.message || String(e)}`); } catch {}
    return null;
  }
}

function buildTerminalCreatePayload(initial_cwd, hintSession = null) {
  const type = String(hintSession?.type || "local").trim() || "local";
  const payload = isLiteralTildePath(initial_cwd) ? { type } : { type, initial_cwd };
  if (type === "ssh") {
    const ssh_host = String(hintSession?.ssh_host || hintSession?.host || "").trim();
    const ssh_user = String(hintSession?.ssh_user || hintSession?.user || "").trim();
    const ssh_port = hintSession?.ssh_port || hintSession?.port;
    if (ssh_host) payload.ssh_host = ssh_host;
    if (ssh_user) payload.ssh_user = ssh_user;
    if (ssh_port) payload.ssh_port = Number(ssh_port);
  }
  return payload;
}

function dirnameForRevealPath(path) {
  const raw = normalizeRevealPath(path);
  if (!raw || raw === "/" || raw === "~") return raw || "";
  const slash = raw.lastIndexOf("/");
  if (slash <= 0) return raw.startsWith("~/") ? "~" : "/";
  return raw.slice(0, slash);
}

function stripLineSuffix(path) {
  return String(path || "").trim().replace(/:\d+(?::\d+)?$/, "");
}

function normalizeRevealPath(path) {
  let raw = stripLineSuffix(path).replace(/\\/g, "/").trim();
  if (!raw) return "";
  raw = raw.replace(/\/+/g, "/");
  if (raw.length > 1) raw = raw.replace(/\/+$/, "");
  return raw;
}

function isSameOrChildPath(child, parent) {
  const c = normalizeRevealPath(child);
  const p = normalizeRevealPath(parent);
  if (!c || !p) return false;
  return c === p || c.startsWith(`${p}/`);
}

function getSourceConcreteSessionId(value) {
  const raw = String(value || "");
  if (raw === "terminal:active") return getActiveTerminalSessionId();
  if (raw.startsWith("terminal:")) return raw.slice("terminal:".length);
  return "";
}

function terminalSessionIdsSignature() {
  return getTerminalSessions()
    .map((session) => String(session?.id || "").trim())
    .filter(Boolean)
    .sort()
    .join("|");
}

function buildSourceOptions() {
  const options = [{ id: "local", label: t("files.sourceLocal", "Files on this computer") }];
  const state = window.zion?.state;
  const cloud = state?.get?.("sandbox.files.workspace");
  if (cloud?.scope === JSON.stringify(currentWorkbenchSpace())) {
    options.push({ id: fileReferenceSource(sandboxFileReference(cloud, "/workspace")), label: "云工作区", title: "/workspace" });
  }
  const aliases = state?.get?.("adc.fileBindingAliases") || [];
  const directories = state?.get?.("adc.directories") || [];
  const workspaces = state?.get?.("adc.workspaces") || [];
  const groups = new Map();
  const addAdcDirectory = workspace => {
    if (!workspace.resourceBindingId || !workspace.rootPath
      || (workspace.expiresAt && Number(workspace.expiresAt) <= Date.now())) return;
    const binding = resolveAdcFileBinding(workspace.resourceBindingId, aliases);
    const key = JSON.stringify([binding, workspace.rootPath]);
    if (groups.has(key)) return;
    const directory = directories.find(directory =>
      resolveAdcFileBinding(directory.resourceBindingId, aliases) === binding && directory.rootPath === workspace.rootPath);
    const device = (state?.get?.("adc.connection")?.devices || []).find(device =>
      device.nodeId === workspace.target?.providerNodeId);
    const machine = directory?.nodeLabel || device?.label || t("files.sourceDevice", "Device");
    const name = directory?.name || basenameFromPath(workspace.rootPath) || workspace.label;
    groups.set(key, { id: `adc-binding:${binding}`, label: `${machine} · ${name}`, title: workspace.rootPath });
  };
  for (const directory of directories) addAdcDirectory(directory);
  for (const workspace of workspaces) addAdcDirectory(workspace);
  const sessions = getTerminalSessions();
  const legacyDirectories = new Map();
  for (const session of sessions) {
    const id = String(session?.id || "").trim();
    if (!id) continue;
    if (session.provider === "adc") {
      addAdcDirectory(session);
      continue;
    }
    if (String(session.nodeId || "").startsWith("managed:")) continue;
    const path = normalizeRevealPath(session.cwd || session.initial_cwd || "");
    const key = JSON.stringify([session.type || "local", session.nodeId || session.machineId || "",
      session.ssh_host || session.host || "", session.ssh_user || session.user || "",
      session.ssh_port || session.port || "22", path]);
    if (legacyDirectories.has(key)) {
      legacyDirectories.get(key).sourceIds.push(`terminal:${id}`);
      continue;
    }
    legacyDirectories.set(key, {
      id: `terminal:${id}`,
      label: getTerminalSourceLabel(session),
      title: path,
      sourceIds: [`terminal:${id}`]
    });
  }
  options.push(...groups.values(), ...legacyDirectories.values());
  // Matching names on one device remain distinct, with their full directory
  // visible in the picker rather than multiple identical project labels.
  const labelCounts = new Map();
  for (const option of options) labelCounts.set(option.label, (labelCounts.get(option.label) || 0) + 1);
  for (const option of options) {
    if (option.title && labelCounts.get(option.label) > 1)
      option.label = `${option.label} · ${option.title}`;
  }
  return options;
}

function resolveFilesPanelSource(value) {
  let source = resolveSourceId(value);
  if (source === "terminal:active") {
    const active = getActiveTerminalSessionId();
    source = active ? `terminal:${active}` : "local";
  }
  const workspaces = window.zion?.state?.get?.("adc.workspaces") || [];
  const workspace = source.startsWith("adc:") ? workspaces.find(workspace => workspace.id === source.slice(4)) : null;
  const terminal = source.startsWith("terminal:")
    ? getTerminalSessions().find(session => `terminal:${session.id}` === source) : null;
  const binding = source.startsWith("adc-binding:") ? source.slice(12)
    : workspace?.resourceBindingId || (terminal?.provider === "adc" ? terminal.resourceBindingId
      || workspaces.find(workspace => workspace.id === terminal.workspaceSessionId)?.resourceBindingId : "");
  return binding ? `adc-binding:${resolveAdcFileBinding(binding, window.zion?.state?.get?.("adc.fileBindingAliases"))}` : source;
}

function getTerminalSessions() {
  try {
    const sessions = window.zion?.state?.get("terminal.sessions");
    return Array.isArray(sessions) ? sessions : [];
  } catch {
    return [];
  }
}

function getActiveTerminalSessionId() {
  try {
    return String(window.zion?.state?.get("terminal.activeSessionId") || "").trim();
  } catch {
    return "";
  }
}

function getTerminalSessionLabel(session) {
  const id = String(session?.id || "").trim();
  const type = String(session?.type || "local").trim();
  const host = String(session?.ssh_host || session?.host || "").trim();
  if (type === "ssh" && host) return `${host} (${id})`;
  return id || type || "terminal";
}

function getTerminalSourceLabel(session) {
  const type = String(session?.type || "local").trim();
  const host = String(session?.ssh_host || session?.host || "").trim();
  const project = getTerminalProjectLabel(session);
  if (type === "ssh") {
    return host ? `SSH ${host} · ${project}` : `SSH · ${project}`;
  }
  return `Local · ${project}`;
}

function getTerminalProjectLabel(session) {
  const cwd = String(session?.cwd || session?.initial_cwd || "").trim();
  const project = basenameFromPath(cwd);
  return project || String(session?.id || "").trim() || "terminal";
}

function getTerminalSessionTitle(session) {
  const id = String(session?.id || "").trim();
  const type = String(session?.type || "local").trim();
  const host = String(session?.ssh_host || session?.host || "").trim();
  const cwd = String(session?.cwd || session?.initial_cwd || "").trim();
  return [type === "ssh" && host ? `SSH ${host}` : type, id, cwd].filter(Boolean).join(" · ");
}

function basenameFromPath(path) {
  const value = String(path || "").replace(/\/+$/, "");
  if (!value) return "";
  if (value === "/") return "/";
  return value.split("/").filter(Boolean).pop() || value;
}

async function getTerminalCwd(sessionId, session) {
  const cwd = String(session?.cwd || "").trim();
  if (cwd) return cwd;
  try {
    const rec = await window.zion.commands?.executeCommand?.("terminal.executeCommand", {
      session_id: sessionId,
      command: "pwd",
      timeout: 8000,
      silent: true
    });
    const output = getTerminalOutput(rec).trim().split(/\r?\n/).pop();
    return String(output || "").trim();
  } catch {
    return "";
  }
}

async function runTerminalJson(sessionId, command) {
  if (!sessionId) throw new Error(t("files.noTerminalTitle", "No terminal session"));
  const rec = await window.zion.commands?.executeCommand?.("terminal.executeCommand", {
    session_id: sessionId,
    command,
    timeout: 30000,
    silent: true
  });
  if (typeof rec === "string") throw new Error(rec);
  const output = getTerminalOutput(rec);
  const parsed = parseJsonFromOutput(output);
  if (!parsed) throw new Error(formatTerminalJsonError(output, rec));
  if (parsed.ok === false) throw new Error(parsed.error || t("files.terminalCommandFailed", "Terminal command failed"));
  return parsed;
}

function formatTerminalJsonError(output, rec) {
  if (rec?.truncated === true) {
    return t("files.terminalOutputTruncated", "Terminal output was truncated while listing this folder.");
  }
  const text = String(output || "").trim();
  if (!text) return t("files.terminalJsonFailed", "Terminal command did not return JSON");
  if (text.includes('"entries"') || text.includes('\\"entries\\"')) {
    return t("files.terminalJsonFailed", "Terminal command did not return JSON");
  }
  return text.length > 500 ? `${text.slice(0, 500)}...` : text;
}

function getTerminalOutput(rec) {
  if (!rec) return "";
  if (typeof rec === "string") return rec;
  if (typeof rec.output === "string") return rec.output;
  if (typeof rec.stdout === "string") return rec.stdout;
  return "";
}

function parseJsonFromOutput(output) {
  const text = String(output || "").trim();
  if (!text) return null;
  const parseCandidate = (candidate, depth = 0) => {
    try {
      const parsed = JSON.parse(candidate);
      if (typeof parsed === "string" && depth < 2) return parseCandidate(parsed.trim(), depth + 1);
      return parsed && typeof parsed === "object" ? parsed : null;
    } catch {
      return null;
    }
  };
  const parsed = parseCandidate(text);
  if (parsed) return parsed;
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start >= 0 && end > start) {
    const sliced = parseCandidate(text.slice(start, end + 1));
    if (sliced) return sliced;
  }
  return null;
}

async function readTerminalFileChunked(sessionId, path) {
  const meta = await runTerminalJson(sessionId, buildTerminalStatCommand(path, MAX_TEXT_PREVIEW_BYTES));
  if (!meta?.ok) throw new Error(meta?.error || t("files.openFailed", "Failed to open file"));
  if (meta.binary) return { kind: "binary", size: meta.size };

  const size = Number(meta.size || 0);
  if (meta.image && size > MAX_IMAGE_PREVIEW_BYTES) throw new Error(t("files.tooLarge", "File is too large to preview"));
  if (meta.pdf && size > MAX_PDF_PREVIEW_BYTES) throw new Error(t("files.tooLarge", "File is too large to preview"));
  const previewSize = meta.image || meta.pdf ? size : Math.min(size, MAX_TEXT_PREVIEW_BYTES);
  const chunks = [];
  for (let offset = 0; offset < previewSize; offset += TERMINAL_READ_CHUNK_BYTES) {
    const part = await runTerminalJson(sessionId, buildTerminalReadChunkCommand(path, offset, Math.min(TERMINAL_READ_CHUNK_BYTES, previewSize - offset)));
    if (!part?.ok || typeof part.base64 !== "string") {
      throw new Error(part?.error || t("files.openFailed", "Failed to open file"));
    }
    chunks.push(part.base64);
  }

  if (meta.image) {
    return {
      kind: "image",
      blob: base64ChunksToBlob(chunks, meta.mime || "application/octet-stream"),
      size
    };
  }
  if (meta.pdf) {
    return {
      kind: "pdf",
      blob: base64ChunksToBlob(chunks, "application/pdf"),
      size
    };
  }

  return {
    kind: "text",
    content: base64ChunksToText(chunks),
    size,
    truncated: previewSize < size,
    loadedBytes: previewSize,
    loadFullContent: previewSize < size && isHtmlFileName(path) && size <= MAX_HTML_PREVIEW_BYTES
      ? async () => await readTerminalFullText(sessionId, path)
      : undefined
  };
}

async function readTerminalFullText(sessionId, path) {
  const base = getLocalToolsBaseUrl().replace(/\/$/, "");
  const resolvedPath = await resolveTerminalHomePath(sessionId, path);
  let url = `${base}/files/read?path=${encodeURIComponent(resolvedPath)}`;
  if (sessionId) url += `&session_id=${encodeURIComponent(String(sessionId))}`;
  const res = await fetch(url, { method: "GET" });
  const data = await res.json().catch(() => null);
  if (!res.ok || data?.error) {
    throw new Error(String(data?.error || `HTTP ${res.status}`));
  }
  if (typeof data?.content !== "string") throw new Error(t("files.openFailed", "Failed to open file"));
  return data.content;
}

async function resolveTerminalHomePath(sessionId, path) {
  const raw = String(path || "").trim();
  if (raw !== "~" && !raw.startsWith("~/")) return raw;
  let home = terminalHomeCache.get(sessionId);
  if (!home) {
    const marker = "__ZION_HOME__:";
    const rec = await window.zion.commands?.executeCommand?.("terminal.executeCommand", {
      session_id: sessionId,
      command: `printf '${marker}%s\\n' "$HOME"`,
      timeout: 8000,
      silent: true
    });
    const match = String(getTerminalOutput(rec) || "").match(/__ZION_HOME__:(.+)/);
    home = String(match?.[1] || "").trim().replace(/\/+$/, "");
    if (!home) throw new Error(t("files.openFailed", "Failed to open file"));
    terminalHomeCache.set(sessionId, home);
  }
  return raw === "~" ? home : `${home}/${raw.slice(2)}`;
}

function getLocalToolsBaseUrl() {
  return readTerminalServiceBaseUrl();
}

function isHtmlFileName(value) {
  return /\.(?:html?|xhtml)$/i.test(String(value || ""));
}

function terminalNodeKey(sessionId, path) {
  return `terminal:${encodeURIComponent(sessionId)}:${encodeURIComponent(path || "/")}`;
}

function isNodeWithinRootKey(key, root) {
  const value = String(key || "");
  if (!value) return false;
  if (value === root.key || value.startsWith(`${root.key}/`)) return true;
  if (root.provider === "adc") {
    const prefix = `adc-file:${encodeURIComponent(root.workspaceSessionId || "")}:`;
    if (!value.startsWith(prefix)) return false;
    try {
      const path = decodeURIComponent(value.slice(prefix.length));
      const rootPath = String(root.relativePath || "");
      return !rootPath || path === rootPath || path.startsWith(`${rootPath}/`);
    } catch { return false; }
  }
  if (root.provider === "terminal") {
    const prefix = `terminal:${encodeURIComponent(root.sessionId || "")}:`;
    if (!value.startsWith(prefix)) return false;
    const encodedPath = value.slice(prefix.length);
    let path = "";
    try { path = decodeURIComponent(encodedPath); } catch { path = encodedPath; }
    const rootPath = String(root.path || "").replace(/\/+$/, "") || "/";
    return path === rootPath || path.startsWith(rootPath === "/" ? "/" : `${rootPath}/`);
  }
  return false;
}

function buildTerminalListCommand(path, offset = 0, limit = TERMINAL_LIST_PAGE_SIZE) {
  const script = `
import json, os, sys
p = os.path.expanduser(sys.argv[1])
offset = max(0, int(sys.argv[2]))
limit = max(1, int(sys.argv[3]))
try:
    entries = []
    seen = 0
    emitted = 0
    has_more = False
    with os.scandir(p) as it:
        for e in it:
            if seen < offset:
                seen += 1
                continue
            if emitted >= limit:
                has_more = True
                break
            seen += 1
            try:
                st = e.stat(follow_symlinks=False)
                entries.append([
                    e.name,
                    "d" if e.is_dir(follow_symlinks=False) else "f",
                    int(st.st_size),
                    int(st.st_mtime * 1000)
                ])
                emitted += 1
            except Exception:
                pass
    print(json.dumps({"ok": True, "entries": entries, "hasMore": has_more, "nextOffset": seen}, ensure_ascii=False, separators=(",", ":")))
except Exception as exc:
    print(json.dumps({"ok": False, "error": str(exc)}, ensure_ascii=False, separators=(",", ":")))
`;
  return `python3 -c ${shellQuote(script)} ${shellQuote(path || ".")} ${shellQuote(String(Math.max(0, Number(offset || 0))))} ${shellQuote(String(Math.max(1, Number(limit || TERMINAL_LIST_PAGE_SIZE))))}`;
}

function buildTerminalStatCommand(path, limit) {
  const script = `
import json, mimetypes, os, sys
p = os.path.expanduser(sys.argv[1])
limit = int(sys.argv[2])
try:
    size = os.path.getsize(p)
    with open(p, "rb") as f:
        head = f.read(4096)
    mime = mimetypes.guess_type(p)[0] or ""
    ext = os.path.splitext(p)[1].lower()
    if mime.startswith("image/") or ext in [".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg"]:
        print(json.dumps({"ok": True, "image": True, "mime": mime or "application/octet-stream", "size": size}))
        raise SystemExit
    if mime == "application/pdf" or ext == ".pdf":
        print(json.dumps({"ok": True, "pdf": True, "mime": "application/pdf", "size": size}))
        raise SystemExit
    if b"\\0" in head:
        print(json.dumps({"ok": True, "binary": True, "size": size}))
        raise SystemExit
    result_payload = {"ok": True, "text": True, "mime": mime or "text/plain", "size": size, "truncated": size > limit}
    print(json.dumps(result_payload, ensure_ascii=False))
except Exception as exc:
    print(json.dumps({"ok": False, "error": str(exc)}, ensure_ascii=False))
`;
  return `python3 -c ${shellQuote(script)} ${shellQuote(path || ".")} ${Number(limit || MAX_TEXT_PREVIEW_BYTES)}`;
}

function buildTerminalReadChunkCommand(path, offset, length) {
  const script = `
import base64, json, os, sys
p = os.path.expanduser(sys.argv[1])
offset = int(sys.argv[2])
length = int(sys.argv[3])
try:
    with open(p, "rb") as f:
        f.seek(offset)
        data = f.read(length)
    print(json.dumps({"ok": True, "offset": offset, "bytes": len(data), "base64": base64.b64encode(data).decode("ascii")}))
except Exception as exc:
    print(json.dumps({"ok": False, "error": str(exc)}, ensure_ascii=False))
`;
  return `python3 -c ${shellQuote(script)} ${shellQuote(path || ".")} ${Number(offset || 0)} ${Number(length || TERMINAL_READ_CHUNK_BYTES)}`;
}

function buildTerminalDownloadCommand(path, limit) {
  const script = `
import base64, json, mimetypes, os, sys
p = os.path.expanduser(sys.argv[1])
limit = int(sys.argv[2])
try:
    size = os.path.getsize(p)
    if size > limit:
        print(json.dumps({"ok": False, "error": "file too large", "size": size}))
        raise SystemExit
    data = open(p, "rb").read()
    print(json.dumps({"ok": True, "mime": mimetypes.guess_type(p)[0] or "application/octet-stream", "base64": base64.b64encode(data).decode("ascii"), "size": size}))
except Exception as exc:
    print(json.dumps({"ok": False, "error": str(exc)}, ensure_ascii=False))
`;
  return `python3 -c ${shellQuote(script)} ${shellQuote(path || ".")} ${Number(limit || 10485760)}`;
}

function shellQuote(value) {
  return `'${String(value ?? "").replace(/'/g, `'\\''`)}'`;
}

function base64ToBlob(base64, mime) {
  const binary = atob(String(base64 || ""));
  const chunks = [];
  for (let i = 0; i < binary.length; i += 8192) {
    const slice = binary.slice(i, i + 8192);
    const arr = new Uint8Array(slice.length);
    for (let j = 0; j < slice.length; j++) arr[j] = slice.charCodeAt(j);
    chunks.push(arr);
  }
  return new Blob(chunks, { type: mime || "application/octet-stream" });
}

function base64ChunksToBlob(chunks, mime) {
  const parts = [];
  for (const chunk of chunks || []) {
    const binary = atob(String(chunk || ""));
    const arr = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) arr[i] = binary.charCodeAt(i);
    parts.push(arr);
  }
  return new Blob(parts, { type: mime || "application/octet-stream" });
}

function base64ChunksToText(chunks) {
  const parts = [];
  let total = 0;
  for (const chunk of chunks || []) {
    const binary = atob(String(chunk || ""));
    const arr = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) arr[i] = binary.charCodeAt(i);
    parts.push(arr);
    total += arr.length;
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    merged.set(part, offset);
    offset += part.length;
  }
  try {
    return new TextDecoder("utf-8", { fatal: false }).decode(merged);
  } catch {
    let s = "";
    for (const part of parts) {
      for (let i = 0; i < part.length; i++) s += String.fromCharCode(part[i]);
    }
    return s;
  }
}

function shouldIgnoreName(name) {
  const s = String(name || "");
  if (!s) return true;
  if (IGNORE_NAMES.has(s)) return true;
  if (s.endsWith(".log") && s.length > 30) return true;
  return false;
}

async function ensurePermission(handle, mode = "read") {
  try {
    const query = await handle.queryPermission?.({ mode });
    if (!query || query === "granted") return true;
    const request = await handle.requestPermission?.({ mode });
    return request === "granted";
  } catch {
    return true;
  }
}

function formatBytes(size) {
  const n = Number(size || 0);
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(n < 10 * 1024 ? 1 : 0)} KB`;
  return `${(n / 1024 / 1024).toFixed(n < 10 * 1024 * 1024 ? 1 : 0)} MB`;
}
function formatDateTime(value) {
  try {
    return new Intl.DateTimeFormat(undefined, {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit"
    }).format(new Date(value));
  } catch {
    return "";
  }
}

function extensionOf(name) {
  const s = String(name || "");
  const idx = s.lastIndexOf(".");
  return idx >= 0 ? s.slice(idx + 1).toLowerCase() : "";
}

export function languageFromFilename(name) {
  const ext = extensionOf(name);
  const map = {
    js: "javascript",
    jsx: "javascript",
    ts: "typescript",
    tsx: "typescript",
    json: "json", jsonl: "json", ndjson: "json",
    md: "markdown",
    markdown: "markdown",
    py: "python",
    sh: "shell",
    bash: "shell",
    zsh: "shell",
    css: "css",
    html: "html",
    xml: "xml",
    yaml: "yaml",
    yml: "yaml",
    go: "go",
    rs: "rust",
    java: "java",
    sql: "sql"
  };
  return map[ext] || "text";
}

export function iconForFile(name) {
  const ext = extensionOf(name);
  if (["md", "markdown"].includes(ext)) return "codicon-markdown";
  if (["txt", "log", "csv"].includes(ext)) return "codicon-file-text";
  if (["json", "jsonc"].includes(ext)) return "codicon-json";
  if (["yml", "yaml", "toml", "ini", "env"].includes(ext)) return "codicon-settings";
  if (["js", "jsx", "ts", "tsx", "css", "scss", "html", "xml", "py", "go", "rs", "java", "sql", "sh", "bash", "zsh"].includes(ext)) return "codicon-file-code";
  if (["png", "jpg", "jpeg", "gif", "webp", "svg"].includes(ext)) return "codicon-file-media";
  if (["zip", "gz", "tar", "tgz", "7z", "rar"].includes(ext)) return "codicon-file-zip";
  if (["lock"].includes(ext) || String(name || "").endsWith("lock")) return "codicon-lock";
  return "codicon-file";
}

function isImageFile(file, name) {
  const type = String(file?.type || "");
  if (type.startsWith("image/")) return true;
  return ["png", "jpg", "jpeg", "gif", "webp", "svg"].includes(extensionOf(name));
}

function isPdfFile(file, name) {
  return String(file?.type || "").toLowerCase() === "application/pdf" || extensionOf(name) === "pdf";
}

function isTextLikeFile(file, name) {
  const type = String(file?.type || "");
  if (type.startsWith("text/")) return true;
  if (["application/json", "application/xml", "application/javascript"].includes(type)) return true;
  return [
    "md", "markdown", "txt", "json", "jsonc", "js", "jsx", "ts", "tsx", "css", "scss", "html", "xml",
    "yml", "yaml", "toml", "ini", "env", "sh", "bash", "zsh", "py", "go", "rs", "java", "c", "cpp",
    "h", "hpp", "sql", "csv", "log"
  ].includes(extensionOf(name));
}

async function copyPath(node, details) {
  try { details.open = false; } catch {}
  const text = node.displayPath || node.name || "";
  try {
    await navigator.clipboard?.writeText?.(text);
    window.showToast?.(t("files.copied", "Path copied"));
  } catch {
    window.showToast?.(text);
  }
}

function t(key, fallback, values) {
  try {
    const translated = window.zion?.i18n?.t?.(`${I18N_NS}.${key}`, values);
    if (translated && translated !== `${I18N_NS}.${key}`) return translated;
  } catch {}
  if (values && typeof values === "object") {
    return String(fallback).replace(/\{(\w+)\}/g, (_, name) => String(values[name] ?? ""));
  }
  return fallback;
}
