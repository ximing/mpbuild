import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createCompiler, loadConfig, projectConfig } from '../index'
import type { Diagnostic, OutputPlan, Placement, Plugin } from '../index'
import { auditCompiledScript } from '../wegame/script'
import { buildSizeReport, locateOutput } from '../wegame/size'
import type { WegameManifest } from '../wegame/manifest'
import { rewriteWegameScript } from '../wegame/rewrite'
import { buildWegame, gameJson, tempProject, wegameConfig } from './wegame-helpers'

const dirs: string[] = []

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

async function project(files: Record<string, string | Buffer>) {
  const root = await tempProject(files)
  dirs.push(root)
  return root
}

const placement: Placement = {
  moduleId: 'src/game.ts',
  destPath: 'game.js',
  package: 'main',
  closure: 'main',
}

function planFor(raw: string, dest: string): OutputPlan {
  return {
    placements: [placement],
    rewrites: [{ from: placement.moduleId, raw, destSpecifier: dest, placementPackage: 'main', rewritePath: 'main' }],
  }
}

describe('wegame review R1 R2', () => {
  it('rewrites escaped specifiers without shifting Chinese or emoji', () => {
    const code = "const title = '中文🎉'; require('./da\\u0074a.json');\n"
    const result = rewriteWegameScript(code, placement, planFor('./data.json', './data.json.js'))
    expect(result.diagnostics).toEqual([])
    expect(result.code).toContain('中文🎉')
    expect(result.code).toContain("require('./data.json.js')")
    expect(result.code).not.toContain('da\\u0074a')
  })

  it('reports a planned edge that the emitted script does not contain', () => {
    const code = "require('./other.js');\n"
    const result = rewriteWegameScript(code, placement, planFor('./data.json', './data.json.js'))
    expect(result.diagnostics.some((item) => item.code === 'WEGAME_REWRITE_MISS')).toBe(true)
    expect(result.code).toBe(code)
  })

  it('keeps Chinese, emoji, and escaped JSON through minify and the transform cache', async () => {
    const source = "const title = '中文🎉'; const data = require('./da\\u0074a.json'); export const boot = title + data.n;\n"
    const root = await project({
      'src/game.ts': source,
      'src/game.json': gameJson({ deviceOrientation: 'portrait' }),
      'src/data.json': '{"n":1}\n',
    })
    const first = await buildWegame(root, { compile: { js: { target: 'es2018', module: 'commonjs' }, css: { lightningcss: true }, minify: true } })
    expect(first.diagnostics.filter((item) => item.severity === 'error')).toEqual([])
    const game = await readFile(join(root, 'dist/game.js'), 'utf8')
    expect(game).toContain('中文🎉')
    expect(game).toContain('data.json.js')
    expect(existsSync(join(root, 'dist/data.json.js'))).toBe(true)
    const hash = createHash('sha256').update(game).digest('hex')
    await rm(join(root, 'dist'), { recursive: true, force: true })
    const second = await buildWegame(root, { compile: { js: { target: 'es2018', module: 'commonjs' }, css: { lightningcss: true }, minify: true } })
    expect(second.diagnostics.filter((item) => item.severity === 'error')).toEqual([])
    const again = await readFile(join(root, 'dist/game.js'), 'utf8')
    expect(createHash('sha256').update(again).digest('hex')).toBe(hash)
  })

  it('builds a TypeScript import-equals JSON dependency', async () => {
    const root = await project({
      'src/game.ts': "import data = require('./data.json')\nexport const boot = data.n\n",
      'src/game.json': gameJson({}),
      'src/data.json': '{"n":7}\n',
    })
    const result = await buildWegame(root)
    expect(result.diagnostics.filter((item) => item.severity === 'error')).toEqual([])
    const game = await readFile(join(root, 'dist/game.js'), 'utf8')
    expect(game).toContain('data.json.js')
    expect(await readFile(join(root, 'dist/data.json.js'), 'utf8')).toContain('7')
  })

  it('rejects require used as a value and import.meta without touching the last output', async () => {
    const root = await project({
      'src/game.ts': 'export const boot = 1\n',
      'src/game.json': gameJson({}),
      'src/data.json': '{"n":1}\n',
    })
    const config = wegameConfig(root)
    const compiler = createCompiler(config)
    expect((await compiler.run()).diagnostics.filter((item) => item.severity === 'error')).toEqual([])
    const before = await treeHash(join(root, 'dist'))

    await writeFile(join(root, 'src/game.ts'), "const load = require\nload('./data.json')\nexport const boot = 2\n")
    const escaped = await compiler.run()
    expect(escaped.diagnostics.some((item) => item.code === 'WEGAME_REQUIRE_ESCAPE')).toBe(true)
    expect(await treeHash(join(root, 'dist'))).toEqual(before)

    await writeFile(join(root, 'src/game.ts'), 'export const boot = import.meta.url\n')
    const meta = await compiler.run()
    expect(meta.diagnostics.some((item) => item.code === 'WEGAME_MODULE_FORMAT')).toBe(true)
    expect(await treeHash(join(root, 'dist'))).toEqual(before)
    expect(await readFile(join(root, 'dist/game.js'), 'utf8')).not.toContain('require("url")')
    expect(await readFile(join(root, 'dist/game.js'), 'utf8')).not.toContain("require('url')")
  })

  it('audits compiled requires, including spaced calls and non-literals', () => {
    const allowed = new Set(['./kept.js'])
    const builtin = auditCompiledScript('require("url")\n', allowed, 'game.js')
    expect(builtin.some((item) => item.code === 'WEGAME_NODE_BUILTIN')).toBe(true)
    const spaced = auditCompiledScript("require ('./kept.js')\n", allowed, 'game.js')
    expect(spaced.filter((item) => item.severity === 'error')).toEqual([])
    const dynamic = auditCompiledScript("require('./' + 'x')\n", allowed, 'game.js')
    expect(dynamic.some((item) => item.code === 'WEGAME_DYNAMIC_SPECIFIER')).toBe(true)
  })
})

