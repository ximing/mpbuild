import { isAbsolute, relative } from 'node:path'

export function toPosix(value: string): string {
  return value.replace(/\\/g, '/')
}

export function isInsideDir(root: string, file: string): boolean {
  const rel = relative(root, file)
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

/** 去掉首尾斜杠。`..`、空段、`.` 视为非法。 */
export function normalizePackageRoot(root: string): { ok: string } | { error: string } {
  const trimmed = toPosix(root).replace(/^\/+/, '').replace(/\/+$/, '')
  if (trimmed === '') {
    return { error: 'empty root' }
  }
  const parts = trimmed.split('/')
  for (const part of parts) {
    if (part === '' || part === '.' || part === '..') {
      return { error: `illegal segment in '${root}'` }
    }
  }
  return { ok: trimmed }
}

export function replaceScriptExt(id: string): string {
  const slash = id.lastIndexOf('/')
  const dir = slash === -1 ? '' : id.slice(0, slash + 1)
  const base = slash === -1 ? id : id.slice(slash + 1)
  const ext = ['.tsx', '.jsx', '.mts', '.cts', '.mjs', '.cjs', '.ts', '.js'].find((item) =>
    base.endsWith(item),
  )
  if (!ext) {
    return id
  }
  return `${dir}${base.slice(0, -ext.length)}.js`
}

export function posixJoin(...parts: string[]): string {
  const out: string[] = []
  for (let i = 0; i < parts.length; i++) {
    let part = toPosix(parts[i] ?? '')
    if (i === 0) {
      part = part.replace(/\/+$/, '')
    } else {
      part = part.replace(/^\/+|\/+$/g, '')
    }
    if (part !== '') {
      out.push(part)
    }
  }
  return out.join('/')
}
