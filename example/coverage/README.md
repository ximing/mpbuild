# coverage · mpbuild 能力实验室

一个可交互的微信小程序示例，也是 `packages/core/src/__tests__/coverage-app.test.ts` 使用的真实构建金样。页面中显示的运行值来自实际模块，不是写死的编译结果。

应用源码已经迁移到 **TypeScript**，包含主包、`@extra` 子仓库、组件、工具模块和全部分包页面；`tsconfig.json` 开启了 `strict` 类型检查。

## 体验

1. 在仓库根目录构建编译器：

   ```bash
   pnpm build
   ```

2. 在本目录安装依赖、检查类型并构建：

   ```bash
   npm install --ignore-scripts --package-lock=false
   npm run typecheck
   npm run build
   npm run analyze
   ```

3. 用微信开发者工具导入 `dist/`。

首页分为三个视图：

- **能力**：按分类筛选并展开功能，实际执行动态 `import()`、切换自定义组件状态、触发抽象组件事件、查看模板与 WXS 输出。
- **分包**：跳转子仓库、普通分包 A/B 和独立分包，直接读取各自的运行时模块值。
- **命令**：复制 build、dev、minify、no-cache、analyze 和 inspect 等常用命令。

## 覆盖能力

| 分类 | 示例 |
| --- | --- |
| 语言与编译 | TypeScript / SWC、动态 `import()`、平台文件 `index.wx.ts` 与 `a.wx.ts`、`@ifdef`、SCSS mixin |
| 组件与视图 | 自定义组件 properties / events、`componentGenerics`、模板 import、include、WXS |
| 模块解析 | `@utils` 别名、src 根路径、`file:` npm 依赖、CommonJS 与 ES Module |
| 包归属 | router 主包、普通分包、shared duplicate、独立分包、`projects` 子仓库 |
| 插件 | `legacyScss`、`projectConfig`、`copy` |
| CLI | build、dev/watch、minify、no-cache、analyze、inspect graph |

磁盘上没有 `src/app.json`，页面、窗口配置和分包边界来自 `entry.js` 的 router。`analyze` 会写出 `dist/mpbuild-analyze.json`，可检查 shared 模块的 owner 与 placements。

## TypeScript 结构

```text
src/
  app.ts
  components/*/index.ts
  pages/home/index.wx.ts      # 当前 wx 页面实现
  pages/home/index.ts         # 平台回退，验证文件级多态
  pages/home/demo-data.ts     # 视图模型与真实结果展示
  pages/home/coverage-mark.ts
  types/runtime.d.ts          # require 与本地 cov-id 包声明
projects/extra/**/*.ts        # 子仓库同样参与 strict 类型检查
```

以下文件有意保留 JavaScript：

- `entry.js`：生产 CLI 可直接加载的 router 入口。
- `index.wx.config.js`：保留 `config.js` 这一编译能力的覆盖；当前 weapp 配置套件识别 `.config.js` / `.json`。
- `mpbuild.config.mjs`：仓库内直接引用 core 产物，避免生产 Node 对 TS 配置加载器的额外要求。
- `vendor/cov-id/index.js`：作为第三方 npm 包，专门验证 JavaScript npm 兼容变换。

`dist/`、`dist-check/` 和 `dist-min/` 都是构建产物，不要提交。

## 验证

仓库根目录可运行完整金样测试：

```bash
pnpm --filter @mpbuild/core test -- coverage-app.test.ts
```

测试会执行真实 CLI、strict 类型检查、analyze、独立输出目录构建和 minify 构建，并验证平台中缀、条件编译、组件、模板、npm、分包归属与插件产物。
