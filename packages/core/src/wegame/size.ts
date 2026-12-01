import { readdirSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { diagnostic, type Diagnostic } from '../diagnostic/index.js'
import type { ExecutionDomain, OutputPlan, PackageKind } from '../types.js'
import type { WegameManifest } from './manifest.js'
import { toPosix } from './path.js'

export const DEFAULT_MAIN_BUDGET = 4_000_000
export const DEFAULT_INDEPENDENT_BUDGET = 4_000_000
export const DEFAULT_TOTAL_BUDGET = 30_000_000

export interface SizeBudgets {
  main: number
  independent: number
  total: number
}

export interface SizeFile {
  path: string
  bytes: number
  upload: string
  domain: ExecutionDomain | 'unknown'
  kind: PackageKind | 'excluded' | 'unmanaged'
  counted: boolean
  reason?: string
}

export interface SizeReport {
  budgetKind: 'mpbuild-local-bytes'
  budget: SizeBudgets
  note: string
  totals: {
    main: number
    normal: Record<string, number>
    independent: Record<string, number>
    worker: number
    total: number
  }
  files: SizeFile[]
  excluded: SizeFile[]
}

const NOTE =
  'mpbuild local file bytes. This is not WeChat upload size: packOptions.include/ignore, compression, and source map upload are not simulated. A file under the local budget can still fail upload, and a file over it is not automatically rejected by WeChat. Ordinary subpackages have no separate 4MB cap. Unmanaged files inside a known output package are counted conservatively toward that package. A file is left uncounted only when its package cannot be derived, and then reason is unmanaged-undetermined.'

export interface LocatedFile {
  upload: string
  domain: ExecutionDomain
  kind: PackageKind
}

export interface OutputPlace extends LocatedFile {
  /** 具体包 root。主包是空字符串。 */
  root: string
}

/** 按最终相对路径归到唯一上传包、执行域和具体 root。逃出输出目录时无法判定；其余归主包。 */
export function describeOutput(rel: string, manifest: WegameManifest): OutputPlace | undefined {
  const path = toPosix(rel).replace(/^\.\//, '')
  if (path === '' || path.startsWith('../') || path === '..' || path.startsWith('/') || path.includes(':')) {
    return undefined
  }
  const hits: OutputPlace[] = []
  if (manifest.workerDir) {
    const root = stripSlash(manifest.workerDir)
    if (under(path, root)) {
      hits.push({
        root,
        upload: manifest.workerSubpackage ? 'worker' : 'main',
        domain: 'worker',
        kind: 'worker',
      })
    }
  }
  if (manifest.openDataDir) {
    const root = stripSlash(manifest.openDataDir)
    if (under(path, root)) {
      hits.push({ root, upload: 'main', domain: 'open-data', kind: 'main' })
    }
  }
  for (const pkg of manifest.packages) {
    if (!pkg.root) {
      continue
    }
    const root = stripSlash(pkg.root)
    const matched = pkg.rootType === 'file' ? path === root : under(path, root)
    if (!matched) {
      continue
    }
    hits.push({
      root,
      upload: pkg.upload ?? root,
      domain: pkg.domain ?? 'main',
      kind: pkg.kind ?? 'normal',
    })
  }
  hits.sort((a, b) => b.root.length - a.root.length)
  return hits[0] ?? { upload: 'main', domain: 'main', kind: 'main', root: '' }
}

export function locateOutput(rel: string, manifest: WegameManifest): LocatedFile | undefined {
  const place = describeOutput(rel, manifest)
  if (!place) {
    return undefined
  }
  return { upload: place.upload, domain: place.domain, kind: place.kind }
}

export function workerOutputViolations(manifest: WegameManifest, rels: Iterable<string>): Diagnostic[] {
  if (!manifest.workerDir) {
    return []
  }
  const root = stripSlash(manifest.workerDir)
  const diagnostics: Diagnostic[] = []
  for (const rel of rels) {
    const path = toPosix(rel)
    if (!under(path, root) || path.endsWith('.js')) {
      continue
    }
    diagnostics.push(
      diagnostic({
        code: 'WEGAME_WORKER_OUTPUT',
        severity: 'error',
        message: `WEGAME_WORKER_OUTPUT: ${root} may only contain .js files; found ${path}`,
        file: path,
      }),
    )
  }
  return diagnostics
}

export function resolveBudgets(input?: { main?: number; independent?: number; total?: number }): SizeBudgets {
  return {
    main: input?.main ?? DEFAULT_MAIN_BUDGET,
    independent: input?.independent ?? DEFAULT_INDEPENDENT_BUDGET,
    total: input?.total ?? DEFAULT_TOTAL_BUDGET,
  }
}

export function buildSizeReport(input: {
  outputDir: string
  plan: OutputPlan
  manifest: WegameManifest
  extraRels?: string[]
  /** 最终产物。传入时不再读磁盘，便于提交前预算。 */
  entries?: Array<{ path: string; bytes: number }>
  budget?: { main?: number; independent?: number; total?: number }
}): { report: SizeReport; diagnostics: Diagnostic[] } {
  const budget = resolveBudgets(input.budget)
  const known = new Map<string, { upload: string; domain: ExecutionDomain; kind: PackageKind }>()
  for (const placement of input.plan.placements) {
    const rel = toPosix(relative(input.outputDir, placement.destPath))
    const closure = input.manifest.closures.find((item) => item.id === placement.closure)
    known.set(rel, {
      upload: placement.package,
      domain: placement.domain ?? 'main',
      kind: closure?.kind ?? (placement.package === 'main' ? 'main' : 'normal'),
    })
  }
  known.set('game.json', { upload: 'main', domain: 'main', kind: 'main' })
  const extras = new Set((input.extraRels ?? []).map((rel) => toPosix(rel)))
  const files: SizeFile[] = []
  const visit = (rel: string, bytes: number): void => {
    const base = rel.split('/').pop() ?? rel
    if (base.endsWith('.map')) {
      files.push({
        path: rel,
        bytes,
        upload: 'excluded',
        domain: 'unknown',
        kind: 'excluded',
        counted: false,
        reason: 'sourcemap',
      })
      return
    }
    if (base === 'project.config.json') {
      files.push({
        path: rel,
        bytes,
        upload: 'excluded',
        domain: 'unknown',
        kind: 'excluded',
        counted: false,
        reason: 'project-config',
      })
      return
    }
    const meta = known.get(rel)
    if (meta) {
      files.push({
        path: rel,
        bytes,
        upload: meta.upload,
        domain: meta.domain,
        kind: meta.kind,
        counted: true,
      })
      return
    }
    const located = locateOutput(rel, input.manifest)
    if (!located) {
      files.push({
        path: rel,
        bytes,
        upload: 'undetermined',
        domain: 'unknown',
        kind: 'unmanaged',
        counted: false,
        reason: 'unmanaged-undetermined: package could not be derived, so this file is not in the budget',
      })
      return
    }
    files.push({
      path: rel,
      bytes,
      upload: located.upload,
      domain: located.domain,
      kind: located.kind,
      counted: true,
      reason: extras.has(rel) ? 'extra' : 'unmanaged-conservative',
    })
  }
  if (input.entries) {
    for (const entry of input.entries) {
      visit(toPosix(entry.path), entry.bytes)
    }
  } else {
    walk(input.outputDir, input.outputDir, visit)
  }
  const totals = {
    main: 0,
    normal: {} as Record<string, number>,
    independent: {} as Record<string, number>,
    worker: 0,
    total: 0,
  }
  for (const file of files) {
    if (!file.counted) {
      continue
    }
    totals.total += file.bytes
    if (file.upload === 'worker') {
      totals.worker += file.bytes
      continue
    }
    if (file.kind === 'independent') {
      totals.independent[file.upload] = (totals.independent[file.upload] ?? 0) + file.bytes
      continue
    }
    if (file.kind === 'normal') {
      totals.normal[file.upload] = (totals.normal[file.upload] ?? 0) + file.bytes
      continue
    }
    // 普通 Worker 与开放域计入主包上传预算，domain 仍分开记录。
    totals.main += file.bytes
  }
  const diagnostics: Diagnostic[] = []
  if (totals.main > budget.main) {
    diagnostics.push(budgetError('main', totals.main, budget.main))
  }
  for (const [name, bytes] of Object.entries(totals.independent)) {
    if (bytes > budget.independent) {
      diagnostics.push(budgetError(`independent:${name}`, bytes, budget.independent))
    }
  }
  if (totals.total > budget.total) {
    diagnostics.push(budgetError('total', totals.total, budget.total))
  }
  const report: SizeReport = {
    budgetKind: 'mpbuild-local-bytes',
    budget,
    note: NOTE,
    totals,
    files: files.filter((file) => file.counted),
    excluded: files.filter((file) => !file.counted),
  }
  return { report, diagnostics }
}

function budgetError(bucket: string, bytes: number, limit: number): Diagnostic {
  return diagnostic({
    code: 'WEGAME_SIZE_BUDGET',
    severity: 'error',
    message: `WEGAME_SIZE_BUDGET: ${bucket} is ${bytes} bytes over mpbuild budget ${limit}. Ordinary packages have no separate 4MB cap. This is not a WeChat upload verdict.`,
  })
}

function stripSlash(value: string): string {
  return toPosix(value).replace(/^\/+/, '').replace(/\/+$/, '')
}

function under(path: string, root: string): boolean {
  return path === root || path.startsWith(`${root}/`)
}

function walk(root: string, dir: string, visit: (rel: string, bytes: number) => void): void {
  let names: string[]
  try {
    names = readdirSync(dir)
  } catch {
    return
  }
  for (const name of names) {
    const abs = join(dir, name)
    let st
    try {
      st = statSync(abs)
    } catch {
      continue
    }
    if (st.isDirectory()) {
      walk(root, abs, visit)
      continue
    }
    if (!st.isFile()) {
      continue
    }
    visit(toPosix(relative(root, abs)), st.size)
  }
}
