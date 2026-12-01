import { createHash } from 'node:crypto'
import { link, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { copy, createCompiler, loadConfig } from '../index'
import type { Plugin } from '../index'
import { traceConfigModules } from '../config/deps.js'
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

function errorsOf(diagnostics: Array<{ severity: string; code: string }>) {
  return diagnostics.filter((item) => item.severity === 'error').map((item) => item.code)
}

async function sha(file: string): Promise<string> {
  return createHash('sha256').update(await readFile(file)).digest('hex')
}

const gameFiles = {
  'src/game.ts': 'export const boot = 1\n',
  'src/game.json': gameJson({}),
}

describe('wegame review round 4 declared inputs', () => {
  it('refuses to replace a copy input when the output root is that directory', async () => {
    const root = await project({
      ...gameFiles,
      'mpbuild.config.mjs':
        "export default { target: 'wegame', src: 'src', output: { dir: 'media', clean: true } }\n",
      'media/source.txt': 'ORIGINAL\n',
    })
    const source = join(root, 'media/source.txt')
    const before = await sha(source)
    const config = await loadConfig(root)
    config.plugins = [copy('media/source.txt')]
    const result = await createCompiler(config).run()
    expect(errorsOf(result.diagnostics)).toContain('WEGAME_OUTPUT_ROOT')
    expect(await sha(source)).toBe(before)
    await expect(readFile(join(root, 'media/media/source.txt'))).rejects.toThrow(/ENOENT/)
  })

  it('refuses a report that replaces a copy input and keeps the previous output', async () => {
    const root = await project({
      ...gameFiles,
      'mpbuild.config.mjs': "export default { target: 'wegame', src: 'src' }\n",
      'media/source.txt': 'ORIGINAL\n',
      'dist/game.js': 'OLD\n',
    })
    const source = join(root, 'media/source.txt')
    const previous = join(root, 'dist/game.js')
    const before = { source: await sha(source), previous: await sha(previous) }
    const config = await loadConfig(root)
    config.plugins = [copy('media/source.txt')]
    config.game = { assets: [], sizeReport: 'media/source.txt' }
    const result = await createCompiler(config).run()
    expect(errorsOf(result.diagnostics)).toContain('WEGAME_SIZE_REPORT')
    expect(await sha(source)).toBe(before.source)
    expect(await sha(previous)).toBe(before.previous)
  })

  it('refuses a report that replaces a re-exported config module', async () => {
    const root = await project({
      ...gameFiles,
      'settings.mjs':
        "export default { target: 'wegame', src: 'src', game: { sizeReport: 'settings.mjs' } }\n",
      'mpbuild.config.mjs': "export { default } from './settings.mjs'\n",
    })
    const settings = join(root, 'settings.mjs')
    const before = await sha(settings)
    const config = await loadConfig(root)
    expect(config.configDeps?.map((file) => basename(file))).toEqual(['settings.mjs'])
    const result = await createCompiler(config).run()
    expect(errorsOf(result.diagnostics)).toContain('WEGAME_SIZE_REPORT')
    expect(await sha(settings)).toBe(before)
  })

  it('copies into dist and writes a report that is not an input', async () => {
    const root = await project({
      ...gameFiles,
      'mpbuild.config.mjs': "export default { target: 'wegame', src: 'src' }\n",
      'media/source.txt': 'ORIGINAL\n',
    })
    const source = join(root, 'media/source.txt')
    const before = await sha(source)
    const config = await loadConfig(root)
    config.plugins = [copy('media/source.txt')]
    config.game = { assets: [], sizeReport: 'reports/size.json' }
    const result = await createCompiler(config).run()
    expect(errorsOf(result.diagnostics)).toEqual([])
    expect(await sha(source)).toBe(before)
    expect(await readFile(join(root, 'dist/media/source.txt'), 'utf8')).toBe('ORIGINAL\n')
    expect(await readFile(join(root, 'reports/size.json'), 'utf8')).toContain('budgetKind')
  })

  it('reloads a transitive config dependency and protects alias and hardlink paths', async () => {
    const root = await project({
      ...gameFiles,
      'leaf.mjs': "export const marker = 'one'\n",
      'settings.mjs': [
        "import { marker } from './leaf.mjs'",
        'export default {',
        "  target: 'wegame',",
        "  src: 'src',",
        '  plugins: [{',
        "    name: 'mark',",
        '    generate(_file, ctx) {',
        '      return { destPath: ctx.outputDir + "/mark.txt", content: marker }',
        '    },',
        '  }],',
        '}',
        '',
      ].join('\n'),
      'mid.mjs': "export { default } from './sub/../settings.mjs'\n",
      'mpbuild.config.mjs': "export { default } from './mid.mjs'\n",
    })
    const settings = join(root, 'settings.mjs')
    const before = await sha(settings)
    await link(settings, join(root, 'hard.mjs'))
    await symlink(settings, join(root, 'alias.mjs'))
    const config = await loadConfig(root)
    const names = (config.configDeps ?? []).map((file) => basename(file)).sort()
    expect(names).toEqual(['leaf.mjs', 'mid.mjs', 'settings.mjs'])
    const handle = await createCompiler(config).watch()
    try {
      await waitFor(async () => {
        expect(await readFile(join(root, 'dist/mark.txt'), 'utf8')).toBe('one')
      })
      await writeFile(join(root, 'leaf.mjs'), "export const marker = 'two'\n")
      await waitFor(async () => {
        expect(await readFile(join(root, 'dist/mark.txt'), 'utf8')).toBe('two')
      })
    } finally {
      await handle.close()
    }

    config.game = { assets: [], sizeReport: 'hard.mjs' }
    const hard = await createCompiler(config).run()
    expect(errorsOf(hard.diagnostics)).toContain('WEGAME_SIZE_REPORT')
    expect(await sha(settings)).toBe(before)

    const targetText =
      "export default { target: 'wegame', src: 'src', game: { sizeReport: 'alias-target.mjs' } }\n"
    await writeFile(join(root, 'alias-target.mjs'), targetText)
    await rm(join(root, 'alias.mjs'))
    await symlink(join(root, 'alias-target.mjs'), join(root, 'alias.mjs'))
    await writeFile(join(root, 'mpbuild.config.mjs'), "export { default } from './alias.mjs'\n")
    const viaAlias = await loadConfig(root)
    expect(viaAlias.configDeps?.map((file) => basename(file))).toEqual(['alias-target.mjs'])
    const aliasBefore = await sha(join(root, 'alias-target.mjs'))
    const aliasRun = await createCompiler(viaAlias).run()
    expect(errorsOf(aliasRun.diagnostics)).toContain('WEGAME_SIZE_REPORT')
    expect(await sha(join(root, 'alias-target.mjs'))).toBe(aliasBefore)
  })

  it('rejects an input declared only while generate is running', async () => {
    const root = await project({
      ...gameFiles,
      'mpbuild.config.mjs': "export default { target: 'wegame', src: 'src' }\n",
      'notes/body.txt': 'ORIGINAL\n',
      'dist/game.js': 'OLD\n',
    })
    const body = join(root, 'notes/body.txt')
    const previous = join(root, 'dist/game.js')
    const before = { body: await sha(body), previous: await sha(previous) }
    const late: Plugin = {
      name: 'late',
      generate(_file, ctx) {
        ctx.addWatchFile?.(join(root, 'notes/body.txt'))
        return { destPath: join(root, 'dist/copied.txt'), content: 'x' }
      },
    }
    const config = await loadConfig(root)
    config.plugins = [late]
    config.game = { assets: [], sizeReport: 'notes/body.txt' }
    const reported = await createCompiler(config).run()
    expect(errorsOf(reported.diagnostics)).toContain('WEGAME_SIZE_REPORT')
    expect(await sha(body)).toBe(before.body)
    expect(await sha(previous)).toBe(before.previous)

    config.output = { ...config.output, dir: 'notes', clean: true }
    config.game = { assets: [] }
    const rooted = await createCompiler(config).run()
    expect(errorsOf(rooted.diagnostics)).toContain('WEGAME_OUTPUT_ROOT')
    expect(await sha(body)).toBe(before.body)
  })

  it('records static local imports and leaves dynamic, external, and type-only imports untracked', async () => {
    const parent = await project({ 'outside.mjs': 'export const outside = 1\n' })
    const root = join(parent, 'app')
    await traceBoundary(root)
  })
})

async function traceBoundary(root: string): Promise<void> {
  await writeTree(root, {
    'inside.mjs': 'export const inside = 1\n',
    'skip.mjs': 'export const skip = 1\n',
    'types.mjs': 'export type T = number\n',
    'mpbuild.config.mjs': [
      "import { inside } from './inside.mjs'",
      "import type { T } from './types.mjs'",
      "import '../outside.mjs'",
      "export const skipped = await import('./skip.mjs')",
      'void inside',
      'void skipped',
      "export default { target: 'wegame', src: 'src' }",
      '',
    ].join('\n'),
    'settings.ts': 'export default { target: "wegame", src: "src" }\n',
    'entry.ts': "export { default } from './settings'\n",
    'cjs/package.json': '{ "type": "commonjs" }\n',
    'cjs/settings.js': "module.exports = { target: 'wegame', src: 'src' }\n",
    'cjs/mpbuild.config.js': "module.exports = require('./settings.js')\n",
  })
  const config = join(root, 'mpbuild.config.mjs')
  const traced = traceConfigModules(root, config)
  const names = traced.deps.map((file) => basename(file)).sort()
  expect(names).toEqual(['inside.mjs'])
  expect(traced.untracked).toBe(false)
  const ts = traceConfigModules(root, join(root, 'entry.ts'))
  expect(ts.deps.map((file) => basename(file))).toEqual(['settings.ts'])
  const cjs = traceConfigModules(join(root, 'cjs'), join(root, 'cjs/mpbuild.config.js'))
  expect(cjs.deps.map((file) => basename(file))).toEqual(['settings.js'])
}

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
