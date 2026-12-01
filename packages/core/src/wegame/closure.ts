import { posix } from 'node:path'
import { diagnostic, type Diagnostic } from '../diagnostic/index.js'
import {
  type Edge,
  type ExecutionDomain,
  type Module,
  type ModuleGraph,
  type OutputPlan,
  type Placement,
  type Rewrite,
} from '../types.js'
import type { WegameClosure, WegameManifest } from './manifest.js'
import { posixJoin, replaceScriptExt } from './path.js'

export interface ClosedGraph {
  graph: ModuleGraph
  plan: OutputPlan
  diagnostics: Diagnostic[]
}

interface Home {
  kind: 'business' | 'public'
  closureId?: string
  domain?: ExecutionDomain
}

/** 按包/域做固定点闭包。shared 只是策略，不会变成输出目录。 */
export function closeWegameGraph(
  graph: ModuleGraph,
  manifest: WegameManifest,
  shared: 'duplicate' | 'main',
  outputDir: string,
): ClosedGraph {
  const diagnostics: Diagnostic[] = []
  const closures = manifest.closures.map((closure) => ({
    ...closure,
    shareInto: closure.kind === 'normal' && !closure.isolate && shared === 'main' ? 'main' : undefined,
  }))
  const byId = new Map(closures.map((closure) => [closure.id, closure]))
  const outgoing = outgoingMap(graph)
  const dynamic = dynamicEdges(graph)
  const homes = new Map<string, Home>()
  for (const node of graph.nodes.values()) {
    homes.set(node.id, homeOf(node.id, manifest))
  }

  const placed = new Map<string, { moduleId: string; closure: WegameClosure }>()
  const visiting = new Set<string>()

  const place = (moduleId: string, closure: WegameClosure): void => {
    const key = `${closure.id}\0${moduleId}`
    if (visiting.has(key)) {
      return
    }
    visiting.add(key)
    placed.set(key, { moduleId, closure })
    const node = graph.nodes.get(moduleId)
    if (!node || node.kind === 'asset') {
      return
    }
    if (closure.rootType === 'file') {
      const deps = (outgoing.get(moduleId) ?? []).filter((edge) => edge.from === moduleId)
      if (deps.length > 0) {
        const first = deps[0]
        diagnostics.push(
          diagnostic({
            code: 'WEGAME_FILE_PACKAGE_DEPENDENCY',
            severity: 'error',
            message: `WEGAME_FILE_PACKAGE_DEPENDENCY: file package '${closure.prefix || closure.id}' cannot include '${first?.raw ?? ''}' (tool constraint; bundle later or use a directory package)`,
            file: node.sourcePath || node.id,
          }),
        )
        return
      }
    }
    for (const edge of outgoing.get(moduleId) ?? []) {
      const target = graph.nodes.get(edge.to)
      if (!target) {
        continue
      }
      const decision = decide(closure, target.id, homes.get(target.id), byId)
      if ('error' in decision) {
        diagnostics.push(
          diagnostic({
            code: decision.code,
            severity: 'error',
            message: decision.message,
            file: node.sourcePath || node.id,
          }),
        )
        continue
      }
      place(target.id, decision.closure)
    }
  }

  for (const entry of manifest.entries) {
    const closure = byId.get(entry.closureId)
    if (!closure || !graph.nodes.has(entry.id)) {
      continue
    }
    place(entry.id, closure)
  }
  for (const [id, node] of graph.nodes) {
    if (node.kind !== 'asset') {
      continue
    }
    const home = homes.get(id)
    if (home?.kind === 'business' && home.closureId) {
      const closure = byId.get(home.closureId)
      if (closure) {
        place(id, closure)
      }
      continue
    }
    place(id, byId.get('main') ?? closures[0]!)
  }

  for (const edge of dynamic) {
    const fromHome = placedClosure(edge.from, placed)
    const targetHome = homes.get(edge.to)
    if (!fromHome) {
      continue
    }
    if (targetHome?.kind === 'business' && targetHome.closureId && targetHome.closureId !== fromHome.id) {
      diagnostics.push(
        diagnostic({
          code: targetHome.domain && targetHome.domain !== fromHome.domain ? 'WEGAME_CROSS_DOMAIN' : 'WEGAME_DYNAMIC_IMPORT',
          severity: 'error',
          message: `WEGAME_DYNAMIC_IMPORT: import() of '${edge.raw}' is not a subpackage download and cannot cross into '${targetHome.closureId}' (tool constraint)`,
          file: graph.nodes.get(edge.from)?.sourcePath,
        }),
      )
      continue
    }
    if (targetHome?.kind === 'public' || targetHome?.closureId === fromHome.id) {
      if (fromHome.rootType === 'file') {
        diagnostics.push(
          diagnostic({
            code: 'WEGAME_FILE_PACKAGE_DEPENDENCY',
            severity: 'error',
            message: `WEGAME_FILE_PACKAGE_DEPENDENCY: file package cannot import '${edge.raw}' (tool constraint)`,
            file: graph.nodes.get(edge.from)?.sourcePath,
          }),
        )
        continue
      }
      const closure = targetHome?.closureId ? byId.get(targetHome.closureId) ?? fromHome : fromHome
      if (targetHome?.kind === 'public') {
        diagnostics.push(
          diagnostic({
            code: 'WEGAME_DYNAMIC_IMPORT',
            severity: 'error',
            message: `WEGAME_DYNAMIC_IMPORT: import('${edge.raw}') is not placed automatically; use a static import or wx.loadSubpackage (tool constraint)`,
            file: graph.nodes.get(edge.from)?.sourcePath,
          }),
        )
        continue
      }
      place(edge.to, closure)
    }
  }

  const occupied = new Map<string, string>()
  const placements: Placement[] = []
  const placementByKey = new Map<string, Placement>()
  for (const item of placed.values()) {
    const node = graph.nodes.get(item.moduleId)
    if (!node) {
      continue
    }
    const destRel = destRelFor(node, item.closure, manifest)
    const destPath = posixJoin(outputDir, destRel)
    const previous = occupied.get(destPath)
    if (previous !== undefined && previous !== `${item.closure.id}\0${node.id}`) {
      diagnostics.push(
        diagnostic({
          code: 'WEGAME_OUTPUT_CONFLICT',
          severity: 'error',
          message: `WEGAME_OUTPUT_CONFLICT: ${destRel} is required by both ${previous} and ${node.id}`,
          file: node.sourcePath || node.id,
        }),
      )
      continue
    }
    occupied.set(destPath, `${item.closure.id}\0${node.id}`)
    const placement: Placement = {
      moduleId: node.id,
      destPath,
      package: item.closure.upload,
      domain: item.closure.domain,
      closure: item.closure.id,
    }
    placements.push(placement)
    placementByKey.set(`${item.closure.id}\0${node.id}`, placement)
    node.domain = item.closure.domain
    if (node.owner === 'main' || node.owner === 'shared') {
      node.owner = item.closure.upload === 'main' ? 'main' : item.closure.upload
    }
  }

  const rewrites: Rewrite[] = []
  for (const placement of placements) {
    const node = graph.nodes.get(placement.moduleId)
    if (!node || node.kind === 'asset' || node.kind === 'json') {
      continue
    }
    for (const edge of graph.edges) {
      if (edge.from !== placement.moduleId || edge.external) {
        continue
      }
      if (edge.affectsOwnership === false && edge.kind !== 'dynamic-import') {
        continue
      }
      const target = resolveTargetPlacement(edge, placement, placementByKey, byId)
      if (!target) {
        if (edge.kind === 'dynamic-import') {
          continue
        }
        diagnostics.push(
          diagnostic({
            code: 'WEGAME_MISSING_PLACEMENT',
            severity: 'error',
            message: `WEGAME_MISSING_PLACEMENT: ${placement.moduleId} -> ${edge.raw} has no allowed output in closure ${placement.closure}`,
            file: node.sourcePath || node.id,
          }),
        )
        continue
      }
      rewrites.push({
        from: placement.moduleId,
        raw: edge.raw,
        destSpecifier: relativeSpecifier(placement.destPath, target.destPath),
        placementPackage: placement.package,
        ...(placement.closure ? { rewritePath: placement.closure } : {}),
      })
    }
  }

  if (hasCycle(graph)) {
    diagnostics.push(diagnostic({ code: 'CYCLE', severity: 'warning', message: 'circular dependency' }))
  }

  graph.packages = manifest.packages.map((pkg) => ({ ...pkg }))
  return { graph, plan: { placements, rewrites }, diagnostics }
}

