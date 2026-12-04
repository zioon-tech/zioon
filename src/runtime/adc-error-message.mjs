const messages = {
  adc_workspace_disabled: "当前服务尚未启用 ADC 终端功能，请联系管理员。",
  adc_workspace_reauthorization_required: "当前 ADC 授权不包含终端权限，请在 ADC 菜单中选择「更换授权」，完成登录后重新新建终端。",
  adc_connection_required: "请先连接 ADC，并选择可访问此目录的授权。",
  adc_connection_generation_changed: "ADC 连接已变化，请刷新后重新选择目录。",
  adc_resource_grant_changed: "ADC 目录授权已变化，请刷新后重新选择已授权的目录。",
  resource_unavailable: "此目录已不可用，请刷新后重新选择。",
  resource_draining: "此目录暂不接受新的连接，请选择其他目录。",
  adc_workspace_consent_denied: "已取消目录访问确认。",
  adc_workspace_consent_expired: "目录访问确认已过期，请重试。",
  adc_workspace_consent_identity_changed: "ADC 账号或授权已变化，请重新连接。"
};

export function adcErrorMessage(value) {
  const code = value?.code || value?.error?.details?.reason || value?.error?.code
    || (typeof value?.error === "string" ? value.error : "");
  return messages[code] || value?.error?.message || value?.message
    || (typeof value?.error === "string" ? value.error : "") || `HTTP ${value?.status || 500}`;
}
