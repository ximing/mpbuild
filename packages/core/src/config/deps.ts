import { lstatSync, readFileSync, realpathSync, rmSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseSync } from '@swc/core'
import { importFresh } from './import-fresh.js'

const nodeRequire = createRequire(import.meta.url)

/**
 * 配置模块图只跟踪本次会执行的本地静态依赖：
 * import / export from / export *，以及 CJS 与 TypeScript 里的字面量 require、import x = require()。
 * 含传递依赖。相对路径按 Node 解析；TypeScript 再试无扩展名和 .js → .ts。路径存 realpath。
 * 不跟踪动态 import()、非字面量 require、裸包名、node_modules、项目根之外的文件、import type、
 * resolve.alias，也不把配置对象里的 entry 字符串当成模块。不能据此声称所有配置依赖都已覆盖。
 *
 * 加载不提前执行 require。字面量 require 保持原说明符，调用时才按所在目录解析到原文件。
 * 说明符已经是实际文件时，同一进程里该入口的第一次求值直接 import 原文件，import.meta.url 就是该文件。
 * TypeScript 无扩展名或 .js → .ts 不是 Node 的解析，第一次也用副本，并把说明符改成实际文件名。
 * 之后的求值改用同目录代次副本，只改写静态 import / re-export，用来避开 ESM 对原 URL 的缓存。
 * 那时 import.meta.url 是这次实际执行的副本，不是源路径。
 * 副本先作为候选写在同目录。schema、target、entry、resolve 全部成功后才激活，
 * 并只删除本进程登记的上一代文件。任一步失败只删除这一次的候选。
 * releaseConfig 只释放绑在该配置对象上的代次；同一入口后一次成功加载会退役前一代。
 * 本进程 exit 只删除自己还登记着的文件。不扫描目录，不回收别的进程或崩溃残留。
 */

const COPY_PREFIX = '.mpbuild-cfg-'
const GENERATION = Symbol('mpbuild.configGeneration')
const evaluated = new Set<string>()
const generations = new Map<string, { id: string; entry: string; files: string[] }>()
const activeByEntry = new Map<string, string>()
let exitHooked = false
let generationSeq = 0

const PARSE_EXT = new Set(['.js', '.mjs', '.cjs', '.jsx', '.ts', '.mts', '.cts', '.tsx'])
const CJS_EXT = ['.js', '.json', '.node']
const TS_EXT = ['.ts', '.tsx', '.mts', '.cts', '.js', '.mjs', '.cjs', '.json']

interface Spec {
  spec: string
  span: { start: number; end: number }
  /** 静态 import / re-export 要改到副本。函数里的 require 保持原样，调用时才解析。 */
  rewrite: boolean
  target?: string
}

interface TracedFile {
  file: string
  specs: Spec[]
}

export interface ConfigTrace {
  entry: string
  deps: string[]
  files: TracedFile[]
  untracked: boolean
}

export function traceConfigModules(rootDir: string, entry: string): ConfigTrace {
  const root = realOf(resolve(rootDir)) ?? resolve(rootDir)
  const entryReal = realOf(resolve(entry))
  const files: TracedFile[] = []
  const deps: string[] = []
  let untracked = false
  if (!entryReal) {
    return { entry: resolve(entry), deps, files, untracked: true }
  }
  const seen = new Set<string>([entryReal])
  const queue = [entryReal]
  while (queue.length > 0) {
    const file = queue.shift()
    if (!file) {
      break
    }
    const traced = traceFile(file)
    if (traced.untracked) {
      untracked = true
    }
    files.push({ file, specs: traced.specs })
    for (const spec of traced.specs) {
      if (!spec.target || seen.has(spec.target)) {
        continue
      }
      if (!inside(root, spec.target) || inNodeModules(spec.target)) {
        spec.target = undefined
        continue
      }
      seen.add(spec.target)
      deps.push(spec.target)
      queue.push(spec.target)
    }
  }
  return { entry: entryReal, deps, files, untracked }
}

