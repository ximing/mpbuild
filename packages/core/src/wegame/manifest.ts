import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { diagnostic, type Diagnostic } from '../diagnostic/index.js'
import type { ExecutionDomain, PackageInfo, PackageKind, PackageRootType } from '../types.js'
import { validateAssetGlob } from './glob.js'
import { isInsideDir, normalizePackageRoot, toPosix } from './path.js'

const RESERVED = new Set(['shared', 'main', '__GAME__'])
const SCRIPT_EXT = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs']

export interface WegameClosure {
  id: string
  domain: ExecutionDomain
  upload: string
  /** 输出前缀。main 为空。复制进来的公共模块会挂在这个前缀下。 */
  prefix: string
  kind: PackageKind
  rootType: PackageRootType
  /** 普通包 shared:main 时，公共模块放到 main 闭包。独立域永远不共享实例。 */
  shareInto?: string
  isolate: boolean
}

export interface WegameEntry {
  /** 相对 src 的图 id，保留源扩展名。 */
  id: string
  abs: string
  closureId: string
  /** 相对输出目录的固定产物路径。 */
  output: string
}

export interface WegameManifest {
  text: string
  data: Record<string, unknown>
  file: string
  packages: PackageInfo[]
  closures: WegameClosure[]
  entries: WegameEntry[]
  openDataDir?: string
  workerDir?: string
  workerSubpackage: boolean
  /** 业务根：目录 root、开放域、Worker。文件包单独记。 */
  businessDirs: Array<{ closureId: string; root: string }>
  filePackages: Array<{ closureId: string; output: string; sourceIds: string[] }>
  entryIds: Set<string>
  diagnostics: Diagnostic[]
}

