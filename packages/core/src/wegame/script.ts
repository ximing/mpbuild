import { parseSync } from '@swc/core'
import { diagnostic, type Diagnostic } from '../diagnostic/index.js'
import { EdgeKinds, type EdgeKind } from '../types.js'
import type { ExtractedEdge } from '../graph/extract.js'
import { isNodeBuiltin } from './builtins.js'

export interface ScriptAudit {
  edges: ExtractedEdge[]
  diagnostics: Diagnostic[]
}

/** 只认自由的 require / import。局部同名 require 直接报工具限制，避免当成宿主 require。 */
export function extractWegameScript(code: string, file: string): ScriptAudit {
  const diagnostics: Diagnostic[] = []
  let ast: unknown
  try {
    ast = parseSync(code, { syntax: 'typescript', tsx: true, decorators: true })
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    diagnostics.push(
      diagnostic({
        code: 'TRANSFORM_FAIL',
        severity: 'error',
        message: `TRANSFORM_FAIL: ${message}`,
        file,
      }),
    )
    return { edges: [], diagnostics }
  }
  const bindings = new Set<string>()
  collectBindings(ast, bindings)
  if (bindings.has('require')) {
    diagnostics.push(
      diagnostic({
        code: 'WEGAME_REQUIRE_SHADOW',
        severity: 'error',
        message:
          'WEGAME_REQUIRE_SHADOW: a local binding named require is not supported; WeChat require must stay the host function (tool constraint)',
        file,
      }),
    )
  }
  const edges: ExtractedEdge[] = []
  walkParent(ast, undefined, (node, parent) => {
    if (node.type === 'MetaProperty' && node.kind === 'import.meta') {
      diagnostics.push(moduleFormat(code, file, node, 'import.meta'))
      return
    }
    if (
      isNodeBuiltinName(node) &&
      !(parent?.type === 'MemberExpression' && parent.property === node)
    ) {
      diagnostics.push(moduleFormat(code, file, node, String(node.value)))
      return
    }
    if (node.type === 'TsImportEqualsDeclaration') {
      if (node.isTypeOnly === true) {
        return
      }
      const mod = asRecord(node.moduleRef) ?? asRecord(node.moduleReference)
      if (mod?.type === 'TsExternalModuleReference') {
        pushModule(edges, diagnostics, code, file, mod.expression, EdgeKinds.require)
      }
      return
    }
    if (node.type === 'Identifier' && node.value === 'require' && !bindings.has('require')) {
      if (parent?.type === 'MemberExpression' && parent.property === node) {
        return
      }
      const isCallee = parent?.type === 'CallExpression' && parent.callee === node
      if (!isCallee) {
        diagnostics.push(requireEscape(code, file, node))
      }
      return
    }
    if (node.type === 'ImportDeclaration' || node.type === 'ExportAllDeclaration') {
      if (node.typeOnly === true) {
        return
      }
      pushModule(edges, diagnostics, code, file, node.source, EdgeKinds.import)
      return
    }
    if (node.type === 'ExportNamedDeclaration') {
      if (node.typeOnly === true || node.source == null) {
        return
      }
      pushModule(edges, diagnostics, code, file, node.source, EdgeKinds.import)
      return
    }
    if (node.type !== 'CallExpression') {
      return
    }
    const callee = asRecord(node.callee)
    if (callee?.type === 'Import') {
      pushCall(edges, diagnostics, code, file, node, EdgeKinds.dynamicImport)
      return
    }
    if (callee?.type === 'Identifier' && callee.value === 'require' && !bindings.has('require')) {
      pushCall(edges, diagnostics, code, file, node, EdgeKinds.require)
    }
  })
  return { edges, diagnostics }
}

const FINAL_ESM = new Set([
  'ImportDeclaration',
  'ExportAllDeclaration',
  'ExportNamedDeclaration',
  'ExportDefaultDeclaration',
  'ExportDefaultExpression',
  'ExportDeclaration',
])

