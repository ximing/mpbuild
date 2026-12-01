import { existsSync } from 'node:fs'
import { readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { loadConfig, projectConfig } from '../index'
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

const baseGame = gameJson({
  deviceOrientation: 'portrait',
  subpackages: [{ name: 'stage', root: '/stages/one/' }],
})

describe('wegame config', () => {
  it('keeps unknown game.json fields and normalizes a slashed directory root', async () => {
    const root = await project({
      'src/game.ts': 'export const boot = 1\n',
      'src/game.json': baseGame,
      'src/stages/one/game.ts': 'export const stage = 1\n',
    })
    const result = await buildWegame(root, {
      plugins: [projectConfig({ projectname: 'mpbuild-minigame', appId: 'replace-me' })],
    })
    expect(result.diagnostics.filter((item) => item.severity === 'error')).toEqual([])
    const game = JSON.parse(await readFile(join(root, 'dist/game.json'), 'utf8')) as Record<string, unknown>
    expect(game.deviceOrientation).toBe('portrait')
    expect(game.pages).toBeUndefined()
    const projectConfigJson = JSON.parse(await readFile(join(root, 'dist/project.config.json'), 'utf8')) as {
      compileType: string
      miniprogramRoot?: string
      gameRoot?: string
    }
    expect(projectConfigJson.compileType).toBe('game')
    expect(projectConfigJson.miniprogramRoot).toBe('./')
    expect(projectConfigJson.gameRoot).toBeUndefined()
    expect(existsSync(join(root, 'dist/game.js'))).toBe(true)
    expect(existsSync(join(root, 'dist/stages/one/game.js'))).toBe(true)
    expect(existsSync(join(root, 'dist/app.js'))).toBe(false)
  })

  it('accepts subPackages and rejects both aliases', async () => {
    const root = await project({
      'src/game.ts': 'export const boot = 1\n',
      'src/game.json': gameJson({ subPackages: [{ name: 'stage', root: 'stages/one' }] }),
      'src/stages/one/game.ts': 'export const stage = 1\n',
    })
    const ok = await buildWegame(root)
    expect(ok.diagnostics.filter((item) => item.severity === 'error')).toEqual([])

    const bad = await project({
      'src/game.ts': 'export const boot = 1\n',
      'src/game.json': gameJson({
        subpackages: [{ name: 'a', root: 'a' }],
        subPackages: [{ name: 'b', root: 'b' }],
      }),
      'src/a/game.ts': 'export const a = 1\n',
      'src/b/game.ts': 'export const b = 1\n',
      'dist/keep.js': 'old\n',
    })
    const failed = await buildWegame(bad)
    expect(failed.diagnostics.some((item) => item.code === 'WEGAME_SUBPACKAGE_ALIAS')).toBe(true)
    expect(await readFile(join(bad, 'dist/keep.js'), 'utf8')).toBe('old\n')
    expect(existsSync(join(bad, 'dist/game.js'))).toBe(false)
  })

  it('rejects missing, ambiguous, overlapping, escaping, and independent file packages', async () => {
    const cases: Array<{ files: Record<string, string>; code: string }> = [
      {
        files: { 'src/game.json': gameJson({}) },
        code: 'WEGAME_MISSING_ENTRY',
      },
      {
        files: {
          'src/game.ts': 'export const a = 1\n',
          'src/game.js': 'module.exports = 1\n',
          'src/game.json': gameJson({}),
        },
        code: 'WEGAME_AMBIGUOUS_ENTRY',
      },
      {
        files: {
          'src/game.ts': 'export const a = 1\n',
          'src/game.json': gameJson({
            subpackages: [
              { name: 'a', root: 'mod' },
              { name: 'b', root: 'mod/child' },
            ],
          }),
          'src/mod/game.ts': 'export const a = 1\n',
          'src/mod/child/game.ts': 'export const b = 1\n',
        },
        code: 'WEGAME_OVERLAP',
      },
      {
        files: {
          'src/game.ts': 'export const a = 1\n',
          'src/game.json': gameJson({ subpackages: [{ name: 'up', root: '../x' }] }),
        },
        code: 'WEGAME_BAD_ROOT',
      },
      {
        files: {
          'src/game.ts': 'export const a = 1\n',
          'src/game.json': gameJson({
            subpackages: [{ name: 'file', root: 'single.js', independent: true }],
          }),
          'src/single.ts': 'export const solo = 1\n',
        },
        code: 'WEGAME_INDEPENDENT_FILE',
      },
      {
        files: {
          'src/game.ts': 'export const a = 1\n',
          'src/game.json': gameJson({
            subpackages: [{ name: 'stage', root: 'stages/one' }],
            openDataContext: 'stages/one/open',
          }),
          'src/stages/one/game.ts': 'export const a = 1\n',
          'src/stages/one/open/index.ts': 'export const b = 1\n',
        },
        code: 'WEGAME_OPEN_DATA_OVERLAP',
      },
      {
        files: {
          'src/game.ts': 'export const a = 1\n',
          'src/game.json': gameJson({ parallelPreloadSubpackages: [{ name: 'missing' }] }),
        },
        code: 'WEGAME_PRELOAD_NAME',
      },
      {
        files: {
          'src/game.ts': 'export const a = 1\n',
          'src/game.json': gameJson({ workers: 1 }),
        },
        code: 'WEGAME_WORKER_CONFIG',
      },
    ]
    for (const item of cases) {
      const root = await project({ ...item.files, 'dist/keep.js': 'old\n' })
      const result = await buildWegame(root)
      expect(result.diagnostics.some((diag) => diag.code === item.code), item.code).toBe(true)
      expect(await readFile(join(root, 'dist/keep.js'), 'utf8')).toBe('old\n')
    }
  })

  it('fails when an existing project.config.json conflicts and does not overwrite it', async () => {
    const root = await project({
      'src/game.ts': 'export const boot = 1\n',
      'src/game.json': gameJson({}),
      'dist/project.config.json': `${JSON.stringify({ compileType: 'miniprogram', appid: 'keep' }, null, 2)}\n`,
    })
    const before = await readFile(join(root, 'dist/project.config.json'), 'utf8')
    const result = await buildWegame(root, {
      plugins: [projectConfig({ projectname: 'x', appId: 'y' })],
    })
    expect(result.diagnostics.some((item) => item.code === 'WEGAME_PROJECT_CONFIG')).toBe(true)
    expect(await readFile(join(root, 'dist/project.config.json'), 'utf8')).toBe(before)
    expect(existsSync(join(root, 'dist/game.js'))).toBe(false)
  })

  it('rejects a router entry and still loads a wegame config without entry', async () => {
    const root = await project({
      'src/game.ts': 'export const boot = 1\n',
      'src/game.json': gameJson({}),
      'mpbuild.config.mjs':
        "export default { target: 'wegame', platform: 'wx', src: 'src', output: { dir: 'dist' } }\n",
    })
    const loaded = await loadConfig(root)
    expect(loaded.target.id).toBe('wegame')
    expect(loaded.entry).toBeUndefined()
    const conflict = await buildWegame(root, { entry: { router: [] } })
    expect(conflict.diagnostics.some((item) => item.code === 'WEGAME_ENTRY_CONFLICT')).toBe(true)
  })

  it('rejects asset globs that escape src', async () => {
    const root = await project({
      'src/game.ts': 'export const boot = 1\n',
      'src/game.json': gameJson({}),
    })
    const result = await buildWegame(root, { game: { assets: ['../secret/**'] } })
    expect(result.diagnostics.some((item) => item.code === 'WEGAME_ASSET_GLOB')).toBe(true)
    expect(existsSync(join(root, 'dist/game.js'))).toBe(false)
  })
})

void writeFile
void wegameConfig
