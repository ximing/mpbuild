import { spawnSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { repoRoot } from './repo'

const example = join(repoRoot, 'example/minigame')
const cli = join(repoRoot, 'packages/cli/bin/mpb.js')

function run(args: string[]) {
  return spawnSync(process.execPath, args, {
    cwd: example,
    encoding: 'utf8',
    env: process.env,
  })
}

describe('minigame demo', () => {
  it('builds both variants with the repo CLI and passes verify', () => {
    expect(existsSync(cli), 'run pnpm build before this test').toBe(true)
    const build = run(['scripts/build.mjs'])
    expect(build.status, build.stdout + build.stderr).toBe(0)
    const verify = run(['scripts/verify-output.mjs'])
    expect(verify.status, verify.stdout + verify.stderr).toBe(0)
    const simulated = run(['scripts/simulate-host.mjs'])
    expect(simulated.status, simulated.stdout + simulated.stderr).toBe(0)
    const self = run(['scripts/verify-selftest.mjs'])
    expect(self.status, self.stdout + self.stderr).toBe(0)

    const worker = run(['scripts/build.mjs', '--variant', 'worker-subpackage'])
    expect(worker.status, worker.stdout + worker.stderr).toBe(0)
    const workerVerify = run(['scripts/verify-output.mjs', '--variant', 'worker-subpackage'])
    expect(workerVerify.status, workerVerify.stdout + workerVerify.stderr).toBe(0)
    const workerSim = run(['scripts/simulate-host.mjs', '--variant', 'worker-subpackage'])
    expect(workerSim.status, workerSim.stdout + workerSim.stderr).toBe(0)
    const workerSelf = run(['scripts/verify-selftest.mjs', '--variant', 'worker-subpackage'])
    expect(workerSelf.status, workerSelf.stdout + workerSelf.stderr).toBe(0)
  }, 120_000)
})
