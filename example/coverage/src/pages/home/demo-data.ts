export type TabId = 'features' | 'packages' | 'commands'
export type CategoryId = 'all' | 'compile' | 'component' | 'project'

export interface Feature {
  id: string
  category: Exclude<CategoryId, 'all'>
  mark: string
  title: string
  summary: string
  detail: string
  result: string
  code: string
  output: string
  action?: 'dynamic'
  demo?: 'badge' | 'generic' | 'template'
}

export interface PipelineStep {
  label: string
  file: string
  description: string
}

export interface PackageDemo {
  root: string
  kind: string
  title: string
  description: string
  output: string
  path: string
}

export interface CommandDemo {
  id: string
  title: string
  cwd: string
  command: string
  description: string
}

export const pipeline: PipelineStep[] = [
  { label: '源码', file: 'src/**/*.ts', description: 'TypeScript、WXML、WXSS 与静态资源进入同一次构建。' },
  { label: '建图', file: 'Module Graph', description: '沿着 import、组件与模板引用，建立完整的依赖关系。' },
  { label: '计划', file: 'Output Plan', description: '确定主包、普通分包、独立分包和 shared 模块的归属。' },
  { label: '产物', file: 'dist/', description: '完成 SWC 与 CSS 变换，再把确定的文件计划写入磁盘。' },
]

export const categories: Array<{ id: CategoryId; label: string }> = [
  { id: 'all', label: '全部' },
  { id: 'compile', label: '语言与编译' },
  { id: 'component', label: '组件与模板' },
  { id: 'project', label: '工程化' },
]

export const packages: PackageDemo[] = [
  {
    root: '@extra',
    kind: '主包 · 子仓库',
    title: '独立源码目录',
    description: '通过 projects 接入另一个源码树，并用 @extra 别名生成主包页面。',
    output: '@extra/pages/x/helper.js',
    path: '/pages/extra/index',
  },
  {
    root: 'pkg-a',
    kind: '普通分包',
    title: '共享模块归属 A',
    description: '读取与 pkg-b 相同的 shared.ts，构建后各自保留一份模块副本。',
    output: 'pkg-a/utils/shared.js',
    path: '/pkg-a/index',
  },
  {
    root: 'pkg-b',
    kind: '普通分包',
    title: '共享模块归属 B',
    description: '进入页面即可验证 duplicate 策略，不需要手动维护分包依赖。',
    output: 'pkg-b/utils/shared.js',
    path: '/pkg-b/index',
  },
  {
    root: 'pkg-ind',
    kind: '独立分包',
    title: '独立运行边界',
    description: '只引用自己的 local.ts，不依赖主包代码，适合独立启动。',
    output: 'pkg-ind/local.js',
    path: '/pkg-ind/index',
  },
]

export const commands: CommandDemo[] = [
  {
    id: 'toolchain',
    title: '准备编译器',
    cwd: '仓库根目录',
    command: 'pnpm build',
    description: '先构建 @mpbuild/core 和 @mpbuild/cli。',
  },
  {
    id: 'install',
    title: '安装示例依赖',
    cwd: 'example/coverage',
    command: 'npm install --ignore-scripts --package-lock=false',
    description: '安装本地 npm 示例依赖、TypeScript 和微信类型。',
  },
  {
    id: 'typecheck',
    title: '检查 TypeScript',
    cwd: 'example/coverage',
    command: 'npm run typecheck',
    description: '对主源码和 @extra 子仓库执行 strict 类型检查。',
  },
  {
    id: 'build',
    title: '完整构建',
    cwd: 'example/coverage',
    command: 'node ../../packages/cli/bin/mpb.js build',
    description: '生成可直接导入微信开发者工具的 dist/。',
  },
  {
    id: 'dev',
    title: '增量开发',
    cwd: 'example/coverage',
    command: 'node ../../packages/cli/bin/mpb.js dev',
    description: '首次构建后进入 watch，只处理发生变化的图节点。',
  },
  {
    id: 'minify',
    title: '压缩产物',
    cwd: 'example/coverage',
    command: 'node ../../packages/cli/bin/mpb.js build --minify',
    description: '覆盖 compile.minify，对比压缩前后的 JS 体积。',
  },
  {
    id: 'no-cache',
    title: '绕过磁盘缓存',
    cwd: 'example/coverage',
    command: 'node ../../packages/cli/bin/mpb.js build --no-cache',
    description: '需要验证冷构建时，跳过磁盘变换缓存。',
  },
  {
    id: 'analyze',
    title: '分析图与产物计划',
    cwd: 'example/coverage',
    command: 'node ../../packages/cli/bin/mpb.js analyze',
    description: '写出 dist/mpbuild-analyze.json，检查 owner 和 placements。',
  },
  {
    id: 'inspect',
    title: '逐节点检查依赖图',
    cwd: 'example/coverage',
    command: 'node ../../packages/cli/bin/mpb.js inspect graph',
    description: '在终端打印每个节点的 id、owner 和出边。',
  },
]

interface RuntimeResults {
  coverageMark: number
  platformA: string
  aliasMod: string
  npmValue: string
  npmMarker: string
}

