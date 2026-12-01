# 微信小游戏第四轮复核修复

日期：2026-12-01。本文映射 [第四轮复核](./wegame-implementation-review-round4.md) 的唯一阻断 R4-F1。复核原文保持为未通过的历史证据，没有改成通过。第三轮 [复核修复](./wegame-review-fixes-round3.md) 的 52 个文件、240 个测试不能证明这项已经消失。第五轮独立复核尚未进行。

本轮没有提交，没有发布，也没有启动 reviewer。`/tmp/mpbuild-review-round4.mjs` 未改。脚本退出码 0 只表示探针跑完。正式结论来自下面的诊断、字节和命令。开发者工具、真机、真实 DPR、真实下载和微信上传计量仍未验证。提交仍只保证进程还活着时能恢复，不是崩溃级原子性。

## 命令

| 命令 | 退出码 | 结果 |
| --- | --- | --- |
| `pnpm build` | 0 | core `tsc -p tsconfig.build.json`，随后 cli `tsc` |
| `pnpm --filter @mpbuild/core test` | 0 | Vitest 53 个文件、247 个测试，0 失败。无未处理拒绝。新增 `wegame-review-round4.test.ts` 7 个测试 |
| `pnpm -C example/minigame run build` | 0 | `example/minigame/dist` |
| `pnpm -C example/minigame run verify` | 0 | 打印 `verified`、`simulated`、`self-test failures detected` |
| `pnpm -C example/minigame run build:worker-subpackage` | 0 | `example/minigame/dist-worker-subpackage` |
| `pnpm -C example/minigame run verify:worker-subpackage` | 0 | 同上三步 |
| `pnpm pack:check` | 0 | 再次构建后 `npm pack --dry-run`。core `mpbuild-core-5.0.0`，206 个文件，包 137.9 kB，解包 665.5 kB，shasum `2d33dbb309e53901302281ffdbe9da3899184903`。cli `mpbuild-cli-5.0.0`，7 个文件，3.2 kB，解包 9.4 kB，shasum `aef78b40ac1ed7bd45cf64f4ac1673b04ad46111`。未留下 tarball，未发布 |

`self-test failures detected` 表示临时副本上的故意破坏被校验器拒绝。正式产物没有被改坏。两个变体是先后分别构建和校验的。npm 的 unknown env config 警告不是失败。

游戏源码本轮没有改，体积与第三轮相同。这是 mpbuild 本地字节预算，不是微信上传大小。23 个计入文件，14 个排除项（只有 sourcemap 和 `project.config.json`）。

- 默认：`example/minigame/reports/size.json`。主包 19220，普通分包 `stages/one` 1803、`stages/two` 1485、`single.js` 675，独立分包 `standalone` 7078，Worker 0，合计 30261。`game.js` 14383 字节，`build-flags.js` 279 字节。
- Worker 分包：`example/minigame/reports/size-worker-subpackage.json`。主包 18315，普通分包与独立分包同上，Worker 943，合计 30299。`game.js` 14383 字节，`build-flags.js` 283 字节。

## R4-F1

保护集原来在 `generate` 之前就定稿，只含图里的 `sourcePath` / `extraWatchFiles` 和配置入口。内置 copy 已经用 `addWatchFile` 声明了 `media/source.txt`，但 `output=media` 仍把源文件目录换走，`sizeReport=media/source.txt` 仍把源文件换成报告。配置加载只记住入口，`export { default } from './settings.mjs'` 时报告可以覆盖实际执行的配置模块。`entry` 字符串本来就会 `WEGAME_ENTRY_CONFLICT`，不是这项缺陷。

现在仍保留早期预检。`generate` 完成后，用图里的输入、配置入口、`config.configDeps` 和本轮 `generated.watchFiles` 再建同一份保护集，提交前重新跑 `inspectOutputRoot`；报告检查用的是这份新集合。失败 `hold()`，不 `remember()`。相对的声明路径按项目根解析，不是按当前工作目录。路径、真实祖先和 `dev:ino` 仍走 `collectProtectedInputs`，没有为 `media` 或 `settings` 写特判，也不把插件没声明的读写猜进来。上一轮监听、本轮不再声明的文件不留在保护集里；`lastWatchFiles` 仍只在提交成功后更新。