function decide(
  from: WegameClosure,
  targetId: string,
  home: Home | undefined,
  byId: Map<string, WegameClosure>,
): { closure: WegameClosure } | { error: true; code: string; message: string } {
  const resolved = home ?? { kind: 'public' as const }
  if (resolved.kind === 'business') {
    if (resolved.closureId === from.id) {
      return { closure: from }
    }
    const crossDomain = resolved.domain !== undefined && resolved.domain !== from.domain
    const code = crossDomain ? 'WEGAME_CROSS_DOMAIN' : 'WEGAME_CROSS_PACKAGE'
    return {
      error: true,
      code,
      message: `${code}: '${targetId}' belongs to ${resolved.closureId} and cannot be required from ${from.id} (tool loading-order constraint, not a WeChat absolute ban)`,
    }
  }
  if (from.isolate) {
    return { closure: from }
  }
  if (from.shareInto) {
    const shared = byId.get(from.shareInto)
    if (shared) {
      return { closure: shared }
    }
  }
  return { closure: from }
}

function homeOf(id: string, manifest: WegameManifest): Home {
  if (id.startsWith('npm/') || id.includes('/node_modules/')) {
    return { kind: 'public' }
  }
  let best: { closureId: string; root: string; domain?: ExecutionDomain } | undefined
  for (const dir of manifest.businessDirs) {
    if (id === dir.root || id.startsWith(`${dir.root}/`)) {
      if (!best || dir.root.length > best.root.length) {
        const closure = manifest.closures.find((item) => item.id === dir.closureId)
        best = { closureId: dir.closureId, root: dir.root, domain: closure?.domain }
      }
    }
  }
  for (const filePkg of manifest.filePackages) {
    if (filePkg.sourceIds.includes(id)) {
      return { kind: 'business', closureId: filePkg.closureId, domain: 'main' }
    }
  }
  if (best) {
    return { kind: 'business', closureId: best.closureId, domain: best.domain }
  }
  if (manifest.entryIds.has(id)) {
    const entry = manifest.entries.find((item) => item.id === id)
    return { kind: 'business', closureId: entry?.closureId ?? 'main', domain: 'main' }
  }
  return { kind: 'public' }
}

