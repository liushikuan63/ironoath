import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../..', import.meta.url))
const script = fileURLToPath(new URL('../verify-hero-grow-runtime.mjs', import.meta.url))
const loader = `const calls = []
globalThis.fetch = async (url, options = {}) => {
  calls.push({ url, redirect: options.redirect ?? null })
  return new Response(JSON.stringify({ code: 900001 }), { status: 503 })
}
process.on('exit', (exitCode) => console.log('HERO_GUARD_RESULT ' + JSON.stringify({ exitCode, calls })))`
const preload = `data:text/javascript,${encodeURIComponent(loader)}`
const cases = [
  ['missing', undefined, false], ['empty', '', false], ['invalid', 'not-an-origin', false],
  ['external HTTP', 'http://example.invalid:18801', false],
  ['external HTTPS', 'https://example.invalid', false],
  ['localhost lookalike', 'http://localhost.example.invalid:18801', false],
  ['private network', 'http://192.168.1.10:18801', false],
  ['wildcard', 'http://0.0.0.0:18801', false],
  ['local HTTPS', 'https://localhost:18801', false],
  ['local FTP', 'ftp://127.0.0.1:18801', false],
  ['credentials', 'http://fixture:fixture@127.0.0.1:18801', false],
  ['path', 'http://127.0.0.1:18801/api', false],
  ['query', 'http://127.0.0.1:18801?fixture=1', false],
  ['fragment', 'http://127.0.0.1:18801#fixture', false],
  ['nonlocal IPv6', 'http://[2001:db8::1]:18801', false],
  ['localhost', 'http://localhost:18801', true],
  ['IPv4 loopback', 'http://127.0.0.1:18801', true],
  ['IPv4 loopback range', 'http://127.8.9.10:18801/', true],
  ['IPv6 loopback', 'http://[::1]:18801', true],
]

for (const [name, backend, allowed] of cases) {
  test(`hero backend guard: ${name}`, () => {
    const env = { ...process.env }
    for (const key of Object.keys(env)) if (key.startsWith('HERO_GROW_') || key === 'BACKEND_ORIGIN') delete env[key]
    if (backend !== undefined) env.BACKEND_ORIGIN = backend
    const child = spawnSync(process.execPath, ['--import', preload, script], {
      cwd: root, env, encoding: 'utf8', windowsHide: true, timeout: 15000, maxBuffer: 65536,
    })
    assert.ifError(child.error)
    assert.equal(child.status, 2, child.stderr)
    const marker = child.stdout.split(/\r?\n/).find((line) => line.startsWith('HERO_GUARD_RESULT '))
    assert.ok(marker, 'The offline fetch fixture must execute')
    const observed = JSON.parse(marker.slice('HERO_GUARD_RESULT '.length))
    assert.equal(observed.exitCode, 2)
    assert.deepEqual(observed.calls, allowed ? [{ url: `${new URL(backend).origin}/player/init`, redirect: 'error' }] : [])
  })
}
