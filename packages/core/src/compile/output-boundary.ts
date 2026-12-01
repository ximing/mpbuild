import { lstat, mkdir, open, readFile, realpath, rename, rm, stat, unlink, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { diagnostic, type Diagnostic } from '../diagnostic/index.js'

/**
 * 提交协议（进程内可恢复，不是崩溃原子）：
 * 1. 调用方先把写入、保留、删除和报告路径全部规范化，并检查真实祖先与 dev:ino。
 *    保护集含源码、配置入口、配置的本地静态依赖、图里的输入，以及本轮插件声明的输入。
 *    目录外、符号链接逃逸、父级是普通文件、物理目标冲突、输出根盖住受保护输入、
 *    报告与源码/配置/受管产物同一 inode，都在这里失败，此时还不碰输出目录。
 * 2. 输出可以在项目根里面（例如 dist），但不能等于项目根，不能包含项目根、源码根、
 *    子项目根或被引用依赖包，也不能位于这些根里面。根符号链接按物理目标和 inode 判断。
 * 3. commitOutput 把现有输出目录改名到同级备份，写出本轮完整树，再用临时文件替换报告，最后删除备份。
 *    替换报告不截断旧 inode，因此硬链接别名不会被改写。已有的合法报告可以被替换。
 * 4. 第 3 步抛错时，删掉半成品，把备份改回原位，并用同样的临时文件替换恢复报告原字节。
 *    调用方这时不能 remember()，磁盘与上一份成功的图/计划一致。
 * 5. 进程在改名和恢复之间被杀死时，可能留下备份目录或半成品。这不是本协议能保证的原子性。
 */

export interface InputProtection {
  /** 输出可以位于项目根之内，但不能等于它，也不能是它的祖先。 */
  projectRoot: string
  /** 源码根、子项目根、被引用依赖包根。输出不能等于、包含或位于其中。 */
  blockedRoots: string[]
  /** 配置和被引用输入文件。输出不能包含它们，报告不能与它们同 inode。 */
  blockedFiles: string[]
}

export interface LocatedInside {
  lexical: string
  physical: string
  rel: string
}

export async function locateInsideOutput(
  outputDir: string,
  target: string,
): Promise<{ ok: true; path: LocatedInside } | { ok: false; diagnostic: Diagnostic }> {
  const lexicalRoot = resolve(outputDir)
  const root = await physicalize(lexicalRoot)
  if (root.loop) {
    return { ok: false, diagnostic: pathError('WEGAME_OUTPUT_PATH', `${outputDir} is a symlink loop`, outputDir) }
  }
  const lexical = resolve(target)
  const lexicalRel = relative(lexicalRoot, lexical)
  if (lexicalRel.startsWith('..') || isAbsolute(lexicalRel)) {
    return {
      ok: false,
      diagnostic: pathError(
        'WEGAME_OUTPUT_ESCAPE',
        `${target} is outside the output directory`,
        target,
      ),
    }
  }
  const located = await physicalize(lexical)
  if (located.loop) {
    return {
      ok: false,
      diagnostic: pathError('WEGAME_OUTPUT_PATH', `${target} is a symlink loop`, target),
    }
  }
  if (located.blockedByFile) {
    return {
      ok: false,
      diagnostic: pathError(
        'WEGAME_OUTPUT_PATH',
        `${target} cannot be written because a parent is a file`,
        target,
      ),
    }
  }
  if (await hasSymlinkComponent(lexicalRoot, lexical)) {
    const outside = relative(root.physical, located.physical)
    const escaped = outside.startsWith('..') || isAbsolute(outside)
    return {
      ok: false,
      diagnostic: pathError(
        'WEGAME_OUTPUT_ESCAPE',
        escaped
          ? `${target} follows a symlink out of the output directory`
          : `${target} follows a symlink inside the output directory`,
        target,
      ),
    }
  }
  const rel = relative(root.physical, located.physical)
  if (rel.startsWith('..') || isAbsolute(rel) || rel.split(sep).includes('..')) {
    return {
      ok: false,
      diagnostic: pathError(
        'WEGAME_OUTPUT_ESCAPE',
        `${target} resolves outside the output directory`,
        target,
      ),
    }
  }
  return {
    ok: true,
    path: { lexical, physical: located.physical, rel: rel.split(sep).join('/') },
  }
}

/** 被引用文件若在 node_modules 里，保护整个包目录，而不是只保护那一个文件。 */
export function dependencyPackageRoot(file: string): string | undefined {
  const parts = resolve(file).split(sep)
  const index = parts.lastIndexOf('node_modules')
  if (index < 0 || index + 1 >= parts.length) {
    return undefined
  }
  const name = parts[index + 1] ?? ''
  const end = name.startsWith('@') ? index + 3 : index + 2
  if (!name || end > parts.length) {
    return undefined
  }
  return parts.slice(0, end).join(sep)
}

export function collectProtectedInputs(input: {
  rootDir: string
  srcDir: string
  configPath?: string
  projectSrcs?: readonly string[]
  referencedFiles?: readonly string[]
}): InputProtection {
  const blockedRoots = new Set<string>()
  const blockedFiles = new Set<string>()
  if (input.srcDir) {
    blockedRoots.add(resolve(input.srcDir))
  }
  for (const src of input.projectSrcs ?? []) {
    if (src) {
      blockedRoots.add(resolve(src))
    }
  }
  if (input.configPath) {
    blockedFiles.add(resolve(input.configPath))
  }
  for (const file of input.referencedFiles ?? []) {
    if (!file) {
      continue
    }
    const abs = isAbsolute(file) ? resolve(file) : resolve(input.rootDir, file)
    blockedFiles.add(abs)
    const dep = dependencyPackageRoot(abs)
    if (dep) {
      blockedRoots.add(dep)
    }
  }
  return {
    projectRoot: resolve(input.rootDir),
    blockedRoots: [...blockedRoots],
    blockedFiles: [...blockedFiles],
  }
}

/**
 * 报告必须落在输出目录和源码根之外。
 * realpath 相同不够：硬链接的 realpath 仍是自己的路径，要用 dev:ino。
 * 符号链接直接拒绝，避免写穿别名。已有的普通报告文件允许被临时文件替换。
 */
export async function inspectReportTarget(
  reportPath: string,
  outputDir: string,
  outputPhysical: ReadonlySet<string>,
  protection?: InputProtection,
): Promise<Diagnostic | undefined> {
  const lexical = resolve(reportPath)
  try {
    const info = await lstat(lexical)
    if (info.isSymbolicLink()) {
      return pathError('WEGAME_SIZE_REPORT', `${reportPath} is a symlink; refusing to write through an alias`, reportPath)
    }
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    if (code !== 'ENOENT' && code !== 'ENOTDIR') {
      throw err
    }
  }
  const located = await physicalize(lexical)
  if (located.loop) {
    return pathError('WEGAME_SIZE_REPORT', `${reportPath} is a symlink loop`, reportPath)
  }
  if (located.blockedByFile) {
    return pathError(
      'WEGAME_SIZE_REPORT',
      `${reportPath} cannot be written because a parent is a file`,
      reportPath,
    )
  }
  const root = await physicalize(resolve(outputDir))
  const rel = relative(root.physical, located.physical)
  const inside = rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
  if (inside || outputPhysical.has(located.physical)) {
    return pathError(
      'WEGAME_SIZE_REPORT',
      `${reportPath} resolves inside the output directory; write it beside the project so it is not packed`,
      reportPath,
    )
  }
  const identities = new Map<string, string>()
  const blockedReals = new Set<string>()
  const remember = async (file: string, blocked: boolean): Promise<void> => {
    const id = await identify(file)
    if (id.kind !== 'file' || id.dev === undefined || id.ino === undefined) {
      return
    }
    identities.set(`${id.dev}:${id.ino}`, id.real)
    if (blocked) {
      blockedReals.add(id.real)
    }
  }
  for (const file of protection?.blockedFiles ?? []) {
    await remember(file, true)
  }
  for (const file of outputPhysical) {
    await remember(file, false)
  }
  const reportId = await identify(located.physical)
  if (blockedReals.has(reportId.real)) {
    return pathError(
      'WEGAME_SIZE_REPORT',
      `${reportPath} is the same physical file as protected input ${reportId.real}`,
      reportPath,
    )
  }
  if (reportId.kind === 'file' && reportId.dev !== undefined && reportId.ino !== undefined) {
    const other = identities.get(`${reportId.dev}:${reportId.ino}`)
    if (other && other !== reportId.real) {
      return pathError(
        'WEGAME_SIZE_REPORT',
        `${reportPath} is the same physical file as ${other}`,
        reportPath,
      )
    }
  }
  for (const blocked of protection?.blockedRoots ?? []) {
    const id = await identify(blocked)
    if (id.kind === 'dir' && containsPath(id.real, reportId.real)) {
      return pathError(
        'WEGAME_SIZE_REPORT',
        `${reportPath} is inside protected input ${id.real}`,
        reportPath,
      )
    }
  }
  return undefined
}

/** 输出根会整目录换掉。等于或盖住受保护输入、或位于源码/依赖根之内时，提交前拒绝。 */
export async function inspectOutputRoot(
  outputDir: string,
  protection: InputProtection,
): Promise<Diagnostic | undefined> {
  const located = await physicalize(resolve(outputDir))
  if (located.loop) {
    return pathError('WEGAME_OUTPUT_ROOT', `${outputDir} is a symlink loop`, outputDir)
  }
  if (located.blockedByFile) {
    return pathError('WEGAME_OUTPUT_ROOT', `${outputDir} cannot be replaced because a parent is a file`, outputDir)
  }
  const output = await identify(located.physical)
  const project = await identify(protection.projectRoot)
  if (project.kind === 'dir' && (sameIdentity(output, project) || containsPath(output.real, project.real))) {
    return pathError(
      'WEGAME_OUTPUT_ROOT',
      `${outputDir} is or contains the project root ${project.real}`,
      outputDir,
    )
  }
  for (const blocked of protection.blockedRoots) {
    const id = await identify(blocked)
    if (id.kind !== 'dir' && id.kind !== 'missing') {
      continue
    }
    if (sameIdentity(output, id) || containsPath(output.real, id.real) || containsPath(id.real, output.real)) {
      return pathError(
        'WEGAME_OUTPUT_ROOT',
        `${outputDir} overlaps protected input ${id.real}`,
        outputDir,
      )
    }
  }
  for (const blocked of protection.blockedFiles) {
    const id = await identify(blocked)
    if (id.kind === 'missing') {
      continue
    }
    if (containsPath(output.real, id.real)) {
      return pathError(
        'WEGAME_OUTPUT_ROOT',
        `${outputDir} contains protected input ${id.real}`,
        outputDir,
      )
    }
  }
  return undefined
}

export async function outputPhysicalRoot(outputDir: string): Promise<string> {
  return (await physicalize(resolve(outputDir))).physical
}

export async function commitOutput(input: {
  outputDir: string
  files: Array<{ rel: string; content: Buffer }>
  reportPath?: string
  reportText?: string
}): Promise<void> {
  const root = await commitRoot(input.outputDir)
  const backup = join(dirname(root), `.${basename(root)}.mpbuild-backup-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`)
  let moved = false
  let created = false
  let reportWritten = false
  let reportExisted = false
  let reportPrev: Buffer | undefined
  if (input.reportPath) {
    try {
      reportPrev = await readFile(input.reportPath)
      reportExisted = true
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw err
      }
    }
  }
  try {
    try {
      await lstat(root)
      await rename(root, backup)
      moved = true
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw err
      }
    }
    await mkdir(root, { recursive: true })
    created = true
    for (const file of input.files) {
      if (file.rel === '' || file.rel.startsWith('..') || file.rel.startsWith('/') || file.rel.includes('..')) {
        throw new Error(`refusing to write unsafe relative path ${file.rel}`)
      }
      const dest = join(root, file.rel)
      await mkdir(dirname(dest), { recursive: true })
      const handle = await open(dest, 'wx')
      try {
        await handle.writeFile(file.content)
      } finally {
        await handle.close()
      }
    }
    if (input.reportPath && input.reportText !== undefined) {
      await mkdir(dirname(input.reportPath), { recursive: true })
      await replaceFile(input.reportPath, input.reportText)
      reportWritten = true
    }
    if (moved) {
      await rm(backup, { recursive: true, force: true })
      moved = false
    }
  } catch (err) {
    await rollback(root, backup, moved, created, input.reportPath, reportExisted, reportPrev, reportWritten)
    throw err
  }
}

