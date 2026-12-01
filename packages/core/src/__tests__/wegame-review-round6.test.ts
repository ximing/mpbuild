import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { rm, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { createCompiler, loadConfig, releaseConfig, reloadConfig } from '../index'
import { gameJson, tempProject } from './wegame-helpers'

const dirs: string[] = []
const dist = fileURLToPath(new URL('../../dist/index.js', import.meta.url))

afterEach(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

async function project(files: Record<string, string>): Promise<string> {
  const root = await tempProject(files)
  dirs.push(root)
  return root
}

function selfConfig(fields: string): string {
  return [
    "import { n } from './dep.mjs'",
    "import { readFileSync } from 'node:fs'",
    'const url = import.meta.url',
    'void n',
    'export default {',
    fields,
    '  plugins: [{',
    "    name: 'self',",
    '    generate() {',
    "      const text = readFileSync(new URL(url), 'utf8')",
    '      return { content: url + "\\n" + text, destPath: "unused" }',
    '    },',
    '  }],',
    '}',
    '',
  ].join('\n')
}

const dep = 'export const n = 1\n'
const validFields = "  target: 'wegame',\n  src: 'src',"

function readable(config: { plugins?: Array<{ generate?: () => { content?: string } }> }): string {
  try {
    const content = config.plugins?.[0]?.generate?.().content ?? ''
    return content.length > 0 ? 'YES' : 'EMPTY'
  } catch (err) {
    return err && typeof err === 'object' && 'code' in err ? String((err as { code: unknown }).code) : 'ERR'
  }
}

function ownedUrl(config: { plugins?: Array<{ generate?: () => { content?: string } }> }): string {
  const content = config.plugins?.[0]?.generate?.().content ?? ''
  return fileURLToPath(content.split('\n')[0] ?? '')
}

function temps(root: string): string[] {
  const found: string[] = []
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      if (name === 'node_modules' || name === 'dist') {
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
  return found.sort()
}

describe('wegame review round 6 generation ownership', () => {
  it('keeps the parent generation after a child loads, releases, and exits', async () => {
    const root = await project({
      'dep.mjs': dep,
      'mpbuild.config.mjs': selfConfig(validFields),
    })
    const planted = join(root, '.mpbuild-cfg-not-this-process.mjs')
    await writeFile(planted, 'export const planted = true\n')
    await loadConfig(root)
    const active = await loadConfig(root)
    expect(readable(active)).toBe('YES')
    expect(existsSync(planted)).toBe(true)
    const code = [
      `const { loadConfig, releaseConfig } = await import(${JSON.stringify(dist)})`,
      `const first = await loadConfig(${JSON.stringify(root)})`,
      `const second = await loadConfig(${JSON.stringify(root)})`,
      'releaseConfig(first)',
      'releaseConfig(second)',
    ].join('\n')
    const child = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8' })
    expect(child.status, `${child.stdout}\n${child.stderr}`).toBe(0)
    expect(readable(active)).toBe('YES')
    expect(existsSync(planted)).toBe(true)
    releaseConfig({ configPath: join(root, 'mpbuild.config.mjs') })
    expect(readable(active)).toBe('YES')
    expect(existsSync(planted)).toBe(true)
    releaseConfig(active)
    expect(temps(root)).toEqual([planted])
  })

  it('releases only the generation bound to that config object', async () => {
    const root = await project({
      'dep.mjs': dep,
      'mpbuild.config.mjs': selfConfig(validFields),
    })
    const stale = await loadConfig(root)
    const active = await loadConfig(root)
    expect(readable(active)).toBe('YES')
    const retired = ownedUrl(active)
    expect(basename(retired)).toMatch(/^\.mpbuild-cfg-/)
    releaseConfig(stale)
    releaseConfig(stale)
    expect(readable(active)).toBe('YES')
    const next = await loadConfig(root)
    expect(() => statSync(retired)).toThrow(/ENOENT/)
    expect(readable(next)).toBe('YES')
    releaseConfig(active)
    expect(readable(next)).toBe('YES')
    releaseConfig(next)
    releaseConfig(next)
    expect(temps(root)).toEqual([])
  })

  it('discards the candidate when schema, target, or entry validation fails', async () => {
    const root = await project({
      'dep.mjs': dep,
      'mpbuild.config.mjs': selfConfig(validFields),
    })
    await loadConfig(root)
    const active = await loadConfig(root)
    expect(readable(active)).toBe('YES')
    const before = temps(root)

    await writeFile(
      join(root, 'mpbuild.config.mjs'),
      "import { n } from './dep.mjs'\nvoid n\nexport default { target: 'wegame', src: 42 }\n",
    )
    let schemaName = ''
    try {
      await loadConfig(root)
    } catch (err) {
      schemaName = err instanceof Error ? err.name : ''
    }
    expect(schemaName).toBe('ZodError')
    expect(readable(active)).toBe('YES')
    expect(temps(root)).toEqual(before)

    await writeFile(
      join(root, 'mpbuild.config.mjs'),
      "import { n } from './dep.mjs'\nvoid n\nexport default { target: 'not-a-target', src: 'src' }\n",
    )
    let targetCode = ''
    try {
      await loadConfig(root)
    } catch (err) {
      targetCode = err && typeof err === 'object' && 'code' in err ? String((err as { code: unknown }).code) : ''
    }
    expect(targetCode).toBe('UNKNOWN_TARGET')
    expect(readable(active)).toBe('YES')
    expect(temps(root)).toEqual(before)

    await writeFile(
      join(root, 'mpbuild.config.mjs'),
      "import { n } from './dep.mjs'\nvoid n\nexport default { target: 'weapp', src: 'src', entry: 'missing-entry.js' }\n",
    )
    let entryCode = ''
    try {
      await loadConfig(root)
    } catch (err) {
      entryCode = err && typeof err === 'object' && 'code' in err ? String((err as { code: unknown }).code) : ''
    }
    expect(entryCode).toBe('ENTRY_LOAD')
    expect(readable(active)).toBe('YES')
    expect(temps(root)).toEqual(before)
    releaseConfig(active)
    expect(temps(root)).toEqual([])
  })

  it('does not let one entry release or replace another', async () => {
    const rootA = await project({
      'dep.mjs': dep,
      'mpbuild.config.mjs': selfConfig(validFields),
    })
    const rootB = await project({
      'dep.mjs': dep,
      'mpbuild.config.mjs': selfConfig(validFields),
    })
    const staleA = await loadConfig(rootA)
    const activeA = await loadConfig(rootA)
    const activeB = await loadConfig(rootB)
    await loadConfig(rootB)
    const currentB = await loadConfig(rootB)
    releaseConfig(staleA)
    expect(readable(activeA)).toBe('YES')
    expect(readable(currentB)).toBe('YES')
    releaseConfig(currentB)
    expect(readable(activeA)).toBe('YES')
    expect(temps(rootB)).toEqual([])
    expect(temps(rootA).length).toBeGreaterThan(0)
    releaseConfig(activeA)
    releaseConfig(activeB)
  })

  it('moves the generation onto the reloaded object and keeps it when reload fails', async () => {
    const root = await project({
      'dep.mjs': dep,
      'mpbuild.config.mjs': selfConfig(validFields),
    })
    const current = await loadConfig(root)
    await reloadConfig(current)
    const url = ownedUrl(current)
    expect(basename(url)).toMatch(/^\.mpbuild-cfg-/)
    await writeFile(
      join(root, 'mpbuild.config.mjs'),
      "import { n } from './dep.mjs'\nvoid n\nexport default { target: 'wegame', src: 42 }\n",
    )
    await expect(reloadConfig(current)).rejects.toThrow()
    expect(readable(current)).toBe('YES')
    expect(statSync(url).isFile()).toBe(true)
    releaseConfig(current)
    expect(() => statSync(url)).toThrow(/ENOENT/)
    expect(temps(root)).toEqual([])
  })

  it('does not release on a nested watch close, and the external close does', async () => {
    const root = await project({
      'dep.mjs': dep,
      'leaf.mjs': "export const marker = 'one'\n",
      'src/game.ts': 'export const boot = 1\n',
      'src/game.json': gameJson({}),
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
        '      return {',
        '        destPath: ctx.outputDir + "/meta.txt",',
        '        content: marker + "\\n" + source + "\\n" + text.includes("const source"),',
        '      }',
        '    },',
        '  }],',
        '}',
        '',
      ].join('\n'),
    })
    const config = await loadConfig(root)
    let handle: { close(): Promise<void> } | undefined
    let ready = false
    let copy = ''
    let finish: (value: string) => void = () => {}
    const finished = new Promise<string>((resolve) => {
      finish = resolve
    })
    handle = await createCompiler(config).watch({
      onDiagnostics() {
        if (!ready || copy) {
          return
        }
        let text = ''
        try {
          text = readFileSync(join(root, 'dist/meta.txt'), 'utf8')
        } catch {
          return
        }
        const [marker, source, ok] = text.split('\n')
        if (marker !== 'two' || ok !== 'true' || !source) {
          return
        }
        copy = fileURLToPath(source)
        if (!basename(copy).startsWith('.mpbuild-cfg-')) {
          finish(`not-a-copy:${basename(copy)}`)
          return
        }
        void handle!
          .close()
          .then(() => {
            try {
              expect(statSync(copy).isFile()).toBe(true)
              finish('nested')
            } catch (err) {
              finish(err instanceof Error ? err.message : 'nested-failed')
            }
          })
          .catch((err: unknown) => {
            finish(err instanceof Error ? err.message : 'close-failed')
          })
      },
    })
    ready = true
    try {
      await writeFile(join(root, 'leaf.mjs'), "export const marker = 'two'\n")
      const status = await Promise.race([
        finished,
        new Promise<string>((resolve) => setTimeout(() => resolve('TIMEOUT'), 8000)),
      ])
      expect(status).toBe('nested')
      await handle.close()
      expect(() => statSync(copy)).toThrow(/ENOENT/)
      expect(temps(root)).toEqual([])
    } finally {
      await handle.close()
    }
  }, 20_000)

  it('still applies a static dependency added after a zero-dependency load', () => {
    const root = spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `
        import { mkdtempSync, writeFileSync } from 'node:fs'
        import { tmpdir } from 'node:os'
        import { join } from 'node:path'
        const { loadConfig, releaseConfig } = await import(${JSON.stringify(dist)})
        for (const ext of ['mjs', 'js']) {
          const dir = mkdtempSync(join(tmpdir(), 'mpbuild-zero-'))
          if (ext === 'js') writeFileSync(join(dir, 'package.json'), '{}\\n')
          const file = join(dir, 'mpbuild.config.' + ext)
          writeFileSync(file, ext === 'mjs'
            ? "export default { target: 'wegame', src: 'one' }\\n"
            : "module.exports = { target: 'wegame', src: 'one' }\\n")
          const initial = await loadConfig(dir)
          writeFileSync(join(dir, 'dep.' + ext), ext === 'mjs' ? "export const src = 'two'\\n" : "exports.src = 'two'\\n")
          writeFileSync(file, ext === 'mjs'
            ? "import { src } from './dep.mjs'\\nexport default { target: 'wegame', src }\\n"
            : "const { src } = require('./dep.js')\\nmodule.exports = { target: 'wegame', src }\\n")
          const next = await loadConfig(dir)
          console.log(ext, initial.src, next.src)
          releaseConfig(initial)
          releaseConfig(next)
        }
        `,
      ],
      { encoding: 'utf8' },
    )
    expect(root.status, `${root.stdout}\n${root.stderr}`).toBe(0)
    expect(root.stdout).toContain('mjs one two')
    expect(root.stdout).toContain('js one two')
  })
})
