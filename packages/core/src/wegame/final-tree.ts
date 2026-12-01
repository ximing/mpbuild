import { lstat, readdir, readFile, stat } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { locateInsideOutput } from '../compile/output-boundary.js'
import type { StagedFile } from '../compile/emit.js'
import { diagnostic, type Diagnostic } from '../diagnostic/index.js'

export interface FinalFile {
  rel: string
  physical: string
  content: Buffer
}

/**
 * files 是本轮最终树，用来校验和计量，包括读回来的未管理文件。
 * ownedRels 只包含编译器这次写出的路径。未管理文件被读出再写回也不会变成可删除产物。
 * clean 时保留 preserve 的嵌套文件；非 clean 时留下未管理文件，并去掉上一轮真正撤销的受管产物。
 * 目录外的写入是错误，不会变成“排除出体积报告但仍写盘”。
 */
export async function assembleFinalTree(input: {
  outputDir: string
  clean: boolean
  writes: StagedFile[]
  preservePaths: Iterable<string>
  preserveNames: string[]
  previousDests: Iterable<string>
}): Promise<{ files: FinalFile[]; ownedRels: string[]; diagnostics: Diagnostic[] }> {
  const diagnostics: Diagnostic[] = []
  const files = new Map<string, FinalFile>()
  const writeRels = new Set<string>()
  const preserveRels = new Set<string>()
  const physicalOwners = new Map<string, string>()

  const claim = (rel: string, physical: string, content: Buffer, replace: boolean): void => {
    const owner = physicalOwners.get(physical)
    if (owner && owner !== rel) {
      diagnostics.push(
        diagnostic({
          code: 'WEGAME_OUTPUT_CONFLICT',
          severity: 'error',
          message: `WEGAME_OUTPUT_CONFLICT: ${rel} and ${owner} are the same physical file`,
          file: rel,
        }),
      )
      return
    }
    physicalOwners.set(physical, rel)
    if (!replace && files.has(rel)) {
      return
    }
    files.set(rel, { rel, physical, content })
  }

  for (const file of input.writes) {
    const located = await locateInsideOutput(input.outputDir, file.destPath)
    if (!located.ok) {
      diagnostics.push(located.diagnostic)
      continue
    }
    writeRels.add(located.path.rel)
    claim(located.path.rel, located.path.physical, file.content, true)
  }

  for (const preserve of input.preservePaths) {
    const located = await locateInsideOutput(input.outputDir, preserve)
    if (!located.ok) {
      diagnostics.push(located.diagnostic)
      continue
    }
    preserveRels.add(located.path.rel)
    if (writeRels.has(located.path.rel)) {
      continue
    }
    const content = await readIfFile(located.path.lexical)
    if (content) {
      claim(located.path.rel, located.path.physical, content, false)
    }
  }

  if (!input.clean) {
    const stale = new Set<string>()
    for (const prev of input.previousDests) {
      const located = await locateInsideOutput(input.outputDir, prev)
      if (!located.ok) {
        continue
      }
      const kept =
        writeRels.has(located.path.rel) ||
        preserveRels.has(located.path.rel) ||
        input.preserveNames.some((name) => basename(name) === basename(located.path.rel))
      if (!kept) {
        stale.add(located.path.rel)
      }
    }
    const walked = await walkOutput(input.outputDir, input.outputDir)
    diagnostics.push(...walked.diagnostics)
    for (const disk of walked.files) {
      if (stale.has(disk.rel) || files.has(disk.rel)) {
        continue
      }
      claim(disk.rel, disk.physical, disk.content, false)
    }
  }

  const inodes = new Map<string, string>()
  for (const file of files.values()) {
    let info
    try {
      info = await stat(file.physical)
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        continue
      }
      throw err
    }
    if (!info.isFile()) {
      continue
    }
    const key = `${info.dev}:${info.ino}`
    const other = inodes.get(key)
    if (other && other !== file.rel) {
      diagnostics.push(
        diagnostic({
          code: 'WEGAME_OUTPUT_CONFLICT',
          severity: 'error',
          message: `WEGAME_OUTPUT_CONFLICT: ${file.rel} and ${other} are the same physical file`,
          file: file.rel,
        }),
      )
      continue
    }
    inodes.set(key, file.rel)
  }

  return { files: [...files.values()], ownedRels: [...writeRels], diagnostics }
}

async function readIfFile(file: string): Promise<Buffer | undefined> {
  try {
    const info = await lstat(file)
    if (info.isSymbolicLink() || !info.isFile()) {
      return undefined
    }
    return await readFile(file)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return undefined
    }
    throw err
  }
}

async function walkOutput(
  outputDir: string,
  dir: string,
): Promise<{ files: FinalFile[]; diagnostics: Diagnostic[] }> {
  const diagnostics: Diagnostic[] = []
  const files: FinalFile[] = []
  let names: string[]
  try {
    names = await readdir(dir)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return { files, diagnostics }
    }
    throw err
  }
  for (const name of names) {
    const abs = join(dir, name)
    const info = await lstat(abs)
    if (info.isSymbolicLink()) {
      diagnostics.push(
        diagnostic({
          code: 'WEGAME_OUTPUT_ESCAPE',
          severity: 'error',
          message: `WEGAME_OUTPUT_ESCAPE: ${abs} is a symlink in the output directory`,
          file: abs,
        }),
      )
      continue
    }
    if (info.isDirectory()) {
      const nested = await walkOutput(outputDir, abs)
      diagnostics.push(...nested.diagnostics)
      files.push(...nested.files)
      continue
    }
    if (!info.isFile()) {
      continue
    }
    const located = await locateInsideOutput(outputDir, abs)
    if (!located.ok) {
      diagnostics.push(located.diagnostic)
      continue
    }
    files.push({
      rel: located.path.rel,
      physical: located.path.physical,
      content: await readFile(abs),
    })
  }
  return { files, diagnostics }
}
