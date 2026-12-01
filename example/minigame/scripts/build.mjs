import { spawn } from 'node:child_process'
import { cp, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const variantFlag = process.argv.indexOf('--variant')
const variant = variantFlag === -1 ? 'default' : process.argv[variantFlag + 1]
const watch = process.argv.includes('--watch')

if (variant !== 'default' && variant !== 'worker-subpackage') {
  console.error('unknown variant ' + variant)
  process.exit(1)
}

if (variant === 'worker-subpackage') {
  const dest = join(root, 'src-worker-subpackage')
  await rm(dest, { recursive: true, force: true })
  await cp(join(root, 'src'), dest, { recursive: true })
  await writeFile(join(dest, 'game.json'), await readFile(join(root, 'variants/worker-subpackage/game.json')))
  await writeFile(
    join(dest, 'build-flags.ts'),
    "export const workerMode = 'subpackage' as 'direct' | 'subpackage'\n",
  )
}

const cli = join(root, '../../packages/cli/bin/mpb.js')
const child = spawn(process.execPath, [cli, 'build', ...(watch ? ['--watch'] : [])], {
  cwd: root,
  env: {
    ...process.env,
    MINIGAME_VARIANT: variant === 'worker-subpackage' ? 'worker-subpackage' : '',
  },
  stdio: 'inherit',
})
child.on('exit', (code, signal) => {
  if (signal) {
    process.kill(process.pid, signal)
    return
  }
  process.exit(code ?? 1)
})
