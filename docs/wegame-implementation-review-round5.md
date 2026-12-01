# 微信小游戏实现独立复核（第五轮）

日期：2026-12-01（Asia/Shanghai）。基线：当前共享工作区、第四轮修复矩阵及最新 validation。**结论：R4-F1 已关闭，但新增配置加载兼容性回归 R5-F1，整体仍不通过，暂不可交付。** 本次阻断是已支持的本地字面量 require 在插件回调阶段实际失败，同时影响 wegame/weapp；不是平台未验证项，也不是扩展任意动态配置支持。

本轮仅新增本报告，未修改实现、历史报告或旧反例；未提交、发布、启动 worker。独立新反例使用系统临时项目，正常测试刷新忽略的构建产物，未破坏仓库源码或用户数据。

## R4-F1：closed

审查 `compiler.ts:248` 之后的保护集重建：图输入、`config.configDeps`、本轮 `generated.watchFiles` 汇入相同 `collectProtectedInputs`，重新调用 inspectOutputRoot；后续 inspectReportTarget 使用该新集合。相对声明路径在 output-boundary.ts 中按 rootDir 解析，路径、真实祖先与 dev:ino 检查没有分裂为两套规则。

原样运行 `/tmp/mpbuild-review-round4.mjs`，三个损坏样例分别得到 WEGAME_OUTPUT_ROOT、WEGAME_SIZE_REPORT、WEGAME_SIZE_REPORT：

```text
copy input survives true relocated false
copy input replaced by report false
imported config replaced false
```

entry-report 仍为 WEGAME_ENTRY_CONFLICT，保持排除项。新 7 项正式回归独立运行通过，包括源文件和既有输出 SHA 不变、合法 copy+reports/size.json 成功、generate 才声明输入、传递配置依赖真实 watch 更新及硬链接/symlink 保护。R4-F1 无需继续保持 open。

第三轮旧探针也原样重跑：危险输出根拒绝且源码保留、连续 run 未管理文件保留、插件 TS/ESM/import() 拒绝、staged Buffer 修改不污染产物、报告源码/输出硬链接拒绝。未观察到这些已关闭问题回归。

## R5-F1 · P1 · 配置加载返回前删除临时依赖，稍后执行的合法 require 失效

位置：`packages/core/src/config/deps.ts:102`–`:110`（将所有本地字面量边改写成临时路径）、`:120`–`:122`（import 入口完成立即删除所有副本）；调用路径 `config/load.ts:60` 左右的 importConfigModule。该新加载流程对 weapp 与 wegame 都生效。

最小复现项目：

```json
// package.json
{"type":"commonjs"}
// payload.json
{"value":"YES"}
```

```js
// mpbuild.config.js
module.exports = {
  target: 'wegame', src: 'src',
  plugins: [{
    name: 'lazy',
    generate(_, ctx) {
      return {
        destPath: ctx.outputDir + '/lazy.txt',
        content: require('./payload.json').value
      };
    }
  }]
};
```

配套 src/game.ts 为 `export const boot=1`，src/game.json 为 `{}`。`loadConfig` 成功，configDeps 正确包含 payload.json；`createCompiler(config).run()` 在 generate 阶段却抛出：

```text
MODULE_NOT_FOUND Cannot find module './.mpbuild-cfg-<id>-1.json'
Require stack: .../.mpbuild-cfg-<id>-0.js
```

此时临时文件集合已经是空。require 的参数是字面量，位于项目根内，没有动态 import、裸包名、alias 或根外文件。配置插件允许在 generate 时执行，跟踪依赖不等于可以假设依赖都在模块初始化时执行。

独立对照：直接 Node import 原始 mpbuild.config.js，再调用同一个插件 generate，正常返回 YES；将 require 移到配置模块顶层的对照项目也正常构建。将 target 改为 weapp、entry:{} 并提供 src/app.js 后，同样在 generate 抛 MODULE_NOT_FOUND。这是新的已有配置兼容性回归，不能用 weapp gold 示例通过排除。

独立命令：`node /tmp/mpbuild-review-round5.mjs`，最近临时根：`/var/folders/z0/16_1lbwd7t92fy2h7vrlgf3h0000gn/T/mpbuild-r5-8l6Urj`。脚本捕获并打印失败，以便同时运行对照；进程退出 0 仅表示探针完成，不是构建通过。

相同机制还改变了文件身份：存在本地静态依赖时，配置里的 import.meta.url 变成 `.mpbuild-cfg-*.mjs`，loadConfig 返回时该文件已删除。探针 meta-self 保存 import.meta.url 并在 generate 用 readFileSync(new URL(source)) 读取，实际抛 ENOENT。目录级 `new URL('./asset', import.meta.url)` 仍可正常定位同目录资源，不能把“目录保持”表述为整个 import.meta 文件身份保持。这个例子是相邻兼容性证据，不额外扩展平台工作范围。

