import { readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { buildWegame, gameJson, tempProject } from './wegame-helpers'

const dirs: string[] = []

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

async function project(files: Record<string, string | Buffer>) {
  const root = await tempProject(files)
  dirs.push(root)
  return root
}

function rels(root: string, result: { plan: { placements: Array<{ destPath: string; moduleId: string; package: string; closure?: string }> } }, moduleId: string) {
  return result.plan.placements
    .filter((item) => item.moduleId === moduleId)
    .map((item) => ({
      rel: item.destPath.slice(join(root, 'dist').length + 1).replace(/\\/g, '/'),
      package: item.package,
      closure: item.closure,
    }))
}

describe('wegame placement closure', () => {
  it('duplicates a transitive shared chain into each normal package and never creates a shared package', async () => {
    const root = await project({
      'src/game.ts': 'export const boot = 1\n',
      'src/game.json': gameJson({
        subpackages: [
          { name: 'p', root: 'p' },
          { name: 'q', root: 'q' },
        ],
      }),
      'src/p/game.ts': "import { a } from '../shared/a'\nexport const p = a\n",
      'src/q/game.ts': "import { a } from '../shared/a'\nexport const q = a\n",
      'src/shared/a.ts': "export { b as a } from './b'\n",
      'src/shared/b.ts': 'export const b = 2\n',
    })
    const result = await buildWegame(root, { subPackage: { shared: 'duplicate' } })
    expect(result.diagnostics.filter((item) => item.severity === 'error')).toEqual([])
    const copies = rels(root, result, 'shared/b.ts')
    expect(copies.map((item) => item.rel).sort()).toEqual(['p/shared/b.js', 'q/shared/b.js'])
    expect(copies.every((item) => item.package !== 'shared')).toBe(true)
    expect(result.plan.placements.some((item) => item.package === 'shared' || item.closure === 'shared')).toBe(false)
    const p = await readFile(join(root, 'dist/p/game.js'), 'utf8')
    expect(p).toContain('./shared/a.js')
    expect(p).not.toContain('../shared/a')
  })

  it('keeps one main singleton when main and two packages share a cycle', async () => {
    const root = await project({
      'src/game.ts': "import { a } from './shared/a'\nexport const boot = a\n",
      'src/game.json': gameJson({
        subpackages: [
          { name: 'p', root: 'p' },
          { name: 'q', root: 'q' },
        ],
      }),
      'src/p/game.ts': "import { a } from '../shared/a'\nexport const p = a\n",
      'src/q/game.ts': "import { a } from '../shared/a'\nexport const q = a\n",
      'src/shared/a.ts': "import { b } from './b'\nexport const a = b\n",
      'src/shared/b.ts': "import { a } from './a'\nexport const b = a + 1\n",
    })
    const result = await buildWegame(root, { subPackage: { shared: 'main' } })
    expect(result.diagnostics.filter((item) => item.severity === 'error')).toEqual([])
    expect(result.diagnostics.some((item) => item.code === 'CYCLE')).toBe(true)
    expect(rels(root, result, 'shared/a.ts')).toEqual([{ rel: 'shared/a.js', package: 'main', closure: 'main' }])
    expect(rels(root, result, 'shared/b.ts')).toEqual([{ rel: 'shared/b.js', package: 'main', closure: 'main' }])
    const p = await readFile(join(root, 'dist/p/game.js'), 'utf8')
    expect(p).toContain('../shared/a.js')
  })

  it('copies npm json into each independent package and keeps a separate main copy', async () => {
    const root = await project({
      'src/game.ts': "import { n } from 'mini-score'\nexport const boot = n\n",
      'src/game.json': gameJson({
        subpackages: [
          { name: 'left', root: 'left', independent: true },
          { name: 'right', root: 'right', independent: true },
        ],
      }),
      'src/left/game.ts': "import { n } from 'mini-score'\nexport const left = n\n",
      'src/right/game.ts': "import { n } from 'mini-score'\nexport const right = n\n",
      'node_modules/mini-score/package.json': JSON.stringify({ name: 'mini-score', main: 'index.js' }),
      'node_modules/mini-score/index.js': "const table = require('./tables.json')\nmodule.exports = { n: table.value }\n",
      'node_modules/mini-score/tables.json': JSON.stringify({ value: 3, label: '汉字🎉' }),
    })
    const result = await buildWegame(root)
    expect(result.diagnostics.filter((item) => item.severity === 'error')).toEqual([])
    const tables = rels(root, result, 'npm/mini-score/tables.json')
    expect(tables.map((item) => item.rel).sort()).toEqual([
      'left/npm/mini-score/tables.json.js',
      'npm/mini-score/tables.json.js',
      'right/npm/mini-score/tables.json.js',
    ])
    const wrapped = await readFile(join(root, 'dist/left/npm/mini-score/tables.json.js'), 'utf8')
    expect(wrapped).toContain('汉字')
    expect(wrapped).toContain('module.exports')
    const left = await readFile(join(root, 'dist/left/game.js'), 'utf8')
    expect(left).toContain('./npm/mini-score/index.js')
    expect(left).not.toContain('../npm/')
  })

  it('copies public source into open-data and worker closures instead of sharing main', async () => {
    const root = await project({
      'src/game.ts': "import { banner } from './shared/banner'\nexport const boot = banner\n",
      'src/game.json': gameJson({
        openDataContext: 'open-data',
        workers: 'workers',
      }),
      'src/shared/banner.ts': 'export const banner = "ready"\n',
      'src/open-data/index.ts': "import { banner } from '../shared/banner'\nexport const view = banner\n",
      'src/workers/compute/index.ts': "import { banner } from '../../shared/banner'\nworker.postMessage(banner)\n",
    })
    const result = await buildWegame(root)
    expect(result.diagnostics.filter((item) => item.severity === 'error')).toEqual([])
    const copies = rels(root, result, 'shared/banner.ts').map((item) => item.rel).sort()
    expect(copies).toEqual(['open-data/shared/banner.js', 'shared/banner.js', 'workers/shared/banner.js'])
    const open = await readFile(join(root, 'dist/open-data/index.js'), 'utf8')
    expect(open).toContain('./shared/banner.js')
    expect(open).not.toContain('../shared/banner')
    const worker = await readFile(join(root, 'dist/workers/compute/index.js'), 'utf8')
    expect(worker).toContain('../shared/banner.js')
    expect(worker).not.toContain('wx.')
  })

  it('maps single.ts to exactly single.js and runs it', async () => {
    const root = await project({
      'src/game.ts': 'export const boot = 1\n',
      'src/game.json': gameJson({ subpackages: [{ name: 'bonus', root: 'single.js' }] }),
      'src/single.ts': 'export function bonus() { return 7 }\n',
    })
    const result = await buildWegame(root)
    expect(result.diagnostics.filter((item) => item.severity === 'error')).toEqual([])
    expect(rels(root, result, 'single.ts')).toEqual([{ rel: 'single.js', package: 'single.js', closure: 'pkg:single.js' }])
    const code = await readFile(join(root, 'dist/single.js'), 'utf8')
    const loaded = loadCjs(join(root, 'dist/single.js'), code)
    expect(loaded.bonus()).toBe(7)
  })

  it('rejects a file package that is not self-contained', async () => {
    const root = await project({
      'src/game.ts': 'export const boot = 1\n',
      'src/game.json': gameJson({ subpackages: [{ name: 'bonus', root: 'single.js' }] }),
      'src/single.ts': "import { extra } from './extra'\nexport const bonus = extra\n",
      'src/extra.ts': 'export const extra = 1\n',
      'dist/keep.js': 'old\n',
    })
    const result = await buildWegame(root)
    expect(result.diagnostics.some((item) => item.code === 'WEGAME_FILE_PACKAGE_DEPENDENCY')).toBe(true)
    expect(await readFile(join(root, 'dist/keep.js'), 'utf8')).toBe('old\n')
  })
})

function loadCjs(file: string, code: string): { bonus: () => number } {
  const module = { exports: {} as { bonus?: () => number } }
  const fn = new Function('require', 'module', 'exports', code)
  fn(() => {
    throw new Error('unexpected require')
  }, module, module.exports)
  if (typeof module.exports.bonus !== 'function') {
    throw new Error(`single.js did not export bonus from ${file}`)
  }
  return { bonus: module.exports.bonus }
}