export function loadWegameManifest(
  srcDir: string,
  assetGlobs: string[],
): WegameManifest {
  const file = join(srcDir, 'game.json')
  const diagnostics: Diagnostic[] = []
  const empty = emptyManifest(file, diagnostics)
  if (!existsSync(file)) {
    diagnostics.push(error('WEGAME_MISSING_ENTRY', 'WEGAME_MISSING_ENTRY: src/game.json is required', file))
    return empty
  }
  let text = ''
  try {
    text = readFileSync(file, 'utf8')
  } catch (err) {
    diagnostics.push(error('WEGAME_MISSING_ENTRY', `WEGAME_MISSING_ENTRY: cannot read game.json: ${messageOf(err)}`, file))
    return empty
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text) as unknown
  } catch (err) {
    diagnostics.push(error('WEGAME_MISSING_ENTRY', `WEGAME_MISSING_ENTRY: game.json is not JSON: ${messageOf(err)}`, file))
    return empty
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    diagnostics.push(error('WEGAME_MISSING_ENTRY', 'WEGAME_MISSING_ENTRY: game.json must be an object', file))
    return empty
  }
  const data = parsed as Record<string, unknown>
  const hasSub = Object.prototype.hasOwnProperty.call(data, 'subpackages')
  const hasSubAlias = Object.prototype.hasOwnProperty.call(data, 'subPackages')
  if (hasSub && hasSubAlias) {
    diagnostics.push(
      error(
        'WEGAME_SUBPACKAGE_ALIAS',
        'WEGAME_SUBPACKAGE_ALIAS: subpackages and subPackages are both set; keep one (tool constraint)',
        file,
      ),
    )
  }
  const list = hasSub ? data.subpackages : hasSubAlias ? data.subPackages : []
  const packages: PackageInfo[] = [
    {
      id: 'main',
      root: '',
      kind: 'main',
      rootType: 'directory',
      domain: 'main',
      upload: 'main',
    },
  ]
  const named: Array<{ name: string; root: string; independent: boolean; rootType: PackageRootType }> = []
  if (list !== undefined && !Array.isArray(list)) {
    diagnostics.push(error('WEGAME_BAD_ROOT', 'WEGAME_BAD_ROOT: subpackages must be an array', file))
  }
  for (const item of Array.isArray(list) ? list : []) {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) {
      diagnostics.push(error('WEGAME_BAD_ROOT', 'WEGAME_BAD_ROOT: subpackage entry must be an object', file))
      continue
    }
    const rec = item as Record<string, unknown>
    const name = typeof rec.name === 'string' ? rec.name : ''
    const rootRaw = typeof rec.root === 'string' ? rec.root : ''
    if (name === '' || rootRaw === '') {
      diagnostics.push(
        error('WEGAME_BAD_ROOT', 'WEGAME_BAD_ROOT: subpackage name and root are required', file),
      )
      continue
    }
    if (RESERVED.has(name)) {
      diagnostics.push(
        error('WEGAME_BAD_ROOT', `WEGAME_BAD_ROOT: subpackage name '${name}' is reserved (tool constraint)`, file),
      )
    }
    const normalized = normalizePackageRoot(rootRaw)
    if ('error' in normalized) {
      diagnostics.push(error('WEGAME_BAD_ROOT', `WEGAME_BAD_ROOT: ${normalized.error}`, file))
      continue
    }
    if (RESERVED.has(normalized.ok)) {
      diagnostics.push(
        error(
          'WEGAME_BAD_ROOT',
          `WEGAME_BAD_ROOT: subpackage root '${normalized.ok}' is reserved (tool constraint)`,
          file,
        ),
      )
    }
    const rootType: PackageRootType = isFileRoot(normalized.ok) ? 'file' : 'directory'
    const independent = rec.independent === true
    if (independent && rootType === 'file') {
      diagnostics.push(
        error(
          'WEGAME_INDEPENDENT_FILE',
          `WEGAME_INDEPENDENT_FILE: independent file package '${normalized.ok}' is not supported (tool constraint; use a directory)`,
          file,
        ),
      )
    }
    named.push({ name, root: normalized.ok, independent, rootType })
  }
  const seenName = new Set<string>()
  const seenRoot = new Set<string>()
  for (const item of named) {
    if (seenName.has(item.name)) {
      diagnostics.push(error('WEGAME_DUP_NAME', `WEGAME_DUP_NAME: duplicate subpackage name '${item.name}'`, file))
    }
    seenName.add(item.name)
    if (seenRoot.has(item.root)) {
      diagnostics.push(error('WEGAME_DUP_ROOT', `WEGAME_DUP_ROOT: duplicate subpackage root '${item.root}'`, file))
    }
    seenRoot.add(item.root)
  }
  for (let i = 0; i < named.length; i++) {
    for (let j = i + 1; j < named.length; j++) {
      const a = named[i]
      const b = named[j]
      if (a && b && rootsOverlap(a.root, a.rootType, b.root, b.rootType)) {
        diagnostics.push(
          error('WEGAME_OVERLAP', `WEGAME_OVERLAP: '${a.root}' overlaps '${b.root}'`, file),
        )
      }
    }
  }
  for (const item of named) {
    const kind: PackageKind = item.independent ? 'independent' : 'normal'
    packages.push({
      id: item.root,
      name: item.name,
      root: item.root,
      independent: item.independent,
      kind,
      rootType: item.rootType,
      domain: 'main',
      upload: item.root,
    })
  }

  let openDataDir: string | undefined
  if (data.openDataContext !== undefined) {
    if (typeof data.openDataContext !== 'string' || data.openDataContext === '') {
      diagnostics.push(
        error('WEGAME_OPEN_DATA_OVERLAP', 'WEGAME_OPEN_DATA_OVERLAP: openDataContext must be a directory string', file),
      )
    } else {
      const normalized = normalizePackageRoot(data.openDataContext)
      if ('error' in normalized) {
        diagnostics.push(
          error('WEGAME_OPEN_DATA_OVERLAP', `WEGAME_OPEN_DATA_OVERLAP: ${normalized.error}`, file),
        )
      } else {
        openDataDir = normalized.ok
      }
    }
  }

  let workerDir: string | undefined
  let workerSubpackage = false
  if (data.workers !== undefined) {
    const parsedWorker = parseWorkers(data.workers, file, diagnostics)
    workerDir = parsedWorker.dir
    workerSubpackage = parsedWorker.isSubpackage
  }

  if (openDataDir) {
    for (const item of named) {
      if (rootsOverlap(openDataDir, 'directory', item.root, item.rootType)) {
        diagnostics.push(
          error(
            'WEGAME_OPEN_DATA_OVERLAP',
            `WEGAME_OPEN_DATA_OVERLAP: openDataContext '${openDataDir}' overlaps subpackage '${item.root}'`,
            file,
          ),
        )
      }
    }
  }
  if (workerDir) {
    for (const item of named) {
      if (rootsOverlap(workerDir, 'directory', item.root, item.rootType)) {
        diagnostics.push(
          error('WEGAME_OVERLAP', `WEGAME_OVERLAP: workers '${workerDir}' overlaps subpackage '${item.root}'`, file),
        )
      }
    }
    if (openDataDir && rootsOverlap(workerDir, 'directory', openDataDir, 'directory')) {
      diagnostics.push(
        error('WEGAME_OVERLAP', `WEGAME_OVERLAP: workers '${workerDir}' overlaps openDataContext '${openDataDir}'`, file),
      )
    }
  }

  const preload = data.parallelPreloadSubpackages
  if (preload !== undefined) {
    if (!Array.isArray(preload)) {
      diagnostics.push(
        error('WEGAME_PRELOAD_NAME', 'WEGAME_PRELOAD_NAME: parallelPreloadSubpackages must be an array', file),
      )
    } else {
      for (const item of preload) {
        const name =
          item && typeof item === 'object' && !Array.isArray(item)
            ? (item as Record<string, unknown>).name
            : undefined
        if (typeof name !== 'string' || name === '' || !seenName.has(name)) {
          diagnostics.push(
            error(
              'WEGAME_PRELOAD_NAME',
              `WEGAME_PRELOAD_NAME: parallelPreloadSubpackages name '${String(name)}' is not a subpackage`,
              file,
            ),
          )
        }
      }
    }
  }

  for (const pattern of assetGlobs) {
    const problem = validateAssetGlob(pattern)
    if (problem) {
      diagnostics.push(error('WEGAME_ASSET_GLOB', `WEGAME_ASSET_GLOB: ${problem}`, file))
    }
  }

  const closures: WegameClosure[] = [
    {
      id: 'main',
      domain: 'main',
      upload: 'main',
      prefix: '',
      kind: 'main',
      rootType: 'directory',
      isolate: false,
    },
  ]
  for (const pkg of packages) {
    if (pkg.kind === 'main') {
      continue
    }
    closures.push({
      id: `pkg:${pkg.root}`,
      domain: 'main',
      upload: pkg.upload ?? pkg.root,
      prefix: pkg.rootType === 'file' ? '' : pkg.root,
      kind: pkg.kind ?? 'normal',
      rootType: pkg.rootType ?? 'directory',
      isolate: pkg.kind === 'independent',
    })
  }
  if (openDataDir) {
    closures.push({
      id: 'open-data',
      domain: 'open-data',
      upload: 'main',
      prefix: openDataDir,
      kind: 'main',
      rootType: 'directory',
      isolate: true,
    })
  }
  if (workerDir) {
    closures.push({
      id: 'worker',
      domain: 'worker',
      upload: workerSubpackage ? 'worker' : 'main',
      prefix: workerDir,
      kind: 'worker',
      rootType: 'directory',
      isolate: true,
    })
    if (workerSubpackage) {
      packages.push({
        id: 'worker',
        root: workerDir,
        kind: 'worker',
        rootType: 'directory',
        domain: 'worker',
        upload: 'worker',
      })
    }
  }

  const entries: WegameEntry[] = []
  const mainEntry = pickScript(srcDir, 'game', file, 'main game', diagnostics)
  if (mainEntry) {
    entries.push({
      id: mainEntry.rel,
      abs: mainEntry.abs,
      closureId: 'main',
      output: 'game.js',
    })
  }
  const filePackages: WegameManifest['filePackages'] = []
  const businessDirs: WegameManifest['businessDirs'] = []
  for (const pkg of packages) {
    if (pkg.kind !== 'normal' && pkg.kind !== 'independent') {
      continue
    }
    const closureId = `pkg:${pkg.root}`
    if (pkg.rootType === 'file') {
      const stem = pkg.root.replace(/\.js$/i, '')
      const picked = pickScript(srcDir, stem, file, `file package '${pkg.root}'`, diagnostics)
      if (!picked) {
        continue
      }
      entries.push({
        id: picked.rel,
        abs: picked.abs,
        closureId,
        output: pkg.root.endsWith('.js') ? pkg.root : `${pkg.root}.js`,
      })
      filePackages.push({
        closureId,
        output: pkg.root.endsWith('.js') ? pkg.root : `${pkg.root}.js`,
        sourceIds: [picked.rel],
      })
      continue
    }
    businessDirs.push({ closureId, root: pkg.root })
    const picked = pickScript(join(srcDir, pkg.root), 'game', file, `directory package '${pkg.root}'`, diagnostics)
    if (picked) {
      entries.push({
        id: picked.rel,
        abs: picked.abs,
        closureId,
        output: `${pkg.root}/game.js`,
      })
    }
  }
  if (openDataDir) {
    businessDirs.push({ closureId: 'open-data', root: openDataDir })
    const picked = pickScript(join(srcDir, openDataDir), 'index', file, `openDataContext '${openDataDir}'`, diagnostics)
    if (picked) {
      entries.push({
        id: picked.rel,
        abs: picked.abs,
        closureId: 'open-data',
        output: `${openDataDir}/index.js`,
      })
    }
  }
  if (workerDir) {
    businessDirs.push({ closureId: 'worker', root: workerDir })
    const scripts = listScripts(join(srcDir, workerDir), srcDir, diagnostics, file)
    if (scripts.length === 0) {
      diagnostics.push(
        error('WEGAME_MISSING_ENTRY', `WEGAME_MISSING_ENTRY: workers '${workerDir}' has no JS/TS entry`, file),
      )
    }
    for (const script of scripts) {
      entries.push({
        id: script.rel,
        abs: script.abs,
        closureId: 'worker',
        output: replaceToJs(script.rel),
      })
    }
  }

  for (const pattern of assetGlobs) {
    if (validateAssetGlob(pattern)) {
      continue
    }
  }

  return {
    text,
    data,
    file,
    packages,
    closures,
    entries,
    openDataDir,
    workerDir,
    workerSubpackage,
    businessDirs,
    filePackages,
    entryIds: new Set(entries.map((entry) => entry.id)),
    diagnostics,
  }
}

