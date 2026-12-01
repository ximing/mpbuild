import { link, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createCompiler, startWatch } from '../index'
import type { ModuleGraph, Plugin } from '../index'
import { commitOutput } from '../compile/output-boundary'
import { buildWegame, gameJson, tempProject, wegameConfig, writeTree } from './wegame-helpers'

const dirs: string[] = []
const emptyGraph: ModuleGraph = { entries: [], nodes: new Map(), edges: [], packages: [] }

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

async function project(files: Record<string, string | Buffer>) {
  const root = await tempProject(files)
  dirs.push(root)
  return root
}

function errorsOf(diagnostics: Array<{ severity: string; code: string }>) {
  return diagnostics.filter((item) => item.severity === 'error')
}

describe('wegame review round 2 output boundary', () => {
  it('does not write a plugin file outside the output directory', async () => {
    const root = await project({
      'src/game.ts': 'export const boot = 1\n',
      'src/game.json': gameJson({}),
      'outside.txt': 'keep\n',
    })
    const plugins: Plugin[] = []
    const compiler = createCompiler(wegameConfig(root, { plugins }))
    expect(errorsOf((await compiler.run()).diagnostics)).toEqual([])
    plugins.push({
      name: 'outside',
      generate(_file, ctx) {
        return { destPath: `${ctx.outputDir}/../outside.txt`, content: 'overwritten' }
      },
    })
    await writeFile(join(root, 'src/game.ts'), 'export const boot = 99\n')
    const failed = await compiler.run()
    expect(failed.diagnostics.some((item) => item.code === 'WEGAME_OUTPUT_ESCAPE')).toBe(true)
    expect(await readFile(join(root, 'outside.txt'), 'utf8')).toBe('keep\n')
    expect(await readFile(join(root, 'dist/game.js'), 'utf8')).toContain('boot = 1')
  })

  it('rejects an output symlink that would overwrite a file outside the tree', async () => {
    const root = await project({
      'src/game.ts': 'export const boot = 1\n',
      'src/game.json': gameJson({}),
      'outside/a.js': 'safe\n',
    })
    const compiler = createCompiler(wegameConfig(root, { output: { dir: 'dist', npm: 'npm', clean: false, componentRelative: true } }))
    expect(errorsOf((await compiler.run()).diagnostics)).toEqual([])
    await symlink(join(root, 'outside'), join(root, 'dist/shared'))
    await writeTree(root, {
      'src/shared/a.ts': 'export const leaked = 1\n',
      'src/game.ts': "export { leaked } from './shared/a'\n",
    })
    const failed = await compiler.run()
    expect(failed.diagnostics.some((item) => item.code === 'WEGAME_OUTPUT_ESCAPE')).toBe(true)
    expect(await readFile(join(root, 'outside/a.js'), 'utf8')).toBe('safe\n')
    expect(await readFile(join(root, 'dist/game.js'), 'utf8')).toContain('boot = 1')
  })

  it('rejects a size report symlink that points at game.js before replacing the entry', async () => {
    const root = await project({
      'src/game.ts': 'export const boot = 1\n',
      'src/game.json': gameJson({}),
    })
    const config = wegameConfig(root, { game: { assets: [], sizeReport: 'reports/size.json' } })
    const compiler = createCompiler(config)
    expect(errorsOf((await compiler.run()).diagnostics)).toEqual([])
    const before = await readFile(join(root, 'dist/game.js'), 'utf8')
    await symlink(join(root, 'dist'), join(root, 'report-link'))
    config.game = { assets: [], sizeReport: 'report-link/game.js' }
    await writeFile(join(root, 'src/game.ts'), 'export const boot = 99\n')
    const failed = await compiler.run()
    expect(failed.diagnostics.some((item) => item.code === 'WEGAME_SIZE_REPORT')).toBe(true)
    expect(await readFile(join(root, 'dist/game.js'), 'utf8')).toBe(before)
    expect(before).toContain('boot = 1')
  })

  it('rejects a size report whose parent is a file without replacing the previous output', async () => {
    const root = await project({
      'src/game.ts': 'export const boot = 1\n',
      'src/game.json': gameJson({}),
    })
    const config = wegameConfig(root, { game: { assets: [], sizeReport: 'reports/size.json' } })
    const compiler = createCompiler(config)
    expect(errorsOf((await compiler.run()).diagnostics)).toEqual([])
    await writeFile(join(root, 'blocked'), 'not-a-directory')
    config.game = { assets: [], sizeReport: 'blocked/report.json' }
    await writeFile(join(root, 'src/game.ts'), 'export const boot = 99\n')
    const failed = await compiler.run()
    expect(failed.diagnostics.some((item) => item.code === 'WEGAME_SIZE_REPORT')).toBe(true)
    expect(failed.diagnostics.some((item) => item.message.includes('parent is a file'))).toBe(true)
    expect(await readFile(join(root, 'dist/game.js'), 'utf8')).toContain('boot = 1')
    expect(await readFile(join(root, 'blocked'), 'utf8')).toBe('not-a-directory')
  })

  it('keeps a nested preserve file across clean and leaves it untouched when a later build fails', async () => {
    const root = await project({
      'src/game.ts': 'export const boot = 1\n',
      'src/game.json': gameJson({}),
    })
    await mkdir(join(root, 'dist/nested'), { recursive: true })
    await writeFile(join(root, 'dist/nested/USER.txt'), 'keep-user')
    await writeFile(join(root, 'dist/junk.txt'), 'junk')
    const plugins: Plugin[] = [
      {
        name: 'keep-user',
        generate(_file, ctx) {
          return { destPath: `${ctx.outputDir}/nested/USER.txt`, preserve: true }
        },
      },
    ]
    const compiler = createCompiler(wegameConfig(root, { plugins, output: { dir: 'dist', npm: 'npm', clean: true, componentRelative: true } }))
    expect(errorsOf((await compiler.run()).diagnostics)).toEqual([])
    expect(await readFile(join(root, 'dist/nested/USER.txt'), 'utf8')).toBe('keep-user')
    expect(await readFile(join(root, 'dist/game.js'), 'utf8')).toContain('boot = 1')
    await expect(readFile(join(root, 'dist/junk.txt'))).rejects.toThrow()
    const kept = await readFile(join(root, 'dist/nested/USER.txt'))
    const game = await readFile(join(root, 'dist/game.js'))
    plugins.push({
      name: 'outside',
      generate(_file, ctx) {
        return { destPath: `${ctx.outputDir}/../outside.txt`, content: 'overwritten' }
      },
    })
    await writeFile(join(root, 'outside.txt'), 'keep\n')
    await writeFile(join(root, 'src/game.ts'), 'export const boot = 99\n')
    const failed = await compiler.run()
    expect(failed.diagnostics.some((item) => item.code === 'WEGAME_OUTPUT_ESCAPE')).toBe(true)
    expect(await readFile(join(root, 'dist/nested/USER.txt'))).toEqual(kept)
    expect(await readFile(join(root, 'dist/game.js'))).toEqual(game)
    expect(await readFile(join(root, 'outside.txt'), 'utf8')).toBe('keep\n')
  })

  it('rejects two output paths that are one physical file', async () => {
    const root = await project({
      'src/game.ts': 'export const boot = 1\n',
      'src/game.json': gameJson({}),
    })
    const plugins: Plugin[] = []
    const compiler = createCompiler(wegameConfig(root, { plugins }))
    expect(errorsOf((await compiler.run()).diagnostics)).toEqual([])
    const before = await readFile(join(root, 'dist/game.js'))
    await link(join(root, 'dist/game.js'), join(root, 'dist/alias.js'))
    plugins.push({
      name: 'alias',
      generate(_file, ctx) {
        return { destPath: `${ctx.outputDir}/alias.js`, content: 'hacked' }
      },
    })
    await writeFile(join(root, 'src/game.ts'), 'export const boot = 99\n')
    const failed = await compiler.run()
    expect(failed.diagnostics.some((item) => item.code === 'WEGAME_OUTPUT_CONFLICT')).toBe(true)
    expect(await readFile(join(root, 'dist/game.js'))).toEqual(before)
  })

  it('rejects a report parent that is a file before replacing the output', async () => {
    const root = await project({})
    dirs.push(root)
    await mkdir(join(root, 'dist'), { recursive: true })
    await writeFile(join(root, 'dist/game.js'), 'old')
    await writeFile(join(root, 'blocked'), 'file')
    await expect(
      commitOutput({
        outputDir: join(root, 'dist'),
        files: [{ rel: 'game.js', content: Buffer.from('new') }],
        reportPath: join(root, 'blocked/report.json'),
        reportText: '{}\n',
      }),
    ).rejects.toThrow()
    expect(await readFile(join(root, 'dist/game.js'), 'utf8')).toBe('old')
    expect(await readFile(join(root, 'blocked'), 'utf8')).toBe('file')
  })
})

