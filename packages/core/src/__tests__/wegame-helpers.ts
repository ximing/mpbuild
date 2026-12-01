import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { createCompiler, wegameAdapter } from '../index'
import type { ResolvedConfig } from '../index'

export async function writeTree(rootDir: string, files: Record<string, string | Buffer>): Promise<void> {
  for (const [rel, content] of Object.entries(files)) {
    const abs = join(rootDir, rel)
    await mkdir(dirname(abs), { recursive: true })
    await writeFile(abs, content)
  }
}

export async function tempProject(files: Record<string, string | Buffer>): Promise<string> {
  const rootDir = await mkdtemp(join(tmpdir(), 'mpbuild-wegame-'))
  await writeTree(rootDir, files)
  return rootDir
}

export function wegameConfig(rootDir: string, patch?: Partial<ResolvedConfig>): ResolvedConfig {
  return {
    rootDir,
    src: 'src',
    target: wegameAdapter,
    platform: 'wx',
    entry: undefined,
    output: { dir: 'dist', npm: 'npm', clean: true, componentRelative: true },
    resolve: { alias: {}, extensions: wegameAdapter.sourceExts },
    compile: {
      js: { target: 'es2018', module: 'commonjs' },
      css: { lightningcss: true },
      minify: false,
    },
    subPackage: { shared: 'main' },
    projects: [],
    ifdef: { tokens: {}, blockcode: true },
    appEntry: {},
    configPath: '',
    ...patch,
  }
}

export function gameJson(data: Record<string, unknown>): string {
  return `${JSON.stringify(data, null, 2)}\n`
}

export async function buildWegame(rootDir: string, patch?: Partial<ResolvedConfig>) {
  return createCompiler(wegameConfig(rootDir, patch)).run()
}
