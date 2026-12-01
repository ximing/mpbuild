import { parseSync } from '@swc/core'
import { diagnostic, type Diagnostic } from '../diagnostic/index.js'
import type { OutputPlan, Placement } from '../types.js'

interface Span {
  start: number
  end: number
}

/** 只改 import / require / import() 的字符串。SWC span 是 1-based UTF-8 字节。 */
export function rewriteWegameScript(
  code: string,
  placement: Placement,
  plan: OutputPlan,
): { code: string; diagnostics: Diagnostic[] } {
  const items = plan.rewrites.filter(
    (item) => item.from === placement.moduleId && item.rewritePath === placement.closure,
  )
  if (items.length === 0) {
    return { code, diagnostics: [] }
  }
  const byRaw = new Map<string, string>()
  for (const item of items) {
    byRaw.set(item.raw, item.destSpecifier)
  }
  let ast: unknown
  try {
    ast = parseSync(code, { syntax: 'ecmascript', jsx: true })
  } catch {
    try {
      ast = parseSync(code, { syntax: 'typescript', tsx: true, decorators: true })
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      return {
        code,
        diagnostics: [
          diagnostic({
            code: 'WEGAME_REWRITE_MISS',
            severity: 'error',
            message: `WEGAME_REWRITE_MISS: cannot parse emitted script to rewrite dependencies: ${message}`,
            file: placement.destPath,
          }),
        ],
      }
    }
  }
  const buf = Buffer.from(code, 'utf8')
  const replacements: Array<{ start: number; end: number; next: string }> = []
  const located = new Set<string>()
  walk(ast, (node) => {
    if (node.type === 'ImportDeclaration' || node.type === 'ExportAllDeclaration') {
      replaceLiteral(code, buf, node.source, byRaw, replacements, located)
      return
    }
    if (node.type === 'ExportNamedDeclaration' && node.source != null) {
      replaceLiteral(code, buf, node.source, byRaw, replacements, located)
      return
    }
    if (node.type === 'TsImportEqualsDeclaration') {
      const mod = asRecord(node.moduleRef) ?? asRecord(node.moduleReference)
      if (mod?.type === 'TsExternalModuleReference') {
        replaceLiteral(code, buf, mod.expression, byRaw, replacements, located)
      }
      return
    }
    if (node.type !== 'CallExpression') {
      return
    }
    const callee = asRecord(node.callee)
    const imported = callee?.type === 'Import'
    const required = callee?.type === 'Identifier' && callee.value === 'require'
    if (!imported && !required) {
      return
    }
    const args = node.arguments
    const first = Array.isArray(args) ? asRecord(asRecord(args[0])?.expression) : undefined
    replaceLiteral(code, buf, first, byRaw, replacements, located)
  })
  const diagnostics: Diagnostic[] = []
  for (const [raw, dest] of byRaw) {
    if (raw === dest || located.has(raw)) {
      continue
    }
    diagnostics.push(
      diagnostic({
        code: 'WEGAME_REWRITE_MISS',
        severity: 'error',
        message: `WEGAME_REWRITE_MISS: planned dependency '${raw}' -> '${dest}' was not found in ${placement.destPath}`,
        file: placement.destPath,
      }),
    )
  }
  replacements.sort((a, b) => b.start - a.start)
  let out = code
  const seen = new Set<string>()
  for (const item of replacements) {
    const key = `${item.start}:${item.end}`
    if (seen.has(key) || item.start < 0 || item.end > out.length || item.start > item.end) {
      continue
    }
    seen.add(key)
    out = `${out.slice(0, item.start)}${item.next}${out.slice(item.end)}`
  }
  return { code: out, diagnostics }
}

