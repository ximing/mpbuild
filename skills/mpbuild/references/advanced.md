# 进阶配置与迁移

## 插件与静态资源

```js
import { defineConfig, legacyScss, projectConfig, copy } from '@mpbuild/core'

export default defineConfig({
  src: 'src',
  entry: {}, // 此例使用已有 src/app.json
  plugins: [
    legacyScss(),
    projectConfig({ projectname: 'demo', appId: 'your-appid' }),
    copy(['src/assets/**/*', 'static/**/*']),
  ],
})
```

- legacyScss 处理 style 内容中的变量、嵌套、mixin；不会自动把 `.scss` 加入后缀表。默认在 `.wxss` / `.css` 中使用；需要 `.scss` 时核对 resolve.extensions 与实际版本。
- projectConfig 不覆盖输出目录中已存在的 project.config.json。配置改变但产物未变时检查已有文件，而不是反复构建。
- copy 的 glob 相对项目根；src 内文件输出时去掉 src 前缀，其余保留项目相对路径。复制目录用 `/**/*`，不要传目录字面值。`opts.graph: true` 未实现。
- npmCompat 内置，不向 plugins 添加同名插件；它不能把 Node 的 fs 等 API 变成小程序 API。
- `plugin:` / `http:` / `https:` / `data:` / `wxfile:` 引用是 external，保留原样。

## 分包、别名、多态

`subPackage.shared` 默认 duplicate（共享模块复制到分包），main 表示提升到主包。独立分包不能依赖主包运行时，调整前检查实际引用闭包。

`resolve.alias` 支持字符串前缀或 `({ importer, request }) => string | undefined`，按最长前缀匹配。仓库外源码用 `projects: [{ name, src, alias }]`；子仓库先用自己的 alias，再用全局 alias。子仓库内部禁止 `/` 开头的源码引用（ABS_PATH_IN_SUBPROJECT）。

`platform: 'wx'` 优先选择 `name.wx.js`；只有 app/页面/组件套件成员和 config.js 产物剥离平台 infix，普通工具模块保留。块级条件用 `ifdef.tokens` 配置额外 token，platform 对应 token 自动为真。

## 4.x → 5.x

先确认用户要迁移再替换旧配置；不是单纯改文件名。

| 旧用法 | 新用法 |
| --- | --- |
| 无作用域 mpbuild 包 | @mpbuild/cli、@mpbuild/core |
| mpb.config.js | mpbuild.config.mjs 等 |
| output.path | output.dir |
| output.component.relative | output.componentRelative |
| 顶层 alias | resolve.alias |
| optimization.minimize | compile.minify |
| module.rules / loader 链 | 内置 SWC、Lightning CSS，按需 legacyScss |
| PolymorphismPlugin | platform + ifdef |
| SubProjectPlugin | projects |
| CleanMbpPlugin | output.clean |
| ProjectConfigPlugin | projectConfig() |
| Copy / CopyImage | copy() |

旧 Tapable 插件不能直接复用；新插件为 name + load/generate 钩子对象，重写前核对目标版本接口。`require('./x.json')` 不再内联对象，而是独立 JSON 模块并重写引用。迁移后检查运行时兼容性。

## 微信小游戏：先核对版本

当前仓库工作区存在 `target: 'wegame'` 实现和 `example/minigame`，不能据此认定用户安装的已发布包支持。先检查目标版本的 adapter、schema 与示例；不支持时明确指出版本差异。

支持时使用 `target: 'wegame', platform: 'wx'`，入口为源码目录的 game.js/game.ts 与 game.json，不套用小程序 app/router 配置。动态资源用 `game.assets` glob 纳入；可设置 `game.sizeReport` 和 `game.budget`。详细字段与边界以该版本 schema 为准。

小游戏导入输出目录时 project.config.json 的 compileType 为 game；导入工程根时 miniprogramRoot 应指向输出目录，不用 gameRoot。独立分包、开放域和 Worker 各有运行时边界，不通过共享主包单例跨域通信。本地 size report 是字节预算，不是微信上传包大小；Node 模拟宿主验证不能替代开发者工具和真机验收。