export async function importConfigModule(
  rootDir: string,
  entry: string,
): Promise<{ module: { default?: unknown }; deps: string[]; untracked: boolean; generationId: string }> {
  const trace = traceConfigModules(rootDir, entry)
  hookExit()
  forgetRequireCache([trace.entry, ...trace.deps])
  if (trace.deps.length === 0) {
    return openGeneration(trace.entry, [], [], trace.untracked, () => importFresh(entry))
  }
  // 说明符本身就是目标文件时，第一次求值直接加载原文件，import.meta.url 保持源路径。
  // TypeScript 的无扩展名或 .js → .ts 不是 Node 的解析结果，必须改写到实际文件名。
  if (!evaluated.has(trace.entry) && canLoadOriginal(trace)) {
    try {
      const loaded = await openGeneration(trace.entry, [], trace.deps, trace.untracked, () =>
        import(pathToFileURL(trace.entry).href),
      )
      evaluated.add(trace.entry)
      return loaded
    } catch (err) {
      // Node 会缓存失败的 ESM 求值。下次走新副本，才能读到修好的源文件。
      evaluated.add(trace.entry)
      throw err
    }
  }
  return importIsolated(trace)
}

async function openGeneration(
  entry: string,
  files: string[],
  deps: string[],
  untracked: boolean,
  load: () => Promise<unknown>,
): Promise<{ module: { default?: unknown }; deps: string[]; untracked: boolean; generationId: string }> {
  const generation = createGeneration(entry, files)
  try {
    const imported = (await load()) as { default?: unknown }
    return { module: imported, deps, untracked, generationId: generation.id }
  } catch (err) {
    retireGeneration(generation.id)
    throw err
  }
}

function canLoadOriginal(trace: ConfigTrace): boolean {
  for (const file of trace.files) {
    for (const spec of file.specs) {
      if (!spec.rewrite || !isLocalSpecifier(spec.spec)) {
        continue
      }
      if (!spec.target) {
        return false
      }
      const base = isAbsolute(spec.spec) ? resolve(spec.spec) : resolve(dirname(file.file), spec.spec)
      if (realOf(base) !== spec.target) {
        return false
      }
    }
  }
  return true
}

/** 校验全部成功后才让这一代成为该入口的活动代，并退役本进程的上一代。 */
export function commitConfigGeneration(id: string): void {
  const generation = generations.get(id)
  if (!generation) {
    return
  }
  const previousId = activeByEntry.get(generation.entry)
  activeByEntry.set(generation.entry, id)
  if (previousId && previousId !== id) {
    retireGeneration(previousId)
  }
}

/** 加载或校验失败时只丢掉这一次的候选，不动已经激活的代次。 */
export function discardConfigGeneration(id: string): void {
  retireGeneration(id)
}

/**
 * 把代次身份从临时配置对象移到被原地更新的对象上。
 * 对象展开和 Object.assign 都不会带走这个不可枚举的绑定。
 */
export function moveConfigGeneration(from: object, to: object): void {
  const id = generationIdOf(from)
  unbindGeneration(from)
  if (id) {
    bindGeneration(to, id)
  }
}

export function bindConfigGeneration(config: object, id: string): void {
  bindGeneration(config, id)
}

/** 只释放这个对象绑定的代次。没有绑定、或这一代已经退役时为空操作。 */
export function releaseBoundGeneration(config: object): void {
  const id = generationIdOf(config)
  if (!id) {
    return
  }
  retireGeneration(id)
}

function createGeneration(entry: string, files: string[]): { id: string; entry: string; files: string[] } {
  generationSeq += 1
  const id = `${process.pid}-${generationSeq}-${Date.now().toString(16)}-${Math.random().toString(16).slice(2)}`
  const generation = { id, entry, files }
  generations.set(id, generation)
  return generation
}

