import { existsSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { transformCacheDir } from './compile/cache.js'
import { collectProtectedInputs, commitOutput, inspectOutputRoot, inspectReportTarget } from './compile/output-boundary.js'
import { emitPlan, stagePlan, type StagedFile } from './compile/emit.js'
import { loadAppEntry } from './config/entry.js'
import { CONFIG_NAMES, reloadConfig, releaseConfig } from './config/load.js'
import type { ResolvedConfig } from './config/schema.js'
import { diagnostic, isError, type Diagnostic } from './diagnostic/index.js'
import { analyzeGraph } from './graph/analyze.js'
import { buildGraph } from './graph/builder.js'
import { appJsonFromEntry, pageScriptsFromRouter } from './graph/entries.js'
import { planGraph } from './plan/plan.js'
import type { ModuleGraph, OutputPlan, Plugin } from './types.js'
import { auditFinalTree } from './wegame/audit-tree.js'
import { prepareWegame } from './wegame/build.js'
import { assembleFinalTree } from './wegame/final-tree.js'
import type { WegameManifest } from './wegame/manifest.js'
import { buildSizeReport, workerOutputViolations } from './wegame/size.js'
import { applyWatchTick as applyWatchTickOnce } from './watch/tick.js'
import { startWatch, watchPaths, type WatchTarget } from './watch/watcher.js'

export type CompilerOptions = { cache?: boolean }

function emptyGraph(): ModuleGraph {
  return { entries: [], nodes: new Map(), edges: [], packages: [] }
}

function emptyPlan(): OutputPlan {
  return { placements: [], rewrites: [] }
}

type CompilerRunResult = {
  graph: ModuleGraph
  plan: OutputPlan
  diagnostics: Diagnostic[]
  dests: string[]
}

type CompilerTickResult = CompilerRunResult & {
  topologyChanged: boolean
  planChanged: boolean
}

/** 建图 → analyze → plan → emit。缺 app.js/ts 则 MISSING_APP_JS。 */
export function createCompiler(
  config: ResolvedConfig,
  options?: CompilerOptions,
): {
  run(): Promise<CompilerRunResult>
  analyze(): Promise<Omit<CompilerRunResult, 'dests'>>
  applyWatchTick(args: {
    changedIds: string[]
    deletedIds: string[]
    addedRelPaths: string[]
  }): Promise<CompilerTickResult>
  watch(opts?: {
    onDiagnostics?: (diagnostics: Diagnostic[]) => void
  }): Promise<{ close(): Promise<void>; diagnostics: Diagnostic[] }>
} {
  const cacheDir = options?.cache === false ? undefined : transformCacheDir(config.rootDir)
  let lastGraph: ModuleGraph = emptyGraph()
  let lastPlan: OutputPlan = emptyPlan()
  let lastDests: string[] = []
  let lastExtraDests: string[] = []
  let lastWatchFiles: string[] = []
  let didEmit = false
  let skipAppJsonPages = false
  let prepareWatch: ((graph: ModuleGraph) => Promise<void>) | undefined

  async function missingApp(): Promise<CompilerRunResult> {
    const srcDir = resolve(config.rootDir, config.src)
    const appJs = join(srcDir, 'app.js')
    skipAppJsonPages = false
    return {
      graph: emptyGraph(),
      plan: emptyPlan(),
      diagnostics: [
        diagnostic({
          code: 'MISSING_APP_JS',
          severity: 'error',
          message: 'MISSING_APP_JS: no app.js or app.ts',
          file: appJs,
        }),
      ],
      dests: [],
    }
  }

  async function buildAndPlan(): Promise<
    Omit<CompilerRunResult, 'dests'> & { outputDir: string; manifestText?: string; manifest?: WegameManifest }
  > {
    const outputDir = resolve(config.rootDir, config.output.dir)
    if (config.target.id === 'wegame') {
      const prepared = await prepareWegame(config, outputDir)
      return { ...prepared, outputDir }
    }
    const srcDir = resolve(config.rootDir, config.src)
    const appJs = join(srcDir, 'app.js')
    const appTs = join(srcDir, 'app.ts')
    const entryScript = existsSync(appJs) ? appJs : existsSync(appTs) ? appTs : undefined
    if (!entryScript) {
      const result = await missingApp()
      return { ...result, outputDir }
    }

    const diagnostics: Diagnostic[] = []
    const appEntry = await loadAppEntry(config.rootDir, config.entry ?? {})
    const fromRouter = Array.isArray(appEntry.router) ? pageScriptsFromRouter(appEntry) : undefined
    skipAppJsonPages = fromRouter !== undefined
    const pageEntries = fromRouter
      ? fromRouter.sources.map((source, index) => ({
          source,
          logical: fromRouter.scripts[index] ?? source,
        }))
      : undefined
    const built = await buildGraph({
      rootDir: config.rootDir,
      srcDir,
      adapter: config.target,
      entryScripts: [entryScript],
      pageEntries,
      alias: config.resolve.alias,
      projects: config.projects,
      platform: config.platform,
      ifdef: config.ifdef,
      packages: fromRouter?.packages,
      skipAppJsonPages,
      plugins: config.plugins,
      extensions: config.resolve.extensions,
      virtualModules:
        fromRouter === undefined
          ? undefined
          : [
              {
                id: 'virtual:app.json',
                kind: 'json',
                code: JSON.stringify(appJsonFromEntry(appEntry, config.target)),
              },
            ],
    })
    diagnostics.push(...built.diagnostics)

    const analyzed = analyzeGraph(
      built.graph,
      built.graph.packages.length ? built.graph.packages : [{ root: '' }],
      config.target,
    )
    diagnostics.push(...analyzed.diagnostics)

    const planned = planGraph(analyzed.graph, {
      outputDir,
      shared: config.subPackage.shared,
      adapter: config.target,
      platform: config.platform,
      npm: config.output.npm,
    })
    diagnostics.push(...planned.diagnostics)

    return {
      graph: analyzed.graph,
      plan: planned.plan,
      diagnostics,
      outputDir,
    }
  }

  function hold(
    built: { graph: ModuleGraph; plan: OutputPlan },
    diagnostics: Diagnostic[],
  ): CompilerTickResult {
    return {
      graph: didEmit ? lastGraph : built.graph,
      plan: didEmit ? lastPlan : built.plan,
      diagnostics,
      dests: didEmit ? lastDests : [],
      topologyChanged: false,
      planChanged: false,
    }
  }

  async function executeWegame(mode: 'run' | 'watch'): Promise<CompilerTickResult> {
    const built = await buildAndPlan()
    const diagnostics = [...(config.loadWarnings ?? []), ...built.diagnostics]
    if (diagnostics.some(isError) || !built.manifest) {
      return hold(built, diagnostics)
    }
    const srcDir = resolve(config.rootDir, config.src)
    const referenced = referencedInputs(built.graph)
    let protection = collectProtectedInputs({
      rootDir: config.rootDir,
      srcDir,
      configPath: config.configPath,
      projectSrcs: config.projects.map((item) => resolve(config.rootDir, item.src)),
      referencedFiles: [...referenced, ...(config.configDeps ?? [])],
    })
    const rootDiag = await inspectOutputRoot(built.outputDir, protection)
    if (rootDiag) {
      diagnostics.push(rootDiag)
      return hold(built, diagnostics)
    }
    const staged = await stagePlan({
      graph: built.graph,
      plan: built.plan,
      outputDir: built.outputDir,
      clean: false,
      js: config.compile.js,
      css: config.compile.css,
      npmCompat: config.target.npmCompat,
      minify: config.compile.minify,
      cacheDir,
      platform: config.platform,
      ifdefTokens: config.ifdef?.tokens ?? {},
      componentRelative: true,
      rewriteMode: 'wegame',
      targetId: config.target.id,
    })
    diagnostics.push(...staged.diagnostics)
    const occupied = new Set(staged.dests)
    const gameJson = join(built.outputDir, 'game.json')
    const stagedView = new Map<string, Buffer>()
    for (const file of staged.files) {
      const rel = posixRelative(built.outputDir, file.destPath)
      if (!rel.startsWith('..') && !isAbsolute(rel)) {
        stagedView.set(rel, Buffer.from(file.content))
      }
    }
    if (built.manifestText) {
      occupied.add(gameJson)
      const text = built.manifestText.endsWith('\n') ? built.manifestText : `${built.manifestText}\n`
      stagedView.set('game.json', Buffer.from(text))
    }
    const generated = await collectGeneratePlugins(
      config.plugins ?? [],
      {
        outputDir: built.outputDir,
        adapter: config.target,
        graph: built.graph,
        plan: built.plan,
        rootDir: config.rootDir,
        srcDir: resolve(config.rootDir, config.src),
      },
      { occupied, strict: true, staged: stagedView },
    )
    diagnostics.push(...generated.diagnostics)
    // generate 之后才知道插件声明的输入。用同一套保护集再查输出根和报告，通过后才提交。
    protection = collectProtectedInputs({
      rootDir: config.rootDir,
      srcDir,
      configPath: config.configPath,
      projectSrcs: config.projects.map((item) => resolve(config.rootDir, item.src)),
      referencedFiles: [...referenced, ...(config.configDeps ?? []), ...generated.watchFiles],
    })
    const declaredRoot = await inspectOutputRoot(built.outputDir, protection)
    if (declaredRoot) {
      diagnostics.push(declaredRoot)
      return hold(built, diagnostics)
    }
    const files: StagedFile[] = [...staged.files]
    const manifestBytes = stagedView.get('game.json')
    if (manifestBytes) {
      files.push({ destPath: gameJson, content: manifestBytes })
    }
    files.push(...generated.writes)
    const clean = mode === 'run' && !didEmit ? config.output.clean : false
    const preserveNames = [config.target.projectConfigFile]
    const preservePaths = [
      ...generated.preserved,
      join(built.outputDir, config.target.projectConfigFile),
    ]
    const assembled = await assembleFinalTree({
      outputDir: built.outputDir,
      clean,
      writes: files,
      preservePaths,
      preserveNames,
      previousDests: didEmit ? lastDests : [],
    })
    diagnostics.push(...assembled.diagnostics)
    diagnostics.push(...workerOutputViolations(built.manifest, assembled.files.map((file) => file.rel)))
    diagnostics.push(
      ...auditFinalTree({
        manifest: built.manifest,
        plan: built.plan,
        outputDir: built.outputDir,
        files: assembled.files
          .filter((file) => file.rel.endsWith('.js'))
          .map((file) => ({ rel: file.rel, code: file.content.toString('utf8') })),
      }),
    )
    const extraRels = generated.writes
      .map((file) => posixRelative(built.outputDir, file.destPath))
      .filter((rel) => rel !== '' && !rel.startsWith('..') && !isAbsolute(rel))
    const sized = buildSizeReport({
      outputDir: built.outputDir,
      plan: built.plan,
      manifest: built.manifest,
      extraRels,
      entries: assembled.files.map((file) => ({ path: file.rel, bytes: file.content.length })),
      budget: config.game?.budget,
    })
    diagnostics.push(...sized.diagnostics)
    const reportRel = config.game?.sizeReport
    const reportPath = reportRel ? resolve(config.rootDir, reportRel) : undefined
    if (reportPath) {
      const reportDiag = await inspectReportTarget(
        reportPath,
        built.outputDir,
        new Set(assembled.files.map((file) => file.physical)),
        protection,
      )
      if (reportDiag) {
        diagnostics.push(reportDiag)
      }
    }
    if (diagnostics.some(isError)) {
      return hold(built, diagnostics)
    }
    // 先把新图纳入监听，再提交产物。否则测试或用户会在提交后、chokidar add 前写到新目录，这次修改被丢掉。
    if (prepareWatch) {
      await prepareWatch(built.graph)
    }
    try {
      await commitOutput({
        outputDir: built.outputDir,
        files: assembled.files.map((file) => ({ rel: file.rel, content: file.content })),
        reportPath,
        reportText: reportPath ? `${JSON.stringify(sized.report, null, 2)}\n` : undefined,
      })
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      diagnostics.push(
        diagnostic({
          code: 'WEGAME_OUTPUT_COMMIT',
          severity: 'error',
          message: `WEGAME_OUTPUT_COMMIT: ${message}. The previous output was restored when that was still possible. A process crash during commit is not atomic.`,
        }),
      )
      return hold(built, diagnostics)
    }
    lastWatchFiles = generated.watchFiles
    lastExtraDests = [...generated.writes.map((file) => file.destPath), ...generated.preserved]
    const result: CompilerTickResult = {
      graph: built.graph,
      plan: built.plan,
      diagnostics,
      dests: assembled.ownedRels.map((rel) => join(built.outputDir, rel)),
      topologyChanged: true,
      planChanged: true,
    }
    remember(result)
    return result
  }

  async function run(): Promise<CompilerRunResult> {
    if (config.target.id === 'wegame') {
      return executeWegame(didEmit ? 'watch' : 'run')
    }
    const built = await buildAndPlan()
    const emitted = await emitPlan({
      graph: built.graph,
      plan: built.plan,
      outputDir: built.outputDir,
      clean: didEmit ? false : config.output.clean,
      js: config.compile.js,
      css: config.compile.css,
      previousDests: didEmit ? lastDests : [],
      preserveNames: [config.target.projectConfigFile],
      preservePaths: lastExtraDests,
      npmCompat: config.target.npmCompat,
      minify: config.compile.minify,
      cacheDir,
      platform: config.platform,
      ifdefTokens: config.ifdef?.tokens ?? {},
      componentRelative: config.output.componentRelative,
    })
    const extras = await collectGeneratePlugins(config.plugins ?? [], {
      outputDir: built.outputDir,
      adapter: config.target,
      graph: built.graph,
      plan: built.plan,
      rootDir: config.rootDir,
      srcDir: resolve(config.rootDir, config.src),
    })
    await writeGenerated(extras.writes)
    lastWatchFiles = extras.watchFiles
    lastExtraDests = [...extras.writes.map((file) => file.destPath), ...extras.preserved]
    const result: CompilerRunResult = {
      graph: built.graph,
      plan: built.plan,
      diagnostics: [
        ...(config.loadWarnings ?? []),
        ...built.diagnostics,
        ...emitted.diagnostics,
        ...extras.diagnostics,
      ],
      dests: [...emitted.dests, ...lastExtraDests],
    }
    remember(result)
    return result
  }

  async function analyze(): Promise<Omit<CompilerRunResult, 'dests'>> {
    const built = await buildAndPlan()
    lastGraph = built.graph
    lastPlan = built.plan
    return {
      graph: built.graph,
      plan: built.plan,
      diagnostics: [...(config.loadWarnings ?? []), ...built.diagnostics],
    }
  }

  function remember(result: CompilerRunResult): void {
    lastGraph = result.graph
    lastPlan = result.plan
    lastDests = result.dests
    didEmit = true
  }

  async function applyWatchTick(args: {
    changedIds: string[]
    deletedIds: string[]
    addedRelPaths: string[]
  }): Promise<CompilerTickResult> {
    if (config.target.id === 'wegame') {
      const result = await executeWegame(didEmit ? 'watch' : 'run')
      return { ...result, topologyChanged: true, planChanged: true }
    }
    if (!didEmit) {
      await run()
    }
    const result = await applyWatchTickOnce({
      config,
      graph: lastGraph,
      plan: lastPlan,
      previousDests: lastDests,
      preservePaths: lastExtraDests,
      changedIds: args.changedIds,
      deletedIds: args.deletedIds,
      addedRelPaths: args.addedRelPaths,
      skipAppJsonPages,
      cacheDir,
    })
    const extras = await collectGeneratePlugins(config.plugins ?? [], {
      outputDir: resolve(config.rootDir, config.output.dir),
      adapter: config.target,
      graph: result.graph,
      plan: result.plan,
      rootDir: config.rootDir,
      srcDir: resolve(config.rootDir, config.src),
    })
    await writeGenerated(extras.writes)
    lastWatchFiles = extras.watchFiles
    lastExtraDests = [...extras.writes.map((file) => file.destPath), ...extras.preserved]
    const withExtras = {
      ...result,
      dests: [...result.dests, ...lastExtraDests],
      diagnostics: [...result.diagnostics, ...extras.diagnostics],
    }
    remember(withExtras)
    return withExtras
  }

  function watchTarget(): WatchTarget {
    const srcDir = resolve(config.rootDir, config.src)
    const outputDir = resolve(config.rootDir, config.output.dir)
    const projects = (config.projects ?? []).map((project) => ({
      ...project,
      src: resolve(config.rootDir, project.src),
    }))
    const reloadFiles = [
      ...CONFIG_NAMES.map((name) => join(config.rootDir, name)),
      config.configPath,
      ...(config.configDeps ?? []),
      typeof config.entry === 'string' ? resolve(config.rootDir, config.entry) : '',
    ].filter((file) => Boolean(file))
    return {
      paths: [...new Set([...watchPaths(lastGraph, srcDir, projects), ...reloadFiles, ...lastWatchFiles])],
      srcDir,
      outputDir,
      projects,
      reloadFiles,
      get graph() {
        return lastGraph
      },
    }
  }

  async function watch(opts?: {
    onDiagnostics?: (diagnostics: Diagnostic[]) => void
  }): Promise<{ close(): Promise<void>; diagnostics: Diagnostic[] }> {
    let firstDiagnostics: Diagnostic[] = []
    if (!didEmit) {
      const first = await run()
      firstDiagnostics = first.diagnostics
      opts?.onDiagnostics?.(firstDiagnostics)
    }
    let latest = watchTarget()
    let handle: { close(): Promise<'nested' | 'stopped'>; update(next: WatchTarget): Promise<void> } | undefined
    prepareWatch = async (graph) => {
      const saved = lastGraph
      lastGraph = graph
      const next = watchTarget()
      lastGraph = saved
      latest = next
      await handle?.update(next)
    }
    const started = await startWatch({
      get paths() {
        return latest.paths
      },
      get srcDir() {
        return latest.srcDir
      },
      get outputDir() {
        return latest.outputDir
      },
      get projects() {
        return latest.projects
      },
      get reloadFiles() {
        return latest.reloadFiles
      },
      get graph() {
        return lastGraph
      },
      onTick: async (batch) => {
        const result = await applyWatchTick(batch)
        opts?.onDiagnostics?.(result.diagnostics)
        latest = watchTarget()
        await handle?.update(latest)
      },
      onError: (error) => {
        const message = error instanceof Error ? error.message : String(error)
        opts?.onDiagnostics?.([
          diagnostic({
            code: 'WATCH_FLUSH',
            severity: 'error',
            message: `WATCH_FLUSH: ${message}`,
          }),
        ])
      },
      onConfigChange: async () => {
        await reloadConfig(config)
        const result = await run()
        opts?.onDiagnostics?.(result.diagnostics)
        latest = watchTarget()
        await handle?.update(latest)
      },
    })
    handle = started
    return {
      close: async () => {
        const kind = await started.close()
        // 从 tick 内部 close 时当前回调还没跑完，不能先删掉它仍要读的副本。
        if (kind === 'stopped') {
          releaseConfig(config)
        }
      },
      diagnostics: firstDiagnostics,
    }
  }

  return {
    run,
    analyze,
    applyWatchTick,
    watch,
  }
}

function referencedInputs(graph: ModuleGraph): string[] {
  const referenced: string[] = []
  for (const node of graph.nodes.values()) {
    if (node.sourcePath) {
      referenced.push(node.sourcePath)
    }
    if (node.extraWatchFiles) {
      referenced.push(...node.extraWatchFiles)
    }
  }
  return referenced
}

function posixRelative(root: string, file: string): string {
  return relative(root, file).replace(/\\/g, '/')
}

async function writeGenerated(files: StagedFile[]): Promise<void> {
  for (const file of files) {
    await mkdir(dirname(file.destPath), { recursive: true })
    await writeFile(file.destPath, file.content)
  }
}

async function collectGeneratePlugins(
  plugins: Plugin[],
  ctx: {
    outputDir: string
    adapter: ResolvedConfig['target']
    graph: ModuleGraph
    plan: OutputPlan
    rootDir: string
    srcDir: string
  },
  options?: { occupied?: Set<string>; strict?: boolean; staged?: Map<string, Buffer> },
): Promise<{ writes: StagedFile[]; preserved: string[]; watchFiles: string[]; diagnostics: Diagnostic[] }> {
  const writes: StagedFile[] = []
  const preserved: string[] = []
  const watchFiles: string[] = []
  const diagnostics: Diagnostic[] = []
  const claimed = new Set(options?.occupied ?? [])
  const destPath = join(ctx.outputDir, ctx.adapter.projectConfigFile)
  for (const plugin of plugins) {
    if (!plugin.generate) {
      continue
    }
    const result = await plugin.generate(
      { destPath, content: '' },
      {
        adapter: ctx.adapter,
        outputDir: ctx.outputDir,
        graph: ctx.graph,
        plan: ctx.plan,
        rootDir: ctx.rootDir,
        srcDir: ctx.srcDir,
        addWatchFile: (path) => {
          watchFiles.push(path)
        },
        warn: (d) => {
          diagnostics.push(d)
        },
        readStagedFile: (request) => readStaged(ctx.outputDir, options?.staged, request),
        listStagedFiles: () => [...(options?.staged?.keys() ?? [])].sort(),
      },
    )
    const files = result == null ? [] : Array.isArray(result) ? result : [result]
    for (const file of files) {
      const key = resolve(file.destPath)
      if (file.preserve) {
        const writing = writes.some((item) => resolve(item.destPath) === key)
        if (writing) {
          diagnostics.push(outputConflict(file.destPath))
          continue
        }
        claimed.add(key)
        if (!preserved.some((item) => resolve(item) === key)) {
          preserved.push(file.destPath)
        }
        continue
      }
      if (options?.strict && claimed.has(key)) {
        diagnostics.push(outputConflict(file.destPath))
        continue
      }
      claimed.add(key)
      if (file.content === undefined) {
        continue
      }
      const content = Buffer.from(file.content)
      const existing = writes.findIndex((item) => resolve(item.destPath) === key)
      if (existing >= 0) {
        writes.splice(existing, 1)
      }
      writes.push({ destPath: file.destPath, content })
      const rel = posixRelative(ctx.outputDir, key)
      if (rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)) {
        options?.staged?.set(rel, content)
      }
    }
  }
  return { writes, preserved, watchFiles, diagnostics }
}

function readStaged(outputDir: string, staged: Map<string, Buffer> | undefined, request: string): Buffer | undefined {
  if (!staged) {
    return undefined
  }
  const abs = isAbsolute(request) ? resolve(request) : resolve(outputDir, request)
  const rel = posixRelative(outputDir, abs)
  if (rel.startsWith('..') || isAbsolute(rel)) {
    return undefined
  }
  const found = staged.get(rel)
  return found ? Buffer.from(found) : undefined
}

function outputConflict(file: string): Diagnostic {
  return diagnostic({
    code: 'WEGAME_OUTPUT_CONFLICT',
    severity: 'error',
    message: `WEGAME_OUTPUT_CONFLICT: plugin would overwrite ${file}`,
    file,
  })
}