async function rollback(
  root: string,
  backup: string,
  moved: boolean,
  created: boolean,
  reportPath: string | undefined,
  reportExisted: boolean,
  reportPrev: Buffer | undefined,
  reportWritten: boolean,
): Promise<void> {
  if (created || moved) {
    await rm(root, { recursive: true, force: true }).catch(() => undefined)
  }
  if (moved) {
    await rename(backup, root)
  }
  if (!reportPath || !reportWritten) {
    return
  }
  if (reportExisted && reportPrev) {
    await mkdir(dirname(reportPath), { recursive: true })
    await replaceFile(reportPath, reportPrev)
    return
  }
  await unlink(reportPath).catch(() => undefined)
}

/** 先独占创建临时文件再改名，避免截断已有 inode。 */
async function replaceFile(file: string, content: string | Buffer): Promise<void> {
  const tmp = join(
    dirname(file),
    `.${basename(file)}.mpbuild-tmp-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`,
  )
  const handle = await open(tmp, 'wx')
  try {
    await handle.writeFile(content)
  } finally {
    await handle.close()
  }
  try {
    await rename(tmp, file)
  } catch (err) {
    await unlink(tmp).catch(() => undefined)
    throw err
  }
}

interface Identity {
  real: string
  dev?: number
  ino?: number
  kind: 'file' | 'dir' | 'missing' | 'other'
}