describe('wegame review R3 R4', () => {
  it('keeps user appid and setting edits across later source changes', async () => {
    const root = await project({
      'src/game.ts': 'export const boot = 1\n',
      'src/game.json': gameJson({}),
      'src/assets/mark.txt': 'a',
    })
    const batches: Diagnostic[][] = []
    const handle = await createCompiler(wegameConfig(root, {
      game: { assets: ['assets/**'] },
      plugins: [projectConfig({ projectname: 'demo', appId: 'generated-appid', setting: { es6: true } })],
    })).watch({
      onDiagnostics: (diagnostics) => {
        batches.push(diagnostics)
      },
    })
    try {
      const configPath = join(root, 'dist/project.config.json')
      const json = JSON.parse(await readFile(configPath, 'utf8')) as { appid: string; setting: Record<string, unknown> }
      json.appid = 'user-value'
      json.setting.customFlag = 'kept'
      await writeFile(configPath, `${JSON.stringify(json, null, 2)}\n`)
      const snapshot = await readFile(configPath)
      await writeFile(join(root, 'src/game.ts'), 'export const boot = 2\n')
      await waitFor(async () => {
        expect(await readFile(join(root, 'dist/game.js'), 'utf8')).toContain('boot = 2')
      })
      expect(await readFile(configPath)).toEqual(snapshot)
      await writeFile(join(root, 'src/assets/mark.txt'), 'b')
      await waitFor(async () => {
        expect(await readFile(join(root, 'dist/assets/mark.txt'), 'utf8')).toBe('b')
      })
      await writeFile(join(root, 'src/game.ts'), 'export const boot = 3\n')
      await waitFor(async () => {
        expect(await readFile(join(root, 'dist/game.js'), 'utf8')).toContain('boot = 3')
        expect(await readFile(configPath)).toEqual(snapshot)
      })
      await handle.close()
      expect(await readFile(configPath)).toEqual(snapshot)
      expect(existsSync(configPath)).toBe(true)
      expect(batches.at(-1)?.some((item) => item.severity === 'error')).toBe(false)
    } finally {
      await handle.close()
    }
  })

  it('leaves the output tree unchanged when budget, plugins, JSON, or project config fail', async () => {
    const root = await project({
      'src/game.ts': 'export const boot = 1\n',
      'src/game.json': gameJson({ workers: 'workers', subpackages: [{ name: 'solo', root: 'solo/', independent: true }] }),
      'src/workers/compute/index.ts': 'worker.postMessage(1)\n',
      'src/solo/game.ts': 'export const solo = 1\n',
      'src/data.json': '{"n":1}\n',
    })
    const plugins: Plugin[] = [projectConfig({ projectname: 'demo', appId: 'generated-appid' })]
    const config = wegameConfig(root, {
      game: { assets: [], sizeReport: 'reports/size.json', budget: { main: 4_000_000 } },
      plugins,
    })
    const compiler = createCompiler(config)
    expect((await compiler.run()).diagnostics.filter((item) => item.severity === 'error')).toEqual([])
    expect(await readFile(join(root, 'dist/game.js'), 'utf8')).toContain('boot = 1')
    const before = await treeHash(join(root, 'dist'))

    config.game = { assets: [], sizeReport: 'reports/size.json', budget: { main: 1 } }
    await writeFile(join(root, 'src/game.ts'), 'export const boot = 99\n')
    const budget = await compiler.run()
    expect(budget.diagnostics.some((item) => item.code === 'WEGAME_SIZE_BUDGET')).toBe(true)
    expect(await treeHash(join(root, 'dist'))).toEqual(before)
    expect(await readFile(join(root, 'dist/game.js'), 'utf8')).toContain('boot = 1')

    config.game = { assets: [], sizeReport: 'reports/size.json', budget: { main: 4_000_000 } }
    plugins.push(
      {
        name: 'left',
        generate(_file, ctx) {
          return { destPath: join(ctx.outputDir, 'dup.txt'), content: 'a' }
        },
      },
      {
        name: 'right',
        generate(_file, ctx) {
          return { destPath: join(ctx.outputDir, 'dup.txt'), content: 'b' }
        },
      },
    )
    const conflict = await compiler.run()
    expect(conflict.diagnostics.some((item) => item.code === 'WEGAME_OUTPUT_CONFLICT')).toBe(true)
    expect(existsSync(join(root, 'dist/dup.txt'))).toBe(false)
    expect(await treeHash(join(root, 'dist'))).toEqual(before)

    plugins.length = 1
    await writeFile(join(root, 'src/data.json'), '{')
    await writeFile(join(root, 'src/game.ts'), "export const boot = require('./data.json').n\n")
    const brokenJson = await compiler.run()
    expect(brokenJson.diagnostics.some((item) => item.code === 'TRANSFORM_FAIL')).toBe(true)
    expect(await treeHash(join(root, 'dist'))).toEqual(before)

    await writeFile(join(root, 'src/game.ts'), 'export const boot = 1\n')
    await writeFile(join(root, 'src/data.json'), '{"n":1}\n')
    const configPath = join(root, 'dist/project.config.json')
    const userJson = JSON.parse(await readFile(configPath, 'utf8')) as { compileType: string }
    userJson.compileType = 'miniprogram'
    await writeFile(configPath, `${JSON.stringify(userJson, null, 2)}\n`)
    const userSnapshot = await readFile(configPath)
    const afterUser = await treeHash(join(root, 'dist'))
    await writeFile(join(root, 'src/game.ts'), 'export const boot = 4\n')
    const brokenProject = await compiler.run()
    expect(brokenProject.diagnostics.some((item) => item.code === 'WEGAME_PROJECT_CONFIG')).toBe(true)
    expect(await readFile(configPath)).toEqual(userSnapshot)
    expect(await treeHash(join(root, 'dist'))).toEqual(afterUser)
  })
})