export function createFeatures(results: RuntimeResults): Feature[] {
  return [
    {
      id: 'typescript',
      category: 'compile',
      mark: 'TS',
      title: 'TypeScript 编译',
      summary: '类型只留在源码，运行产物保持轻量。',
      detail: '这个值来自 coverage-mark.ts。SWC 负责移除类型并输出小程序可执行的 JavaScript。',
      result: `coverageMark = ${results.coverageMark}`,
      code: 'export const coverageMark: number = 7',
      output: 'dist/pages/home/coverage-mark.js',
    },
    {
      id: 'platform',
      category: 'compile',
      mark: 'WX',
      title: '平台多态与条件编译',
      summary: '按 wx 选择文件，同时移除其他平台代码。',
      detail: 'index.wx.ts 覆盖 index.ts，a.wx.ts 覆盖 a.ts；WXML 与 JS 中的 mt 分支不会进入当前产物。',
      result: results.platformA,
      code: "const platformA = require('/utils/a')\n// @ifdef wx\nconsole.log('wx-on')\n// @endif",
      output: 'utils/a.wx.js · wx-on · wx-tpl',
    },
    {
      id: 'dynamic',
      category: 'compile',
      mark: 'import',
      title: '动态 import',
      summary: '点击后再加载模块，并读取真实返回值。',
      detail: 'dyn.ts 是独立图节点。点击按钮才会执行加载，结果会同步到这张卡片。',
      result: '尚未加载',
      code: "const module = await import('./dyn')\nconsole.log(module.default)",
      output: 'dist/pages/home/dyn.js',
      action: 'dynamic',
    },
    {
      id: 'styles',
      category: 'compile',
      mark: 'SCSS',
      title: 'SCSS 与 CSS 变换',
      summary: '变量、嵌套和 mixin 在写盘前完成转换。',
      detail: '当前页面的样式由 legacyScss 处理，reset-border mixin 会展开成 margin 和 padding。',
      result: '@include 已展开',
      code: "@import '../../wxss/mixin.wxss';\n.home {\n  @include reset-border;\n}",
      output: 'dist/pages/home/index.wxss',
    },
    {
      id: 'components',
      category: 'component',
      mark: '<C>',
      title: '自定义组件',
      summary: 'properties 驱动视图，事件把状态传回页面。',
      detail: '点击徽标可在 info、success、warning 三种状态间切换。页面持有状态，组件通过 change 事件请求更新。',
      result: '点击徽标试一试',
      code: "<badge\n  label=\"构建状态\"\n  value=\"通过\"\n  tone=\"{{badgeTone}}\"\n  bind:change=\"onBadgeChange\"\n/>",
      output: 'components/badge/index.ts',
      demo: 'badge',
    },
    {
      id: 'generics',
      category: 'component',
      mark: '<G>',
      title: '抽象组件',
      summary: '页面声明插槽类型，默认实现可以替换。',
      detail: '下面的 item 来自 componentGenerics。点击选项会触发 select 事件并更新选中状态。',
      result: '默认实现 · generic-item',
      code: '<item\n  label="默认抽象组件"\n  bind:select="onGenericSelect"\n/>',
      output: 'components/generic-item/index.ts',
      demo: 'generic',
    },
    {
      id: 'templates',
      category: 'component',
      mark: 'WXS',
      title: '模板、include 与 WXS',
      summary: '复用视图片段，在视图层格式化数据。',
      detail: 'import 引入命名模板，include 复用静态片段，WXS 把 marker 转成适合展示的标签。',
      result: 'tpl-marker · part-marker',
      code: '<import src="./tpl.wxml"/>\n<include src="./part.wxml"/>\n<wxs src="./home.wxs" module="m"/>',
      output: 'home.wxs · tpl.wxml · part.wxml',
      demo: 'template',
    },
    {
      id: 'dependencies',
      category: 'project',
      mark: '@',
      title: '路径别名与 npm 依赖',
      summary: '源码别名和 file: 包进入同一张模块图。',
      detail: 'aliasMod 来自 @utils/alias-mod；npmValue 由 cov-id 的真实函数返回，marker 则来自它的静态属性。',
      result: `${results.aliasMod} · ${results.npmValue}`,
      code: "import aliasMod from '@utils/alias-mod'\nconst covId = require<typeof import('cov-id')>('cov-id')\n\ncovId('npm-ready')",
      output: `${results.npmMarker} · dist/npm/cov-id/index.js`,
    },
    {
      id: 'router',
      category: 'project',
      mark: 'entry',
      title: 'Router 生成 app.json',
      summary: '页面与分包关系集中声明，无需维护 src/app.json。',
      detail: 'entry.js 的 router 同时决定逻辑页面路径、源码位置和独立分包边界。',
      result: '2 个主包页面 · 3 个分包',
      code: "router: [\n  { root: '', pages: { 'pages/home/index': '/pages/home/index' } },\n  { root: 'pkg-ind', independent: true, pages: { index: '/pkg-ind/index' } }\n]",
      output: 'dist/app.json',
    },
    {
      id: 'plugins',
      category: 'project',
      mark: 'plugin',
      title: '官方插件与静态资源',
      summary: '项目配置和资源复制接入同一条构建流水线。',
      detail: 'projectConfig 生成微信项目配置；copy 原样复制 icon.png。资源不经过 Base64 转码。',
      result: 'project.config.json · icon.png',
      code: "plugins: [\n  legacyScss(),\n  projectConfig({ projectname: 'coverage' }),\n  copy(['src/assets/icon.png'])\n]",
      output: 'dist/project.config.json · dist/assets/icon.png',
    },
  ]
}