async function identify(abs: string): Promise<Identity> {
  const lexical = resolve(abs)
  try {
    const info = await stat(lexical)
    let real = lexical
    try {
      real = await realpath(lexical)
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw err
      }
    }
    return {
      real,
      dev: info.dev,
      ino: info.ino,
      kind: info.isFile() ? 'file' : info.isDirectory() ? 'dir' : 'other',
    }
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code
    if (code === 'ENOENT' || code === 'ENOTDIR') {
      return { real: lexical, kind: 'missing' }
    }
    throw err
  }
}

function containsPath(root: string, target: string): boolean {
  const rel = relative(root, target)
  return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))
}

function sameIdentity(left: Identity, right: Identity): boolean {
  return (
    left.dev !== undefined &&
    right.dev !== undefined &&
    left.ino !== undefined &&
    right.ino !== undefined &&
    left.dev === right.dev &&
    left.ino === right.ino
  )
}

async function commitRoot(outputDir: string): Promise<string> {
  const lexical = resolve(outputDir)
  try {
    const info = await lstat(lexical)
    if (info.isSymbolicLink()) {
      return await realpath(lexical)
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      throw err
    }
  }
  return lexical
}

async function physicalize(abs: string): Promise<{ physical: string; loop: boolean; blockedByFile: boolean }> {
  const { path: existing, suffix } = await existingPrefix(abs)
  let realExisting: string
  try {
    realExisting = await realpath(existing)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ELOOP') {
      return { physical: existing, loop: true, blockedByFile: false }
    }
    throw err
  }
  if (suffix.length > 0) {
    let followed
    try {
      followed = await stat(realExisting)
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ELOOP') {
        return { physical: existing, loop: true, blockedByFile: false }
      }
      throw err
    }
    if (!followed.isDirectory()) {
      return { physical: join(realExisting, ...suffix), loop: false, blockedByFile: true }
    }
  }
  return {
    physical: suffix.length > 0 ? join(realExisting, ...suffix) : realExisting,
    loop: false,
    blockedByFile: false,
  }
}

async function existingPrefix(abs: string): Promise<{ path: string; suffix: string[] }> {
  const missing: string[] = []
  let current = resolve(abs)
  for (;;) {
    try {
      await lstat(current)
      return { path: current, suffix: missing }
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code
      if (code !== 'ENOENT' && code !== 'ENOTDIR') {
        throw err
      }
      const parent = dirname(current)
      if (parent === current) {
        throw err
      }
      missing.unshift(basename(current))
      current = parent
    }
  }
}

async function hasSymlinkComponent(root: string, abs: string): Promise<boolean> {
  const rel = relative(root, abs)
  if (rel.startsWith('..') || isAbsolute(rel)) {
    return false
  }
  let current = root
  for (const part of rel.split(sep).filter(Boolean)) {
    current = join(current, part)
    try {
      const info = await lstat(current)
      if (info.isSymbolicLink()) {
        return true
      }
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        return false
      }
      throw err
    }
  }
  return false
}

function pathError(code: string, message: string, file: string): Diagnostic {
  return diagnostic({
    code,
    severity: 'error',
    message: `${code}: ${message}`,
    file,
  })
}