function replaceLiteral(
  code: string,
  buf: Buffer,
  node: unknown,
  byRaw: Map<string, string>,
  replacements: Array<{ start: number; end: number; next: string }>,
  located: Set<string>,
): void {
  const rec = asRecord(node)
  if (rec?.type !== 'StringLiteral' || typeof rec.value !== 'string') {
    return
  }
  const next = byRaw.get(rec.value)
  if (next === undefined) {
    return
  }
  if (next === rec.value) {
    located.add(rec.value)
    return
  }
  const span = spanOf(rec.span)
  const raw = typeof rec.raw === 'string' ? rec.raw : undefined
  const range = span ? literalRange(buf, span, raw, rec.value) : undefined
  if (!range) {
    return
  }
  located.add(rec.value)
  const quote = raw?.startsWith('"') || code[range.start] === '"' ? '"' : "'"
  replacements.push({ start: range.start, end: range.end, next: quoteSpecifier(next, quote) })
}

function literalRange(
  buf: Buffer,
  span: Span,
  raw: string | undefined,
  value: string,
): { start: number; end: number } | undefined {
  const candidates: Array<[number, number]> = [
    [span.start - 1, span.end - 1],
    [span.start, span.end],
  ]
  for (const [byteStart, byteEnd] of candidates) {
    if (byteStart < 0 || byteEnd > buf.length || byteStart > byteEnd) {
      continue
    }
    const text = buf.subarray(byteStart, byteEnd).toString('utf8')
    const matchesRaw = raw !== undefined && text === raw
    const matchesValue = text === `'${value}'` || text === `"${value}"` || text === `\`${value}\``
    if (!matchesRaw && !matchesValue && evalStringLiteral(text) !== value) {
      continue
    }
    return {
      start: buf.subarray(0, byteStart).toString('utf8').length,
      end: buf.subarray(0, byteEnd).toString('utf8').length,
    }
  }
  return undefined
}

function quoteSpecifier(value: string, quote: "'" | '"'): string {
  const escaped = value
    .replace(/\\/g, '\\\\')
    .replace(/\r/g, '\\r')
    .replace(/\n/g, '\\n')
    .replace(quote === "'" ? /'/g : /"/g, `\\${quote}`)
  return `${quote}${escaped}${quote}`
}

/** 只用于核对 span 是否包住这个字符串字面量，不执行源码。 */
function evalStringLiteral(text: string): string | undefined {
  if (text.length < 2) {
    return undefined
  }
  const quote = text[0]
  if ((quote !== "'" && quote !== '"' && quote !== '`') || text[text.length - 1] !== quote) {
    return undefined
  }
  let out = ''
  for (let i = 1; i < text.length - 1; i++) {
    const ch = text[i]
    if (ch !== '\\') {
      out += ch
      continue
    }
    const next = text[++i]
    if (next === undefined) {
      return undefined
    }
    if (next === 'n') out += '\n'
    else if (next === 'r') out += '\r'
    else if (next === 't') out += '\t'
    else if (next === 'b') out += '\b'
    else if (next === 'f') out += '\f'
    else if (next === 'v') out += '\v'
    else if (next === '0') out += '\0'
    else if (next === 'x' && i + 2 < text.length - 1) {
      out += String.fromCharCode(Number.parseInt(text.slice(i + 1, i + 3), 16))
      i += 2
    } else if (next === 'u' && text[i + 1] === '{') {
      const end = text.indexOf('}', i + 2)
      if (end < 0) return undefined
      out += String.fromCodePoint(Number.parseInt(text.slice(i + 2, end), 16))
      i = end
    } else if (next === 'u' && i + 4 < text.length - 1) {
      out += String.fromCharCode(Number.parseInt(text.slice(i + 1, i + 5), 16))
      i += 4
    } else if (next === '\n') {
      // line continuation
    } else {
      out += next
    }
  }
  return out
}

function spanOf(value: unknown): Span | undefined {
  const span = asRecord(value)
  if (!span || typeof span.start !== 'number' || typeof span.end !== 'number') {
    return undefined
  }
  return { start: span.start, end: span.end }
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

function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return undefined
  }
  return value as Record<string, unknown>
}
