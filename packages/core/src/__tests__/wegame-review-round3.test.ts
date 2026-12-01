import { createHash } from 'node:crypto'
import { link, lstat, mkdir, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createCompiler } from '../index'
import type { OutputPlan, Plugin } from '../index'
import { commitOutput } from '../compile/output-boundary'
import { auditFinalTree } from '../wegame/audit-tree'
import type { WegameManifest } from '../wegame/manifest'
import { buildWegame, gameJson, tempProject, wegameConfig, writeTree } from './wegame-helpers'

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
  return diagnostics.filter((item) => item.severity === 'error')
}

async function sha(file: string): Promise<string> {
  return createHash('sha256').update(await readFile(file)).digest('hex')
}

const manifest = {
  text: '{}\n',
  data: {},
  file: 'game.json',
  packages: [],
  closures: [],
  entries: [],
} as WegameManifest

describe('wegame review round 3 input protection', () => {
  it('refuses an output root that is the source tree, the project root, or a symlink to source', async () => {
    const root = await project({
      'mpbuild.config.mjs': 'export default { target: "wegame" }\n',
      'src/game.ts': 'export const boot = 1\n',
      'src/game.json': gameJson({}),
      'src/USER.txt': 'USER\n',
    })
    const configFile = join(root, 'mpbuild.config.mjs')
    const before = {
      source: await sha(join(root, 'src/game.ts')),
      user: await sha(join(root, 'src/USER.txt')),
      config: await sha(configFile),
    }
    const sourceOutput = await buildWegame(root, {
      configPath: configFile,
      output: { dir: 'src', npm: 'npm', clean: true, componentRelative: true },
    })
    expect(sourceOutput.diagnostics.some((item) => item.code === 'WEGAME_OUTPUT_ROOT')).toBe(true)
    const projectOutput = await buildWegame(root, {
      configPath: configFile,
      output: { dir: '.', npm: 'npm', clean: true, componentRelative: true },
    })
    expect(projectOutput.diagnostics.some((item) => item.code === 'WEGAME_OUTPUT_ROOT')).toBe(true)
    await symlink(join(root, 'src'), join(root, 'dist'))
    const linked = await buildWegame(root, { configPath: configFile })
    expect(linked.diagnostics.some((item) => item.code === 'WEGAME_OUTPUT_ROOT')).toBe(true)
    expect(await sha(join(root, 'src/game.ts'))).toBe(before.source)
    expect(await sha(join(root, 'src/USER.txt'))).toBe(before.user)
    expect(await sha(configFile)).toBe(before.config)
    expect((await lstat(join(root, 'dist'))).isSymbolicLink()).toBe(true)
  })

  it('allows dist and replaces an existing report without truncating another hardlink', async () => {
    const root = await project({
      'src/game.ts': 'export const boot = 1\n',
      'src/game.json': gameJson({}),
    })
    const report = join(root, 'reports/size.json')
    const config = wegameConfig(root, { game: { assets: [], sizeReport: 'reports/size.json' } })
    const compiler = createCompiler(config)
    expect(errorsOf((await compiler.run()).diagnostics)).toEqual([])
    const first = await stat(report)
    await link(report, join(root, 'reports/alias.json'))
    const aliasBefore = await readFile(join(root, 'reports/alias.json'), 'utf8')
    await writeFile(join(root, 'src/game.ts'), 'export const boot = 22\n')
    expect(errorsOf((await compiler.run()).diagnostics)).toEqual([])
    const second = await stat(report)
    expect(second.ino).not.toBe(first.ino)
    expect(await readFile(join(root, 'dist/game.js'), 'utf8')).toContain('boot = 22')
    expect(await readFile(join(root, 'reports/alias.json'), 'utf8')).toBe(aliasBefore)
    expect(await readFile(report, 'utf8')).not.toBe(aliasBefore)
  })

  it('refuses a report that is hardlinked to source, hardlinked to an output, or is the config file', async () => {
    const root = await project({
      'mpbuild.config.mjs': 'export default {}\n',
      'src/game.ts': 'export const boot = 1\n',
      'src/game.json': gameJson({}),
    })
    const configFile = join(root, 'mpbuild.config.mjs')
    await link(join(root, 'src/game.ts'), join(root, 'report.json'))
    const linkedSource = await buildWegame(root, {
      configPath: configFile,
      game: { assets: [], sizeReport: 'report.json' },
    })
    expect(linkedSource.diagnostics.some((item) => item.code === 'WEGAME_SIZE_REPORT')).toBe(true)
    expect(await readFile(join(root, 'src/game.ts'), 'utf8')).toBe('export const boot = 1\n')

    const direct = await buildWegame(root, {
      configPath: configFile,
      game: { assets: [], sizeReport: 'mpbuild.config.mjs' },
    })
    expect(direct.diagnostics.some((item) => item.code === 'WEGAME_SIZE_REPORT')).toBe(true)
    expect(await readFile(configFile, 'utf8')).toBe('export default {}\n')

    const config = wegameConfig(root, { game: { assets: [], sizeReport: 'reports/size.json' } })
    const compiler = createCompiler(config)
    expect(errorsOf((await compiler.run()).diagnostics)).toEqual([])
    const before = await readFile(join(root, 'dist/game.js'))
    await link(join(root, 'dist/game.js'), join(root, 'alias.json'))
    config.game = { assets: [], sizeReport: 'alias.json' }
    await writeFile(join(root, 'src/game.ts'), 'export const boot = 99\n')
    const failed = await compiler.run()
    expect(failed.diagnostics.some((item) => item.code === 'WEGAME_SIZE_REPORT')).toBe(true)
    expect(await readFile(join(root, 'dist/game.js'))).toEqual(before)
  })

  it('refuses an output directory inside a source root, a subproject, or a referenced package', async () => {
    const nested = await project({
      'src/game.ts': 'export const boot = 1\n',
      'src/game.json': gameJson({}),
      'src/USER.txt': 'USER\n',
    })
    const insideSrc = await buildWegame(nested, {
      output: { dir: 'src/out', npm: 'npm', clean: true, componentRelative: true },
    })
    expect(insideSrc.diagnostics.some((item) => item.code === 'WEGAME_OUTPUT_ROOT')).toBe(true)
    expect(await readFile(join(nested, 'src/USER.txt'), 'utf8')).toBe('USER\n')

    const vendor = await project({
      'src/game.ts': 'export const boot = 1\n',
      'src/game.json': gameJson({}),
      'vendor/lib.ts': 'export const n = 1\n',
    })
    const sub = await buildWegame(vendor, {
      projects: [{ name: 'extra', src: 'vendor', alias: {} }],
      output: { dir: 'vendor', npm: 'npm', clean: true, componentRelative: true },
    })
    expect(sub.diagnostics.some((item) => item.code === 'WEGAME_OUTPUT_ROOT')).toBe(true)
    expect(await readFile(join(vendor, 'vendor/lib.ts'), 'utf8')).toContain('export const n = 1')

    const pkg = await project({
      'src/game.ts': "import value from 'mini-score'\nexport const boot = value\n",
      'src/game.json': gameJson({}),
      'node_modules/mini-score/package.json': JSON.stringify({ name: 'mini-score', main: 'index.js' }),
      'node_modules/mini-score/index.js': 'module.exports = 1\n',
    })
    const dependency = await buildWegame(pkg, {
      output: { dir: 'node_modules/mini-score', npm: 'npm', clean: true, componentRelative: true },
    })
    expect(dependency.diagnostics.some((item) => item.code === 'WEGAME_OUTPUT_ROOT')).toBe(true)
    expect(await readFile(join(pkg, 'node_modules/mini-score/index.js'), 'utf8')).toBe('module.exports = 1\n')
  })
})

