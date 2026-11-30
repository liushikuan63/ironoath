export function localHttpLoopbackOrigin(value) {
  if (typeof value !== 'string' || !value.trim()) return null
  let url
  try { url = new URL(value) } catch { return null }
  const ipv4Loopback = /^127(?:\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/.test(url.hostname)
  const loopback = url.hostname === 'localhost' || url.hostname === '[::1]' || ipv4Loopback
  if (!loopback || url.protocol !== 'http:' || url.username || url.password
    || url.pathname !== '/' || url.search || url.hash) return null
  return url.origin
}
