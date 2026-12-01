import { createHash } from 'node:crypto'
import { readFile, readdir, rm } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createCompiler } from '../index'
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

describe('wegame output', () => {
  it('wraps json for require and default import, preserves identity, and rejects esm', async () => {
    const root = await project({
      'src/game.ts': [
        "import obj from './data/obj.json'",
        "import list from './data/list.json'",
        "import label from './data/label.json'",
        "import scalar from './data/scalar.json'",
        'export function values() {',
        "  const again = require('./data/obj.json')",
        '  return { obj, again, list, label, scalar, same: obj === again }',
        '}',
        '',
      ].join('\n'),
      'src/game.json': gameJson({}),
      'src/data/obj.json': JSON.stringify({ name: '汉字', flag: '🎉' }),
      'src/data/list.json': JSON.stringify([1, '二']),
      'src/data/label.json': JSON.stringify('ready'),
      'src/data/scalar.json': JSON.stringify(4),
    })
    const failed = await buildWegame(await project({
      'src/game.ts': 'export const boot = 1\n',
      'src/game.json': gameJson({}),
      'dist/keep.js': 'old\n',
    }), {
      compile: { js: { target: 'es2018', module: 'es6' }, css: { lightningcss: true }, minify: false },
    })
    expect(failed.diagnostics.some((item) => item.code === 'WEGAME_MODULE_FORMAT')).toBe(true)

    const result = await buildWegame(root, {
      output: { dir: 'dist', npm: 'npm', clean: true, componentRelative: false },
    })
    expect(result.diagnostics.filter((item) => item.severity === 'error')).toEqual([])
    const game = await readFile(join(root, 'dist/game.js'), 'utf8')
    expect(game).not.toMatch(/require\((['"])\//)
    expect(game).toContain('./data/obj.json.js')
    const loaded = loadTree(join(root, 'dist/game.js'))
    const values = loaded.values() as {
      obj: { name: string; flag: string }
      again: { name: string }
      list: unknown[]
      label: string
      scalar: number
      same: boolean
    }
    expect(values.same).toBe(true)
    expect(values.obj).toEqual({ name: '汉字', flag: '🎉' })
    expect(values.list).toEqual([1, '二'])
    expect(values.label).toBe('ready')
    expect(values.scalar).toBe(4)
    expect(values.obj).toBe(values.again)
  })

  it('copies binary assets byte-for-byte and matches a cached rebuild', async () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xff, 0x00, 0xfe])
    const wav = Buffer.from([0x52, 0x49, 0x46, 0x46, 0x00, 0x00, 0x00, 0x00, 0x57, 0x41, 0x56, 0x45, 0x80])
    const root = await project({
      'src/game.ts': 'export const boot = 1\n',
      'src/game.json': gameJson({ subpackages: [{ name: 'solo', root: 'solo', independent: true }] }),
      'src/solo/game.ts': 'export const solo = 1\n',
      'src/assets/target.png': png,
      'src/solo/assets/mark.png': wav,
    })
    const config = wegameConfig(root, { game: { assets: ['assets/**', 'solo/assets/**'] } })
    const first = await createCompiler(config).run()
    expect(first.diagnostics.filter((item) => item.severity === 'error')).toEqual([])
    const pngOut = await readFile(join(root, 'dist/assets/target.png'))
    const wavOut = await readFile(join(root, 'dist/solo/assets/mark.png'))
    expect(createHash('sha256').update(pngOut).digest('hex')).toBe(createHash('sha256').update(png).digest('hex'))
    expect(Buffer.from(wavOut).equals(wav)).toBe(true)
    const cold = await treeHash(join(root, 'dist'))
    await rm(join(root, 'dist'), { recursive: true, force: true })
    const second = await createCompiler(config).run()
    expect(second.diagnostics.filter((item) => item.severity === 'error')).toEqual([])
    expect(await treeHash(join(root, 'dist'))).toEqual(cold)
  })
})

function loadTree(entry: string): Record<string, (...args: unknown[]) => unknown> {
  const cache = new Map<string, { exports: Record<string, unknown> }>()
  const requireFrom = (from: string, spec: string): unknown => {
    if (spec.startsWith('/') || spec.startsWith('node:') || spec === 'fs' || spec === 'path') {
      throw new Error(`blocked ${spec}`)
    }
    const abs = resolve(dirname(from), spec)
    if (!abs.endsWith('.js')) {
      throw new Error(`not a js module ${spec}`)
    }
    const cached = cache.get(abs)
    if (cached) {
      return cached.exports
    }
    const module = { exports: {} as Record<string, unknown> }
    cache.set(abs, module)
    const code = require('node:fs').readFileSync(abs, 'utf8')
    if (/\bdocument\b/.test(code) || /\bwindow\b/.test(code)) {
      throw new Error('document/window are not provided')
    }
    const fn = new Function('require', 'module', 'exports', code)
    fn((next: string) => requireFrom(abs, next), module, module.exports)
    return module.exports
  }
  return requireFrom(join(dirname(entry), '_host.js'), `./${entry.split('/').pop()}`) as Record<
    string,
    (...args: unknown[]) => unknown
  >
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

void writeTree
