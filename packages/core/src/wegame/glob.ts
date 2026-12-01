/** 允许 `*`、`?`、`**`。拒绝绝对路径、`..` 和字符类。这是工具约束。 */
export function validateAssetGlob(pattern: string): string | undefined {
  if (pattern === '' || pattern.startsWith('/') || pattern.startsWith('\\')) {
    return `asset glob must be src-relative: ${pattern}`
  }
  if (pattern.includes('\\') || pattern.includes('..') || /[{}[\]]/.test(pattern)) {
    return `unsupported asset glob: ${pattern}`
  }
  const parts = pattern.split('/')
  for (const part of parts) {
    if (part === '' || part === '.' || part === '..') {
      return `unsupported asset glob: ${pattern}`
    }
  }
  return undefined
}

export function matchAssetGlob(pattern: string, rel: string): boolean {
  return matchParts(pattern.split('/'), rel.split('/').filter((part) => part !== ''), 0, 0)
}

function matchParts(pattern: string[], rel: string[], pi: number, ri: number): boolean {
  if (pi === pattern.length) {
    return ri === rel.length
  }
  const part = pattern[pi]
  if (part === '**') {
    if (matchParts(pattern, rel, pi + 1, ri)) {
      return true
    }
    for (let next = ri; next < rel.length; next++) {
      if (matchParts(pattern, rel, pi + 1, next + 1)) {
        return true
      }
    }
    return false
  }
  if (part === undefined || ri >= rel.length) {
    return false
  }
  const seg = rel[ri]
  if (seg === undefined || !matchSegment(part, seg)) {
    return false
  }
  return matchParts(pattern, rel, pi + 1, ri + 1)
}

function matchSegment(pattern: string, text: string): boolean {
  return matchSegmentAt(pattern, text, 0, 0)
}

function matchSegmentAt(pattern: string, text: string, pi: number, ti: number): boolean {
  if (pi === pattern.length) {
    return ti === text.length
  }
  const ch = pattern[pi]
  if (ch === '*') {
    for (let next = ti; next <= text.length; next++) {
      if (matchSegmentAt(pattern, text, pi + 1, next)) {
        return true
      }
    }
    return false
  }
  if (ti >= text.length) {
    return false
  }
  if (ch === '?' || ch === text[ti]) {
    return matchSegmentAt(pattern, text, pi + 1, ti + 1)
  }
  return false
}
