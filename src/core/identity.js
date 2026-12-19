export function sourceKey(text) {
  const value = text.trim();
  try {
    const url = new URL(value);
    if (!/^https?:$/.test(url.protocol)) return value;
    url.hash = "";
    for (const k of [...url.searchParams.keys()]) {
      if (/^utm_/i.test(k)) url.searchParams.delete(k);
    }
    return url.href.replace(/\/$/, "");
  } catch { return value; }
}
export const bodyKey = text => text.trim().replace(/\r\n?/g, "\n");
