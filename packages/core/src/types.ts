import type { Diagnostic } from './diagnostic/index.js'

/** 公开模块 kind。禁止把微信后缀做成判别联合。 */
export type AbstractKind =
  | 'script'
  | 'json'
  | 'template'
  | 'style'
  | 'script-module'
  | 'asset'

/** 边类型是开放字符串。core 内置常量，analyze 对未知边默认参与归属闭包。 */
export type EdgeKind = string

export const EdgeKinds = {
  import: 'import',
  require: 'require',
  dynamicImport: 'dynamic-import',
  usingComponent: 'usingComponent',
  templateImport: 'template-import',
  templateInclude: 'template-include',
  scriptModule: 'script-module',
  styleImport: 'style-import',
  styleUrl: 'style-url',
  pageSuite: 'page-suite',
  componentSuite: 'component-suite',
  jsonPath: 'json-path',
  /** 小游戏：脚本引用的 JSON 数据模块，输出为 CJS 包装而不是平台 JSON。 */
  jsonModule: 'json-module',
} as const

/** 小游戏执行域。开放数据域和 Worker 与上传包是两维，不要用 owner 表示。 */
export type ExecutionDomain = 'main' | 'open-data' | 'worker'

export type PackageKind = 'main' | 'normal' | 'independent' | 'worker'

export type PackageRootType = 'directory' | 'file'

export interface Module {
  id: string
  kind: AbstractKind
  /** 虚模块可为空字符串 */
  sourcePath: string
  virtual?: boolean
  pageType?: 'app' | 'page' | 'component'
  /** analyze 之后；'shared' 是保留注解，禁止分包 root 取名 shared */
  owner: 'main' | string
  /** 小游戏执行域。weapp 不填。 */
  domain?: ExecutionDomain
  /** load + ifdef 之后、transform 之前的字节 */
  hash: string
  extraWatchFiles?: string[]
  meta: Record<string, unknown>
}

export interface Edge {
  from: string
  to: string
  kind: EdgeKind
  raw: string
  loc?: { line: number; column: number }
  /** JSON pointer 或模板属性定位，供 rewrite 使用，避免 switch(kind) */
  rewritePath?: string
  external?: boolean
  /** 默认 true；false 则染色时忽略 */
  affectsOwnership?: boolean
  meta: Record<string, unknown>
}

export interface PackageInfo {
  /** 空字符串表示 main */
  root: string
  independent?: boolean
  /** 稳定 id。main 为 `main`。weapp 可省略。 */
  id?: string
  /** game.json 里的 name。 */
  name?: string
  kind?: PackageKind
  rootType?: PackageRootType
  domain?: ExecutionDomain
  /** 上传归包。开放域默认 main；Worker 专用分包为 worker。 */
  upload?: string
}

export interface ModuleGraph {
  entries: string[]
  nodes: Map<string, Module>
  edges: Edge[]
  packages: PackageInfo[]
}

export interface Placement {
  moduleId: string
  destPath: string
  /** 上传包 id。main 或分包 root。 */
  package: 'main' | string
  domain?: ExecutionDomain
  /** 闭包 id。shared 不是闭包。weapp 可省略，此时与 package 相同。 */
  closure?: string
}

export interface Rewrite {
  from: string
  raw: string
  destSpecifier: string
  placementPackage: 'main' | string
  rewritePath?: string
}

export interface OutputPlan {
  placements: Placement[]
  rewrites: Rewrite[]
}

export interface TargetAdapter {
  id: string
  ifdefToken: string
  suite: Record<'script' | 'json' | 'template' | 'style' | 'scriptModule', AbstractKind>
  sourceExts: Record<AbstractKind, string[]>
  emitExt: Record<AbstractKind, string>
  templateTags: Array<{ tag: string; attr: string; edge: EdgeKind }>
  jsonPathFields: Array<{
    path: string
    edge: EdgeKind
    value: 'path' | 'path-or-true' | 'name-or-path'
  }>
  projectConfigFile: string
  appJson: { pages: string; subPackages: string }
  npmPackageFields: string[]
  sizeLimits: { mainKb: number; subKb: number; totalKb?: number }
  npmCompat: 'weapp' | 'none'
  externalSpecifiers: RegExp
  independentEdge: 'error' | 'warning' | 'ignore'
}

export interface PluginLoadContext {
  adapter: TargetAdapter
  kind: AbstractKind
  sourcePath: string
  code: string
  addWatchFile(path: string): void
  warn(d: { code: string; severity: 'error' | 'warning'; message: string; file?: string }): void
  error(d: { code: string; severity: 'error' | 'warning'; message: string; file?: string }): void
}

export interface PluginGenerateContext {
  adapter: TargetAdapter
  /**
   * 真实输出目录。wegame 在提交前调用 generate，因此这里仍是上一轮已提交的树；
   * 本轮字节用 readStagedFile。weapp 仍在写出之后调用 generate，读 outputDir 就是本轮。
   */
  outputDir?: string
  rootDir?: string
  srcDir?: string
  graph?: ModuleGraph
  plan?: OutputPlan
  addWatchFile?(path: string): void
  warn?(d: Diagnostic): void
  /**
   * 读取本轮已暂存产物的副本。路径相对 outputDir，或输出目录内的绝对路径。
   * 还没暂存则是 undefined。修改返回的 Buffer 不会改变即将提交的字节。
   */
  readStagedFile?(path: string): Buffer | undefined
  /** 本轮到目前为止暂存的相对路径，含更早插件写入。 */
  listStagedFiles?(): string[]
}

export interface Plugin {
  name: string
  load?(id: string, ctx: PluginLoadContext): string | void | Promise<string | void>
  generate?(
    file: { destPath: string; content: string | Buffer; moduleId?: string },
    ctx: PluginGenerateContext,
  ): PluginGenerateResult | Promise<PluginGenerateResult>
}

/** preserve：文件已存在且本轮继续保留，不能因为没返回 content 就删除。 */
export type PluginGenerateFile = {
  destPath: string
  content?: string | Buffer
  preserve?: boolean
  moduleId?: string
}

export type PluginGenerateResult = PluginGenerateFile | PluginGenerateFile[] | void