/**
 * 最终产物用 JavaScript parser。源码提取仍走 TypeScript parser，不能把那边的通过当成产物合法。
 * ESM import/export、残留的 TypeScript、未转换的 import()、require 逃逸都在这里拒绝。
 */
export function inspectFinalScript(code: string, file: string): ScriptAudit {
  const diagnostics: Diagnostic[] = []
  let ast: unknown
  try {
    ast = parseSync(code, { syntax: 'ecmascript' })
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    diagnostics.push(
      diagnostic({
        code: 'WEGAME_MODULE_FORMAT',
        severity: 'error',
        message: `WEGAME_MODULE_FORMAT: ${message}`,
        file,
      }),
    )
    return { edges: [], diagnostics }
  }
  const bindings = new Set<string>()
  collectBindings(ast, bindings)
  if (bindings.has('require')) {
    diagnostics.push(
      diagnostic({
        code: 'WEGAME_REQUIRE_SHADOW',
        severity: 'error',
        message:
          'WEGAME_REQUIRE_SHADOW: a local binding named require is not supported; WeChat require must stay the host function (tool constraint)',
        file,
      }),
    )
  }
  const edges: ExtractedEdge[] = []
  walkParent(ast, undefined, (node, parent) => {
    if (FINAL_ESM.has(node.type) || node.type.startsWith('Ts')) {
      diagnostics.push(moduleFormat(code, file, node, node.type))
      return
    }
    if (node.type === 'MetaProperty' && node.kind === 'import.meta') {
      diagnostics.push(moduleFormat(code, file, node, 'import.meta'))
      return
    }
    if (isNodeBuiltinName(node) && !(parent?.type === 'MemberExpression' && parent.property === node)) {
      diagnostics.push(moduleFormat(code, file, node, String(node.value)))
      return
    }
    if (node.type === 'Identifier' && node.value === 'require' && !bindings.has('require')) {
      if (parent?.type === 'MemberExpression' && parent.property === node) {
        return
      }
      const isCallee = parent?.type === 'CallExpression' && parent.callee === node
      if (!isCallee) {
        diagnostics.push(requireEscape(code, file, node))
      }
      return
    }
    if (node.type !== 'CallExpression') {
      return
    }
    const callee = asRecord(node.callee)
    if (callee?.type === 'Import') {
      const located = moduleFormat(code, file, node, 'import()')
      diagnostics.push(
        diagnostic({
          code: 'WEGAME_DYNAMIC_SPECIFIER',
          severity: 'error',
          message: 'WEGAME_DYNAMIC_SPECIFIER: import() in the final script is not converted to require',
          file,
          ...(located.loc ? { loc: located.loc } : {}),
        }),
      )
      return
    }
    if (callee?.type === 'Identifier' && callee.value === 'require' && !bindings.has('require')) {
      pushCall(edges, diagnostics, code, file, node, EdgeKinds.require)
    }
  })
  return { edges, diagnostics }
}

/** 编译后的 JS。计划外的 require、Node 内置、import.meta 和 require 逃逸都失败。 */
export function auditCompiledScript(code: string, allowed: ReadonlySet<string>, file: string): Diagnostic[] {
  const audited = extractWegameScript(code, file)
  const diagnostics = [...audited.diagnostics]
  for (const edge of audited.edges) {
    if (isNodeBuiltin(edge.raw)) {
      diagnostics.push(
        diagnostic({
          code: 'WEGAME_NODE_BUILTIN',
          severity: 'error',
          message: `WEGAME_NODE_BUILTIN: emitted code requires '${edge.raw}', which is not available in a mini game`,
          file,
          ...(edge.loc ? { loc: edge.loc } : {}),
        }),
      )
      continue
    }
    if (!allowed.has(edge.raw)) {
      diagnostics.push(
        diagnostic({
          code: 'WEGAME_UNPLANNED_DEPENDENCY',
          severity: 'error',
          message: `WEGAME_UNPLANNED_DEPENDENCY: emitted code depends on '${edge.raw}', which is not in the package graph`,
          file,
          ...(edge.loc ? { loc: edge.loc } : {}),
        }),
      )
    }
  }
  return diagnostics
}