describe('wegame review round 2 final scripts', () => {
  it('rejects plugin worker JS that requires the main domain', async () => {
    const root = await project({
      'src/game.ts': 'export const boot = 1\n',
      'src/game.json': gameJson({ workers: 'workers' }),
      'src/workers/compute/index.ts': 'worker.postMessage(1)\n',
    })
    const plugins: Plugin[] = []
    const compiler = createCompiler(wegameConfig(root, { plugins }))
    expect(errorsOf((await compiler.run()).diagnostics)).toEqual([])
    const before = await readFile(join(root, 'dist/game.js'))
    plugins.push({
      name: 'extra-worker',
      generate(_file, ctx) {
        return { destPath: `${ctx.outputDir}/workers/extra.js`, content: "module.exports = require('../game.js')\n" }
      },
    })
    const failed = await compiler.run()
    expect(failed.diagnostics.some((item) => item.code === 'WEGAME_DOMAIN_BOUNDARY')).toBe(true)
    await expect(readFile(join(root, 'dist/workers/extra.js'))).rejects.toThrow()
    expect(await readFile(join(root, 'dist/game.js'))).toEqual(before)
  })

  it('allows plugin JS that stays inside one package root and rejects the other dependency forms', async () => {
    const root = await project({
      'src/game.ts': 'export const boot = 1\n',
      'src/game.json': gameJson({ workers: 'workers' }),
      'src/workers/compute/index.ts': 'worker.postMessage(1)\n',
    })
    const plugins: Plugin[] = [
      {
        name: 'worker-pair',
        generate(_file, ctx) {
          return [
            { destPath: `${ctx.outputDir}/workers/extra.js`, content: "module.exports = require('./other.js')\n" },
            { destPath: `${ctx.outputDir}/workers/other.js`, content: 'module.exports = 1\n' },
          ]
        },
      },
    ]
    const compiler = createCompiler(wegameConfig(root, { plugins }))
    expect(errorsOf((await compiler.run()).diagnostics)).toEqual([])
    expect(await readFile(join(root, 'dist/workers/extra.js'), 'utf8')).toContain("require('./other.js')")
    plugins[0] = {
      name: 'worker-bad',
      generate(_file, ctx) {
        return { destPath: `${ctx.outputDir}/workers/bad.js`, content: "const r = require\nr('./other.js')\nrequire('fs')\nrequire('./' + 'missing.js')\n" }
      },
    }
    const failed = await compiler.run()
    const codes = failed.diagnostics.map((item) => item.code)
    expect(codes).toContain('WEGAME_REQUIRE_ESCAPE')
    expect(codes).toContain('WEGAME_NODE_BUILTIN')
    expect(codes).toContain('WEGAME_DYNAMIC_SPECIFIER')
    await expect(readFile(join(root, 'dist/workers/bad.js'))).rejects.toThrow()
  })

  it('audits unmanaged JS that is not a planned module', async () => {
    const root = await project({
      'src/game.ts': 'export const boot = 1\n',
      'src/game.json': gameJson({ openDataContext: 'open-data' }),
      'src/open-data/index.ts': 'wx.onMessage(() => undefined)\n',
    })
    const compiler = createCompiler(wegameConfig(root, { output: { dir: 'dist', npm: 'npm', clean: false, componentRelative: true } }))
    expect(errorsOf((await compiler.run()).diagnostics)).toEqual([])
    const before = await readFile(join(root, 'dist/game.js'))
    await writeFile(join(root, 'dist/open-data/extra.js'), "module.exports = require('../game.js')\n")
    await writeFile(join(root, 'src/game.ts'), 'export const boot = 2\n')
    const failed = await compiler.run()
    expect(failed.diagnostics.some((item) => item.code === 'WEGAME_DOMAIN_BOUNDARY')).toBe(true)
    expect(await readFile(join(root, 'dist/game.js'))).toEqual(before)
  })
})