function destRelFor(node: Module, closure: WegameClosure, manifest: WegameManifest): string {
  const fixed = manifest.entries.find((entry) => entry.id === node.id && entry.closureId === closure.id)
  if (fixed) {
    return fixed.output
  }
  const natural = naturalRel(node)
  if (closure.id === 'main' || closure.prefix === '') {
    return natural
  }
  if (natural === closure.prefix || natural.startsWith(`${closure.prefix}/`)) {
    return natural
  }
  return posixJoin(closure.prefix, natural)
}

function naturalRel(node: Module): string {
  if (node.meta.mpbuildJsonModule === true || (node.kind === 'json' && node.id.endsWith('.json'))) {
    return `${node.id}.js`
  }
  if (node.kind === 'asset') {
    return node.id
  }
  return replaceScriptExt(node.id)
}

function relativeSpecifier(fromDest: string, toDest: string): string {
  const rel = posix.relative(posix.dirname(fromDest), toDest).split(/[\\/]/).join('/')
  if (rel === '' || rel === '.') {
    return './'
  }
  if (rel.startsWith('./') || rel.startsWith('../')) {
    return rel
  }
  return `./${rel}`
}

function resolveTargetPlacement(
  edge: Edge,
  from: Placement,
  placementByKey: Map<string, Placement>,
  closures: Map<string, WegameClosure>,
): Placement | undefined {
  const closure = from.closure ? closures.get(from.closure) : undefined
  const keys = [from.closure ? `${from.closure}\0${edge.to}` : '']
  if (closure?.shareInto) {
    keys.push(`${closure.shareInto}\0${edge.to}`)
  }
  if (!closure?.isolate) {
    keys.push(`main\0${edge.to}`)
  }
  for (const key of keys) {
    if (!key) {
      continue
    }
    const found = placementByKey.get(key)
    if (found) {
      return found
    }
  }
  return undefined
}

function outgoingMap(graph: ModuleGraph): Map<string, Edge[]> {
  const map = new Map<string, Edge[]>()
  for (const edge of graph.edges) {
    if (edge.external || edge.affectsOwnership === false) {
      continue
    }
    const list = map.get(edge.from)
    if (list) {
      list.push(edge)
    } else {
      map.set(edge.from, [edge])
    }
  }
  return map
}

function dynamicEdges(graph: ModuleGraph): Edge[] {
  return graph.edges.filter((edge) => edge.kind === 'dynamic-import' && edge.external !== true)
}

function placedClosure(
  moduleId: string,
  placed: Map<string, { moduleId: string; closure: WegameClosure }>,
): WegameClosure | undefined {
  for (const item of placed.values()) {
    if (item.moduleId === moduleId) {
      return item.closure
    }
  }
  return undefined
}

function hasCycle(graph: ModuleGraph): boolean {
  const indegree = new Map<string, number>()
  const outgoing = new Map<string, string[]>()
  for (const id of graph.nodes.keys()) {
    indegree.set(id, 0)
    outgoing.set(id, [])
  }
  for (const edge of graph.edges) {
    if (edge.external || edge.affectsOwnership === false) {
      continue
    }
    if (!graph.nodes.has(edge.from) || !graph.nodes.has(edge.to)) {
      continue
    }
    outgoing.get(edge.from)?.push(edge.to)
    indegree.set(edge.to, (indegree.get(edge.to) ?? 0) + 1)
  }
  const queue: string[] = []
  for (const [id, deg] of indegree) {
    if (deg === 0) {
      queue.push(id)
    }
  }
  let seen = 0
  while (queue.length > 0) {
    const id = queue.shift()
    if (id === undefined) {
      break
    }
    seen += 1
    for (const to of outgoing.get(id) ?? []) {
      const next = (indegree.get(to) ?? 0) - 1
      indegree.set(to, next)
      if (next === 0) {
        queue.push(to)
      }
    }
  }
  return seen < graph.nodes.size
}