function pushModule(
  edges: ExtractedEdge[],
  diagnostics: Diagnostic[],
  code: string,
  file: string,
  source: unknown,
  kind: EdgeKind,
): void {
  const literal = stringLiteral(source)
  if (!literal) {
    diagnostics.push(dynamicDiag(code, file, source, kind))
    return
  }
  edges.push(edgeOf(literal.value, kind, code, literal.span))
}

function pushCall(
  edges: ExtractedEdge[],
  diagnostics: Diagnostic[],
  code: string,
  file: string,
  node: Record<string, unknown>,
  kind: EdgeKind,
): void {
  const args = node.arguments
  const first = Array.isArray(args) ? asRecord(args[0]) : undefined
  const literal = stringLiteral(first?.expression)
  if (!literal) {
    diagnostics.push(dynamicDiag(code, file, first?.expression ?? node, kind))
    return
  }
  const edgeKind = literal.value.endsWith('.json') && kind === EdgeKinds.require ? EdgeKinds.jsonModule : kind
  const resolvedKind =
    literal.value.endsWith('.json') && kind === EdgeKinds.import ? EdgeKinds.jsonModule : edgeKind
  edges.push(edgeOf(literal.value, resolvedKind, code, literal.span))
}

function edgeOf(
  raw: string,
  kind: EdgeKind,
  code: string,
  span: { start: number; end: number } | undefined,
): ExtractedEdge {
  const edge: ExtractedEdge = { raw, kind }
  const loc = span ? locOf(code, span) : undefined
  if (loc) {
    edge.loc = loc
  }
  return edge
}

function dynamicDiag(code: string, file: string, node: unknown, kind: string): Diagnostic {
  const span = spanOf(asRecord(node)?.span)
  const loc = locOf(code, span)
  return diagnostic({
    code: 'WEGAME_DYNAMIC_SPECIFIER',
    severity: 'error',
    message: `WEGAME_DYNAMIC_SPECIFIER: ${kind} needs a string literal so the package graph stays complete (tool constraint)`,
    file,
    ...(loc ? { loc } : {}),
  })
}

function stringLiteral(node: unknown): { value: string; span?: { start: number; end: number } } | undefined {
  const rec = asRecord(node)
  if (rec?.type !== 'StringLiteral' || typeof rec.value !== 'string') {
    return undefined
  }
  const span = asRecord(rec.span)
  if (span && typeof span.start === 'number' && typeof span.end === 'number') {
    return { value: rec.value, span: { start: span.start, end: span.end } }
  }
  return { value: rec.value }
}

function moduleFormat(
  code: string,
  file: string,
  node: Record<string, unknown>,
  detail: string,
): Diagnostic {
  const loc = locOf(code, spanOf(node.span))
  return diagnostic({
    code: 'WEGAME_MODULE_FORMAT',
    severity: 'error',
    message: `WEGAME_MODULE_FORMAT: ${detail} is not available in a mini game`,
    file,
    ...(loc ? { loc } : {}),
  })
}

function requireEscape(code: string, file: string, node: Record<string, unknown>): Diagnostic {
  const loc = locOf(code, spanOf(node.span))
  return diagnostic({
    code: 'WEGAME_REQUIRE_ESCAPE',
    severity: 'error',
    message:
      'WEGAME_REQUIRE_ESCAPE: require is used as a value, so later calls cannot be traced (tool constraint)',
    file,
    ...(loc ? { loc } : {}),
  })
}

function isNodeBuiltinName(node: Record<string, unknown>): boolean {
  return (node.value === '__filename' || node.value === '__dirname') && node.type === 'Identifier'
}

function spanOf(value: unknown): { start: number; end: number } | undefined {
  const span = asRecord(value)
  if (!span || typeof span.start !== 'number' || typeof span.end !== 'number') {
    return undefined
  }
  return { start: span.start, end: span.end }
}

