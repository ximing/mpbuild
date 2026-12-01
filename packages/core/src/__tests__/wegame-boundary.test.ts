import { readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { buildWegame, gameJson, tempProject } from './wegame-helpers'

const dirs: string[] = []

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

async function project(files: Record<string, string>) {
  const root = await tempProject(files)
  dirs.push(root)
  return root
}

const packs = gameJson({
  subpackages: [
    { name: 'p', root: 'p' },
    { name: 'q', root: 'q' },
    { name: 'solo', root: 'solo', independent: true },
  ],
  openDataContext: 'open-data',
  workers: 'workers',
})

describe('wegame boundaries', () => {
  it('rejects main-to-sub, sub-to-sub, and cross-domain static edges', async () => {
    const cases = [
      {
        code: 'WEGAME_CROSS_PACKAGE',
        'src/game.ts': "import { stage } from './p/game'\nexport const boot = stage\n",
      },
      {
        code: 'WEGAME_CROSS_PACKAGE',
        'src/game.ts': 'export const boot = 1\n',
        'src/p/game.ts': "import { other } from '../q/local'\nexport const stage = other\n",
      },
      {
        code: 'WEGAME_CROSS_DOMAIN',
        'src/game.ts': "import { view } from './open-data/index'\nexport const boot = view\n",
      },
      {
        code: 'WEGAME_CROSS_DOMAIN',
        'src/game.ts': 'export const boot = 1\n',
        'src/open-data/index.ts': "import { boot } from '../game'\nexport const view = boot\n",
      },
      {
        code: 'WEGAME_CROSS_PACKAGE',
        'src/game.ts': 'export const boot = 1\n',
        'src/solo/game.ts': "import { stage } from '../p/game'\nexport const solo = stage\n",
      },
    ]
    for (const item of cases) {
      const { code, ...files } = item
      const root = await project({
        'src/game.json': packs,
        'src/p/game.ts': 'export const stage = 1\n',
        'src/q/game.ts': 'export const other = 1\n',
        'src/q/local.ts': 'export const other = 2\n',
        'src/solo/game.ts': 'export const solo = 1\n',
        'src/open-data/index.ts': 'export const view = 1\n',
        'src/workers/compute/index.ts': 'worker.postMessage(1)\n',
        'dist/keep.js': 'old\n',
        ...files,
      })
      const result = await buildWegame(root)
      expect(result.diagnostics.some((diag) => diag.code === code), JSON.stringify(files)).toBe(true)
      expect(await readFile(join(root, 'dist/keep.js'), 'utf8')).toBe('old\n')
    }
  })

  it('does not rewrite loadSubpackage names or a same-text string', async () => {
    const root = await project({
      'src/game.ts': 'export const boot = 1\n',
      'src/game.json': packs,
      'src/p/game.ts': [
        "const label = '../shared/banner'",
        "const mod = require('../shared/banner')",
        "wx.loadSubpackage({ name: '__GAME__' })",
        "wx.loadSubpackage({ name: 'q' })",
        'export const stage = label + mod',
        '',
      ].join('\n'),
      'src/q/game.ts': 'export const other = 1\n',
      'src/solo/game.ts': 'export const solo = 1\n',
      'src/open-data/index.ts': 'export const view = 1\n',
      'src/workers/compute/index.ts': 'worker.postMessage(1)\n',
      'src/shared/banner.ts': 'module.exports = "banner"\n',
    })
    const result = await buildWegame(root)
    expect(result.diagnostics.filter((item) => item.severity === 'error')).toEqual([])
    const code = await readFile(join(root, 'dist/p/game.js'), 'utf8')
    expect(code).toContain("'../shared/banner'")
    expect(code).toContain('__GAME__')
    expect(code).toContain("name: 'q'")
    expect(code).toContain("require('../shared/banner.js')")
    expect(code).not.toContain("label = '../shared/banner.js'")
  })

  it('rejects cross-package dynamic import, non-literal require, require shadowing, and node builtins', async () => {
    const base = {
      'src/game.json': packs,
      'src/p/game.ts': 'export const stage = 1\n',
      'src/q/game.ts': 'export const other = 1\n',
      'src/solo/game.ts': 'export const solo = 1\n',
      'src/open-data/index.ts': 'export const view = 1\n',
      'src/workers/compute/index.ts': 'worker.postMessage(1)\n',
    }
    const dynamic = await project({
      ...base,
      'src/game.ts': "export function load() { return import('./p/game') }\n",
    })
    expect((await buildWegame(dynamic)).diagnostics.some((item) => item.code === 'WEGAME_DYNAMIC_IMPORT')).toBe(true)

    const loose = await project({
      ...base,
      'src/game.ts': 'export function load(name: string) { return require(name) }\n',
    })
    expect((await buildWegame(loose)).diagnostics.some((item) => item.code === 'WEGAME_DYNAMIC_SPECIFIER')).toBe(true)

    const shadow = await project({
      ...base,
      'src/game.ts': 'function require(id: string) { return id }\nexport const boot = require("./p/game")\n',
    })
    expect((await buildWegame(shadow)).diagnostics.some((item) => item.code === 'WEGAME_REQUIRE_SHADOW')).toBe(true)

    const builtin = await project({
      ...base,
      'src/game.ts': "import fs from 'fs'\nexport const boot = fs\n",
    })
    expect((await buildWegame(builtin)).diagnostics.some((item) => item.code === 'WEGAME_NODE_BUILTIN')).toBe(true)
  })
})
