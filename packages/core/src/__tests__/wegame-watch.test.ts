import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createCompiler, loadConfig, transformCacheKey } from '../index'
import type { Diagnostic } from '../index'
import { gameJson, tempProject, writeTree } from './wegame-helpers'

const dirs: string[] = []

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

async function project(files: Record<string, string | Buffer>) {
  const root = await tempProject(files)
  dirs.push(root)
  return root
}

const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x11])

describe('wegame watch', () => {
  it('rebuilds script, asset, and worker changes to match a clean build and ignores writes after close', async () => {
    const root = await project({
      'mpbuild.config.mjs':
        "export default { target: 'wegame', platform: 'wx', src: 'src', subPackage: { shared: 'main' }, game: { assets: ['assets/**'] } }\n",
      'src/game.ts': 'export const boot = 1\n',
      'src/game.json': gameJson({ workers: 'workers' }),
      'src/workers/compute/index.ts': 'worker.postMessage(1)\n',
      'src/assets/target.png': png,
    })
    const batches: Diagnostic[][] = []
    const compiler = createCompiler(await loadConfig(root))
    const handle = await compiler.watch({
      onDiagnostics: (diagnostics) => {
        batches.push(diagnostics)
      },
    })
    try {
      expect(batches.at(-1)?.some((item) => item.severity === 'error')).toBe(false)
      await writeFile(join(root, 'dist/USER.txt'), 'keep\n')
      await writeFile(join(root, 'src/game.ts'), 'export const boot = 2\n')
      await waitFor(async () => {
        expect(await readFile(join(root, 'dist/game.js'), 'utf8')).toContain('boot = 2')
        // 目录替换先写计划产物，再写回未管理文件。看到新 game.js 时 USER.txt 可能还没落盘。
        expect(await readFile(join(root, 'dist/USER.txt'), 'utf8')).toBe('keep\n')
      })

      const added = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x22])
      await writeFile(join(root, 'src/assets/extra.png'), added)
      await waitFor(async () => {
        expect(Buffer.from(await readFile(join(root, 'dist/assets/extra.png'))).equals(added)).toBe(true)
        expect(await readFile(join(root, 'dist/USER.txt'), 'utf8')).toBe('keep\n')
      })
      await rm(join(root, 'src/assets/extra.png'))
      await waitFor(async () => {
        expect(existsSync(join(root, 'dist/assets/extra.png'))).toBe(false)
        expect(await readFile(join(root, 'dist/USER.txt'), 'utf8')).toBe('keep\n')
      })

      await writeFile(join(root, 'src/workers/compute/path.ts'), 'export const pathScore = 3\n')
      await writeFile(
        join(root, 'src/workers/compute/index.ts'),
        "import { pathScore } from './path'\nworker.postMessage(pathScore)\n",
      )
      await waitFor(async () => {
        expect(await readFile(join(root, 'dist/workers/compute/path.js'), 'utf8')).toContain('pathScore')
        expect(await readFile(join(root, 'dist/USER.txt'), 'utf8')).toBe('keep\n')
      })

      const watched = await treeHash(join(root, 'dist'))
      delete watched['USER.txt']
      await handle.close()
      await rm(join(root, 'dist'), { recursive: true, force: true })
      const clean = await createCompiler(await loadConfig(root)).run()
      expect(clean.diagnostics.filter((item) => item.severity === 'error')).toEqual([])
      expect(await treeHash(join(root, 'dist'))).toEqual(watched)

      const calls = batches.length
      await writeFile(join(root, 'src/game.ts'), 'export const boot = 9\n')
      await new Promise((resolvePromise) => setTimeout(resolvePromise, 400))
      expect(batches.length).toBe(calls)
    } finally {
      await handle.close()
    }
  })

  it('keeps the last good output when game.json breaks and rebuilds after it is fixed', async () => {
    const good = gameJson({ deviceOrientation: 'portrait' })
    const root = await project({
      'mpbuild.config.mjs': "export default { target: 'wegame', platform: 'wx', src: 'src' }\n",
      'src/game.ts': 'export const boot = 4\n',
      'src/game.json': good,
    })
    const batches: Diagnostic[][] = []
    const handle = await createCompiler(await loadConfig(root)).watch({
      onDiagnostics: (diagnostics) => {
        batches.push(diagnostics)
      },
    })
    try {
      const before = await readFile(join(root, 'dist/game.js'), 'utf8')
      await writeFile(join(root, 'src/game.json'), '{')
      await waitFor(() => {
        expect(batches.at(-1)?.some((item) => item.code === 'WEGAME_MISSING_ENTRY')).toBe(true)
      })
      expect(await readFile(join(root, 'dist/game.js'), 'utf8')).toBe(before)

      await writeTree(root, {
        'src/game.json': gameJson({
          deviceOrientation: 'portrait',
          subpackages: [{ name: 'stage', root: 'stages/one' }],
        }),
        'src/stages/one/game.ts': 'export const stage = 1\n',
      })
      await waitFor(async () => {
        const latest = batches.at(-1) ?? []
        expect(latest.some((item) => item.severity === 'error')).toBe(false)
        expect(existsSync(join(root, 'dist/stages/one/game.js'))).toBe(true)
      })
    } finally {
      await handle.close()
    }
  })

  it('changes the transform cache key for target and json wrapping', () => {
    const base = {
      hash: 'abc',
      js: { target: 'es2018' as const, module: 'commonjs' as const },
      css: { lightningcss: true },
      minify: false,
      platform: 'wx',
      ifdefTokens: {},
      coreVersion: '5.0.0',
      swcVersion: '1',
      lightningcssVersion: '1',
      kind: 'script' as const,
      ext: '.ts',
      npmCompat: false,
    }
    const weapp = transformCacheKey({ ...base, targetId: 'weapp', jsonWrap: false })
    const wegame = transformCacheKey({ ...base, targetId: 'wegame', jsonWrap: false })
    const json = transformCacheKey({ ...base, targetId: 'wegame', jsonWrap: true, kind: 'json', ext: '.json' })
    expect(weapp).not.toBe(wegame)
    expect(wegame).not.toBe(json)
  })
})

async function waitFor(check: () => void | Promise<void>): Promise<void> {
  const started = Date.now()
  let last: unknown
  while (Date.now() - started < 5000) {
    try {
      await check()
      return
    } catch (err) {
      last = err
      await new Promise((resolvePromise) => setTimeout(resolvePromise, 50))
    }
  }
  throw last instanceof Error ? last : new Error('timed out')
}

async function treeHash(dir: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {}
  const names = await readdir(dir, { recursive: true })
  for (const name of names) {
    const rel = String(name).replace(/\\/g, '/')
    const abs = join(dir, rel)
    try {
      const bytes = await readFile(abs)
      out[rel] = createHash('sha256').update(bytes).digest('hex')
    } catch {
      // directory
    }
  }
  return out
}
