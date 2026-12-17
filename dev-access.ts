import { execFileSync } from 'node:child_process'
import type { IncomingMessage } from 'node:http'
import { BlockList } from 'node:net'
import { hostname, networkInterfaces } from 'node:os'
import { workspaceRead } from './lib/route-table.ts'

export function hostnames() {
  const names = new Set([
    'localhost',
    hostname().toLowerCase(),
    `${hostname().toLowerCase()}.local`,
  ])
  try {
    const status = JSON.parse(
      execFileSync('tailscale', ['status', '--json'], {
        encoding: 'utf8',
        timeout: 1500,
        stdio: ['ignore', 'pipe', 'ignore'],
      }),
    )
    const name = status.Self.DNSName.toLowerCase().replace(/\.$/, '')
    if (name) {
      names.add(name)
      names.add(name.split('.')[0])
    }
  } catch {
    /* Tailscale may be unavailable. IP access still works. */
  }
  return [...names]
}

const tailnet = new BlockList()
tailnet.addSubnet('100.64.0.0', 10)
tailnet.addSubnet('fd7a:115c:a1e0::', 48, 'ipv6')

function address(ip?: string) {
  return ip?.replace(/^::ffff:/, '').split('%')[0]
}

type ClientRequest = Pick<IncomingMessage, 'headers' | 'method'> & {
  socket: Pick<IncomingMessage['socket'], 'localAddress' | 'remoteAddress'>
}
type Interfaces = Record<
  string,
  { address: string; cidr: string | null; family: string }[] | undefined
>
export function allowedClient(
  req: ClientRequest,
  names: string[],
  interfaces: Interfaces = networkInterfaces(),
) {
  const local = address(req.socket.localAddress)
  const peer = address(req.socket.remoteAddress)
  if (!local || !peer) return false
  const host = req.headers.host
    ?.toLowerCase()
    .replace(/:\d+$/, '')
    .replace(/^\[|\]$/g, '')
  if (!host || (host !== local && !names.includes(host))) return false
  if (req.headers.origin && req.headers.origin !== `http://${req.headers.host}`) return false
  if (req.headers['sec-fetch-site'] && req.headers['sec-fetch-site'] !== 'same-origin') return false
  if (!['GET', 'POST', 'PUT', 'DELETE'].includes(req.method ?? '')) return false
  if (req.headers['x-dwo-client'] !== 'workspace') return false

  for (const name of ['lo', 'tailscale0', 'wlo1']) {
    const iface = interfaces[name]?.find((i) => i.address === local)
    if (!iface?.cidr) continue
    const family = iface.family === 'IPv6' ? 'ipv6' : 'ipv4'
    if (name === 'tailscale0') return tailnet.check(peer, family)
    const subnet = new BlockList()
    subnet.addSubnet(local, Number(iface.cidr.split('/')[1]), family)
    return subnet.check(peer, family)
  }
  return false
}

// Keep the owner key scoped to the workspace's requests: the same routes a browser cookie may
// use in production (lib/route-table.ts).
export function workspacePath(url: string, method = 'GET') {
  const [path, query = ''] = url.split('?', 2)
  const params = new URLSearchParams(query)
  // Vercel's rewrite adds __path, so a supplied one could pick a different route upstream.
  if (!path.startsWith('/api/v1/') || params.has('__path')) return false
  return workspaceRead(method, path.slice('/api/v1'.length), params)
}
