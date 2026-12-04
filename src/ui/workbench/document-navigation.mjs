// Only routes known to require a top-level login context. Keep the full
// original URL, including a shared document's fragment and query string.
export function needsTopLevelDocument(raw) {
  try {
    const { protocol, hostname, pathname } = new URL(raw);
    return protocol === "https:" && /(^|\.)(feishu\.cn|larksuite\.com|larkoffice\.com)$/.test(hostname)
      && (/^\/(?:docx?|wiki|sheets|base|slides|file|drive|minutes|share|login|accounts)(?:\/|$)/i.test(pathname)
        || /^(accounts|passport)\./.test(hostname));
  } catch { return false; }
}
export function openTopLevelDocument(url) {
  if (!needsTopLevelDocument(url) || navigator.userActivation?.isActive === false) return false;
  const link = document.createElement("a");
  link.href = url; link.target = "_blank"; link.rel = "noopener noreferrer";
  link.click(); return true;
}