describe('wegame review R5', () => {
  it('rejects worker non-js from plugins and from a dirty tree without publishing them', async () => {
    const root = await project({
      'src/game.ts': 'export const boot = 1\n',
      'src/game.json': gameJson({ workers: 'workers' }),
      'src/workers/compute/index.ts': 'worker.postMessage(1)\n',
    })
    const plugins: Plugin[] = []
    const compiler = createCompiler(wegameConfig(root, { plugins }))
    expect((await compiler.run()).diagnostics.filter((item) => item.severity === 'error')).toEqual([])
    const before = await treeHash(join(root, 'dist'))
    plugins.push({
      name: 'worker-junk',
      generate(_file, ctx) {
        return [
          { destPath: join(ctx.outputDir, 'workers/bad.map'), content: '{}\n' },
          { destPath: join(ctx.outputDir, 'workers/pic.png'), content: Buffer.from([1, 2, 3]) },
        ]
      },
    })
    const rejected = await compiler.run()
    expect(rejected.diagnostics.some((item) => item.code === 'WEGAME_WORKER_OUTPUT')).toBe(true)
    expect(existsSync(join(root, 'dist/workers/bad.map'))).toBe(false)
    expect(existsSync(join(root, 'dist/workers/pic.png'))).toBe(false)
    expect(await treeHash(join(root, 'dist'))).toEqual(before)

    plugins.length = 0
    await writeFile(join(root, 'dist/workers/evil.png'), Buffer.from([9]))
    const dirty = await treeHash(join(root, 'dist'))
    await writeFile(join(root, 'src/game.ts'), 'export const boot = 2\n')
    const leftover = await compiler.run()
    expect(leftover.diagnostics.some((item) => item.code === 'WEGAME_WORKER_OUTPUT')).toBe(true)
    expect(await treeHash(join(root, 'dist'))).toEqual(dirty)
    expect(existsSync(join(root, 'dist/workers/evil.png'))).toBe(true)
    expect(await readFile(join(root, 'dist/game.js'), 'utf8')).toContain('boot = 1')
  })

  it('budgets independent extras and unmanaged files in their own package', async () => {
    const root = await project({
      'src/game.ts': 'export const boot = 1\n',
      'src/game.json': gameJson({
        subpackages: [{ name: 'solo', root: 'solo/', independent: true }],
      }),
      'src/solo/game.ts': 'export const solo = 1\n',
    })
    const compiler = createCompiler(wegameConfig(root, {
      game: { assets: [], sizeReport: 'reports/size.json' },
      plugins: [{
        name: 'solo-extra',
        generate(_file, ctx) {
          return { destPath: join(ctx.outputDir, 'solo/extra.bin'), content: Buffer.alloc(40, 3) }
        },
      }],
    }))
    expect((await compiler.run()).diagnostics.filter((item) => item.severity === 'error')).toEqual([])
    await writeFile(join(root, 'dist/USER.bin'), 'abc')
    await writeFile(join(root, 'dist/solo/kept.bin'), 'zzzz')
    await writeFile(join(root, 'src/game.ts'), 'export const boot = 2\n')
    const again = await compiler.run()
    expect(again.diagnostics.filter((item) => item.severity === 'error')).toEqual([])
    const report = JSON.parse(await readFile(join(root, 'reports/size.json'), 'utf8')) as {
      totals: { main: number; independent: Record<string, number> }
      files: Array<{ path: string; upload: string; kind: string; reason?: string; counted: boolean }>
    }
    const extra = report.files.find((file) => file.path === 'solo/extra.bin')
    const user = report.files.find((file) => file.path === 'USER.bin')
    const kept = report.files.find((file) => file.path === 'solo/kept.bin')
    expect(extra).toMatchObject({ upload: 'solo', kind: 'independent', reason: 'extra', counted: true })
    expect(user).toMatchObject({ upload: 'main', kind: 'main', reason: 'unmanaged-conservative', counted: true })
    expect(kept).toMatchObject({ upload: 'solo', kind: 'independent', reason: 'unmanaged-conservative', counted: true })
    expect(report.totals.independent.solo).toBeGreaterThanOrEqual((extra?.bytes ?? 0) + (kept?.bytes ?? 0))
    expect(report.files.some((file) => file.path === 'solo/extra.bin' && file.upload === 'main')).toBe(false)
    const manifest = {
      packages: [],
      text: '{}',
      data: {},
      file: 'game.json',
      closures: [],
      entries: [],
      workerSubpackage: false,
      businessDirs: [],
      filePackages: [],
      entryIds: new Set<string>(),
      diagnostics: [],
    } satisfies WegameManifest
    const outside = buildSizeReport({
      outputDir: join(root, 'dist'),
      plan: { placements: [], rewrites: [] },
      manifest,
      entries: [{ path: '../outside.bin', bytes: 4 }],
    })
    expect(outside.report.excluded[0]).toMatchObject({ counted: false, reason: expect.stringContaining('unmanaged-undetermined') })
    expect(locateOutput('../outside.bin', manifest)).toBeUndefined()
  })
})

