# 微信小游戏第三轮复核修复

日期：2026-12-01。本文映射 [第三轮复核](./wegame-implementation-review-round3.md) 的 R3-F1 至 R3-F5。复核原文保持为未通过的历史证据，没有改成通过。第一轮 [复核修复](./wegame-review-fixes.md) 的 217 个测试、第二轮 [复核修复](./wegame-review-fixes-round2.md) 的 231 个测试都不能证明这五项已经消失。第四轮独立复核尚未进行。

本轮没有提交，没有发布，也没有启动 reviewer。`/tmp/mpbuild-review-round3.mjs` 和 `/tmp/mpbuild-review-r3-verifier.mjs` 未改。脚本退出码 0 只表示探针跑完。旧探针去读已被拒绝、因而没有生成的 `dist/game.js` 时出现 `ENOENT`，这是拒绝行为，不是新的编译器缺陷。正式结论来自下面的测试和命令。开发者工具、真机、真实 DPR、真实下载和微信上传计量仍未验证。

## 命令

| 命令 | 退出码 | 结果 |
| --- | --- | --- |
| `pnpm build` | 0 | core `tsc -p tsconfig.build.json`，随后 cli `tsc` |
| `pnpm --filter @mpbuild/core test` | 0 | Vitest 52 个文件、240 个测试，0 失败。无未处理拒绝。新增 `wegame-review-round3.test.ts` 9 个测试 |
| `pnpm -C example/minigame run build` | 0 | `example/minigame/dist` |
| `pnpm -C example/minigame run verify` | 0 | 打印 `verified`、`simulated`、`self-test failures detected` |
| `pnpm -C example/minigame run build:worker-subpackage` | 0 | `example/minigame/dist-worker-subpackage` |
| `pnpm -C example/minigame run verify:worker-subpackage` | 0 | 同上三步 |
| `pnpm pack:check` | 0 | 再次构建后 `npm pack --dry-run`。core `mpbuild-core-5.0.0`，202 个文件，包 132.3 kB，解包 634.5 kB，shasum `efe6d6074b89fa9a5c367371b6aeeb963307cd90`。cli `mpbuild-cli-5.0.0`，7 个文件，3.2 kB，解包 9.4 kB，shasum `aef78b40ac1ed7bd45cf64f4ac1673b04ad46111`。未留下 tarball，未发布 |

`self-test failures detected` 表示临时副本上的故意破坏被校验器拒绝。正式产物没有被改坏。

游戏源码本轮没有改，体积与第二轮相同。这是 mpbuild 本地字节预算，不是微信上传大小。23 个计入文件，14 个排除项（只有 sourcemap 和 `project.config.json`）。

- 默认：`example/minigame/reports/size.json`。主包 19220，普通分包 `stages/one` 1803、`stages/two` 1485、`single.js` 675，独立分包 `standalone` 7078，Worker 0，合计 30261。`game.js` 14383 字节，`build-flags.js` 279 字节。
- Worker 分包：`example/minigame/reports/size-worker-subpackage.json`。主包 18315，普通分包与独立分包同上，Worker 943，合计 30299。`game.js` 14383 字节，`build-flags.js` 283 字节。

## 被推翻的保证

第二轮文档里的这些说法不再成立，设计第 11 节已改成下面的协议：

- 报告“同一物理文件”不能只比 realpath。硬链接的 realpath 仍是自己的路径，必须比 `dev:ino`。
- 最终树里读回来的文件不等于编译器拥有的可清理清单。未管理文件被读出再写回，不能进入 `lastDests`。
- 计划允许集不能跳过最终字节上的语法、Node 内置、`require` 逃逸和新依赖。源码用的 TypeScript parser 通过，也不表示最终 JS 合法。
- `readStagedFile` 不能把内部 Buffer 交给插件。插件返回的 Buffer 也不能继续指向暂存树。
- 报告父级是普通文件时，`readFile` 在目录改名之前就抛 `ENOTDIR`。这只证明预检拒绝，不证明目录已经挪走之后的回滚。后一种由第二次 `open(dest, 'wx')` 的 `EEXIST` 覆盖。

## 输出根与报告

隔离策略在 `packages/core/src/compile/output-boundary.ts` 的 `inspectOutputRoot`。`executeWegame` 在 `prepareWegame` 成功之后、暂存和插件之前调用它。失败码是 `WEGAME_OUTPUT_ROOT`，`hold()` 且不 `remember()`。`commitOutput` 自己不收这份保护集；用户路径是编译器。