describe('wegame review round 3 ownership and final bytes', () => {
  it('keeps an unmanaged file across three clean:false runs and removes a dropped output', async () => {
    const root = await project({
      'src/game.ts': 'export const boot = 1\n',
      'src/game.json': gameJson({ subpackages: [{ name: 'stage', root: 'stages/one' }] }),
      'src/stages/one/game.ts': 'export const stage = 1\n',
    })
    await mkdir(join(root, 'dist'), { recursive: true })
    await writeFile(join(root, 'dist/USER.txt'), 'USER')
    const compiler = createCompiler(wegameConfig(root, {
      output: { dir: 'dist', npm: 'npm', clean: false, componentRelative: true },
    }))
    for (let i = 0; i < 3; i += 1) {
      expect(errorsOf((await compiler.run()).diagnostics)).toEqual([])
      expect(await readFile(join(root, 'dist/USER.txt'), 'utf8')).toBe('USER')
      expect(await readFile(join(root, 'dist/stages/one/game.js'), 'utf8')).toContain('stage')
    }
    await writeTree(root, {
      'src/game.ts': 'export const boot = 2\n',
      'src/game.json': gameJson({}),
    })
    await rm(join(root, 'src/stages/one/game.ts'))
    expect(errorsOf((await compiler.run()).diagnostics)).toEqual([])
    expect(await readFile(join(root, 'dist/USER.txt'), 'utf8')).toBe('USER')
    expect(await readFile(join(root, 'dist/game.js'), 'utf8')).toContain('boot = 2')
    await expect(readFile(join(root, 'dist/stages/one/game.js'))).rejects.toThrow(/ENOENT/)
  })

  it('does not let a plugin mutate the staged game.js buffer', async () => {
    const root = await project({
      'src/game.ts': 'export const boot = 1\n',
      'src/game.json': gameJson({}),
    })
    const result = await buildWegame(root, {
      plugins: [{
        name: 'mutate',
        generate(_file, ctx) {
          const bytes = ctx.readStagedFile?.('game.js')
          if (!bytes) {
            throw new Error('staged game.js missing')
          }
          bytes.fill(32)
          bytes.write("require('fs');")
        },
      }],
    })
    expect(errorsOf(result.diagnostics)).toEqual([])
    const game = await readFile(join(root, 'dist/game.js'), 'utf8')
    expect(game).toContain('boot = 1')
    expect(game).not.toContain("require('fs')")
  })

  it('rejects final ESM, TypeScript, and dynamic import without replacing the previous output', async () => {
    const cases: Array<{ name: string; code: string; needle: string }> = [
      { name: 'export', code: 'export const x = 1\n', needle: 'WEGAME_MODULE_FORMAT' },
      { name: 'types', code: 'const x: number = 1\n', needle: 'WEGAME_MODULE_FORMAT' },
      { name: 'dynamic', code: "import('./dep.js')\n", needle: 'WEGAME_DYNAMIC_SPECIFIER' },
    ]
    for (const item of cases) {
      const root = await project({
        'src/game.ts': 'export const boot = 1\n',
        'src/game.json': gameJson({}),
      })
      const plugins: Plugin[] = []
      const compiler = createCompiler(wegameConfig(root, { plugins }))
      expect(errorsOf((await compiler.run()).diagnostics)).toEqual([])
      const before = await readFile(join(root, 'dist/game.js'))
      plugins.push({
        name: item.name,
        generate(_file, ctx) {
          const writes = [{ destPath: `${ctx.outputDir}/extra.js`, content: item.code }]
          if (item.name === 'dynamic') {
            writes.push({ destPath: `${ctx.outputDir}/dep.js`, content: 'module.exports = 1\n' })
          }
          return writes
        },
      })
      await writeFile(join(root, 'src/game.ts'), 'export const boot = 99\n')
      const failed = await compiler.run()
      expect(failed.diagnostics.some((diag) => diag.code === item.needle)).toBe(true)
      expect(await readFile(join(root, 'dist/game.js'))).toEqual(before)
      await expect(readFile(join(root, 'dist/extra.js'))).rejects.toThrow(/ENOENT/)
    }
  })

  it('audits planned final bytes instead of trusting the allow list', () => {
    const plan: OutputPlan = {
      placements: [{
        moduleId: 'game.ts',
        destPath: '/out/game.js',
        package: 'main',
        closure: 'main',
      }],
      rewrites: [{
        from: 'game.ts',
        raw: './legit',
        destSpecifier: './legit.js',
        placementPackage: 'main',
        rewritePath: 'main',
      }],
    }
    const builtin = auditFinalTree({
      manifest,
      plan,
      outputDir: '/out',
      files: [
        { rel: 'game.js', code: "require('fs')\n" },
        { rel: 'legit.js', code: 'module.exports = 1\n' },
      ],
    })
    expect(builtin.some((item) => item.code === 'WEGAME_NODE_BUILTIN')).toBe(true)
    const format = auditFinalTree({
      manifest,
      plan,
      outputDir: '/out',
      files: [{ rel: 'game.js', code: 'export const x = 1\n' }],
    })
    expect(format.some((item) => item.code === 'WEGAME_MODULE_FORMAT')).toBe(true)
    const legal = auditFinalTree({
      manifest,
      plan,
      outputDir: '/out',
      files: [
        { rel: 'game.js', code: "require('./legit.js')\n" },
        { rel: 'legit.js', code: 'module.exports = 1\n' },
      ],
    })
    expect(legal).toEqual([])
  })
})

describe('wegame review round 3 commit rollback', () => {
  it('restores the previous tree after the directory move and the first exclusive write', async () => {
    const root = await project({})
    await mkdir(join(root, 'dist'), { recursive: true })
    await mkdir(join(root, 'reports'), { recursive: true })
    await writeFile(join(root, 'dist/game.js'), 'OLD')
    await writeFile(join(root, 'reports/size.json'), 'REPORT')
    await expect(commitOutput({
      outputDir: join(root, 'dist'),
      files: [
        { rel: 'game.js', content: Buffer.from('NEW') },
        { rel: 'game.js', content: Buffer.from('DUP') },
      ],
      reportPath: join(root, 'reports/size.json'),
      reportText: 'CHANGED',
    })).rejects.toThrow(/EEXIST/)
    expect(await readFile(join(root, 'dist/game.js'), 'utf8')).toBe('OLD')
    expect(await readFile(join(root, 'reports/size.json'), 'utf8')).toBe('REPORT')
    const names = await readdir(root)
    expect(names.some((name) => name.includes('mpbuild-backup'))).toBe(false)
  })
})
