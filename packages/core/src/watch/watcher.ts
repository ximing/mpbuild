import { AsyncLocalStorage } from 'node:async_hooks'
import { basename, dirname, isAbsolute, relative, resolve, sep } from 'node:path'
import chokidar from 'chokidar'
import type { SubProject } from '../config/schema.js'
import { posixJoin, posixRelative } from '../graph/walk.js'
import { projectForPath } from '../resolve/resolver.js'
import type { ModuleGraph } from '../types.js'
import { CONFIG_NAMES } from '../config/load.js'

const NODE_MODULES_SEG = `${sep}node_modules${sep}`
const CONFIG_NAME_SET = new Set<string>(CONFIG_NAMES) // includes mpbuild.config.mjs
const DEBOUNCE_MS = 80

/** 已入图 sourcePath + extraWatchFiles + 每个 script 的 dirname + srcDir + projects[].src；入图 npm 只加该文件，不加 dirname / extraWatchFiles 下的 node_modules。 */
export function watchPaths(
  graph: ModuleGraph,
  srcDir: string,
  projects?: SubProject[],
): string[] {
  const paths = new Set<string>()
  if (!hasNodeModules(srcDir)) {
    paths.add(srcDir)
  }
  for (const project of projects ?? []) {
    if (project.src && !hasNodeModules(project.src)) {
      paths.add(project.src)
    }
  }
  for (const node of graph.nodes.values()) {
    if (!node.sourcePath) {
      continue
    }
    if (hasNodeModules(node.sourcePath)) {
      paths.add(node.sourcePath)
      continue
    }
    paths.add(node.sourcePath)
    if (node.kind === 'script') {
      paths.add(dirname(node.sourcePath))
    }
    for (const extra of node.extraWatchFiles ?? []) {
      if (extra && !hasNodeModules(extra)) {
        paths.add(extra)
      }
    }
  }
  return [...paths]
}

function hasNodeModules(filePath: string): boolean {
  return filePath.includes(NODE_MODULES_SEG)
}

function shouldReload(filePath: string, reloadFiles: string[] | undefined): boolean {
  if (CONFIG_NAME_SET.has(basename(filePath))) {
    return true
  }
  if (!reloadFiles?.length) {
    return false
  }
  const abs = resolve(filePath)
  return reloadFiles.some((file) => resolve(file) === abs)
}

/** 先按 sourcePath 精确匹配节点 id；再 extraWatchFiles 回所属节点；否则 intern 子仓库公式，否则相对 srcDir。 */
export function graphIdFromAbs(
  graph: ModuleGraph,
  absPath: string,
  srcDir: string,
  projects?: SubProject[],
): string {
  return classifyAbs(graph, absPath, srcDir, projects).id
}

/** extra: 命中 extraWatchFiles 且不是任何节点的 sourcePath。 */
function classifyAbs(
  graph: ModuleGraph,
  absPath: string,
  srcDir: string,
  projects?: SubProject[],
): { id: string; extra: boolean } {
  const abs = resolve(absPath)
  let extraOwner: string | undefined
  for (const node of graph.nodes.values()) {
    if (node.sourcePath && resolve(node.sourcePath) === abs) {
      return { id: node.id, extra: false }
    }
    if (extraOwner === undefined) {
      for (const extra of node.extraWatchFiles ?? []) {
        if (extra && resolve(extra) === abs) {
          extraOwner = node.id
          break
        }
      }
    }
  }
  if (extraOwner !== undefined) {
    return { id: extraOwner, extra: true }
  }
  const project = projectForPath(abs, projects)
  if (project) {
    return { id: posixJoin(project.name, posixRelative(project.src, abs)), extra: false }
  }
  return { id: posixRelative(srcDir, abs), extra: false }
}

export interface WatchTarget {
  paths: string[]
  srcDir: string
  graph: ModuleGraph
  projects?: SubProject[]
  reloadFiles?: string[]
  outputDir?: string
}

/**
 * close() 的契约：
 * - 从 tick 外部调用时，等待正在进行的 onTick / onConfigChange 结束，然后不再调度。
 *   close 返回之后不会再写盘，也不会再调用这两个回调。
 * - 从 onTick / onConfigChange 内部调用时不能等待当前 tick，否则死锁。
 *   这次调用只阻止后续 tick；当前回调剩下的语句仍会跑完。不要在 await close() 之后继续写盘。
 * - tick 的拒绝会交给 onError，不会变成未处理的 rejection。
 */
