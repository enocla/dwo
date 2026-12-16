import { strict as assert } from 'node:assert'
import { test } from 'node:test'
import { allowedClient, workspacePath } from '../dev-access.ts'

const interfaces = {
  lo: [{ address: '127.0.0.1', cidr: '127.0.0.1/8', family: 'IPv4' }],
  wlo1: [{ address: '192.168.1.3', cidr: '192.168.1.3/24', family: 'IPv4' }],
  tailscale0: [{ address: '100.70.1.2', cidr: '100.70.1.2/32', family: 'IPv4' }],
  docker0: [{ address: '172.17.0.1', cidr: '172.17.0.1/16', family: 'IPv4' }],
}
function permits(
  localAddress: string,
  remoteAddress: string,
  headers: Record<string, string | undefined> = {},
) {
  return allowedClient(
    {
      method: 'GET',
      headers: { host: `${localAddress}:5173`, 'x-dwo-client': 'workspace', ...headers },
      socket: { localAddress, remoteAddress },
    },
    ['bort'],
    interfaces,
  )
}
test('plain HTTP on loopback, the connected WLAN and Tailscale allows workspace reads', () => {
  assert.ok(permits('127.0.0.1', '127.0.0.1'))
  assert.ok(permits('192.168.1.3', '192.168.1.200'))
  assert.ok(permits('::ffff:100.70.1.2', '::ffff:100.91.2.7', { host: 'bort:5173' }))
})
test('keyless requests require a permitted connection, host and same-origin client', () => {
  assert.ok(!permits('172.17.0.1', '172.17.0.2'))
  assert.ok(!permits('192.168.1.3', '192.168.2.1'))
  assert.ok(!permits('100.70.1.2', '192.168.1.1'))
  for (const headers of [
    { host: 'unrelated.example' },
    { origin: 'http://unrelated.example' },
    { 'sec-fetch-site': 'cross-site' },
    { 'x-dwo-client': '' },
  ]) {
    assert.ok(!permits('192.168.1.3', '192.168.1.200', headers))
  }
})
test('the proxy only forwards read-only workspace requests', () => {
  for (const path of [
    'courses?current=true',
    'courses/123/content',
    'courses/123/image',
    'courses/123/content/topics/456/file',
    'courses/123/announcements',
    'courses/123/announcements/7/attachments/8',
    'files?url=%2Fcontent%2Fenforced%2Fpic.jpg',
    'courses/123/grades',
    'courses/123/announcements/7',
    'courses/123/assignments/9/submissions/1/files/2',
    'courses/123/discussions/4/topics/5/posts',
    'crowdmark/courses',
    'crowdmark/courses/math-237-fall-2026',
    'crowdmark/results/929b971d-0cbd-4c76-94f9-f78c647a610f',
    'courses/123/crowdmark',
    'courses/123/links?url=%2Fd2l%2Fcommon%2Fdialogs%2FquickLink%2FquickLink.d2l%3Fou%3D123',
  ])
    assert.ok(workspacePath(`/api/v1/${path}`))
  for (const path of [
    'session',
    'raw/d2l/api/le',
    'me',
    'notifications',
    'courses/123/content/archive',
    'crowdmark/session',
    'crowdmark/results/not-a-uuid',
    'files?url=/d2l/api/le',
    'courses/123/content?__path=session',
  ])
    assert.ok(!workspacePath(`/api/v1/${path}`))
})