function retireGeneration(id: string): void {
  const generation = generations.get(id)
  if (!generation) {
    return
  }
  generations.delete(id)
  if (activeByEntry.get(generation.entry) === id) {
    activeByEntry.delete(generation.entry)
  }
  const stillOwned = new Set<string>()
  for (const other of generations.values()) {
    for (const file of other.files) {
      stillOwned.add(file)
    }
  }
  for (const file of generation.files) {
    if (stillOwned.has(file)) {
      continue
    }
    try {
      rmSync(file, { force: true })
    } catch {
      // 清理失败不应挡住进程退出或下一次加载。
    }
  }
}

function bindGeneration(config: object, id: string): void {
  Object.defineProperty(config, GENERATION, {
    value: id,
    enumerable: false,
    writable: true,
    configurable: true,
  })
}

function unbindGeneration(config: object): void {
  delete (config as Record<symbol, unknown>)[GENERATION]
}

function generationIdOf(config: object): string | undefined {
  const value = (config as Record<symbol, unknown>)[GENERATION]
  return typeof value === 'string' ? value : undefined
}

async function importIsolated(
  trace: ConfigTrace,
): Promise<{ module: { default?: unknown }; deps: string[]; untracked: boolean; generationId: string }> {
  const generation = createGeneration(trace.entry, [])
  try {
    const needed = new Set<string>([trace.entry])
    for (const file of trace.files) {
      for (const spec of file.specs) {
        if (spec.rewrite && spec.target) {
          needed.add(spec.target)
        }
      }
    }
    const copies = new Map<string, string>()
    let index = 0
    for (const file of trace.files) {
      if (!needed.has(file.file)) {
        continue
      }
      const ext = extname(file.file) || '.js'
      copies.set(file.file, join(dirname(file.file), `${COPY_PREFIX}${generation.id}-${index}${ext}`))
      index += 1
    }
    for (const [file, dest] of copies) {
      const traced = trace.files.find((item) => item.file === file)
      const replacements = (traced?.specs ?? []).flatMap((spec) => {
        if (!spec.rewrite || !spec.target) {
          return []
        }
        const copy = copies.get(spec.target)
        if (!copy) {
          return []
        }
        return [{ span: spec.span, spec: specifierFrom(dest, copy) }]
      })
      generation.files.push(dest)
      await mkdir(dirname(dest), { recursive: true })
      await writeFile(dest, rewriteSpecifiers(readFileSync(file), replacements))
    }
    const entryCopy = copies.get(trace.entry)
    if (!entryCopy) {
      throw new Error(`CONFIG_DEPS_UNTRACKED: missing isolated copy of ${trace.entry}`)
    }
    const imported = (await import(pathToFileURL(entryCopy).href)) as { default?: unknown }
    return { module: imported, deps: trace.deps, untracked: trace.untracked, generationId: generation.id }
  } catch (err) {
    retireGeneration(generation.id)
    throw err
  }
}

function hookExit(): void {
  if (exitHooked) {
    return
  }
  exitHooked = true
  process.on('exit', () => {
    for (const id of [...generations.keys()]) {
      retireGeneration(id)
    }
  })
}

function forgetRequireCache(files: string[]): void {
  for (const file of files) {
    if (file) {
      delete nodeRequire.cache[file]
    }
  }
}

function rewriteSpecifiers(
  code: Buffer,
  replacements: Array<{ span: { start: number; end: number }; spec: string }>,
): Buffer {
  const ordered = [...replacements].sort((left, right) => right.span.start - left.span.start)
  let buf = code
  for (const item of ordered) {
    const start = item.span.start - 1
    const end = item.span.end - 1
    if (start < 0 || end < start || end > buf.length) {
      continue
    }
    const next = Buffer.from(JSON.stringify(item.spec))
    buf = Buffer.concat([buf.subarray(0, start), next, buf.subarray(end)])
  }
  return buf
}

function specifierFrom(fromFile: string, toFile: string): string {
  let spec = relative(dirname(fromFile), toFile).split(sep).join('/')
  // `.mpbuild-cfg-…` 以点开头，但不是相对说明符；必须是 ./ 或 ../。
  if (!spec.startsWith('./') && !spec.startsWith('../')) {
    spec = `./${spec}`
  }
  return spec
}