export function entryConflictDiagnostic(entry: string | Record<string, unknown> | undefined): Diagnostic | undefined {
  if (entry === undefined) {
    return undefined
  }
  if (typeof entry === 'string') {
    return error(
      'WEGAME_ENTRY_CONFLICT',
      'WEGAME_ENTRY_CONFLICT: wegame reads src/game.json; remove entry (tool constraint)',
    )
  }
  const keys = Object.keys(entry)
  if (keys.length === 0) {
    return undefined
  }
  return error(
    'WEGAME_ENTRY_CONFLICT',
    `WEGAME_ENTRY_CONFLICT: wegame does not accept entry (${keys.join(', ')}); game.json is the manifest`,
  )
}

function emptyManifest(file: string, diagnostics: Diagnostic[]): WegameManifest {
  return {
    text: '',
    data: {},
    file,
    packages: [],
    closures: [],
    entries: [],
    workerSubpackage: false,
    businessDirs: [],
    filePackages: [],
    entryIds: new Set(),
    diagnostics,
  }
}

function parseWorkers(
  value: unknown,
  file: string,
  diagnostics: Diagnostic[],
): { dir?: string; isSubpackage: boolean } {
  if (typeof value === 'string') {
    const normalized = normalizePackageRoot(value)
    if ('error' in normalized) {
      diagnostics.push(error('WEGAME_WORKER_CONFIG', `WEGAME_WORKER_CONFIG: ${normalized.error}`, file))
      return { isSubpackage: false }
    }
    return { dir: normalized.ok, isSubpackage: false }
  }
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const rec = value as Record<string, unknown>
    if (typeof rec.path !== 'string') {
      diagnostics.push(error('WEGAME_WORKER_CONFIG', 'WEGAME_WORKER_CONFIG: workers.path is required', file))
      return { isSubpackage: false }
    }
    if (rec.isSubpackage !== undefined && typeof rec.isSubpackage !== 'boolean') {
      diagnostics.push(
        error('WEGAME_WORKER_CONFIG', 'WEGAME_WORKER_CONFIG: workers.isSubpackage must be boolean', file),
      )
    }
    const normalized = normalizePackageRoot(rec.path)
    if ('error' in normalized) {
      diagnostics.push(error('WEGAME_WORKER_CONFIG', `WEGAME_WORKER_CONFIG: ${normalized.error}`, file))
      return { isSubpackage: rec.isSubpackage === true }
    }
    return { dir: normalized.ok, isSubpackage: rec.isSubpackage === true }
  }
  diagnostics.push(
    error('WEGAME_WORKER_CONFIG', 'WEGAME_WORKER_CONFIG: workers must be a string or { path, isSubpackage }', file),
  )
  return { isSubpackage: false }
}

