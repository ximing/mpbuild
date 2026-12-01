import { mkdir, readdir, readFile, rm, unlink, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative } from 'node:path'
import type { Diagnostic } from '../diagnostic/index.js'
import { isNodeModulesPath, npmCompat } from '../plugin/npm-compat.js'
import type { AbstractKind, Module, ModuleGraph, OutputPlan, Placement } from '../types.js'
import { auditCompiledScript } from '../wegame/script.js'
import { rewriteWegameScript } from '../wegame/rewrite.js'
import {
  cacheExt,
  compilerDepVersions,
  readTransformCache,
  transformCacheKey,
  writeTransformCache,
} from './cache.js'
import { rewriteCode } from './rewrite.js'
import { transformModule } from './transform.js'

export interface StagedFile {
  destPath: string
  content: Buffer
}

export interface StagedEmit {
  diagnostics: Diagnostic[]
  files: StagedFile[]
  dests: string[]
}

/** 变换和重写只留在内存。调用方校验通过后再 commit。 */
export async function stagePlan(input: {
  graph: ModuleGraph
  plan: OutputPlan
  outputDir: string
  clean: boolean
  js: { target: 'es5' | 'es2018' | 'es2020'; module: 'commonjs' | 'es6' }
  css?: { lightningcss: boolean }
  previousDests?: Iterable<string>
  preserveNames?: string[]
  preservePaths?: Iterable<string>
  npmCompat?: 'weapp' | 'none'
  minify?: boolean | Record<string, boolean>
  cacheDir?: string
  platform?: string
  ifdefTokens?: Record<string, boolean | string>
  componentRelative?: boolean
  rewriteMode?: 'default' | 'wegame'
  targetId?: string
}): Promise<StagedEmit> {
  const diagnostics: Diagnostic[] = []
  const dests = input.plan.placements.map((placement) => placement.destPath)
  const files: StagedFile[] = []

  for (const placement of input.plan.placements) {
    const node = input.graph.nodes.get(placement.moduleId)
    if (!node) {
      continue
    }
    if (node.kind === 'asset') {
      if (!node.sourcePath) {
        continue
      }
      const bytes = await readFile(node.sourcePath)
      files.push({ destPath: placement.destPath, content: bytes })
      continue
    }
    const source = await sourceOf(node)
    if (source === undefined) {
      continue
    }
    const jsonWrap = node.meta.mpbuildJsonModule === true
    const minifyFlag = minifyOf(node.kind, input.minify)
    const useNpmCompat =
      input.npmCompat === 'weapp' && node.kind === 'script' && isNodeModulesPath(node.sourcePath)
    const cacheable =
      node.kind === 'script' ||
      node.kind === 'script-module' ||
      node.kind === 'style' ||
      (jsonWrap && node.kind === 'json')
    const key =
      input.cacheDir && cacheable
        ? transformCacheKey({
            hash: node.hash,
            js: input.js,
            css: input.css ?? { lightningcss: true },
            minify: input.minify ?? false,
            platform: input.platform,
            ifdefTokens: input.ifdefTokens ?? {},
            ...compilerDepVersions(),
            kind: node.kind,
            ext: cacheExt(node.sourcePath || node.id),
            npmCompat: useNpmCompat,
            targetId: input.targetId,
            jsonWrap,
          })
        : undefined
    const transform = () =>
      jsonWrap
        ? { code: wrapJsonModule(source) }
        : useNpmCompat
          ? npmCompat({ kind: node.kind, sourcePath: node.sourcePath, code: source, js: input.js })
          : transformModule({
              kind: node.kind,
              sourcePath: node.sourcePath,
              code: source,
              js: input.js,
              css: input.css,
              minify: minifyFlag,
            })
    let code: string | undefined
    let map: string | undefined
    if (input.cacheDir && key) {
      code = await readTransformCache(input.cacheDir, key)
    }
    if (code === undefined) {
      try {
        const transformed = transform()
        code = transformed.code
        map = transformed.map
        if (transformed.diagnostics) {
          diagnostics.push(...transformed.diagnostics)
        }
        if (input.cacheDir && key) {
          await writeTransformCache(input.cacheDir, key, code)
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        diagnostics.push({
          code: 'TRANSFORM_FAIL',
          severity: 'error',
          message: `TRANSFORM_FAIL: ${message}`,
          file: node.sourcePath,
        })
        continue
      }
    } else if (node.kind === 'script' && !minifyFlag) {
      // 缓存只存 JS；命中后仍取 map，再写 sidecar 与 sourceMappingURL。
      try {
        map = transform().map
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        diagnostics.push({
          code: 'TRANSFORM_FAIL',
          severity: 'error',
          message: `TRANSFORM_FAIL: ${message}`,
          file: node.sourcePath,
        })
      }
    }
    const wegameScript =
      input.rewriteMode === 'wegame' && (node.kind === 'script' || node.kind === 'script-module')
    let rewritten = code
    if (wegameScript) {
      const result = rewriteWegameScript(code, placement, input.plan)
      rewritten = result.code
      diagnostics.push(...result.diagnostics)
      diagnostics.push(
        ...auditCompiledScript(rewritten, allowedSpecifiers(placement, input.plan), node.sourcePath || node.id),
      )
    } else {
      rewritten = rewriteCode({
        moduleId: node.id,
        kind: node.kind,
        code,
        placement,
        plan: input.plan,
        componentRelative: input.componentRelative,
        outputDir: input.outputDir,
      })
    }
    let out = rewritten
    const writeMap =
      placement.domain !== 'worker' && node.kind === 'script' && !minifyFlag && typeof map === 'string'
    const mapPath = `${placement.destPath}.map`
    if (writeMap) {
      out = `${rewritten}\n//# sourceMappingURL=${basename(mapPath)}\n`
    }
    files.push({ destPath: placement.destPath, content: Buffer.from(out) })
    if (writeMap && typeof map === 'string') {
      files.push({ destPath: mapPath, content: Buffer.from(map) })
      dests.push(mapPath)
    }
  }

  return { diagnostics, files, dests }
}

/** 按 placement 写出；clean 时保留 preserveNames，相同字节不写，取消 dest 删除。 */
export async function emitPlan(input: {
  graph: ModuleGraph
  plan: OutputPlan
  outputDir: string
  clean: boolean
  js: { target: 'es5' | 'es2018' | 'es2020'; module: 'commonjs' | 'es6' }
  css?: { lightningcss: boolean }
  previousDests?: Iterable<string>
  preserveNames?: string[]
  preservePaths?: Iterable<string>
  npmCompat?: 'weapp' | 'none'
  minify?: boolean | Record<string, boolean>
  cacheDir?: string
  platform?: string
  ifdefTokens?: Record<string, boolean | string>
  componentRelative?: boolean
  rewriteMode?: 'default' | 'wegame'
  targetId?: string
}): Promise<{ diagnostics: Diagnostic[]; dests: string[] }> {
  const staged = await stagePlan(input)
  await commitStagedOutput({
    outputDir: input.outputDir,
    clean: input.clean,
    preserveNames: input.preserveNames,
    preservePaths: input.preservePaths,
    previousDests: input.previousDests,
    files: staged.files,
    keep: staged.dests,
  })
  return { diagnostics: staged.diagnostics, dests: staged.dests }
}

/** 校验已经通过。只删除当前输出目录里的过期产物。 */
export async function commitStagedOutput(input: {
  outputDir: string
  clean: boolean
  preserveNames?: string[]
  preservePaths?: Iterable<string>
  previousDests?: Iterable<string>
  files: StagedFile[]
  keep?: Iterable<string>
}): Promise<void> {
  if (input.clean) {
    await cleanOutputDir(input.outputDir, input.preserveNames ?? [])
  }
  await mkdir(input.outputDir, { recursive: true })
  const keep = new Set(input.keep ?? [])
  for (const file of input.files) {
    keep.add(file.destPath)
    await writeIfChanged(file.destPath, file.content)
  }
  const preserve = new Set((input.preserveNames ?? []).map((name) => basename(name)))
  const preservePaths = new Set(input.preservePaths ?? [])
  for (const prev of input.previousDests ?? []) {
    if (!isInside(input.outputDir, prev)) {
      continue
    }
    if (keep.has(prev) || preserve.has(basename(prev)) || preservePaths.has(prev)) {
      continue
    }
    await unlinkIfExists(prev)
  }
}

function allowedSpecifiers(placement: Placement, plan: OutputPlan): Set<string> {
  const allowed = new Set<string>()
  for (const item of plan.rewrites) {
    if (item.from === placement.moduleId && item.rewritePath === placement.closure) {
      allowed.add(item.destSpecifier)
    }
  }
  return allowed
}

async function writeIfChanged(destPath: string, next: Buffer): Promise<void> {
  try {
    const existing = await readFile(destPath)
    if (existing.equals(next)) {
      return
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw err
    }
  }
  await mkdir(dirname(destPath), { recursive: true })
  await writeFile(destPath, next)
}

async function unlinkIfExists(file: string): Promise<void> {
  try {
    await unlink(file)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw err
    }
  }
}

