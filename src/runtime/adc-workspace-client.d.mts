export type AdcWorkspaceMetadata = {
  id: string; resourceBindingId: string; rootPath: string; label: string;
  generation: string; mode: "read-only" | "read-write";
};
export type AdcWorkspaceConnection = {
  feature: { maxFileChunkBytes: number; maxTerminalFrameBytes: number; maxFileUploadBytes?: number };
  list(path: string, options: { cursor?: string; limit?: number }): Promise<{
    entries: Array<{ name: string; kind: string; size: number; writable: boolean }>; nextCursor: string | null
  }>;
  stat(path: string): Promise<{ size: number; version: string; writable: boolean }>;
  readChunk(path: string, offset: number, length: number): Promise<{ data: Uint8Array; bytes: number; version: string }>;
  writeBytes(path: string, data: Uint8Array, options: { ifMatch?: string; createOnly?: boolean }): Promise<{ bytesWritten: number; version: string }>;
  writeBlob(path: string, data: Blob, options: { ifMatch?: string; createOnly?: boolean; signal?: AbortSignal;
    onProgress?: (bytes: number, total: number) => void }): Promise<{ bytesWritten: number; version: string }>;
  onClose(listener: (error?: Error) => void): () => void;
  close(): void;
};
export type AdcWorkspaceBrowser = {
  api(path: string, body?: unknown, method?: string): Promise<any>;
  assert(): void; dispose(): void;
  consent(input: { resourceBindingId: string; terminal: boolean; mode: "read-only" | "read-write" }): Promise<{ consentUrl: string; consentId: string }>;
  exchange(id: string): Promise<{ connection: AdcWorkspaceConnection; metadata: AdcWorkspaceMetadata }>;
  ticket(id: string): Promise<{ connection: AdcWorkspaceConnection; metadata: AdcWorkspaceMetadata }>;
  close(id: string): Promise<unknown>;
  createTerminal(workspace: unknown, options?: unknown): Promise<any>;
  connectTerminal(session: { workspaceSessionId?: string; terminalId?: string; generation?: string; workspaceGeneration?: string },
    columns?: number, rows?: number, afterSequence?: number): {
    transport: "adc"; ready: Promise<void>; ws: { readyState: number }; readonly lastSequence: number;
    send(data: string): void; resize(columns: number, rows: number): void;
    onData(handler: (text: string) => void): void; onError(handler: (error: Error) => void): void;
    onClose(handler: () => void): void; dispose(): void;
  };
};
export function createAdcWorkspaceBrowser(options: { runtimeBaseUrl: string; fetchImpl?: typeof fetch;
  WebSocketImpl?: unknown; identity?: () => string; sdkFactory?: unknown }): AdcWorkspaceBrowser;
