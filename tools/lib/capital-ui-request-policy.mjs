export function capitalUiRequestViolation({ origin, method, path, search = '', body, headers = {} },
  { backend, preview, deviceId, playerId }) {
  if (origin !== backend && origin !== preview) return 'origin'
  if (method === 'GET') return null
  if (origin !== backend || method !== 'POST' || search !== '') return 'mutation'
  if (path === '/nation/capital/migrate') return null
  if (path === '/ops/app/version' && typeof playerId === 'string' && playerId.length > 0
    && typeof body?.clientVersion === 'string' && body.clientVersion.trim().length > 0
    && (body.playerId === null || body.playerId === playerId)
    && (headers['x-player-id'] === undefined || headers['x-player-id'] === playerId)
    && Object.keys(body).every(key => ['clientVersion', 'playerId'].includes(key))) return null
  if (path === '/alliance/sync' && typeof playerId === 'string' && playerId.length > 0
    && headers['x-player-id'] === playerId && Number.isSafeInteger(body?.version) && body.version >= 0
    && typeof body.wantMembers === 'boolean'
    && Object.keys(body).every(key => ['version', 'wantMembers'].includes(key))) return null
  if (path === '/ops/track/batch' && typeof playerId === 'string' && playerId.length > 0
    && (headers['x-player-id'] === undefined || headers['x-player-id'] === playerId)) return 'telemetry'
  return path === '/player/init' && typeof deviceId === 'string' && deviceId.length > 0
    && body?.deviceId === deviceId && (body.wxCode === undefined || body.wxCode === '')
    ? null : 'mutation'
}

export async function forwardCapitalUiRoute(route) {
  const response = await route.fetch({ maxRedirects: 0 })
  const status = response.status()
  if (status >= 300 && status < 400) {
    await route.abort('blockedbyclient')
    return status
  }
  await route.fulfill({ response })
  return null
}

export function capitalUiWebSocketAllowed(value, { backend, playerId }) {
  let url
  try { url = new URL(value) } catch { return false }
  const expected = new URL('/ws', backend.replace(/^http:/, 'ws:'))
  return url.origin === expected.origin && url.pathname === '/ws' && !url.hash && !url.username && !url.password
    && [...url.searchParams.keys()].every(key => ['playerId', 'token'].includes(key))
    && typeof playerId === 'string' && playerId.length > 0
    && url.searchParams.getAll('playerId').length === 1 && url.searchParams.get('playerId') === playerId
    && url.searchParams.getAll('token').length <= 1
}
