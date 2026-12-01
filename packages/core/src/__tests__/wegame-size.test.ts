import { readFile, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { copy, projectConfig } from '../index'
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

describe('wegame size report', () => {
  it('counts duplicate copies and extras, excludes maps and project config, and allows a large ordinary package', async () => {
    const blob = Buffer.alloc(30_000, 7)
    const root = await project({
      'src/game.ts': "import { banner } from './shared/banner'\nexport const boot = banner\n",
      'src/game.json': gameJson({
        subpackages: [
          { name: 'p', root: 'p' },
          { name: 'solo', root: 'solo', independent: true },
        ],
      }),
      'src/shared/banner.ts': 'export const banner = 1\n',
      'src/p/game.ts': "import { banner } from '../shared/banner'\nexport const stage = banner\n",
      'src/solo/game.ts': "import { banner } from '../shared/banner'\nexport const solo = banner\n",
      'src/p/assets/blob.bin': blob,
      'note.txt': 'extra\n',
    })
    const result = await buildWegame(root, {
      subPackage: { shared: 'duplicate' },
      game: {
        assets: ['p/assets/**'],
        sizeReport: 'reports/size.json',
        budget: { main: 20_000, independent: 20_000, total: 1_000_000 },
      },
      plugins: [copy('note.txt'), projectConfig({ projectname: 'size', appId: 'replace-me' })],
    })
    expect(result.diagnostics.filter((item) => item.code === 'WEGAME_SIZE_BUDGET')).toEqual([])
    const report = JSON.parse(await readFile(join(root, 'reports/size.json'), 'utf8')) as {
      budgetKind: string
      note: string
      totals: { main: number; normal: Record<string, number>; independent: Record<string, number>; total: number }
      files: Array<{ path: string; bytes: number; counted: boolean }>
      excluded: Array<{ path: string; reason: string; bytes: number }>
    }
    expect(report.budgetKind).toBe('mpbuild-local-bytes')
    expect(report.note).toContain('not WeChat upload')
    expect(report.totals.normal.p).toBeGreaterThanOrEqual(30_000)
    const banners = report.files.filter((file) => file.path.endsWith('shared/banner.js'))
    expect(banners.length).toBeGreaterThanOrEqual(2)
    const bannerBytes = banners.reduce((sum, file) => sum + file.bytes, 0)
    expect(bannerBytes).toBeGreaterThan(banners[0]?.bytes ?? 0)
    expect(report.files.some((file) => file.path === 'note.txt')).toBe(true)
    expect(report.excluded.some((file) => file.reason === 'sourcemap')).toBe(true)
    expect(report.excluded.some((file) => file.reason === 'project-config')).toBe(true)
    const blobStat = await stat(join(root, 'dist/p/assets/blob.bin'))
    const blobRow = report.files.find((file) => file.path === 'p/assets/blob.bin')
    expect(blobRow?.bytes).toBe(blobStat.size)
    expect(report.totals.main).toBeLessThan(20_000)
    expect(report.totals.normal.p).toBeGreaterThan(report.budget ? 20_000 : 20_000)
  })

  it('flags main, independent, and total budgets without a separate ordinary-package cap', async () => {
    const root = await project({
      'src/game.ts': 'export const boot = "0123456789"\n',
      'src/game.json': gameJson({
        subpackages: [{ name: 'solo', root: 'solo', independent: true }],
      }),
      'src/solo/game.ts': 'export const solo = "0123456789abcdef"\n',
    })
    const overMain = await buildWegame(root, {
      game: { assets: [], sizeReport: 'reports/main.json', budget: { main: 10, independent: 100000, total: 100000 } },
    })
    expect(overMain.diagnostics.some((item) => item.code === 'WEGAME_SIZE_BUDGET' && item.message.includes('main'))).toBe(
      true,
    )

    const overIndependent = await buildWegame(root, {
      game: {
        assets: [],
        sizeReport: 'reports/ind.json',
        budget: { main: 100000, independent: 10, total: 100000 },
      },
    })
    expect(
      overIndependent.diagnostics.some(
        (item) => item.code === 'WEGAME_SIZE_BUDGET' && item.message.includes('independent'),
      ),
    ).toBe(true)

    const overTotal = await buildWegame(root, {
      game: { assets: [], sizeReport: 'reports/total.json', budget: { main: 100000, independent: 100000, total: 10 } },
    })
    expect(overTotal.diagnostics.some((item) => item.code === 'WEGAME_SIZE_BUDGET' && item.message.includes('total'))).toBe(
      true,
    )
  })
})
