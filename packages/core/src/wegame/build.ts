import { resolve } from 'node:path'
import type { ResolvedConfig } from '../config/schema.js'
import { diagnostic, type Diagnostic } from '../diagnostic/index.js'
import { buildGraph } from '../graph/builder.js'
import type { ModuleGraph, OutputPlan } from '../types.js'
import { discoverWegameAssets } from './assets.js'
import { closeWegameGraph } from './closure.js'
import { entryConflictDiagnostic, loadWegameManifest, type WegameManifest } from './manifest.js'
import { diagnoseExistingProjectConfig } from './project-file.js'

export async function prepareWegame(
  config: ResolvedConfig,
  outputDir: string,
): Promise<{
  graph: ModuleGraph
  plan: OutputPlan
  diagnostics: Diagnostic[]
  manifestText: string
  manifest: WegameManifest
}> {
  const diagnostics: Diagnostic[] = []
  const emptyGraph = (): ModuleGraph => ({ entries: [], nodes: new Map(), edges: [], packages: [] })
  const emptyPlan = (): OutputPlan => ({ placements: [], rewrites: [] })
  const conflict = entryConflictDiagnostic(config.entry)
  if (conflict) {
    diagnostics.push(conflict)
  }
  if (config.compile.js.module !== 'commonjs') {
    diagnostics.push(
      diagnostic({
        code: 'WEGAME_MODULE_FORMAT',
        severity: 'error',
        message: 'WEGAME_MODULE_FORMAT: wegame emits CommonJS only; set compile.js.module to commonjs',
      }),
    )
  }
  const srcDir = resolve(config.rootDir, config.src)
  const manifest = loadWegameManifest(srcDir, config.game?.assets ?? [])
  diagnostics.push(...manifest.diagnostics)
  const projectFile = resolve(outputDir, config.target.projectConfigFile)
  const projectDiag = diagnoseExistingProjectConfig(projectFile)
  if (projectDiag) {
    diagnostics.push(projectDiag)
  }
  if (diagnostics.some((item) => item.severity === 'error')) {
    return { graph: emptyGraph(), plan: emptyPlan(), diagnostics, manifestText: manifest.text, manifest }
  }
  const built = await buildGraph({
    rootDir: config.rootDir,
    srcDir,
    adapter: config.target,
    entryScripts: manifest.entries.map((entry) => entry.abs),
    alias: config.resolve.alias,
    projects: config.projects,
    platform: config.platform,
    ifdef: config.ifdef,
    packages: manifest.packages,
    skipAppJsonPages: true,
    plugins: config.plugins,
    extensions: config.resolve.extensions,
  })
  diagnostics.push(...built.diagnostics)
  diagnostics.push(...discoverWegameAssets(srcDir, built.graph, manifest, config.game?.assets ?? []))
  if (diagnostics.some((item) => item.severity === 'error')) {
    return { graph: built.graph, plan: emptyPlan(), diagnostics, manifestText: manifest.text, manifest }
  }
  const closed = closeWegameGraph(built.graph, manifest, config.subPackage.shared, outputDir)
  diagnostics.push(...closed.diagnostics)
  return {
    graph: closed.graph,
    plan: closed.plan,
    diagnostics,
    manifestText: manifest.text,
    manifest,
  }
}