function traceFile(file: string): { specs: Spec[]; untracked: boolean } {
  if (!PARSE_EXT.has(extname(file))) {
    return { specs: [], untracked: false }
  }
  let code: string
  try {
    code = readFileSync(file, 'utf8')
  } catch {
    return { specs: [], untracked: true }
  }
  let ast: unknown
  try {
    ast = parseSync(code, { syntax: 'typescript', tsx: true })
  } catch {
    return { specs: [], untracked: true }
  }
  const kind = moduleKind(file)
  const specs: Spec[] = []
  walk(ast, (node) => {
    if (node.type === 'ImportDeclaration' || node.type === 'ExportAllDeclaration') {
      if (node.typeOnly === true || typeOnlySpecifiers(node)) {
        return
      }
      pushSpec(specs, node.source, kind, file, true)
      return
    }
    if (node.type === 'ExportNamedDeclaration' && node.source != null && node.typeOnly !== true) {
      pushSpec(specs, node.source, kind, file, true)
      return
    }
    if (node.type === 'TsImportEqualsDeclaration') {
      const ref = asRecord(node.moduleRef)
      const expr = ref?.type === 'TsExternalModuleReference' ? ref.expression : undefined
      pushSpec(specs, expr, 'ts', file, true)
      return
    }
    if (kind === 'esm' || node.type !== 'CallExpression') {
      return
    }
    const callee = asRecord(node.callee)
    if (callee?.type === 'Identifier' && callee.value === 'require') {
      const arg = asRecord(asRecord(asArray(node.arguments)?.[0])?.expression)
      pushSpec(specs, arg, kind, file, false)
    }
  })
  return { specs, untracked: false }
}

function pushSpec(
  specs: Spec[],
  source: unknown,
  kind: ModuleKind,
  fromFile: string,
  rewrite: boolean,
): void {
  const rec = asRecord(source)
  const span = asRecord(rec?.span)
  if (rec?.type !== 'StringLiteral' || typeof rec.value !== 'string') {
    return
  }
  if (typeof span?.start !== 'number' || typeof span.end !== 'number') {
    return
  }
  const spec = rec.value
  const target = isLocalSpecifier(spec) ? resolveLocal(fromFile, spec, kind) : undefined
  specs.push({
    spec,
    span: { start: span.start, end: span.end },
    rewrite,
    ...(target ? { target } : {}),
  })
}

type ModuleKind = 'esm' | 'cjs' | 'ts'

function moduleKind(file: string): ModuleKind {
  const ext = extname(file)
  if (ext === '.ts' || ext === '.tsx' || ext === '.mts' || ext === '.cts') {
    return 'ts'
  }
  if (ext === '.mjs') {
    return 'esm'
  }
  if (ext === '.cjs') {
    return 'cjs'
  }
  return packageType(dirname(file))
}

function packageType(dir: string): 'esm' | 'cjs' {
  let current = resolve(dir)
  while (true) {
    const pkgPath = join(current, 'package.json')
    try {
      const pkg = JSON.parse(readFileSync(pkgPath, 'utf8')) as { type?: unknown }
      return pkg.type === 'module' ? 'esm' : 'cjs'
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      if (code !== 'ENOENT' && code !== 'ENOTDIR') {
        return 'cjs'
      }
    }
    const parent = dirname(current)
    if (parent === current) {
      return 'cjs'
    }
    current = parent
  }
}

function resolveLocal(fromFile: string, spec: string, kind: ModuleKind): string | undefined {
  const base = isAbsolute(spec) ? resolve(spec) : resolve(dirname(fromFile), spec)
  const resolved =
    kind === 'ts' ? resolveTs(base) : kind === 'cjs' ? resolveCjs(base) : resolveEsm(base)
  return resolved ? realOf(resolved) : undefined
}

