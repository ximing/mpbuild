import { readdirSync, realpathSync, statSync } from 'node:fs'
import { readFile, rm, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { createCompiler, loadConfig, releaseConfig } from '../index'
import { gameJson, tempProject, writeTree } from './wegame-helpers'

const dirs: string[] = []
const hits = globalThis as Record<string, number | undefined>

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

function temps(root: string): string[] {
  const found: string[] = []
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      if (name === 'node_modules' || name === 'dist' || name === 'dist-weapp') {
        continue
      }
      const abs = join(dir, name)
      if (name.startsWith('.mpbuild-cfg-')) {
        found.push(abs)
        continue
      }
      if (statSync(abs).isDirectory()) {
        walk(abs)
      }
    }
  }
  walk(root)
  return found
}

const gameFiles = {
  'src/game.ts': 'export const boot = 1\n',
  'src/game.json': gameJson({}),
}

describe('wegame review round 5 config lifetime', () => {
  it('runs a lazy CJS require at generate time and again on the next run', async () => {
    const hit = `mpbuild-r5-${Math.random().toString(16).slice(2)}`
    delete hits[hit]
    const root = await project({
      ...gameFiles,
      'package.json': '{ "type": "commonjs" }\n',
      'payload.js': `globalThis[${JSON.stringify(hit)}] = (globalThis[${JSON.stringify(hit)}] || 0) + 1\nmodule.exports = { value: 'YES' }\n`,
      'mpbuild.config.js': `module.exports = { target: 'wegame', src: 'src', plugins: [{ name: 'lazy', generate(_file, ctx) { return { destPath: ctx.outputDir + '/lazy.txt', content: require('./payload.js').value } } }] }\n`,
    })
    const config = await loadConfig(root)
    expect(config.configDeps?.map((file) => basename(file))).toEqual(['payload.js'])
    expect(hits[hit]).toBeUndefined()
    const compiler = createCompiler(config)
    const first = await compiler.run()
    expect(errorsOf(first.diagnostics)).toEqual([])
    expect(await readFile(join(root, 'dist/lazy.txt'), 'utf8')).toBe('YES')
    expect(hits[hit]).toBe(1)
    const second = await compiler.run()
    expect(errorsOf(second.diagnostics)).toEqual([])
    expect(await readFile(join(root, 'dist/lazy.txt'), 'utf8')).toBe('YES')
    expect(hits[hit]).toBe(1)
    releaseConfig(config)
    expect(temps(root)).toEqual([])
  })

  it('runs the same lazy require for weapp', async () => {
    const root = await project({
      'package.json': '{ "type": "commonjs" }\n',
      'src/app.js': 'App({})\n',
      'payload.json': '{ "value": "YES" }\n',
      'mpbuild.config.js': `module.exports = { target: 'weapp', src: 'src', entry: {}, plugins: [{ name: 'lazy', generate(_file, ctx) { return { destPath: ctx.outputDir + '/lazy.txt', content: require('./payload.json').value } } }] }\n`,
    })
    const config = await loadConfig(root)
    const compiler = createCompiler(config)
    const first = await compiler.run()
    expect(errorsOf(first.diagnostics)).toEqual([])
    expect(await readFile(join(root, 'dist/lazy.txt'), 'utf8')).toBe('YES')
    const second = await compiler.run()
    expect(errorsOf(second.diagnostics)).toEqual([])
    expect(await readFile(join(root, 'dist/lazy.txt'), 'utf8')).toBe('YES')
    releaseConfig(config)
    expect(temps(root)).toEqual([])
  })

  it('reloads a watched CJS payload without deleting the generation that generate is using', async () => {
    const root = await project({
      ...gameFiles,
      'package.json': '{ "type": "commonjs" }\n',
      'payload.json': '{ "value": "ONE" }\n',
      'mpbuild.config.js': `module.exports = { target: 'wegame', src: 'src', plugins: [{ name: 'lazy', generate(_file, ctx) { return { destPath: ctx.outputDir + '/lazy.txt', content: require('./payload.json').value } } }] }\n`,
    })
    const config = await loadConfig(root)
    const handle = await createCompiler(config).watch()
    try {
      await waitFor(async () => {
        expect(await readFile(join(root, 'dist/lazy.txt'), 'utf8')).toBe('ONE')
      })
      await writeFile(join(root, 'payload.json'), '{ "value": "TWO" }\n')
      await waitFor(async () => {
        expect(await readFile(join(root, 'dist/lazy.txt'), 'utf8')).toBe('TWO')
      })
    } finally {
      await handle.close()
    }
    expect(temps(root)).toEqual([])
  })

  it('keeps import.meta.url readable and retires the previous generation only after the next one is loaded', async () => {
    const root = await project({
      ...gameFiles,
      'leaf.mjs': "export const marker = 'one'\n",
      'mpbuild.config.mjs': [
        "import { marker } from './leaf.mjs'",
        "import { readFileSync } from 'node:fs'",
        'const source = import.meta.url',
        'export default {',
        "  target: 'wegame',",
        "  src: 'src',",
        '  plugins: [{',
        "    name: 'self',",
        '    generate(_file, ctx) {',
        '      const text = readFileSync(new URL(source), "utf8")',
        '      return { destPath: ctx.outputDir + "/meta.txt", content: marker + "\\n" + source + "\\n" + text.includes("const source") }',
        '    },',
        '  }],',
        '}',
        '',
      ].join('\n'),
    })
    const configFile = join(root, 'mpbuild.config.mjs')
    const config = await loadConfig(root)
    const handle = await createCompiler(config).watch()
    let previous = ''
    try {
      await waitFor(async () => {
        const [marker, source, readable] = (await readFile(join(root, 'dist/meta.txt'), 'utf8')).split('\n')
        expect(marker).toBe('one')
        expect(readable).toBe('true')
        expect(realpathSync(fileURLToPath(source ?? ''))).toBe(realpathSync(configFile))
      })
      await writeFile(join(root, 'leaf.mjs'), "export const marker = 'two'\n")
      await waitFor(async () => {
        const [marker, source, readable] = (await readFile(join(root, 'dist/meta.txt'), 'utf8')).split('\n')
        expect(marker).toBe('two')
        expect(readable).toBe('true')
        expect(basename(fileURLToPath(source ?? ''))).toMatch(/^\.mpbuild-cfg-/)
        previous = fileURLToPath(source ?? '')
      })
      await writeFile(join(root, 'leaf.mjs'), "export const marker = 'three'\n")
      await waitFor(async () => {
        const [marker, source, readable] = (await readFile(join(root, 'dist/meta.txt'), 'utf8')).split('\n')
        expect(marker).toBe('three')
        expect(readable).toBe('true')
        expect(fileURLToPath(source ?? '')).not.toBe(previous)
        expect(statSync(fileURLToPath(source ?? '')).isFile()).toBe(true)
      })
      expect(() => statSync(previous)).toThrow(/ENOENT/)
    } finally {
      await handle.close()
    }
    expect(temps(root)).toEqual([])
    expect(await readFile(configFile, 'utf8')).toContain('const source')
  })

  it('removes copies when a later load fails and does not reject in the background', async () => {
    const root = await project({
      ...gameFiles,
      'dep.mjs': 'export const n = 1\n',
      'mpbuild.config.mjs': "import { n } from './dep.mjs'\nexport default { target: 'wegame', src: 'src', plugins: [] }\nvoid n\n",
    })
    await loadConfig(root)
    await writeFile(
      join(root, 'mpbuild.config.mjs'),
      "import { n } from './dep.mjs'\nvoid n\nthrow new Error('boom')\n",
    )
    await expect(loadConfig(root)).rejects.toThrow('boom')
    expect(temps(root)).toEqual([])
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
