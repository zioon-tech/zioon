/** Local Zioon setup delegates package lifecycle to ADC's public owner CLI. */
export async function prepareZioonDevice({ cli, receipt, expectedOrigin }) {
  if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(receipt.providerId || "")
    || !/^[a-f0-9]{64}$/.test(receipt.sha256 || "") || !receipt.archivePath)
    throw new Error("Invalid Zioon device package receipt.");
  const status = JSON.parse((await cli(["status"])).stdout);
  if (!status.paired || (expectedOrigin && status.controlPlaneUrl !== expectedOrigin))
    throw new Error("Connect the selected ADC device first.");
  const { providers } = JSON.parse((await cli(["mcp", "list"])).stdout);
  if (!Array.isArray(providers)) throw new Error("ADC did not return its Provider list.");
  if (providers.some(provider => provider.providerId === receipt.providerId && provider.package?.sha256 === receipt.sha256))
    return { providerId: receipt.providerId, version: receipt.version, installed: true, changed: false };
  const result = JSON.parse((await cli(["mcp", "install", receipt.archivePath, "--sha256", receipt.sha256])).stdout);
  if (result.providerId !== receipt.providerId || result.package?.sha256 !== receipt.sha256)
    throw new Error("ADC package installation returned a different Provider or digest.");
  return { providerId: receipt.providerId, version: receipt.version, installed: true, changed: true };
}
