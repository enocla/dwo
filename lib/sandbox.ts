import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import { Sandbox } from '@vercel/sandbox'
import { type Res, sendJson } from './http.ts'

const name = 'dwo-browser'
const timeout = 30 * 60 * 1000

// The browser worker runs from a flat directory in the VM, so every file it imports lives in
// worker/. Node 24 runs the TypeScript sources directly.
const workerFiles = [
  'server.ts',
  'read.ts',
  'bridge.ts',
  'targets.ts',
  'browser.ts',
  'interaction.ts',
  'outline.ts',
  'package.json',
  'pnpm-lock.yaml',
]

export async function existing() {
  try {
    return await Sandbox.get({ name })
  } catch (error) {
    if ((error as { response?: { status?: number } }).response?.status === 404) return null
    throw error
  }
}

// expiresAt may describe the filesystem snapshot even when no VM is active.
// Avoid commands on a stopped sandbox since the SDK auto-resumes it.
export function running(box: Sandbox | null): boolean {
  try {
    return box?.status === 'running'
  } catch (error) {
    if ((error as Error).message.startsWith('No active session')) return false
    throw error
  }
}

export async function start(previous: Sandbox | null) {
  const box = previous
    ? await Sandbox.get({ name, resume: true })
    : await Sandbox.create({
        name,
        image: 'vercel/sandbox/node:24',
        persistent: true,
        timeout,
        // Both TTLs use 0 for no expiration. Replace the previous snapshot on stop.
        snapshotExpiration: 0,
        keepLastSnapshots: { count: 1, expiration: 0, deleteEvicted: true },
      })
  try {
    await box.writeFiles(
      await Promise.all(
        workerFiles.map(async (file) => ({
          path: file,
          content: await readFile(`worker/${file}`),
        })),
      ),
    )
    // Chromium uses NSS, which loads libsqlite3 dynamically on the first HTTPS visit.
    const installs = previous
      ? []
      : await Promise.all([
          box.runCommand('npx', [
            '--yes',
            'pnpm@12.9.0',
            'install',
            '--frozen-lockfile',
            '--ignore-scripts',
          ]),
          box.runCommand({
            cmd: 'sh',
            sudo: true,
            args: [
              '-c',
              'apt-get update -qq && apt-get install -y --no-install-recommends libsqlite3-0',
            ],
            env: { DEBIAN_FRONTEND: 'noninteractive' },
          }),
        ])
    if (installs.some((result) => result.exitCode !== 0)) throw new Error('install_failed')
    await box.runCommand({
      cmd: 'flock',
      args: ['-n', '/tmp/dwo.lock', 'node', 'server.ts'],
      detached: true,
      env: { VERCEL: '1', DWO_ENABLE_BRIDGE: process.env.DWO_ENABLE_BRIDGE === '1' ? '1' : '0' },
    })
    await delay(1000)
    return box
  } catch (error) {
    if (!previous) await box.delete().catch(() => {})
    throw error
  }
}

// What the worker's status route reports (worker/server.ts).
export interface WorkerState {
  status: string
  approved?: boolean
  source?: string
  interaction?: string | null
  canReconnect?: boolean
  retryAfter?: string
  started?: number
  expiresAt?: string
  cookies?: { name: string; value: string }[]
  steps?: string[]
  error?: string
  [key: string]: unknown
}

export async function query(
  box: Sandbox,
  input?: unknown,
  action = input ? 'page' : 'status',
): Promise<WorkerState> {
  const path = `/dev/shm/${randomUUID()}`
  try {
    const args = ['-fsS', '--max-time', '40', '--unix-socket', '/tmp/dwo.sock', '-o', path]
    if (input) {
      await box.writeFiles([
        { path: `${path}.json`, mode: 0o600, content: Buffer.from(JSON.stringify(input)) },
      ])
      args.push('--data-binary', `@${path}.json`)
    }
    args.push(`http://localhost/${action}`)
    const result = await box.runCommand('curl', args)
    if (result.exitCode !== 0) return { status: 'starting' }
    const buffer = await box.readFileToBuffer({ path })
    const output = JSON.parse(String(buffer)) as WorkerState
    if (output.started) output.expiresAt = box.expiresAt?.toISOString()
    return output
  } finally {
    await box.runCommand('rm', ['-f', path, `${path}.json`]).catch(() => {})
  }
}

export function failure(res: Res, error: unknown) {
  const { response, name, message } = error as Error & { response?: { status?: number } }
  const code = response?.status
  console.error('Sandbox request failed', code, name, message === 'install_failed' ? 'install' : '')
  return sendJson(res, code === 409 ? 409 : 502, { error: 'sandbox_unavailable' })
}