function resolveEsm(base: string): string | undefined {
  const file = asFile(base)
  if (file) {
    return file
  }
  if (!isDir(base)) {
    return undefined
  }
  return packageMain(base) ?? asFile(join(base, 'index.mjs')) ?? asFile(join(base, 'index.js'))
}

function resolveCjs(base: string): string | undefined {
  const file = asFile(base)
  if (file) {
    return file
  }
  for (const ext of CJS_EXT) {
    const candidate = asFile(base + ext)
    if (candidate) {
      return candidate
    }
  }
  if (!isDir(base)) {
    return undefined
  }
  return (
    packageMain(base) ??
    asFile(join(base, 'index.js')) ??
    asFile(join(base, 'index.json')) ??
    asFile(join(base, 'index.node'))
  )
}

function resolveTs(base: string): string | undefined {
  const file = asFile(base)
  if (file) {
    return file
  }
  for (const ext of TS_EXT) {
    const candidate = asFile(base + ext)
    if (candidate) {
      return candidate
    }
  }
  const swapped = base.replace(/\.(jsx|mjs|cjs|js)$/, (ext) => {
    if (ext === '.jsx') {
      return '.tsx'
    }
    if (ext === '.mjs') {
      return '.mts'
    }
    if (ext === '.cjs') {
      return '.cts'
    }
    return '.ts'
  })
  if (swapped !== base) {
    const candidate = asFile(swapped)
    if (candidate) {
      return candidate
    }
  }
  if (!isDir(base)) {
    return undefined
  }
  for (const name of ['index.ts', 'index.tsx', 'index.mts', 'index.js', 'index.mjs', 'index.json']) {
    const candidate = asFile(join(base, name))
    if (candidate) {
      return candidate
    }
  }
  return undefined
}

function packageMain(dir: string): string | undefined {
  try {
    const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as { main?: unknown }
    if (typeof pkg.main !== 'string' || !pkg.main) {
      return undefined
    }
    return asFile(resolve(dir, pkg.main))
  } catch {
    return undefined
  }
}

function asFile(file: string): string | undefined {
  try {
    const info = lstatSync(file)
    if (info.isFile() || info.isSymbolicLink()) {
      return file
    }
  } catch {
    return undefined
  }
  return undefined
}

function isDir(file: string): boolean {
  try {
    return lstatSync(file).isDirectory()
  } catch {
    return false
  }
}

function realOf(file: string): string | undefined {
  try {
    return realpathSync(file)
  } catch {
    return undefined
  }
}

function isLocalSpecifier(spec: string): boolean {
  return spec.startsWith('.') || spec.startsWith('/') || isAbsolute(spec)
}

function inside(root: string, file: string): boolean {
  const rel = relative(root, file)
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

function inNodeModules(file: string): boolean {
  return file.split(sep).includes('node_modules')
}

function typeOnlySpecifiers(node: Record<string, unknown>): boolean {
  const specifiers = node.specifiers
  if (!Array.isArray(specifiers) || specifiers.length === 0) {
    return false
  }
  return specifiers.every((spec) => asRecord(spec)?.isTypeOnly === true)
}

function walk(node: unknown, visit: (node: Record<string, unknown> & { type: string }) => void): void {
  if (node === null || typeof node !== 'object') {
    return
  }
  if (Array.isArray(node)) {
    for (const item of node) {
      walk(item, visit)
    }
    return
  }
  const rec = node as Record<string, unknown>
  if (typeof rec.type === 'string') {
    visit(rec as Record<string, unknown> & { type: string })
  }
  for (const value of Object.values(rec)) {
    walk(value, visit)
  }
}

function asRecord(node: unknown): Record<string, unknown> | undefined {
  if (node === null || typeof node !== 'object' || Array.isArray(node)) {
    return undefined
  }
  return node as Record<string, unknown>
}

function asArray(node: unknown): unknown[] | undefined {
  return Array.isArray(node) ? node : undefined
}
