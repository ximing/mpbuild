import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { diagnostic, type Diagnostic } from '../diagnostic/index.js'
import { getTargetAdapter } from '../target/index.js'
import type { Plugin, TargetAdapter } from '../types.js'
import { loadAppEntry } from './entry.js'
import {
  bindConfigGeneration,
  commitConfigGeneration,
  discardConfigGeneration,
  importConfigModule,
  moveConfigGeneration,
  releaseBoundGeneration,
} from './deps.js'
import { userConfigSchema, type AliasValue, type ResolvedConfig } from './schema.js'

export const CONFIG_NAMES = [
  'mpbuild.config.ts',
  'mpbuild.config.mts',
  'mpbuild.config.js',
  'mpbuild.config.mjs',
] as const

export function defineConfig<T>(config: T): T {
  return config
}

function resolveTarget(target: string | TargetAdapter): TargetAdapter {
  return typeof target === 'string' ? getTargetAdapter(target) : target
}

function isTsConfigPath(file: string): boolean {
  return file.endsWith('.ts') || file.endsWith('.mts')
}

/** leftover .ts 且生产 Node 不能 import 时跳过；SyntaxError 不跳。 */
function isUnknownConfigExtension(err: unknown): boolean {
  const code =
    err && typeof err === 'object' && 'code' in err ? String((err as { code: unknown }).code) : ''
  if (code === 'ERR_UNKNOWN_FILE_EXTENSION' || code === 'ERR_UNKNOWN_EXTENSION') {
    return true
  }
  const message = err instanceof Error ? err.message : String(err)
  return /unknown file extension/i.test(message)
}

export async function loadConfig(rootDir: string): Promise<ResolvedConfig> {
  const existing = CONFIG_NAMES.map((name) => join(rootDir, name)).filter((file) => existsSync(file))
  if (existing.length === 0) {
    if (existsSync(join(rootDir, 'mpb.config.js'))) {
      throw Object.assign(new Error('LEGACY_CONFIG: use mpbuild.config.js instead of mpb.config.js'), {
        code: 'LEGACY_CONFIG',
      })
    }
    throw Object.assign(new Error(`CONFIG_NOT_FOUND: no mpbuild.config in ${rootDir}`), {
      code: 'CONFIG_NOT_FOUND',
    })
  }

  const loadWarnings: Diagnostic[] = []
  let imported: { default?: unknown } | undefined
  let configPath: string | undefined
  let configDeps: string[] = []
  let generationId: string | undefined
  for (const file of existing) {
    try {
      const loaded = await importConfigModule(rootDir, file)
      imported = loaded.module
      configPath = file
      configDeps = loaded.deps
      generationId = loaded.generationId
      if (loaded.untracked) {
        loadWarnings.push(
          diagnostic({
            code: 'CONFIG_DEPS_UNTRACKED',
            severity: 'warning',
            message: `CONFIG_DEPS_UNTRACKED: could not parse ${file}; its static local imports were not all recorded`,
            file,
          }),
        )
      }
      break
    } catch (err) {
      if (isTsConfigPath(file) && isUnknownConfigExtension(err)) {
        loadWarnings.push(
          diagnostic({
            code: 'CONFIG_TS_SKIPPED',
            severity: 'warning',
            message: `CONFIG_TS_SKIPPED: cannot import ${file}; trying next mpbuild.config.*`,
            file,
          }),
        )
        continue
      }
      throw err
    }
  }
  if (!imported || !configPath || !generationId) {
    throw Object.assign(
      new Error(`CONFIG_TS_SKIPPED: cannot load TypeScript config and no js/mjs fallback in ${rootDir}`),
      { code: 'CONFIG_TS_SKIPPED' },
    )
  }

  try {
    const parsed = userConfigSchema.parse(imported.default ?? imported)
    const target = resolveTarget(parsed.target)
    if (target.id !== 'wegame' && parsed.entry === undefined) {
      throw Object.assign(new Error('CONFIG_INVALID: entry is required'), { code: 'CONFIG_INVALID' })
    }
    const appEntry = parsed.entry === undefined ? {} : await loadAppEntry(rootDir, parsed.entry)
    const config: ResolvedConfig = {
      rootDir,
      src: parsed.src,
      target,
      platform: parsed.platform,
      entry: parsed.entry,
      output: parsed.output,
      resolve: {
        alias: parsed.resolve.alias as Record<string, AliasValue>,
        extensions: { ...target.sourceExts, ...parsed.resolve.extensions },
      },
      compile: parsed.compile,
      subPackage: parsed.subPackage,
      projects: parsed.projects,
      ifdef: parsed.ifdef,
      appEntry,
      configPath,
      configDeps,
      plugins: Array.isArray(parsed.plugins) ? (parsed.plugins as Plugin[]) : undefined,
      ...(parsed.game ? { game: parsed.game } : {}),
      loadWarnings,
    }
    const committed = generationId
    generationId = undefined
    commitConfigGeneration(committed)
    bindConfigGeneration(config, committed)
    return config
  } catch (err) {
    if (generationId) {
      discardConfigGeneration(generationId)
    }
    throw err
  }
}

/**
 * 释放这个配置对象自己的代次。同一入口后来的成功加载已经退役过的对象再释放是空操作。
 * 只有 configPath、没有代次绑定的对象不会删除任何文件。
 * 同一入口同时只有一个活动代次；复制配置对象不会复制释放身份。
 * 本进程 exit 会删掉还登记着的文件。不扫描目录，也不回收别的进程或崩溃残留。
 */
export function releaseConfig(config: object): void {
  releaseBoundGeneration(config)
}

/**
 * 原地刷新 current（compiler 闭包的同一对象）。
 * 新代次的身份从临时对象移过来；不用对象展开，展开留不住代次绑定。
 * 加载失败时 current 仍持有原来的活动代次。
 */
export async function reloadConfig(current: ResolvedConfig): Promise<ResolvedConfig> {
  const next = await loadConfig(current.rootDir)
  Object.assign(current, next)
  moveConfigGeneration(next, current)
  return current
}
