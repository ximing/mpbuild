# 微信小游戏第二轮复核修复

日期：2026-12-01。本文映射 [第二轮复核](./wegame-implementation-review-round2.md) 的 R2-N1 至 R2-N8。复核原文保持为未通过的历史证据，没有改成通过。第一轮的 [复核修复](./wegame-review-fixes.md) 和当时的 50 个文件、217 个测试不能证明这八条已经消失。原 R1、R2、R3、R7、R8 的回归仍在本轮全量测试里通过。

本轮没有提交，没有发布，也没有启动第三轮 reviewer。`/tmp/mpbuild-review-round2.mjs`、`/tmp/mpbuild-review-r2-demo.mjs`、`/tmp/mpbuild-review-r2-close.mjs` 未改。脚本退出码 0 只表示探针跑完，正式结论来自下面的测试和命令。开发者工具和真机未跑，见 [验收记录](./wegame-validation.md) 的未验证表。

## 命令

| 命令 | 退出码 | 结果 |
| --- | --- | --- |
| `pnpm build` | 0 | core `tsc -p tsconfig.build.json`，随后 cli `tsc` |
| `pnpm --filter @mpbuild/core test` | 0 | Vitest 51 个文件、231 个测试，0 失败。无未处理拒绝。新增 `wegame-review-round2.test.ts` 14 个测试 |
| `pnpm -C example/minigame run build` | 0 | `example/minigame/dist` |
| `pnpm -C example/minigame run verify` | 0 | 打印 `verified`、`simulated`、`self-test failures detected` |
| `pnpm -C example/minigame run build:worker-subpackage` | 0 | `example/minigame/dist-worker-subpackage` |
| `pnpm -C example/minigame run verify:worker-subpackage` | 0 | 同上三步 |
| `pnpm pack:check` | 0 | 再次构建后 `npm pack --dry-run`。core `mpbuild-core-5.0.0`，202 个文件，127.6 kB，shasum `bec3e67a4babdc04f8d55d3f5cf3e0c751d60643`。cli `mpbuild-cli-5.0.0`，7 个文件，3.2 kB，shasum `aef78b40ac1ed7bd45cf64f4ac1673b04ad46111`。未留下 tarball，未发布 |

`self-test failures detected` 表示临时副本上的故意破坏被校验器拒绝。正式产物没有被改坏。

体积相对第一轮增加，是因为 `game.ts` 去掉了 `getContext` 清理并保留了说明注释，主包和合计各增加 127 字节。文件数仍是 23 个计入、14 个排除（只有 sourcemap 和 `project.config.json`）。

- 默认：`example/minigame/reports/size.json`。主包 19220，普通分包 `stages/one` 1803、`stages/two` 1485、`single.js` 675，独立分包 `standalone` 7078，Worker 0，合计 30261。`game.js` 14383 字节，`build-flags.js` 279 字节。
- Worker 分包：`example/minigame/reports/size-worker-subpackage.json`。主包 18315，普通分包与独立分包同上，Worker 943，合计 30299。`game.js` 14383 字节，`build-flags.js` 283 字节。

这是 mpbuild 本地字节预算，不是微信上传大小。

## 失败保护与插件契约

提交协议写在 `packages/core/src/compile/output-boundary.ts`，设计说明在 [设计](../../wegame-design.md) 第 11 节。它只保证进程还活着时的恢复，不保证崩溃级原子性。

1. 预检不改输出目录。每条写入、保留、删除和报告路径都做规范化和真实祖先检查。目录外、路径中的符号链接、符号链接环、父级是普通文件、同一物理文件（同一 `dev:ino`，含硬链接）都在这里失败。目录外的条目不会从体积统计里静默丢掉后再写盘。
2. `commitOutput` 把真实输出目录改名到同级 `.${basename}.mpbuild-backup-${pid}-...`，用 `open(..., 'wx')` 写出本轮完整树，再写报告，成功后删除备份。配置的输出路径若是符号链接，改名的是链接目标。
3. 第 2 步抛错时删掉半成品，把备份改回原位，恢复报告的原字节或删掉这次新建的报告，并且不 `remember()`。磁盘与上一份成功的 `lastGraph` / `lastPlan` 一致。诊断码是 `WEGAME_OUTPUT_COMMIT`。
4. 进程在改名和恢复之间被杀死时，可能留下备份目录或半成品。本协议不承诺这种原子性。

