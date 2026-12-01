---
name: mpbuild
description: 使用 mpbuild 5.x 为微信小程序配置构建、页面路由、分包、npm、静态资源与 watch，排查构建问题或迁移 mpbuild 4.x 项目。用户提及 mpbuild、mpb、mpbuild.config 或要求在已有 mpbuild 工程中接入这些能力时使用；不用于泛化的小程序业务开发。
---

# 使用 mpbuild

先读目标工程的 package.json、锁文件、mpbuild.config.* 和入口，确认安装版本、包管理器与源码根。本文描述 5.x；旧版迁移和可选小游戏能力见 [进阶用法](references/advanced.md)。不要根据仓库根 package.json 的历史版本号判断 core/cli 版本。

## 接入与构建

Node.js >= 20；包是 ESM。安装 `@mpbuild/cli`，命令名是 `mpb`，不是 `mpbuild`。配置若直接 import `@mpbuild/core`，将 core 也声明为直接开发依赖，避免依赖包管理器的提升行为。

沿用工程包管理器，例如：

```sh
pnpm add -D @mpbuild/cli @mpbuild/core
pnpm exec mpb build
```

从含配置文件的工程根执行命令。新配置优先选 `mpbuild.config.mjs`，避免生产 Node 无法加载 TS 配置。查找顺序是 ts → mts → js → mjs；不要无意留下多个相互冲突的配置。

最小 router 配置（无需另建 entry 文件）：

```js
import { defineConfig } from '@mpbuild/core'

export default defineConfig({
  src: 'src',
  target: 'weapp',
  platform: 'wx',
  output: { dir: 'dist' },
  entry: {
    router: [{ root: '', pages: { 'pages/index/index': '/pages/index/index' } }],
    window: { navigationBarTitleText: '首页' },
  },
})
```

配套源文件至少包含 `src/app.js`（如 `App({})`）、页面脚本 `src/pages/index/index.js`（如 `Page({})`）及页面 WXML。按业务需要添加 WXSS 和 JSON。已有工程保留实际页面实现。

`output.clean` 默认 true，首次写盘会清理输出目录；输出目录应专用于生成文件。修改源文件或配置，不把手改 dist 当成修复。

## 页面与分包的关键规则

- weapp 必须有 `src/app.js` 或 `app.ts`，否则 `MISSING_APP_JS`。
- **router 形态**：`entry.router` 决定页面与生成的 app.json。pages 的 key 是逻辑路径，value 是源码位置；`/` 相对 src。`root: ''` 为主包，非空 root 为分包，分包 pages 的 key 相对其 root。其他顶层应用配置放在 entry 中。
- **经典形态**：`entry: {}` 即可，但必须有物理 `src/app.json`；页面与应用配置来自这个文件，entry 的 pages/subPackages 不会被消费。构建成功却没有页面时先检查这里。
- 页面/组件可用 `index.config.js` 导出纯对象生成 `index.json`；不要同时维护两份相互冲突的配置。
- `target: 'weapp'` 决定文件规则；`platform: 'wx'` 控制多态与条件编译，不能写 `target: 'wx'`。
- JS/TS 由 SWC 编译；这不替代项目自己的类型检查。默认 style 后缀是 `.wxss`、`.css`。

## 常用操作

以下命令均通过项目的本地 mpb 执行（例如加 `pnpm exec` 前缀或写入 package scripts）：

| 命令 | 行为 |
| --- | --- |
| `mpb build` | 一次构建 |
| `mpb build --minify` | 本次强制压缩 |
| `mpb build --no-cache` | 跳过磁盘变换缓存 |
| `mpb dev` | 初次构建后持续 watch |
| `mpb analyze` | 写 output.dir/mpbuild-analyze.json，不写业务产物 |
| `mpb inspect graph` | 打印节点、归属与依赖边 |

`mpb --watch`、`mpb build --watch` 等价于 dev；watch 分支不应用 `--minify` 或 `--no-cache`。watch 压缩用 `compile.minify` 配置。

## 排查与验收

先读取 stderr 的诊断码与文件路径，再定位配置、引用或归属。退出码 2 表示 CONFIG_NOT_FOUND / LEGACY_CONFIG；其他加载失败或 error 级诊断为 1。错误时可能已写出部分产物，文件存在不等于构建成功。

- 缺页：核对 entry 形态、src/app.json 或 router 映射。
- `RESOLVE_MISS`：核对 importer、别名、文件后缀和依赖安装；`inspect graph` 看引用是否入图。
- 归属或包体积异常：用 analyze 看 plan，再决定 shared 策略，不直接搬动产物。
- 样式/静态资源、子仓库、旧配置：按需读 [进阶用法](references/advanced.md)。

完成后运行一次真实构建，检查 app.json 的页面/分包以及对应 JS/WXML/JSON 是否齐全、引用是否指向存在的产物。说明执行命令、结果和未验证项；编译成功不代表微信开发者工具或真机已通过。

本仓库内进一步查证入口：`website/content/` 的指南与参考、`packages/core/src/config/schema.ts`、`packages/cli/src/index.ts`、`example/demo`。这些是仓库相对路径；skill 被复制到其他工程后不应假设它们存在，改查目标版本的包与文档。