function pickScript(
  dir: string,
  stem: string,
  manifestFile: string,
  label: string,
  diagnostics: Diagnostic[],
): { abs: string; rel: string } | undefined {
  const hits = SCRIPT_EXT.map((ext) => join(dir, `${stem}${ext}`)).filter((file) => isRealFile(file))
  if (hits.length > 1) {
    diagnostics.push(
      error(
        'WEGAME_AMBIGUOUS_ENTRY',
        `WEGAME_AMBIGUOUS_ENTRY: ${label} has both ${hits.map((hit) => hit.split('/').pop()).join(' and ')}`,
        hits[0],
      ),
    )
    return undefined
  }
  const abs = hits[0]
  if (!abs) {
    diagnostics.push(
      error('WEGAME_MISSING_ENTRY', `WEGAME_MISSING_ENTRY: ${label} needs ${stem}.ts or ${stem}.js`, manifestFile),
    )
    return undefined
  }
  const root = dirnameOfFile(manifestFile)
  const rel = toPosix(relative(root, abs))
  if (rel.startsWith('..') || rel === '') {
    diagnostics.push(error('WEGAME_BAD_ROOT', `WEGAME_BAD_ROOT: ${label} escapes src`, abs))
    return undefined
  }
  if (!checkSymlink(abs, root, diagnostics)) {
    return undefined
  }
  return { abs, rel }
}