- 输出可以在项目根里面，正常 `dist` 允许。
- 输出不能等于项目根，也不能是项目根的祖先。
- 输出不能等于、包含，或位于源码根（`config.src`、`projects[].src`）或被引用依赖包根（`node_modules/<name>` 或 `node_modules/@scope/<name>`）之内。
- 输出根是符号链接时，按目标的 realpath 和 `dev:ino` 判断。缺失的源码根仍按词法前缀拒绝，所以还没创建的 `src/out` 也会被拒绝。正常的、尚未创建的 `dist` 不在源码根里，仍然允许。
- 不把文件系统根到 `/tmp`、`/var` 的符号链接一律拒绝。macOS 上它们指向 `/private/...`，报告可以放在临时目录。

报告仍必须在输出树外，码为 `WEGAME_SIZE_REPORT`。另外：报告路径本身是符号链接则拒绝，不跟随；与受保护输入或已有输出文件的 `dev:ino` 相同则拒绝；realpath 落在受保护文件上，或位于源码根、子项目根、依赖包根之内，也拒绝。已有的合法报告（自己的 inode，不是受保护文件，不在源码根里）允许替换。

替换用 `replaceFile`：同级临时文件以 `wx` 独占创建，写完再 `rename` 覆盖目录项。这不截断旧 inode，所以另一个硬链接仍保留旧字节。回滚只在报告确实写过之后用同样的方式恢复；预检失败或写报告之前就抛错时，不碰旧报告。

## 受管所有权

`assembleFinalTree` 返回两份名单。`files` 是本轮最终树，给校验和体积用，包括走读回来的未管理文件和 `preserve` 字节。`ownedRels` 只有本次成功写入的相对路径。`lastDests` 只用 `ownedRels`。

未管理文件不拥有。显式 `preserve` 也不拥有，它靠保留名单和 `!clean` 走读留下来。上一轮拥有、本轮不再写、也不再保留的路径是陈旧产物，从新树去掉，目录替换后消失。`clean: true` 的第一次构建不走读，输出目录里原有的未管理文件会被换掉。`clean: false`，以及 `didEmit` 之后的每次 `run()` 和 watch，都会走读并留下未管理文件。

## 最终字节

源码提取仍是 `extractWegameScript`，语法 `typescript`。最终文件用 `inspectFinalScript`，语法 `ecmascript`。解析失败是一条 `WEGAME_MODULE_FORMAT`，带上解析器原文。`export const` 在 SWC 里是 `ExportDeclaration`，`export default` 是 `ExportDefaultExpression`，`import()` 的 callee 类型是 `Import`。最终文件里的 `import()` 报 `WEGAME_DYNAMIC_SPECIFIER`，消息是 `import() in the final script is not converted to require`。`const x: number = 1` 过不了 JavaScript parser，也是 `WEGAME_MODULE_FORMAT`。

`auditFinalTree` 对最终树里每个 JS 都跑这份检查，包括计划内文件、插件文件和未管理文件。Node 内置总是错误。计划允许集只放行合法 shared 边：说明符在允许集里，且两边都不是独立包。缺在允许集里的非相对说明符是 `WEGAME_UNPLANNED_DEPENDENCY`，不再跳过。相对边仍要解析进最终树，跨域仍拒绝。源码里的 TypeScript 和 ESM 经编译变成 CJS 的路径没改；`compile.js.module !== 'commonjs'` 仍在准备阶段拒绝。

`readStagedFile` 返回 `Buffer.from` 副本。插件交来的字符串或 Buffer 在收入暂存树时再复制一次。只读插件对返回值 `fill` / `write` 不会改即将提交的 `game.js`。最终字节非法时失败并保留上一棵输出。

示例校验器 `example/minigame/scripts/verify-output.mjs` 独立用 JavaScript parser，不用字符串正则。它拒绝 `ExportDeclaration` 和 `Ts*`，并把任意 `import()` 记成 `dynamic import` 后返回，不再把字面量动态导入解析进主包。自测在改坏副本后由 `expectDiagnostic` 先按磁盘重写报告字节，避免体积告警盖住诊断。

## 提交后回滚与监听

`commitOutput` 仍只保证进程还活着时的恢复，不保证崩溃级原子性。备份名仍是 `.${basename}.mpbuild-backup-${pid}-${time}-${rand}`。配置的输出路径若是符号链接，改名的是链接目标，所以上面的根检查必须先拒绝那个物理目标。

目录挪走并且第一份独占写入已经成功之后，同一相对路径的第二次 `open(..., 'wx')` 抛 `EEXIST`。回滚删掉半成品，把备份改回原位；报告若已写过则用临时文件换回旧字节。第二轮那个“父级是文件”的用例改名为 `rejects a report parent that is a file before replacing the output`，它仍在改名之前失败，不再被说成提交后回滚。

watch 在提交前把新图交给 chokidar。否则产物已经可见、新目录还没 `watcher.add` 时，下一次写入会被丢掉。失败时不 `remember()`，随后的 `watchTarget()` 用旧图卸掉提前加上的路径。第一次 `run()` 时监听器还不存在，不会走这条更新。`close()` 的等待和死锁约定没变。

