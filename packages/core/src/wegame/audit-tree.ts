import { isAbsolute, relative } from 'node:path'
import { diagnostic, type Diagnostic } from '../diagnostic/index.js'
import type { OutputPlan } from '../types.js'
import { isNodeBuiltin } from './builtins.js'
import type { WegameManifest } from './manifest.js'
import { describeOutput } from './size.js'
import { inspectFinalScript } from './script.js'

/**
 * 最终树上的每个 JS，包括计划内产物，都用 JavaScript parser 再查一遍最终字节。
 * 计划允许集只能放行合法的 shared 边，不能跳过语法、Node 内置、require 逃逸或计划外依赖。
 * 插件、preserve 和未管理 JS 只能 require 本轮最终树里、同一执行域、同一具体包 root 的字面量相对路径。
 * 计划内的普通包可以引用主包里的 shared 单例。独立包不能离开自己的 root。跨域一律拒绝。
 * Worker 文件是 .js 不够。
 */
export function auditFinalTree(input: {
  manifest: WegameManifest
  plan: OutputPlan
  outputDir: string
  files: Array<{ rel: string; code: string }>
}): Diagnostic[] {
  const diagnostics: Diagnostic[] = []
  const present = new Set(input.files.map((file) => file.rel))
  const allowedByRel = new Map<string, Set<string>>()
  for (const placement of input.plan.placements) {
    const rel = normalizeRel(placement.destPath, input.outputDir)
    if (!rel) {
      continue
    }
    const allowed = new Set<string>()
    for (const item of input.plan.rewrites) {
      if (item.from === placement.moduleId && item.rewritePath === placement.closure) {
        allowed.add(item.destSpecifier)
      }
    }
    allowedByRel.set(rel, allowed)
  }
  for (const file of input.files) {
    if (!file.rel.endsWith('.js')) {
      continue
    }
    const planned = allowedByRel.get(file.rel)
    const extracted = inspectFinalScript(file.code, file.rel)
    diagnostics.push(...extracted.diagnostics)
    for (const edge of extracted.edges) {
      if (isNodeBuiltin(edge.raw)) {
        diagnostics.push(
          diagnostic({
            code: 'WEGAME_NODE_BUILTIN',
            severity: 'error',
            message: `WEGAME_NODE_BUILTIN: ${file.rel} requires '${edge.raw}', which is not available in a mini game`,
            file: file.rel,
            ...(edge.loc ? { loc: edge.loc } : {}),
          }),
        )
        continue
      }
      const allowedEdge = planned?.has(edge.raw) === true
      if (!allowedEdge && !edge.raw.startsWith('.')) {
        diagnostics.push(
          diagnostic({
            code: 'WEGAME_UNPLANNED_DEPENDENCY',
            severity: 'error',
            message: `WEGAME_UNPLANNED_DEPENDENCY: ${file.rel} depends on '${edge.raw}', which is not in the package graph`,
            file: file.rel,
            ...(edge.loc ? { loc: edge.loc } : {}),
          }),
        )
        continue
      }
      const target = resolveRel(file.rel, edge.raw)
      if (!target || !present.has(target)) {
        diagnostics.push(
          diagnostic({
            code: 'WEGAME_UNPLANNED_DEPENDENCY',
            severity: 'error',
            message: `WEGAME_UNPLANNED_DEPENDENCY: ${file.rel} depends on '${edge.raw}', which does not resolve in the final tree`,
            file: file.rel,
            ...(edge.loc ? { loc: edge.loc } : {}),
          }),
        )
        continue
      }
      const source = describeOutput(file.rel, input.manifest)
      const dest = describeOutput(target, input.manifest)
      if (!source || !dest) {
        diagnostics.push(
          diagnostic({
            code: 'WEGAME_UNPLANNED_DEPENDENCY',
            severity: 'error',
            message: `WEGAME_UNPLANNED_DEPENDENCY: ${file.rel} depends on '${edge.raw}', which is outside the output tree`,
            file: file.rel,
          }),
        )
        continue
      }
      if (source.domain !== dest.domain) {
        diagnostics.push(
          diagnostic({
            code: 'WEGAME_DOMAIN_BOUNDARY',
            severity: 'error',
            message: `WEGAME_DOMAIN_BOUNDARY: ${file.rel} crosses from ${source.domain} into ${dest.domain} via ${edge.raw}`,
            file: file.rel,
          }),
        )
        continue
      }
      if (source.root === dest.root) {
        continue
      }
      // 计划内的普通包可以引用主包里的 shared 单例。独立包、插件和未管理脚本不能离开自己的 root。
      if (allowedEdge && source.kind !== 'independent' && dest.kind !== 'independent') {
        continue
      }
      diagnostics.push(
        diagnostic({
          code: 'WEGAME_PACKAGE_BOUNDARY',
          severity: 'error',
          message: `WEGAME_PACKAGE_BOUNDARY: ${file.rel} leaves package root ${source.root || 'main'} via ${edge.raw}`,
          file: file.rel,
        }),
      )
    }
  }
  return diagnostics
}

function normalizeRel(destPath: string, outputDir: string): string | undefined {
  const rel = relative(outputDir, destPath).replace(/\\/g, '/')
  if (rel.startsWith('..') || isAbsolute(rel)) {
    return undefined
  }
  return rel
}

function resolveRel(fromRel: string, spec: string): string | undefined {
  if (!spec.startsWith('.')) {
    return undefined
  }
  const stack = fromRel.split('/').slice(0, -1)
  for (const part of spec.split('/')) {
    if (part === '' || part === '.') {
      continue
    }
    if (part === '..') {
      if (stack.length === 0) {
        return undefined
      }
      stack.pop()
      continue
    }
    stack.push(part)
  }
  return stack.join('/')
}