function locOf(
  code: string,
  span: { start: number; end: number } | undefined,
): { line: number; column: number } | undefined {
  if (!span) {
    return undefined
  }
  const buf = Buffer.from(code, 'utf8')
  const byteIndex = span.start > 0 ? span.start - 1 : span.start
  if (byteIndex < 0) {
    return undefined
  }
  const index = buf.subarray(0, Math.min(byteIndex, buf.length)).toString('utf8').length
  let line = 1
  let column = 0
  for (let i = 0; i < index && i < code.length; i++) {
    if (code[i] === '\n') {
      line += 1
      column = 0
    } else {
      column += 1
    }
  }
  return { line, column }
}

function collectBindings(node: unknown, names: Set<string>): void {
  walk(node, (current) => {
    if (current.type === 'FunctionDeclaration' || current.type === 'FunctionExpression' || current.type === 'ArrowFunctionExpression' || current.type === 'MethodProperty' || current.type === 'ClassMethod' || current.type === 'Constructor') {
      bindParams(current.params, names)
    }
    if (current.type === 'FunctionDeclaration' || current.type === 'ClassDeclaration') {
      bindId(current.identifier ?? current.ident, names)
    }
    if (current.type === 'VariableDeclarator') {
      bindPattern(current.id, names)
    }
    if (current.type === 'ImportDeclaration' && Array.isArray(current.specifiers)) {
      for (const spec of current.specifiers) {
        const rec = asRecord(spec)
        bindId(rec?.local, names)
      }
    }
    if (current.type === 'CatchClause') {
      bindPattern(current.param, names)
    }
  })
}

function bindParams(params: unknown, names: Set<string>): void {
  if (!Array.isArray(params)) {
    return
  }
  for (const param of params) {
    const rec = asRecord(param)
    bindPattern(rec?.pat ?? rec, names)
  }
}

function bindPattern(node: unknown, names: Set<string>): void {
  const rec = asRecord(node)
  if (!rec) {
    return
  }
  if (rec.type === 'Identifier' && typeof rec.value === 'string') {
    names.add(rec.value)
    return
  }
  if (rec.type === 'AssignmentPattern' || rec.type === 'AssignmentPatternProperty') {
    bindPattern(rec.left ?? rec.key, names)
    return
  }
  if (rec.type === 'RestElement') {
    bindPattern(rec.argument ?? rec.rest, names)
    return
  }
  if (rec.type === 'ArrayPattern' && Array.isArray(rec.elements)) {
    for (const element of rec.elements) {
      bindPattern(element, names)
    }
    return
  }
  if (rec.type === 'ObjectPattern' && Array.isArray(rec.properties)) {
    for (const prop of rec.properties) {
      const item = asRecord(prop)
      bindPattern(item?.value ?? item?.argument ?? item?.key, names)
    }
  }
}

function bindId(node: unknown, names: Set<string>): void {
  const rec = asRecord(node)
  if (rec?.type === 'Identifier' && typeof rec.value === 'string') {
    names.add(rec.value)
  }
}

function walk(node: unknown, visit: (node: Record<string, unknown> & { type: string }) => void): void {
  walkParent(node, undefined, (current) => {
    visit(current)
  })
}

function walkParent(
  node: unknown,
  parent: (Record<string, unknown> & { type: string }) | undefined,
  visit: (
    node: Record<string, unknown> & { type: string },
    parent: (Record<string, unknown> & { type: string }) | undefined,
  ) => void,
): void {
  if (node === null || typeof node !== 'object') {
    return
  }
  if (Array.isArray(node)) {
    for (const item of node) {
      walkParent(item, parent, visit)
    }
    return
  }
  const rec = node as Record<string, unknown>
  const typed = typeof rec.type === 'string' ? (rec as Record<string, unknown> & { type: string }) : undefined
  if (typed) {
    visit(typed, parent)
  }
  for (const value of Object.values(rec)) {
    walkParent(value, typed ?? parent, visit)
  }
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return undefined
  }
  return value as Record<string, unknown>
}
