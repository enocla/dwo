import { Sandbox } from '@vercel/sandbox'
import { readFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'

const name = 'dwo-browser'
const timeout = 30 * 60 * 1000

export async function existing() {
  try {
    return await Sandbox.get({ name })
  } catch (error) {
    if (error.response?.status === 404) return null
    throw error
  }
}

// expiresAt may describe the filesystem snapshot even when no VM is active.
// Avoid commands on a stopped sandbox since the SDK auto-resumes it.
export function running(box) {
  try {
    return box?.status === 'running'
  } catch (error) {
    if (error.message.startsWith('No active session')) return false
    throw error
  }
}

export async function start(previous) {
  const box = previous
    ? await Sandbox.get({ name, resume: true })
    : await Sandbox.create({
        name, image: 'vercel/sandbox/node:24', persistent: true, timeout,
        // Both TTLs use 0 for no expiration. Replace the previous snapshot on stop.
        snapshotExpiration: 0,
        keepLastSnapshots: { count: 1, expiration: 0, deleteEvicted: true }
      })
  try {
    const files = ['worker/server.js', 'worker/read.js', 'worker/bridge.js', 'worker/targets.js', 'worker/package.json',
      'worker/pnpm-lock.yaml', 'lib/browser.js', 'lib/interaction.js']
    await box.writeFiles(await Promise.all(files.map(async file => ({
      path: file.split('/').pop(), content: await readFile(file)
    }))))
    // Chromium uses NSS, which loads libsqlite3 dynamically on the first HTTPS visit.
    const installs = previous ? [] : await Promise.all([
      box.runCommand('npx', ['--yes', 'pnpm@12.9.0', 'install', '--frozen-lockfile', '--ignore-scripts']),
      box.runCommand({
        cmd: 'sh', sudo: true,
        args: ['-c', 'apt-get update -qq && apt-get install -y --no-install-recommends libsqlite3-0'],
        env: { DEBIAN_FRONTEND: 'noninteractive' }
      })
    ])
    if (installs.some(result => result.exitCode !== 0)) throw new Error('install_failed')
    await box.runCommand({ cmd: 'flock', args: ['-n', '/tmp/dwo.lock', 'node', 'server.js'], detached: true, env: { VERCEL: '1', DWO_ENABLE_BRIDGE: process.env.DWO_ENABLE_BRIDGE === '1' ? '1' : '0' } })
    await delay(1000)
    return box
  } catch (error) {
    if (!previous) await box.delete().catch(() => {})
    throw error
  }
}

export async function query(box, input, action = input ? 'page' : 'status') {
  const path = '/dev/shm/' + randomUUID()
  try {
    const args = ['-fsS', '--max-time', '40', '--unix-socket', '/tmp/dwo.sock', '-o', path]
    if (input) {
      await box.writeFiles([{ path: path + '.json', mode: 0o600, content: Buffer.from(JSON.stringify(input)) }])
      args.push('--data-binary', '@' + path + '.json')
    }
    args.push('http://localhost/' + action)
    const result = await box.runCommand('curl', args)
    if (result.exitCode !== 0) return { status: 'starting' }
    const output = JSON.parse((await box.readFileToBuffer({ path })).toString())
    if (output.started) output.expiresAt = box.expiresAt?.toISOString()
    return output
  } finally {
    await box.runCommand('rm', ['-f', path, path + '.json']).catch(() => {})
  }
}

export function failure(res, error) {
  const code = error.response?.status
  console.error('Sandbox request failed', code, error.name, error.message === 'install_failed' ? 'install' : '')
  return res.status(code === 409 ? 409 : 502).json({ error: 'sandbox_unavailable' })
}