export async function startWatch(input: WatchTarget & {
  onTick: (batch: { changedIds: string[]; deletedIds: string[]; addedRelPaths: string[] }) => Promise<void>
  onConfigChange: () => Promise<void>
  onError?: (error: unknown) => void
}): Promise<{ close(): Promise<'nested' | 'stopped'>; update(next: WatchTarget): Promise<void> }> {
  let current: WatchTarget = input
  let keepNpm = npmKeeps(current.paths)
  let watched = new Set(current.paths.map((file) => resolve(file)))
  let arming = false
  let armAt = 0
  const watcher = chokidar.watch(input.paths, {
    ignoreInitial: true,
    ignored: (filePath: string) => {
      if (basename(filePath).startsWith('.mpbuild-cfg-')) {
        return true
      }
      const abs = resolve(filePath)
      if (current.outputDir && isInside(current.outputDir, abs)) {
        return true
      }
      if (keepNpm.has(abs)) {
        return false
      }
      for (const keep of keepNpm) {
        if (keep === abs || keep.startsWith(`${abs}${sep}`)) {
          return false
        }
      }
      return /(?:^|[\\/])node_modules(?:[\\/]|$)/.test(filePath)
    },
  })

  const addedRelPaths = new Set<string>()
  const deletedIds = new Set<string>()
  const changedIds = new Set<string>()
  let configChanged = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let running = false
  let closed = false
  let watcherClosed = false
  let flushTail: Promise<void> = Promise.resolve()
  const flushStore = new AsyncLocalStorage<true>()

  const classify = (absPath: string) =>
    classifyAbs(current.graph, absPath, current.srcDir, current.projects)

  const stale = (stats?: { mtimeMs?: number }): boolean => {
    if (!arming) {
      return false
    }
    const mtime = stats?.mtimeMs ?? 0
    return mtime > 0 && mtime + 20 < armAt
  }

  const flush = (): Promise<void> => {
    if (closed || running) {
      return flushTail
    }
    running = true
    flushTail = flushStore.run(true, async () => {
      try {
        while (!closed) {
          const reload = configChanged
          const batch = {
            addedRelPaths: [...addedRelPaths],
            deletedIds: [...deletedIds],
            changedIds: [...changedIds],
          }
          addedRelPaths.clear()
          deletedIds.clear()
          changedIds.clear()
          configChanged = false
          if (reload) {
            await input.onConfigChange()
          } else if (batch.addedRelPaths.length || batch.deletedIds.length || batch.changedIds.length) {
            await input.onTick(batch)
          }
          if (closed || configChanged || addedRelPaths.size || deletedIds.size || changedIds.size) {
            continue
          }
          break
        }
      } catch (error) {
        input.onError?.(error)
      } finally {
        running = false
      }
    })
    return flushTail
  }

  const schedule = (): void => {
    if (closed) {
      return
    }
    if (timer) {
      clearTimeout(timer)
    }
    timer = setTimeout(() => {
      timer = undefined
      void flush().catch((error) => input.onError?.(error))
    }, DEBOUNCE_MS)
  }

  watcher.on('add', (filePath, stats) => {
    if (stale(stats)) {
      return
    }
    if (shouldReload(filePath, current.reloadFiles)) {
      configChanged = true
    } else {
      const { id, extra } = classify(filePath)
      if (extra) {
        changedIds.add(id)
      } else if (current.graph.nodes.has(id)) {
        deletedIds.delete(id)
        changedIds.add(id)
      } else {
        deletedIds.delete(id)
        addedRelPaths.add(id)
      }
    }
    schedule()
  })
  watcher.on('unlink', (filePath) => {
    if (shouldReload(filePath, current.reloadFiles)) {
      configChanged = true
    } else {
      const { id, extra } = classify(filePath)
      if (extra) {
        changedIds.add(id)
      } else {
        addedRelPaths.delete(id)
        changedIds.delete(id)
        deletedIds.add(id)
      }
    }
    schedule()
  })
  watcher.on('change', (filePath, stats) => {
    if (stale(stats)) {
      return
    }
    if (shouldReload(filePath, current.reloadFiles)) {
      configChanged = true
    } else {
      changedIds.add(classify(filePath).id)
    }
    schedule()
  })

  await new Promise<void>((resolveReady, reject) => {
    watcher.once('ready', () => resolveReady())
    watcher.once('error', reject)
  })

  return {
    async close() {
      const nested = flushStore.getStore() === true
      closed = true
      if (timer) {
        clearTimeout(timer)
        timer = undefined
      }
      if (!nested) {
        await flushTail
      }
      if (!watcherClosed) {
        watcherClosed = true
        await watcher.close()
      }
      return nested ? 'nested' : 'stopped'
    },
    async update(next) {
      const nextPaths = new Set(next.paths.map((file) => resolve(file)))
      const removed = [...watched].filter((file) => !nextPaths.has(file))
      const added = [...nextPaths].filter((file) => !watched.has(file))
      current = next
      keepNpm = npmKeeps(next.paths)
      watched = nextPaths
      if (removed.length === 0 && added.length === 0) {
        return
      }
      arming = true
      armAt = Date.now()
      if (removed.length > 0) {
        watcher.unwatch(removed)
      }
      if (added.length > 0) {
        watcher.add(added)
      }
      await new Promise((resolveDelay) => setTimeout(resolveDelay, 80))
      arming = false
    },
  }
}

function npmKeeps(paths: string[]): Set<string> {
  return new Set(
    paths.filter((file) => file.includes(NODE_MODULES_SEG) || file.includes('/node_modules/')).map((file) => resolve(file)),
  )
}

function isInside(root: string, file: string): boolean {
  const rel = relative(resolve(root), resolve(file))
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}