目录替换先写计划产物，再写回未管理文件。测试若只看到新的 `game.js`，`USER.txt` 可能还在写入队列里。断言要等到用户文件和本轮产物同时就绪，不能把这次空窗当成文件丢失。

## 修复矩阵

| 项 | 修改 | 回归 | 结果 | 仍未验证 |
| --- | --- | --- | --- | --- |
| R3-F1 / R3-F5 | `inspectOutputRoot` 与带保护集的 `inspectReportTarget`。报告用临时文件替换，不截断旧 inode | 输出为 `src`、`.`、指向 `src` 的 `dist` 符号链接时，`src/game.ts`、`src/USER.txt`、配置的 SHA 不变，链接仍是符号链接。`src/out`、子项目根 `vendor`、被引用的 `node_modules/mini-score` 为 `WEGAME_OUTPUT_ROOT`。正常 `dist` 加已有 `reports/size.json` 连续成功，报告 inode 变化，硬链接别名保持旧字节。报告硬链接到 `src/game.ts`、`sizeReport` 等于配置文件、硬链接到 `dist/game.js` 都是 `WEGAME_SIZE_REPORT`，源码和 `game.js` 字节不变 | 通过 | 进程在改名和恢复之间被杀死 |
| R3-F2 | `files` 与 `ownedRels` 分离。`lastDests` 只收拥有的写入 | 同一编译器 `clean: false` 连续三次 `run()` 保留 `dist/USER.txt` 和 `stages/one/game.js`。去掉分包并删除源码后，只删除 `stages/one/game.js`，`USER.txt` 仍在，主包变成 `boot = 2`。watch 在脚本改写、资源增删、Worker 文件新增之后，`USER.txt` 仍是 `keep` | 通过 | 第一次 `clean: true` 本来就会换掉输出目录里原有的未管理文件 |
| R3-F3 | `inspectFinalScript` 用 JavaScript parser。校验器同步拒绝 `ExportDeclaration`、`Ts*` 和未转换的 `import()` | 插件写入 `export const`、`const x: number = 1`、`import('./dep.js')` 时第二次构建失败，上一份 `game.js` 不变，坏文件不出现。源码 `export const boot = 22` 仍编译成含 `boot = 22` 的 CJS。两个 demo 变体 verify 退出码 0，自测针包括 `esm syntax`、`syntax error`、`dynamic import` | 通过。这不是微信模块加载验证 | 开发者工具自己的语法检查 |
| R3-F4 | 暂存和插件 Buffer 都复制。`auditFinalTree` 不再因“在计划内”或“不在允许集”跳过错误；允许集只放行合法 shared 边 | 插件把 `readStagedFile('game.js')` `fill` 再写成 `require('fs')` 后，诊断为空，已提交的 `game.js` 仍含 `boot = 1` 且不含 `require('fs')`。直接审计计划内 `require('fs')` 为 `WEGAME_NODE_BUILTIN`，计划内 `export const` 为 `WEGAME_MODULE_FORMAT`，计划内 `require('./legit.js')` 且目标存在时通过。既有 `stages/one` 到 `../../shared/points.js` 的 demo 构建仍通过 | 通过 | 仓库外的第三方插件 |
| 提交后回滚 | 不把预检失败当成回滚证据 | `commitOutput` 对同一 `game.js` 写两次，第二次 `EEXIST`。`game.js` 保持 `OLD`，报告保持 `REPORT`，不留下 `mpbuild-backup` 目录 | 通过 | 磁盘满、权限在预检之后才变化、进程被杀死 |

## 相邻情况

同一机制还覆盖了这些情况：输出根与项目根、源码根、依赖包根的包含关系按真实祖先和 `dev:ino` 判断，不只比规范化字符串；重复 `run()` 和 watch 的增删都不把未管理文件收进可清理清单，真正撤销的生成文件仍删除；插件持有的 Buffer 和最终提交字节分开检查；源码 TypeScript parser 与最终 JavaScript parser 分开。正常 `dist` 和输出旁边已有的合法报告不会被保护策略误拒。weapp 仍走 `emitPlan` / `commitStagedOutput`。`gold-demo`、`fake-adapter`、`platform`、`coverage-app` 在同一轮 240 个测试里通过。第二轮已关闭的报告父级预检、嵌套 `preserve`、开放域不调用 `sharedCanvas.getContext`、以及 `close()` 等待，仍在这一轮通过。

## 剩余未验证

开发者工具导入、真机冷启动、真机分包下载与失败重试、真机 Worker、真机开放域、真机视区和 DPR、正式版并行预下载、微信上传包大小。本地预算、Node 模拟宿主和 mock 成功不能代替这些结果。第四轮独立复核尚未进行。
