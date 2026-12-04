import type { ToolFileReference } from "../../runtime/src/protocol.js";
export function fileReferencePath(reference: unknown): string;
export function fileReferenceSource(reference: unknown): string;
export function fileReferenceIdentity(reference: unknown): string;
export function sandboxFileReference(context: { accountId: string; workspaceId: string; sandboxId?: string; epoch?: number }, path: string): ToolFileReference | null;