`loadConfig` 把项目根内的本地静态依赖记到 `configDeps`（realpath，不含入口）。watch 的 `reloadFiles` 包含它们，修改走 `onConfigChange` → `reloadConfig` → `run`。有这类依赖时，重载把入口和这些文件复制到同目录 `.mpbuild-cfg-<pid>-<time>-<rand>-<index><ext>`，并用 SWC 的字节区间改写已经解析到的本地说明符。只给入口加查询串不能让 Node 丢掉叶子模块的缓存。项目根外的说明符（例如示例配置对编译器包的相对导入）不复制、不改写，`import.meta.url` 的目录保持有效。没有任何项目内依赖时，仍用原来的 `importFresh`。

## 支持边界

跟踪的是会执行的本地静态形式，含传递依赖：

- `import`、`export { ... } from`、`export * from`。`import type` 和全部说明符都是 type-only 的跳过。
- CJS 与 TypeScript 里的字面量 `require()`。ESM 不把 `require()` 当依赖。
- `import x = require('./a')`。
- ESM 只认确切文件，目录再试 `package.json` 的 `main`、`index.mjs`、`index.js`。CJS 再试 `.js` / `.json` / `.node` 和目录 `index`。TypeScript 再试无扩展名，以及 `.js` / `.jsx` / `.mjs` / `.cjs` 对到 `.ts` / `.tsx` / `.mts` / `.cts`。

不跟踪，也不声称已经覆盖：

- 动态 `import()`、非字面量 `require`。
- 裸包名、`node_modules`、项目根之外的文件。
- `resolve.alias`。配置模块加载不用它。
- 配置对象里的 `entry` 字符串。它不是模块边。
- JSON 等不解析的依赖会保护该文件，但不再往下找它的子导入。

读文件或解析失败时仍加载配置，并给出警告 `CONFIG_DEPS_UNTRACKED`。这表示静态依赖没有记全。

## 探针

`pnpm build` 之后原样执行 `node /tmp/mpbuild-review-round4.mjs`。进程退出码 0。三个原先 `errors=[]` 的样例现在是：

```text
copy-output [ 'WEGAME_OUTPUT_ROOT' ]
copy input survives true relocated false
copy-report [ 'WEGAME_SIZE_REPORT' ]
copy input replaced by report false
entry-report [ 'WEGAME_ENTRY_CONFLICT' ]
entry replaced false
imported-config [ 'WEGAME_SIZE_REPORT' ]
imported config replaced false
```

`entry-report` 仍是排除项。copy 输入和被 re-export 的配置没有被报告 JSON 替换，输出目录也没有把源文件挪到 `media/media/source.txt`。

## 修复矩阵

| 项 | 修改 | 回归 | 结果 | 仍未验证 |
| --- | --- | --- | --- | --- |
| R4-F1 插件声明输入 | `executeWegame` 在 `generate` 后重建保护集并再查输出根和报告 | `output=media` 加 `copy('media/source.txt')` 为 `WEGAME_OUTPUT_ROOT`，源 SHA 不变，没有 `media/media/source.txt`。正常 `dist` 下报告指向该文件为 `WEGAME_SIZE_REPORT`，源和已有 `dist/game.js` SHA 不变。合法 `reports/size.json` 成功，副本字节仍是原文。`generate` 里才 `addWatchFile` 的文件，作为报告或输出根都被拒绝 | 通过 | 未声明的插件 I/O |
| R4-F1 配置静态依赖 | `traceConfigModules` / `importConfigModule`，`ResolvedConfig.configDeps` | `export { default } from './settings.mjs'` 的 `configDeps` 含 `settings.mjs`，报告指向它为 `WEGAME_SIZE_REPORT`，配置 SHA 不变。`leaf` → `settings` → `mid` → 入口在 `leaf` 从 `one` 改成 `two` 后重载。硬链接报告被拒。符号链接别名的 realpath 被保护。`import type`、动态 `import()`、项目根外文件不进入依赖；`.ts` 无扩展名和 CJS 字面量 `require` 会进入 | 通过 | 任意动态配置、`resolve.alias`、条件导出 |

根、源码、npm、shared、demo 和 watch 的既有测试在同一轮 247 个测试里通过。weapp 的写出路径没有改成 wegame 的目录替换。