wegame 的 `generate` 在提交前运行。`PluginGenerateContext.outputDir` 仍是上一轮已经提交的目录。本轮字节用 `readStagedFile(path)` 和 `listStagedFiles()`。路径相对 `outputDir`，或输出目录内的绝对路径。weapp 仍在 `emitPlan` 之后调用 `generate`，所以它读 `outputDir` 就是本轮，这两个方法可以没有。不能声称全部既有 `generate` 语义没有变化。

现有插件兼容性：`project-config` 用真实目标上的 `existsSync` 决定 `preserve: true`，不读上一轮脚本字节。`copy` 读源文件，不读上一轮输出。两者不依赖“`outputDir` 已是本轮”。

插件、`preserve` 和未管理 JS 的依赖契约在 `packages/core/src/wegame/audit-tree.ts`：只能 `require` 字面量相对路径，目标必须已在本轮最终树里，执行域和具体包 root 都与源文件相同。不允许 Node 内置、`require` 取值、`import.meta`、非字面量 `require` / `import()`、跨域或跨 root。计划内产物仍用计划允许的说明符：解析后不能跨域；独立包不能离开自己的 root；普通包里计划允许的 shared 单例可以指向主包（例如 `stages/one/game.js` 的 `../../shared/points.js`）。Worker 文件是 `.js` 是必要的，不是充分的。

本轮 staged 读取示例。插件把本轮 `game.js` 抄到 `snapshot.txt`，冷构建和热构建都与已提交的 `game.js` 相同，不会停在上一轮，也不会写成 `missing`：

```ts
{
  name: 'snapshot',
  generate(_file, ctx) {
    const staged = ctx.readStagedFile?.('game.js') ?? Buffer.from('missing')
    return { destPath: `${ctx.outputDir}/snapshot.txt`, content: staged }
  },
}
```

`wegame-review-round2.test.ts` 的冷构建断言 `snapshot.txt` 等于 `game.js` 且包含 `boot = 1`。源码改成 `boot = 99` 后再次 `run()`，快照等于新的 `game.js`，不再含 `boot = 1`。

watch 的 `close()` 契约在 `packages/core/src/watch/watcher.ts`：从 tick 外部调用时等待当前 `onTick` / `onConfigChange`，返回后不再写盘或回调。从回调内部调用时不能等待当前 tick，否则死锁；这次调用只阻止后续 tick，当前回调剩下的语句仍会跑完，不要在 `await close()` 之后继续写盘。tick 的拒绝进入可选 `onError`，编译器记为 `WATCH_FLUSH`。`void flush()` 的拒绝同样进入 `onError`，不留下未处理拒绝。

## 修复矩阵

