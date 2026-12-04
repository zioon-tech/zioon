export function adcDeviceKey(origin, accountId, nodeId) {
  return `adc-device:${JSON.stringify([origin, accountId, nodeId])}`;
}
export function adcDirectoryKey(origin, accountId, nodeId, rootId) {
  return `adc-directory:${JSON.stringify([origin, accountId, nodeId, rootId])}`;
}
