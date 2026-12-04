import type { AdcWorkspaceBrowser, AdcWorkspaceMetadata } from "./adc-workspace-client.mjs";
export type AdcFileNode = { path: string; name: string; key: string; kind: string; sourceId: string;
  provider: "adc"; relativePath: string; workspaceSessionId: string; size?: number };
export type AdcFilePreview = {
  kind: "text" | "binary" | "image" | "pdf"; content?: string; blob?: Blob; size: number;
  version: string; writable?: boolean; truncated?: boolean; loadedBytes?: number;
  loadFullContent?: () => Promise<string>;
};
export function adcRelativePath(root: string, path: string): string;
export function createAdcFileProvider(metadata: AdcWorkspaceMetadata, sourceId: string,
  options?: { browser?: AdcWorkspaceBrowser }): {
  listRoots(options?: { paths?: string[] }): Promise<AdcFileNode[]>;
  statFile(node: { path: string }): Promise<{ kind?: string; size?: number; version?: string; writable?: boolean }>;
  listChildren(node: { path: string }, options?: { offset?: number; limit?: number }): Promise<{
    children: AdcFileNode[]; hasMore: boolean; nextOffset: number
  }>;
  readFile(node: { path: string; name?: string }): Promise<AdcFilePreview>;
  downloadFile(node: { path: string; name?: string }): Promise<Blob>;
  writeFile(node: { path: string; name?: string }, data: string | Uint8Array | Blob, options?: {
    version?: string; createOnly?: boolean; signal?: AbortSignal; onProgress?: (bytes: number, total: number) => void
  }): Promise<{ bytesWritten: number; version: string }>;
  dispose(): void;
};
