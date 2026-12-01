import { createHash } from 'node:crypto'
import { lstatSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { diagnostic, type Diagnostic } from '../diagnostic/index.js'
import type { Module, ModuleGraph } from '../types.js'
import { matchAssetGlob } from './glob.js'
import type { WegameManifest } from './manifest.js'
import { checkSymlink } from './manifest.js'
import { toPosix } from './path.js'

const SOURCE_EXT = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.mts', '.cts', '.map']

export function discoverWegameAssets(
  srcDir: string,
  graph: ModuleGraph,
  manifest: WegameManifest,
  globs: string[],
): Diagnostic[] {
  const diagnostics: Diagnostic[] = []
  const rels = new Set<string>()
  for (const pattern of globs) {
    walkFiles(srcDir, (abs) => {
      const rel = toPosix(relative(srcDir, abs))
      if (rel.startsWith('..') || rel === 'game.json') {
        return
      }
      if (!matchAssetGlob(pattern, rel)) {
        return
      }
      rels.add(rel)
    })
  }
  for (const dir of manifest.businessDirs) {
    if (dir.closureId === 'worker' || dir.closureId === 'open-data') {
      continue
    }
    const absDir = join(srcDir, dir.root)
    walkFiles(absDir, (abs) => {
      const rel = toPosix(relative(srcDir, abs))
      if (!rel.startsWith('..')) {
        rels.add(rel)
      }
    })
  }
  if (manifest.workerDir) {
    walkFiles(join(srcDir, manifest.workerDir), (abs) => {
      const rel = toPosix(relative(srcDir, abs))
      const base = rel.split('/').pop() ?? rel
      if (isIgnoredSource(base)) {
        return
      }
      const existing = graph.nodes.get(rel)
      if (existing?.meta.mpbuildJsonModule === true) {
        return
      }
      diagnostics.push(
        diagnostic({
          code: 'WEGAME_WORKER_NON_JS',
          severity: 'error',
          message: `WEGAME_WORKER_NON_JS: workers directory may only contain compiled JS (${rel})`,
          file: abs,
        }),
      )
    })
  }
  for (const rel of rels) {
    if (isIgnoredSource(rel.split('/').pop() ?? rel)) {
      continue
    }
    const abs = join(srcDir, rel)
    if (!checkSymlink(abs, srcDir, diagnostics)) {
      continue
    }
    if (manifest.workerDir && (rel === manifest.workerDir || rel.startsWith(`${manifest.workerDir}/`))) {
      continue
    }
    const existing = graph.nodes.get(rel)
    if (existing && existing.kind !== 'asset') {
      continue
    }
    const bytes = readFileSync(abs)
    const node: Module = {
      id: rel,
      kind: 'asset',
      sourcePath: abs,
      owner: 'main',
      hash: createHash('sha256').update(bytes).digest('hex'),
      meta: { mpbuildAsset: true },
    }
    graph.nodes.set(rel, node)
    if (!graph.entries.includes(rel)) {
      graph.entries.push(rel)
    }
  }
  return diagnostics
}

function isIgnoredSource(base: string): boolean {
  if (base.endsWith('.d.ts') || base === 'game.json' || base === 'project.config.json') {
    return true
  }
  if (/\.(test|spec)\.[cm]?[jt]sx?$/.test(base)) {
    return true
  }
  return SOURCE_EXT.some((ext) => base.endsWith(ext))
}

function walkFiles(dir: string, visit: (abs: string) => void): void {
  let names: string[]
  try {
    names = readdirSync(dir)
  } catch {
    return
  }
  for (const name of names) {
    if (name === 'node_modules' || name === '.git') {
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
      walkFiles(abs, visit)
      continue
    }
    if (st.isSymbolicLink()) {
      try {
        if (statSync(abs).isFile()) {
          visit(abs)
        }
      } catch {
        visit(abs)
      }
      continue
    }
    if (st.isFile()) {
      visit(abs)
    }
  }
}