| 项 | 修改 | 回归 | 结果 | 仍未验证 |
| --- | --- | --- | --- | --- |
| R2-N1 | `compile/output-boundary.ts` 的 `locateInsideOutput` 用真实祖先。词法 `../` 是 `WEGAME_OUTPUT_ESCAPE`。输出树内的符号链接组件也是逃逸，`!clean` 遍历用 `lstat` 且不跟随。父级是普通文件或 `ELOOP` 是 `WEGAME_OUTPUT_PATH`。同一 `dev:ino` 是 `WEGAME_OUTPUT_CONFLICT`。`inspectReportTarget` 拒绝报告物理目标落在输出树内、与暂存物理路径冲突、父级是文件或成环，码为 `WEGAME_SIZE_REPORT` | `wegame-review-round2.test.ts`：插件 `outside.txt` 不改用户文件且 `game.js` 仍是 `boot = 1`；`dist/shared` 指向目录外时不覆盖 `outside/a.js`；`report-link` 指向 `game.js` 被拒绝且入口不变；硬链接 `game.js`/`alias.js` 冲突且入口不变 | 通过 | 进程在改名和恢复之间被杀死 |
| R2-N2 | 报告路径和输出树都在 `commitOutput` 之前预检。父级是普通文件时 `existingPrefix` 把 `ENOTDIR` 与 `ENOENT` 同样视为继续向上走，随后给出 `WEGAME_SIZE_REPORT`（消息含 `parent is a file`），此时还不替换旧产物。提交抛错则回滚备份和报告字节，不 `remember()` | 同一编译器：`blocked` 是普通文件且 `sizeReport` 为 `blocked/report.json`，`game.js` 保持 `boot = 1`，`blocked` 仍是文件。直接调用 `commitOutput` 在报告父级是文件时抛错，并把 `game.js` 恢复成 `old` | 通过 | 磁盘满、权限在预检之后才变化、进程被杀死 |
| R2-N3 | `wegame/audit-tree.ts` 的 `auditFinalTree` 审计最终树里每个 JS：计划产物用改写允许集，计划外文件走完整 `extractWegameScript`。边必须解析到最终树中的文件。跨域一律 `WEGAME_DOMAIN_BOUNDARY`。root 不同默认 `WEGAME_PACKAGE_BOUNDARY`；计划允许且两边都不是独立包的 shared 单例例外。计划外文件另拒绝 `WEGAME_NODE_BUILTIN`、`WEGAME_REQUIRE_ESCAPE`、`WEGAME_DYNAMIC_SPECIFIER`、`WEGAME_MODULE_FORMAT` | 插件 `workers/extra.js` 的 `require('../game.js')` 为跨域且不落盘。同目录 `other.js` 允许。随后 `const r = require`、`require('fs')`、`require('./' + 'missing.js')` 分别命中逃逸、内置和动态说明符，且坏文件不落盘。`clean: false` 下未管理的 `open-data/extra.js` 跨域失败，`game.js` 不变。既有 `wegame-boundary` / `wegame-plan` 的主包 shared 单例仍通过 | 通过 | 真机模块加载 |
| R2-N4 | `wegame/final-tree.ts` 的 `assembleFinalTree` 在 clean 前读出 `preserve: true` 的字节，包括嵌套路径，替换目录后再写回。这些路径走同一套边界检查。`!clean` 只删除上一轮目标里不再写入、不再保留、也不是保留文件基名的项，不删除目录外文件 | 嵌套 `nested/USER.txt` 在 `clean: true` 后仍在，`junk.txt` 被删。之后一次目录外写入失败，`USER.txt` 和 `game.js` 字节不变 | 通过 | 开发者工具保存项目配置后的再编译 |
| R2-N5 | `example/minigame/src/game.ts` 的 `stopOpenData` 只 `cancelAnimationFrame` 并丢掉 `sharedCanvas`。主画面下一次 `draw()` 覆盖全屏，不再 `drawImage` 共享画布，因此不需要清空。没有增加未使用的清理消息。主屏 canvas 自己的 `getContext('2d')` 保留。`simulate-host.mjs` 只代理 `getOpenDataContext()` 返回的画布，`getContext` 抛出 `main domain getContext forbidden`；开放域 `wx.getSharedCanvas` 仍是真实画布 | 模拟宿主：`getContext` 被拒绝；Restart 加迟到消息不增加合成次数；重新进入后再合成；随后 Play 仍到 `playing`，Worker 检查仍在。第一轮的 `GameGlobal`、Stage 2 不加分、Stage 1 分数 25、DPR、画布交接和异步 `postMessage` 仍在 | 通过。这不是微信验证 | 开发者工具和真机上的开放域画面 |
| R2-N6 | `verify-output.mjs` 用 `lstat` 遍历，符号链接记 `symlink in output`。排除白名单只有 `project.config.json` 的 `project-config`，以及非 Worker `*.map` 的 `sourcemap`。其他 `counted: false` 或出现在 `excluded` 的文件报 `excluded file is not allowlisted: <path>` 后 `continue`，不把这些字节加进重算合计。分类、字节、合计、多余的 normal/independent 键和磁盘文件完备性都从真实文件重建。所有 JS 的 `require` 取值与核心规则一致：标识符 `require` 不是调用 callee、也不是成员属性时，报 `<file> require escape` | `verify-selftest.mjs`：exclude-all 用 `expectNeedle`，针是 `not allowlisted: game.js`。开放域 `const r = require; r("../game.js")` 的针是 `require escape`。旧针仍在：删除包装 `does not resolve`、Worker map `worker output is not js`、PNG checksum、`compileType`、`require ('../game.js')` 的 `escapes open-data`、拼接 require 的 `non-literal require`、两清单字段、独立包 `escapes independent`。字符串里的假 `require` 和单独的 `subPackages` 仍被接受。两个变体 verify 退出码 0 | 通过 | 微信开发者工具自己的依赖检查和上传计量 |
| R2-N7 | `startWatch` 用 `AsyncLocalStorage` 标记当前 tick。外部 `close()` 等待 `flushTail`，再 `watcher.close()`，之后不再调度。回调内部的 `close()` 不等待 `flushTail`。`flush` 和 `void flush()` 的拒绝都进 `onError`。第二轮 “20 assertions passed, exit 1” 是失败，原因是 `close` 返回后 `afterEach` 删掉临时目录，进行中的 `writeIfChanged` 仍抛 `ENOENT`。现在外部 `close` 会等这次写入结束，拒绝也不会变成未处理拒绝 | Promise gate：`close` 在释放前不返回，`gate.txt` 保持 `1`，释放后才是 `99`，`phase` 停在 2。`onTick` 内调用 `close()` 在 4 秒内结束，不死锁。`onTick` 抛出 `tick failed` 时 `onError` 收到它。4 秒只是死锁失败上限，不是睡眠竞态 | 全量 231 个测试退出码 0，无未处理拒绝 | 编辑器原子保存以外的文件系统事件 |
| R2-N8 | `types.ts` 增加可选 `readStagedFile` / `listStagedFiles`。wegame 在 `collectGeneratePlugins` 时用本轮 `stagePlan` 产物和 `game.json` 填 Map，已接受的插件写入再放进 Map，后面的插件能读到。weapp 不传这份 Map | 冷构建和热构建的 `snapshot.txt` 与本轮 `game.js` 字节相同，见上面的示例。`boot = 1` 然后 `boot = 99`，快照不含 `missing` | 通过 | 仓库外的第三方插件尚未迁移到 staged API |

## 相邻风险

同一机制还覆盖了这些情况，而不是只匹配探针里的字面路径：输出树内符号链接在 `!clean` 遍历时拒绝且不跟随；硬链接按 `dev:ino` 冲突；报告的物理目标与暂存文件冲突；`commitOutput` 自己拒绝不安全的相对路径；`watcher.close` 可重复调用；调用方省略 `onError` 时拒绝仍被接住；报告路径的 `ENOTDIR` 走父级是文件的诊断。大小写不同的路径不做额外折叠。

weapp 仍走 `emitPlan` / `commitStagedOutput`。`gold-demo`、`fake-adapter` 和小程序路径在同一轮 231 个测试里通过。

## 剩余未验证

开发者工具导入、真机冷启动、真机分包下载与失败重试、真机 Worker、真机开放域、真机视区和 DPR、正式版并行预下载、微信上传包大小。本地预算、Node 模拟宿主和 mock 成功不能代替这些结果。第三轮独立复核尚未进行。