describe('wegame review round 2 staged reads', () => {
  it('reads this round from readStagedFile on a cold build and a rebuild', async () => {
    const root = await project({
      'src/game.ts': 'export const boot = 1\n',
      'src/game.json': gameJson({}),
    })
    const compiler = createCompiler(wegameConfig(root, {
      plugins: [{
        name: 'snapshot',
        generate(_file, ctx) {
          const staged = ctx.readStagedFile?.('game.js') ?? Buffer.from('missing')
          return { destPath: `${ctx.outputDir}/snapshot.txt`, content: staged }
        },
      }],
    }))
    expect(errorsOf((await compiler.run()).diagnostics)).toEqual([])
    const firstGame = await readFile(join(root, 'dist/game.js'))
    const firstSnap = await readFile(join(root, 'dist/snapshot.txt'))
    expect(firstSnap).toEqual(firstGame)
    expect(firstSnap.toString('utf8')).toContain('boot = 1')
    expect(firstSnap.toString('utf8')).not.toContain('missing')
    await writeFile(join(root, 'src/game.ts'), 'export const boot = 99\n')
    expect(errorsOf((await compiler.run()).diagnostics)).toEqual([])
    const nextGame = await readFile(join(root, 'dist/game.js'), 'utf8')
    const nextSnap = await readFile(join(root, 'dist/snapshot.txt'), 'utf8')
    expect(nextSnap).toBe(nextGame)
    expect(nextSnap).toContain('boot = 99')
    expect(nextSnap).not.toContain('boot = 1')
  })
})

