const id = value => typeof value === "string" && value.length > 0 && value.length <= 512 && !/[\0\r\n]/.test(value);
const path = value => typeof value === "string" && value.startsWith("/") && !/[\\\0]/.test(value)
  && (value === "/" || value.slice(1).split("/").every(part => part && part !== "." && part !== ".."));

export function fileReferencePath(reference) {
  if (reference?.provider === "adc") {
    if (![reference.resourceBindingId, reference.providerNodeId, reference.rootId].every(id)
      || !path(reference.rootPath) || typeof reference.relativePath !== "string"
      || /[\\\0]/.test(reference.relativePath)
      || !reference.relativePath.split("/").every(part => part && part !== "." && part !== "..")) return "";
    return `${reference.rootPath.replace(/\/$/, "")}/${reference.relativePath}`;
  }
  if (reference?.provider !== "sandbox" || ![reference.accountId, reference.workspaceId].every(id)
    || !path(reference.path)) return "";
  if (reference.storage === "persistent") {
    return reference.path === "/workspace" || reference.path.startsWith("/workspace/") ? reference.path : "";
  }
  return reference.storage === "instance" && id(reference.sandboxId) && Number.isSafeInteger(reference.epoch)
    && reference.epoch > 0 ? reference.path : "";
}

export function sandboxFileReference(context, realPath) {
  if (!path(realPath)) return null;
  // The environment mounts /root onto this persistent location before tools run.
  const canonical = realPath === "/root" || realPath.startsWith("/root/")
    ? `/workspace/.zion/home${realPath.slice(5)}` : realPath;
  const persistent = canonical === "/workspace" || canonical.startsWith("/workspace/");
  const reference = {
    provider: "sandbox", accountId: context.accountId, workspaceId: context.workspaceId,
    path: canonical, storage: persistent ? "persistent" : "instance",
    ...(!persistent ? { sandboxId: context.sandboxId, epoch: context.epoch } : {})
  };
  return fileReferencePath(reference) ? reference : null;
}

export function fileReferenceSource(reference) {
  if (!fileReferencePath(reference)) return "";
  return reference.provider === "adc" ? `adc-binding:${reference.resourceBindingId}`
    : `sandbox:${encodeURIComponent(reference.accountId)}:${encodeURIComponent(reference.workspaceId)}`;
}

export function fileReferenceIdentity(reference) {
  if (!fileReferencePath(reference)) return "";
  return JSON.stringify(reference.provider === "adc"
    ? ["adc", reference.resourceBindingId, reference.providerNodeId, reference.rootId, fileReferencePath(reference)]
    : ["sandbox", reference.accountId, reference.workspaceId, reference.storage, reference.path,
      ...(reference.storage === "instance" ? [reference.sandboxId, reference.epoch] : [])]);
}
