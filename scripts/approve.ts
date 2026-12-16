import { type ChildProcess, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import type { Sandbox } from '@vercel/sandbox'
import { existing, running } from '../lib/sandbox.ts'
import { browserEnv } from '../worker/browser.ts'
import { request } from './client.ts'

async function showPrompt(box: Sandbox): Promise<ChildProcess | undefined> {
  // Never print frames to a command log. The owner must have direct project access.
  const path = `/dev/shm/${randomUUID()}`
  try {
    const command = await box.runCommand('curl', [
      '--max-time',
      '5',
      '--unix-socket',
      '/tmp/dwo-owner.sock',
      '-fsS',
      '-o',
      path,
      'http://localhost/',
    ])
    if (command.exitCode !== 0) return
    const image = await box.readFileToBuffer({ path })
    if (!image?.length) return
    const viewer = spawn(
      'mpv',
      [
        '--no-config',
        '--no-terminal',
        '--no-audio',
        '--image-display-duration=60',
        '--title=Waterloo sign-in on Vercel',
        '-',
      ],
      { env: browserEnv(), stdio: ['pipe', 'ignore', 'ignore'] },
    )
    await new Promise((resolve, reject) => {
      viewer.once('error', reject)
      viewer.once('spawn', resolve)
    })
    viewer.stdin?.on('error', () => {})
    viewer.stdin?.end(image)
    return viewer
  } finally {
    await box.runCommand('rm', ['-f', path]).catch(() => {})
  }
}

async function run() {
  // Check project access before initiating authentication.
  await existing()
  let state = await request('POST')
  let initiated = false
  let viewer: ChildProcess | undefined
  const deadline = Date.now() + 180000
  try {
    while (Date.now() < deadline) {
      if (state.approved) {
        console.log('Waterloo sign-in confirmed on Vercel.')
        return
      }
      if (state.status === 'sign_in_required' && !initiated && !state.retryAfter) {
        initiated = true
        state = await request('POST', { login: true })
        continue
      }
      if (state.interaction === 'verified_push' && !viewer) {
        const box = await existing()
        if (!box || !running(box)) break
        viewer = await showPrompt(box)
        if (viewer)
          console.log('Verify the sign-in details and follow the displayed prompt in Duo Mobile.')
      }
      if (
        ![
          'launching',
          'starting',
          'signing_in',
          'duo_approval_required',
          'opening_crowdmark',
        ].includes(state.status)
      ) {
        break
      }
      await delay(1800)
      state = await request('GET')
    }
    console.error('Sign-in incomplete.', state.status || state.error, state.retryAfter || '')
    process.exitCode = 1
  } finally {
    viewer?.kill()
  }
}

run().catch(() => {
  console.error('Could not open the Vercel session. Check project access, the agent key and mpv.')
  process.exitCode = 1
})