describe('wegame review round 2 watcher close', () => {
  it('waits for an in-flight tick and does not write after close resolves', async () => {
    const root = await project({
      'src/game.ts': 'export const boot = 1\n',
      'src/game.json': gameJson({}),
    })
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    let entered!: () => void
    const enteredPromise = new Promise<void>((resolve) => {
      entered = resolve
    })
    let phase = 0
    const compiler = createCompiler(wegameConfig(root, {
      plugins: [{
        name: 'gate',
        async generate(_file, ctx) {
          phase += 1
          if (phase > 1) {
            entered()
            await gate
          }
          const staged = ctx.readStagedFile?.('game.js')?.toString('utf8') ?? ''
          return { destPath: `${ctx.outputDir}/gate.txt`, content: staged.includes('boot = 99') ? '99' : '1' }
        },
      }],
    }))
    const handle = await compiler.watch()
    try {
      expect(await readFile(join(root, 'dist/gate.txt'), 'utf8')).toBe('1')
      await writeFile(join(root, 'src/game.ts'), 'export const boot = 99\n')
      await enteredPromise
      let settled = false
      const closing = handle.close().then(() => {
        settled = true
      })
      await Promise.resolve()
      expect(settled).toBe(false)
      expect(await readFile(join(root, 'dist/gate.txt'), 'utf8')).toBe('1')
      release()
      await closing
      expect(settled).toBe(true)
      expect(await readFile(join(root, 'dist/gate.txt'), 'utf8')).toBe('99')
      expect(phase).toBe(2)
      expect(phase).toBe(2)
    } finally {
      release()
      await handle.close()
    }
  }, 15000)

  it('returns from close called inside onTick', async () => {
    const root = await project({ 'src/app.js': 'App({})\n' })
    const file = join(root, 'src/app.js')
    let watched!: { close(): Promise<void> }
    let finished = false
    let resolveDone!: () => void
    const done = new Promise<void>((resolve) => {
      resolveDone = resolve
    })
    watched = await startWatch({
      paths: [file],
      srcDir: join(root, 'src'),
      graph: emptyGraph,
      outputDir: join(root, 'dist'),
      onTick: async () => {
        await watched.close()
        finished = true
        resolveDone()
      },
      onConfigChange: async () => {},
    })
    await writeFile(file, 'App({ x: 1 })\n')
    await Promise.race([
      done,
      new Promise((_resolve, reject) => {
        setTimeout(() => reject(new Error('close from onTick deadlocked')), 4000)
      }),
    ])
    expect(finished).toBe(true)
  }, 15000)

  it('reports a tick rejection instead of an unhandled rejection', async () => {
    const root = await project({ 'src/app.js': 'App({})\n' })
    const file = join(root, 'src/app.js')
    let resolveSeen!: (message: string) => void
    const seen = new Promise<string>((resolve) => {
      resolveSeen = resolve
    })
    const handle = await startWatch({
      paths: [file],
      srcDir: join(root, 'src'),
      graph: emptyGraph,
      outputDir: join(root, 'dist'),
      onTick: async () => {
        throw new Error('tick failed')
      },
      onConfigChange: async () => {},
      onError: (error) => {
        resolveSeen(error instanceof Error ? error.message : String(error))
      },
    })
    try {
      await writeFile(file, 'App({ x: 2 })\n')
      await expect(seen).resolves.toContain('tick failed')
    } finally {
      await handle.close()
    }
  }, 15000)
})