修复建议：配置运行期和临时模块生命周期必须匹配，不能在活动插件仍引用改写模块时销毁其目标；或者使用保留原模块身份/延迟 require 语义的缓存刷新策略。不要通过提前执行全部 require 来修补，否则会改变原本延迟执行的副作用和条件逻辑。若保留临时副本，需定义旧配置退役、watch reload、关闭和加载失败的清理，不仅让第一轮构建通过。补真实 CJS 延迟 require（首次 generate、重复构建、watch reload）、weapp 同例，以及 import.meta/文件身份契约测试后再复核。

## 新加载器边界与其余审查结果

- 静态 import/re-export 的传递闭包在定向真实 watcher 测试中能从 leaf='one' 更新为 'two'，保护文件使用原路径 realpath。普通顶层 CJS require 的独立正例成功。
- 独立运行 TypeScript 配置：`import type` 指向不存在的类型文件被跳过，`export {default} from './settings'` 能解析 settings.ts 并成功构建（本机 Node v24.14.0）。不把该结果推及不支持原生 TS 的所有 Node 版本。
- 独立非法配置探针：trace 标记 untracked=true，实际 loadConfig 仍抛 SyntaxError，未伪装成成功；没有遗留 `.mpbuild-cfg-*`。源码中无法解析的依赖用 CONFIG_DEPS_UNTRACKED 表示跟踪不完整，而非全量输入保证。
- 临时副本在当前成功/失败探针中均被清理；问题是部分文件被清理得过早，而不是建议永久遗留源码旁临时文件。
- 接受文档已声明边界：不跟踪动态 import、非字面量 require、裸包名/node_modules、项目根外文件、resolve.alias；不要求猜测未声明插件 I/O。本轮阻断严格位于声明支持的本地 CJS 字面量 require 内。
- 本轮没有发现新的输出事务/所有权/最终字节回归；没有重新定义进程死亡原子性要求。旧 after-move 回滚证据仍适用，本轮未为无关路径重复制造故障。

## 独立命令记录

| 命令 | 退出码与结果 |
| --- | --- |
| `pnpm build` | 0，core/cli 编译通过。 |
| `pnpm --filter @mpbuild/core exec vitest run src/__tests__/wegame-review-round4.test.ts src/__tests__/config-js.test.ts src/__tests__/watch-reload.test.ts src/__tests__/wegame-demo.test.ts src/__tests__/gold-demo.test.ts` | 0，5 文件 21 测试通过，无未处理拒绝；含 R4-F1 输入/旧输出 SHA、配置传递 watch、weapp gold 和两种 demo 的真实 CLI build/verify。 |
| `node /tmp/mpbuild-review-round4.mjs` | 0，原三个损坏样例均拒绝且输入不变，没有 ENOENT。 |
| `node /tmp/mpbuild-review-round3.mjs` | 0，旧输出根/所有权/格式/Buffer/报告硬链接样例均表现为关闭；无被拒绝产物读取异常。 |
| `node /tmp/mpbuild-review-round5.mjs` | 0，采集到 lazy-cjs 和 lazy-weapp 的 MODULE_NOT_FOUND、meta-self 的 ENOENT；eager-cjs 和 ts-static 成功，直接原始 CJS generate 返回 YES。上述异常由探针捕获，不能记为构建通过。 |
| 独立非法配置 Node 探针 | 0，打印 untracked=true、load rejected SyntaxError、temps=[]。 |
| core `npm pack --dry-run --json` | 0，206 文件，包含 dist/config/deps.js、.d.ts 和对应 map；未发布。 |

没有重跑全量 247 测试；开发者全量报告保留为其证据，本轮定向检查已经发现确定性新回归，再重复全部测试不会关闭它。所有本轮 shell 命令退出 0，失败的程序 API 调用已在上表和 finding 中明确列出，不隐藏为“全部通过”。

## 交付建议

关闭历史 R4-F1，交 Grok 修复新 **R5-F1** 后做聚焦复核。当前正常 demo 与既有回归成功，但配置加载器同时影响两种 target 的合法插件运行，因此暂不建议本地工程交付。无需再次请求用户授权，不需要重做平台功能设计。

开发者工具/真机、DPR 实际显示、真实下载、设备 Worker/开放域和上传计量继续标记未验证；这些不是本轮阻断来源，也不自动转化为更多代码需求。后续消除实际回归后，可以按本地工程证据等级交付，但不宣称微信官方审核或全 API 认证。