function listScripts(
  dir: string,
  srcDir: string,
  diagnostics: Diagnostic[],
  manifestFile: string,
): Array<{ abs: string; rel: string }> {
  if (!existsSync(dir)) {
    diagnostics.push(error('WEGAME_MISSING_ENTRY', `WEGAME_MISSING_ENTRY: missing directory ${dir}`, manifestFile))
    return []
  }
  const out: Array<{ abs: string; rel: string }> = []
  walk(dir, (abs) => {
    const base = abs.split('/').pop() ?? abs
    if (!isScriptFile(base)) {
      return
    }
    if (!checkSymlink(abs, srcDir, diagnostics)) {
      return
    }
    out.push({ abs, rel: toPosix(relative(srcDir, abs)) })
  })
  return out
}

function walk(dir: string, visit: (abs: string) => void): void {
  let names: string[]
  try {
    names = readdirSync(dir)
  } catch {
    return
  }
  for (const name of names) {
    if (name === 'node_modules') {
      continue
    }
    const abs = join(dir, name)
    let st
    try {
      st = lstatSync(abs)
    } catch {
      continue
    }
    if (st.isDirectory()) {
      walk(abs, visit)
      continue
    }
    if (st.isFile() || st.isSymbolicLink()) {
      visit(abs)
    }
  }
}

function isScriptFile(base: string): boolean {
  if (base.endsWith('.d.ts')) {
    return false
  }
  if (/\.(test|spec)\.[cm]?[jt]sx?$/.test(base)) {
    return false
  }
  return SCRIPT_EXT.some((ext) => base.endsWith(ext))
}

function isFileRoot(root: string): boolean {
  return root.endsWith('.js')
}

function rootsOverlap(a: string, aType: PackageRootType, b: string, bType: PackageRootType): boolean {
  if (a === b) {
    return true
  }
  if (aType === 'directory' && (b === a || b.startsWith(`${a}/`))) {
    return true
  }
  if (bType === 'directory' && (a === b || a.startsWith(`${b}/`))) {
    return true
  }
  return false
}

function isRealFile(file: string): boolean {
  try {
    return statSync(file).isFile() || lstatSync(file).isSymbolicLink()
  } catch {
    return false
  }
}

export function checkSymlink(file: string, srcDir: string, diagnostics: Diagnostic[]): boolean {
  let st
  try {
    st = lstatSync(file)
  } catch {
    return true
  }
  if (!st.isSymbolicLink()) {
    return true
  }
  let real = file
  try {
    real = realpathSync(file)
  } catch (err) {
    diagnostics.push(
      error('WEGAME_SYMLINK_ESCAPE', `WEGAME_SYMLINK_ESCAPE: ${messageOf(err)}`, file),
    )
    return false
  }
  if (isInsideDir(srcDir, real) || toPosix(real).includes('/node_modules/')) {
    return true
  }
  diagnostics.push(
    error(
      'WEGAME_SYMLINK_ESCAPE',
      `WEGAME_SYMLINK_ESCAPE: ${file} resolves outside src (${real})`,
      file,
    ),
  )
  return false
}

function replaceToJs(rel: string): string {
  const slash = rel.lastIndexOf('/')
  const dir = slash === -1 ? '' : rel.slice(0, slash + 1)
  const base = slash === -1 ? rel : rel.slice(slash + 1)
  const ext = SCRIPT_EXT.find((item) => base.endsWith(item))
  if (!ext) {
    return rel
  }
  return `${dir}${base.slice(0, -ext.length)}.js`
}

function dirnameOfFile(file: string): string {
  const index = Math.max(file.lastIndexOf('/'), file.lastIndexOf('\\'))
  return index === -1 ? '' : file.slice(0, index)
}

function error(code: string, message: string, file?: string): Diagnostic {
  return diagnostic({ code, severity: 'error', message, ...(file ? { file } : {}) })
}

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}
