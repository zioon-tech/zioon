// Aliases are recorded only after the public Runtime APIs validate the original
// account, device and directory against the current authorization.
export function resolveAdcFileBinding(binding, aliases = []) {
  const seen = new Set();
  while (binding && !seen.has(binding)) {
    seen.add(binding);
    const alias = aliases.find(alias => alias.from === binding);
    if (!alias) break;
    binding = alias.to;
  }
  return binding;
}

export function matchesAdcFileDirectory(binding, directory) {
  return binding?.provider === "adc" && binding.state === "active"
    && ["adcAccountId", "providerNodeId", "rootId", "rootPath", "platform"]
      .every(key => binding[key] && binding[key] === directory?.[key]);
}

/** A persisted file reference carries the exact path used by the provider. */
export function adcFileReferencePath(reference) {
  if (reference?.provider !== "adc"
    || ![reference.resourceBindingId, reference.providerNodeId, reference.rootId].every(id => typeof id === "string" && id)
    || typeof reference.rootPath !== "string" || !reference.rootPath.startsWith("/")
    || typeof reference.relativePath !== "string" || /[\\\0]/.test(reference.relativePath)
    || reference.relativePath.split("/").some(part => !part || part === "." || part === "..")) return "";
  return `${reference.rootPath.replace(/\/$/, "")}/${reference.relativePath}`;
}