describe('wegame review R6', () => {
  it('follows src, output, and target changes and drops the old listener', async () => {
    const root = await project({
      'mpbuild.config.mjs': "export default { target: 'wegame', src: 'src', platform: 'wx' }\n",
      'src/game.ts': 'export const boot = 1\n',
      'src/game.json': gameJson({}),
      'new-src/game.ts': 'export const boot = 7\n',
      'new-src/game.json': gameJson({}),
      'src/app.js': 'App({})\n',
      'src/app.json': '{"pages":["pages/index/index"]}\n',
      'src/pages/index/index.js': 'Page({})\n',
      'src/pages/index/index.json': '{}\n',
      'src/pages/index/index.wxml': '<view/>\n',
    })
    const handle = await createCompiler(await loadConfig(root)).watch()
    try {
      expect(await readFile(join(root, 'dist/game.js'), 'utf8')).toContain('boot = 1')
      await writeFile(join(root, 'mpbuild.config.mjs'), "export default { target: 'wegame', src: 'new-src', platform: 'wx' }\n")
      await waitFor(async () => {
        expect(await readFile(join(root, 'dist/game.js'), 'utf8')).toContain('boot = 7')
      })
      await writeFile(join(root, 'src/game.ts'), 'export const boot = 111\n')
      await new Promise((resolvePromise) => setTimeout(resolvePromise, 500))
      expect(await readFile(join(root, 'dist/game.js'), 'utf8')).toContain('boot = 7')
      await writeFile(join(root, 'new-src/game.ts'), 'export const boot = 99\n')
      await waitFor(async () => {
        expect(await readFile(join(root, 'dist/game.js'), 'utf8')).toContain('boot = 99')
      })

      await writeFile(join(root, 'mpbuild.config.mjs'), "export default { target: 'wegame', src: 'new-src', platform: 'wx', output: { dir: 'out2' } }\n")
      await waitFor(async () => {
        expect(await readFile(join(root, 'out2/game.js'), 'utf8')).toContain('boot = 99')
      })
      await writeFile(join(root, 'new-src/game.ts'), 'export const boot = 5\n')
      await waitFor(async () => {
        expect(await readFile(join(root, 'out2/game.js'), 'utf8')).toContain('boot = 5')
      })
      expect(await readFile(join(root, 'dist/game.js'), 'utf8')).toContain('boot = 99')
      await writeFile(join(root, 'mpbuild.config.mjs'), "export default { target: 'wegame', src: 'new-src', platform: 'wx', output: { dir: 'dist' } }\n")
      await waitFor(async () => {
        expect(await readFile(join(root, 'dist/game.js'), 'utf8')).toContain('boot = 5')
      })
      await writeFile(join(root, 'new-src/game.ts'), 'export const boot = 6\n')
      await waitFor(async () => {
        expect(await readFile(join(root, 'dist/game.js'), 'utf8')).toContain('boot = 6')
      })

      await writeFile(
        join(root, 'mpbuild.config.mjs'),
        "export default { target: 'weapp', src: 'src', entry: 'src/app.json', output: { dir: 'weapp-out' } }\n",
      )
      await waitFor(async () => {
        expect(existsSync(join(root, 'weapp-out/app.js'))).toBe(true)
      })
      expect(await readFile(join(root, 'dist/game.js'), 'utf8')).toContain('boot = 6')
      await rm(join(root, 'dist/game.js'))
      await writeFile(join(root, 'mpbuild.config.mjs'), "export default { target: 'wegame', src: 'new-src', platform: 'wx', output: { dir: 'dist' } }\n")
      await waitFor(async () => {
        expect(await readFile(join(root, 'dist/game.js'), 'utf8')).toContain('boot = 6')
      })
      await writeFile(join(root, 'new-src/game.ts'), 'export const boot = 8\n')
      await waitFor(async () => {
        expect(await readFile(join(root, 'dist/game.js'), 'utf8')).toContain('boot = 8')
      })
    } finally {
      await handle.close()
    }
  }, 30000)

  it('watches an npm file and a project only after config or source starts using them', async () => {
    const root = await project({
      'mpbuild.config.mjs': "export default { target: 'wegame', src: 'src', platform: 'wx' }\n",
      'src/game.ts': 'export const boot = 1\n',
      'src/game.json': gameJson({}),
      'node_modules/pad/package.json': '{"name":"pad","main":"index.js"}\n',
      'node_modules/pad/index.js': "module.exports = 'v1'\n",
      'kit-b/mark.ts': 'export const mark = 1\n',
      'kit-c/mark.ts': 'export const mark = 3\n',
    })
    const handle = await createCompiler(await loadConfig(root)).watch()
    try {
      await writeFile(join(root, 'src/game.ts'), "const pad = require('pad')\nexport const boot = pad\n")
      await waitFor(async () => {
        expect(await readFile(join(root, 'dist/npm/pad/index.js'), 'utf8')).toContain('v1')
      })
      await writeFile(join(root, 'node_modules/pad/index.js'), "module.exports = 'v2-npm-watch'\n")
      await waitFor(async () => {
        expect(await readFile(join(root, 'dist/npm/pad/index.js'), 'utf8')).toContain('v2-npm-watch')
      })

      const config = `import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
const root = dirname(fileURLToPath(import.meta.url))
export default {
  target: 'wegame',
  src: 'src',
  platform: 'wx',
  resolve: { alias: { '@kit': join(root, 'kit-b') } },
  projects: [{ name: '@kit', src: join(root, 'kit-b') }],
}
`
      await writeFile(join(root, 'mpbuild.config.mjs'), config)
      await writeFile(join(root, 'src/game.ts'), "import { mark } from '@kit/mark'\nexport const boot = mark\n")
      await waitFor(async () => {
        expect(await readJs(join(root, 'dist'))).toContain('mark = 1')
      })
      await writeFile(join(root, 'kit-b/mark.ts'), 'export const mark = 2\n')
      await waitFor(async () => {
        expect(await readJs(join(root, 'dist'))).toContain('mark = 2')
      })
      await writeFile(join(root, 'mpbuild.config.mjs'), config.replaceAll('kit-b', 'kit-c'))
      await waitFor(async () => {
        expect(await readJs(join(root, 'dist'))).toContain('mark = 3')
      })
      await writeFile(join(root, 'kit-b/mark.ts'), 'export const mark = 8\n')
      await new Promise((resolvePromise) => setTimeout(resolvePromise, 500))
      expect(await readJs(join(root, 'dist'))).not.toContain('mark = 8')
      await writeFile(join(root, 'kit-c/mark.ts'), 'export const mark = 4\n')
      await waitFor(async () => {
        expect(await readJs(join(root, 'dist'))).toContain('mark = 4')
      })
    } finally {
      await handle.close()
    }
  }, 30000)

  it('watches a plugin file added by a reloaded config', async () => {
    const root = await project({
      'mpbuild.config.mjs': "export default { target: 'wegame', src: 'src', platform: 'wx' }\n",
      'src/game.ts': 'export const boot = 1\n',
      'src/game.json': gameJson({}),
      'probe.txt': 'one\n',
    })
    const handle = await createCompiler(await loadConfig(root)).watch()
    try {
      await writeFile(
        join(root, 'mpbuild.config.mjs'),
        `import { readFileSync } from 'node:fs'
import { join } from 'node:path'
export default {
  target: 'wegame',
  src: 'src',
  platform: 'wx',
  plugins: [{
    name: 'probe',
    generate(_file, ctx) {
      const src = join(ctx.rootDir, 'probe.txt')
      ctx.addWatchFile(src)
      return { destPath: join(ctx.outputDir, 'probe-out.txt'), content: readFileSync(src, 'utf8') }
    },
  }],
}
`,
      )
      await waitFor(async () => {
        expect(await readFile(join(root, 'dist/probe-out.txt'), 'utf8')).toBe('one\n')
      })
      await writeFile(join(root, 'probe.txt'), 'two\n')
      await waitFor(async () => {
        expect(await readFile(join(root, 'dist/probe-out.txt'), 'utf8')).toBe('two\n')
      })
    } finally {
      await handle.close()
    }
  }, 20000)
})

async function waitFor(check: () => void | Promise<void>): Promise<void> {
  const started = Date.now()
  let last: unknown
  while (Date.now() - started < 8000) {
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
  let names: string[]
  try {
    names = await readdir(dir, { recursive: true }) as string[]
  } catch {
    return out
  }
  for (const name of names) {
    const rel = String(name).replace(/\\/g, '/')
    try {
      out[rel] = createHash('sha256').update(await readFile(join(dir, rel))).digest('hex')
    } catch {
      // directory
    }
  }
  return out
}

async function readJs(dir: string): Promise<string> {
  const names = await readdir(dir, { recursive: true })
  const chunks: string[] = []
  for (const name of names) {
    const rel = String(name)
    if (!rel.endsWith('.js')) continue
    try {
      chunks.push(await readFile(join(dir, rel), 'utf8'))
    } catch {
      // directory
    }
  }
  return chunks.join('\n')
}
