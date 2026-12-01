import { readdir, readFile, rm, stat } from 'node:fs/promises'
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

const workerFiles = {
  'src/game.ts': 'export const boot = 1\n',
  'src/workers/compute/index.ts': "import { n } from 'mini-score'\nimport { extra } from './extra'\nworker.postMessage(n + extra)\n",
  'src/workers/compute/extra.ts': 'export const extra = 1\n',
  'src/open-data/index.ts': 'export const view = 1\n',
  'node_modules/mini-score/package.json': JSON.stringify({ name: 'mini-score', main: 'index.js' }),
  'node_modules/mini-score/index.js': "const table = require('./tables.json')\nmodule.exports = { n: table.n }\n",
  'node_modules/mini-score/tables.json': JSON.stringify({ n: 5, label: '分' }),
}

async function filesUnder(dir: string): Promise<string[]> {
  const names = await readdir(dir, { recursive: true })
  const files: string[] = []
  for (const name of names) {
    const rel = String(name).replace(/\\/g, '/')
    const info = await stat(join(dir, rel))
    if (info.isFile()) {
      files.push(rel)
    }
  }
  return files.sort()
}

describe('wegame worker and open data', () => {
  it('keeps a string workers directory inside the main upload and emits only js', async () => {
    const root = await project({
      ...workerFiles,
      'src/game.json': gameJson({ openDataContext: 'open-data', workers: 'workers' }),
    })
    const result = await buildWegame(root)
    expect(result.diagnostics.filter((item) => item.severity === 'error')).toEqual([])
    const workerPlacements = result.plan.placements.filter((item) => item.domain === 'worker')
    expect(workerPlacements.length).toBeGreaterThan(0)
    expect(workerPlacements.every((item) => item.package === 'main')).toBe(true)
    const names = await filesUnder(join(root, 'dist/workers'))
    expect(names.every((name) => name.endsWith('.js'))).toBe(true)
    expect(names.some((name) => name.endsWith('.map') || name.endsWith('.ts') || name.endsWith('.json'))).toBe(false)
    expect(names).toContain('compute/index.js')
    expect(names).toContain('compute/extra.js')
    expect(names).toContain('npm/mini-score/tables.json.js')
    const game = JSON.parse(await readFile(join(root, 'dist/game.json'), 'utf8')) as { subpackages?: unknown }
    expect(game.subpackages).toBeUndefined()
    const open = result.plan.placements.find((item) => item.moduleId === 'open-data/index.ts')
    expect(open?.package).toBe('main')
    expect(open?.domain).toBe('open-data')
  })

  it('treats workers.isSubpackage false like a string and true as its own upload package', async () => {
    const asString = await project({
      ...workerFiles,
      'src/game.json': gameJson({ workers: { path: '/workers/', isSubpackage: false } }),
    })
    const direct = await buildWegame(asString)
    expect(direct.diagnostics.filter((item) => item.severity === 'error')).toEqual([])
    expect(direct.plan.placements.filter((item) => item.domain === 'worker').every((item) => item.package === 'main')).toBe(
      true,
    )

    const root = await project({
      ...workerFiles,
      'src/game.json': gameJson({ workers: { path: 'workers', isSubpackage: true } }),
    })
    const result = await buildWegame(root)
    expect(result.diagnostics.filter((item) => item.severity === 'error')).toEqual([])
    const workerPlacements = result.plan.placements.filter((item) => item.domain === 'worker')
    expect(workerPlacements.every((item) => item.package === 'worker')).toBe(true)
    const game = JSON.parse(await readFile(join(root, 'dist/game.json'), 'utf8')) as {
      subpackages?: unknown
      workers: { isSubpackage: boolean }
    }
    expect(game.subpackages).toBeUndefined()
    expect(game.workers.isSubpackage).toBe(true)
    const min = await buildWegame(root, {
      compile: { js: { target: 'es2018', module: 'commonjs' }, css: { lightningcss: true }, minify: true },
    })
    expect(min.diagnostics.filter((item) => item.severity === 'error')).toEqual([])
    const names = await filesUnder(join(root, 'dist/workers'))
    expect(names.every((name) => name.endsWith('.js'))).toBe(true)
    const js = await readFile(join(root, 'dist/workers/compute/index.js'), 'utf8')
    expect(js).not.toContain('sourceMappingURL')
  })

  it('rejects non-js files in the workers directory before emit', async () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00])
    const root = await project({
      'src/game.ts': 'export const boot = 1\n',
      'src/game.json': gameJson({ workers: 'workers' }),
      'src/workers/compute/index.ts': 'worker.postMessage(1)\n',
      'src/workers/compute/note.png': png,
      'src/workers/compute/readme.txt': 'nope\n',
      'dist/keep.js': 'old\n',
    })
    const result = await buildWegame(root)
    expect(result.diagnostics.some((item) => item.code === 'WEGAME_WORKER_NON_JS')).toBe(true)
    expect(await readFile(join(root, 'dist/keep.js'), 'utf8')).toBe('old\n')
  })
})