function isInside(root: string, file: string): boolean {
  const rel = relative(root, file)
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

/** 只删 outputDir 顶层非 preserve（basename）项，避免 rm 整树丢掉保留文件。 */
async function cleanOutputDir(outputDir: string, preserveNames: string[]): Promise<void> {
  const preserve = new Set(preserveNames.map((name) => basename(name)))
  let names: string[]
  try {
    names = await readdir(outputDir)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return
    }
    throw err
  }
  for (const name of names) {
    if (preserve.has(name)) {
      continue
    }
    await rm(join(outputDir, name), { recursive: true, force: true })
  }
}

async function sourceOf(node: Module): Promise<string | undefined> {
  if (typeof node.meta.code === 'string') {
    return node.meta.code
  }
  if (node.virtual || node.sourcePath === '') {
    return undefined
  }
  return readFile(node.sourcePath, 'utf8')
}

function wrapJsonModule(source: string): string {
  const value: unknown = JSON.parse(source)
  return `module.exports = ${JSON.stringify(value)};\n`
}

function minifyOf(
  kind: AbstractKind,
  minify: boolean | Record<string, boolean> | undefined,
): boolean {
  if (minify === true) {
    return true
  }
  if (minify && typeof minify === 'object') {
    return minify[kind] === true
  }
  return false
}
