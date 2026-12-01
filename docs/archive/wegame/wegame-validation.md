# 微信小游戏实现验收记录

最终状态（2026-12-01）：[第七轮 Codex 独立复核通过](./wegame-implementation-review-round7.md)，所有已报告阻断已关闭。独立运行 build、55 文件 / 259 测试、两种 demo 构建与校验、pack:check 均退出 0。本段记录本地复核时的状态。后续开发者工具模拟器验证、配置勘误和预览打包结果见 [模拟器验收](./wegame-simulator-validation.md)；真机未验证。

日期：2026-12-01。工作目录：仓库根 `/Users/ximing/project/mygithub/mpbuild`。实现说明见 [设计](../../wegame-design.md) 第 11 节。2026-11-30 的 49 个文件、204 个测试记录只覆盖当时的基线，不能证明 [实现复核](./wegame-implementation-review.md) 里的 R1–R10 和 P2 已经消失。第一轮修复见 [复核修复](./wegame-review-fixes.md)，当时是 50 个文件、217 个测试；那一轮记录不能证明 [第二轮复核](./wegame-implementation-review-round2.md) 的 R2-N1 至 R2-N8 已经消失。第二轮修复见 [第二轮复核修复](./wegame-review-fixes-round2.md)，当时是 51 个文件、231 个测试；那一轮记录不能证明 [第三轮复核](./wegame-implementation-review-round3.md) 的 R3-F1 至 R3-F5 已经消失。第三轮修复见 [第三轮复核修复](./wegame-review-fixes-round3.md)，当时是 52 个文件、240 个测试；那一轮记录不能证明 [第四轮复核](./wegame-implementation-review-round4.md) 的 R4-F1 已经消失。第四轮修复见 [第四轮复核修复](./wegame-review-fixes-round4.md)，当时是 53 个文件、247 个测试；那一轮记录不能证明 [第五轮复核](./wegame-implementation-review-round5.md) 的 R5-F1 已经消失。第五轮修复见 [第五轮复核修复](./wegame-review-fixes-round5.md)，当时是 54 个文件、252 个测试；那一轮记录不能证明 [第六轮复核](./wegame-implementation-review-round6.md) 的 R6-F1、R6-F2 和 R6-F3 已经消失。第六轮修复见 [第六轮复核修复](./wegame-review-fixes-round6.md)。以下命令是第六轮修复之后重新跑的，均退出码 0，且没有未处理拒绝。第六轮探针退出码 0 只表示采集完成，通过条件是父进程在子进程加载并释放之后仍读到 YES、释放旧对象之后活动配置仍是 YES、schema 失败后旧活动代仍是 YES。Node 模拟宿主不是微信开发者工具或真机。

## 命令

| 命令 | 退出码 | 结果 |
| --- | --- | --- |
| `pnpm build` | 0 | `@mpbuild/core` 与 `@mpbuild/cli` 的 `tsc` 通过 |
| `pnpm --filter @mpbuild/core test` | 0 | Vitest 55 个文件、259 个测试通过，0 失败。新增 `wegame-review-round6.test.ts` 7 个测试覆盖 R6-F1/F2/F3；第五轮 5 个、第四轮 7 个、第三轮 9 个、第二轮 14 个和第一轮 `wegame-review.test.ts` 仍在同一轮通过 |
| `pnpm -C example/minigame run build` | 0 | CLI `packages/cli/bin/mpb.js build`，产物 `example/minigame/dist` |
| `pnpm -C example/minigame run verify` | 0 | 输出校验、模拟宿主、校验器自测均通过。打印 `verified`、`simulated`、`self-test failures detected` |
| `pnpm -C example/minigame run build:worker-subpackage` | 0 | 独立源码根 `src-worker-subpackage`，产物 `example/minigame/dist-worker-subpackage` |
| `pnpm -C example/minigame run verify:worker-subpackage` | 0 | 同上三步，针对 Worker 专用分包产物 |
| `pnpm pack:check` | 0 | core/cli 再次构建，`npm pack --dry-run` 成功，未留下 tarball，未发布。core shasum `d8beac626674b94a125c639f07157b8d88785e90`（206 个文件，包 142.7 kB，解包 682.5 kB），cli shasum `2a32230a43555c443178406e38a9a3c57cf043cc`（7 个文件，3.3 kB，解包 10.0 kB） |

`self-test failures detected` 表示临时副本上的故意破坏被校验器拒绝。正式产物没有被改坏。自测断言的是具体诊断，并先同步无关的体积元数据。

## 产物与体积

| 变体 | 目录 | 报告 |
| --- | --- | --- |
| 普通 Worker 字符串 | `example/minigame/dist` | `example/minigame/reports/size.json` |
| Worker `isSubpackage: true` | `example/minigame/dist-worker-subpackage` | `example/minigame/reports/size-worker-subpackage.json` |

第七轮本地复核时的历史体积（后续 UI 修复已改变字节，以当前 reports 为准）：主包 19220，普通分包 `stages/one` 1803、`stages/two` 1485、`single.js` 675，独立分包 `standalone` 7078，Worker 专用包 0，合计 30261。23 个计入文件，14 个排除项（只有 sourcemap 与 `project.config.json`）。`game.js` 14383 字节，`build-flags.js` 279 字节。Worker 专用分包变体把 Worker 计为 943 字节，主包 18315，合计 30299；`game.js` 仍是 14383，`build-flags.js` 283。游戏源码本轮没有改，这些数字与第二轮相同。相对第一轮 19093/30134 与 18188/30172，主包和合计各增加 127，因为 `game.ts` 去掉了主域 `sharedCanvas.getContext` 清理并保留了说明注释。这是 mpbuild 本地预算，不是微信上传大小。普通分包没有单独的 4MB 上限。未归类到已知包的文件会保守计入所在包；只有路径无法归属时才排除，并写明 `unmanaged-undetermined`。

`project.config.json` 由插件在文件不存在时生成。已有文件保持原字节。`compileType` 为 `game`（后续模拟器实测纠正），`miniprogramRoot` 为 `./`，没有 `gameRoot`。示例 AppID 是占位符 `replace-with-real-minigame-appid`。

## 已覆盖的自动化

- 提交与回滚：预算、插件路径冲突、损坏 JSON、用户改坏的 `project.config.json` 在替换输出目录之前失败。输出根等于或盖住项目根、源码根、子项目根、被引用依赖包，或根符号链接指向这些位置，也在提交前以 `WEGAME_OUTPUT_ROOT` 拒绝。正常 `dist` 允许。报告的符号链接、与源码/配置/输出同一 `dev:ino`、以及落在受保护根内，以 `WEGAME_SIZE_REPORT` 拒绝；合法旧报告用临时文件替换，不截断另一个硬链接。报告父级是普通文件时在目录改名之前失败。目录已经挪走并且第一份独占写入成功后，第二次写同一路径抛 `EEXIST`，旧树和旧报告字节恢复，并且不 `remember()`。进程在改名和恢复之间被杀死时，不保证崩溃级原子性。插件 `preserve: true` 包括嵌套文件，clean 后仍在，并走同一套路径检查。
- 完整输入集：早期预检仍在插件之前。`generate` 之后把图里的输入、配置入口、`configDeps` 和本轮 `addWatchFile` 收成同一份集合，再查输出根和报告。相对路径按项目根解析，再走真实祖先和 `dev:ino`。`output` 等于 copy 输入所在目录、报告等于该输入、报告等于 re-export 出来的配置模块、报告或输出根等于 `generate` 期间才声明的文件，都在提交前失败，源文件和已有产物的 SHA 不变。正常 `dist` 加输出树外的报告成功。传递配置依赖改动后会重载。符号链接收成 realpath，硬链接靠 `dev:ino`。动态 `import()`、裸包名、项目根外文件、`import type` 和 `resolve.alias` 不记入 `configDeps`；解析失败时是 `CONFIG_DEPS_UNTRACKED` 警告，不表示全部依赖已跟踪。显式 `entry` 仍是 `WEGAME_ENTRY_CONFLICT`。不为 `media` 或 `settings` 这两个名字做特判。字面量 `require` 保持原路径，到调用时才读原文件，加载不提前执行它。说明符已经是实际文件时，第一次求值的 `import.meta.url` 是源文件。之后的求值，以及 TypeScript 无扩展名或 `.js` 对到 `.ts`，使用同目录 `.mpbuild-cfg-*`；那时 `import.meta.url` 是实际执行的副本。候选要等 schema、target、entry 和 resolve 全部成功才激活。激活时只删除本进程登记的上一代文件。失败只删除候选，已有活动配置继续可用。`releaseConfig` 只释放绑在该对象上的代次；释放旧对象不会删掉新的活动代。`reloadConfig` 把代次身份移到原地更新的对象上。CLI 单次 `inspect` / `analyze` / `build` 在结束时释放自己的配置对象；watch 命令保持到进程退出。本进程只清理自己登记并退役的文件，不扫描目录。别的进程正在使用的副本，以及 `kill -9` 留下的副本，都不会在下次加载时被回收。这不是崩溃级原子性。
- 真实 chokidar：用户多次修改 `appid` 和 `setting` 后，脚本与资源增量不覆盖该文件。`src`、`output.dir`、`target` 往返后旧目录不再驱动构建。新增 npm 依赖、子项目和插件 `addWatchFile` 之后，对应文件的后续修改会重建。
- UTF-8 span：中文、emoji 和 `require('./da\u0074a.json')` 在 minify 与 transform cache 下改写到 `data.json.js`，两次构建哈希相同。计划中的依赖找不到时是 `WEGAME_REWRITE_MISS`。
- `import data = require('./data.json')` 进入图并改写。`require` 当值、`import.meta` 失败且不写出 `require("url")`。编译后审计拒绝 Node 内置和 `require('./' + 'x')`，接受带空格的字面量 `require`。
- 最终树把插件 extras 和未管理文件按路径归包。独立包 extras 进 `totals.independent`。Worker 目录出现非 JS（插件产物或 `clean: false` 残留）时构建失败且不改上一棵树。
- 最终 JS：每个最终文件，包括计划内产物、插件和未管理脚本，都用 JavaScript parser 检查。源码提取仍用 TypeScript parser。`export const`、类型标注和未转换的 `import()` 在提交前拒绝，上一棵树保持不变。计划允许集只放行合法 shared 边，不跳过 Node 内置、`require` 逃逸或计划外依赖。计划内普通包对主包 shared 单例的相对 `require` 仍然合法。源码里的 TypeScript/ESM 仍编译成 CJS。Worker 文件是 `.js` 不够。
- 可清理清单只含本次写出的路径。`clean: false` 连续三次 `run()`，以及 watch 里的脚本改写和资源增删，都留下未管理的 `USER.txt`。真正撤销的分包产物会被删除。第一次 `clean: true` 仍会换掉整个输出目录。
- wegame 的 `generate` 在提交前运行，`outputDir` 是上一轮；本轮字节用 `readStagedFile` / `listStagedFiles`，返回的是副本。weapp 仍在写出之后调用 `generate`。冷构建和热构建的 `snapshot.txt` 与本轮 `game.js` 字节相同。只读插件改返回的 Buffer 不会改已提交的 `game.js`。
- 模拟宿主：官方 `GameGlobal` 上的 `mpbuildDemo` 幂等初始化，不替换 `platformStamp` 和宿主 `exec`。两个普通分包会 `enter`；Stage 2 命中不加分；Stage 1 与独立包、主包图片走 `drawImage`。`onProgressUpdate` 写入可见的 `progress` 行。冷启动实际执行主包，只保留一块上屏 Canvas，并解绑旧触摸。开放域消息异步送达，下一帧合成。离开开放域只取消帧循环并丢掉共享画布引用，主域不调用 `sharedCanvas.getContext`。主域拿到的共享画布拒绝 `getContext`，开放域自己的 `wx.getSharedCanvas` 仍可绘制。Restart 后迟到消息不再合成，重新进入后再合成。640×960 DPR 2 与 480×640 DPR 3 的按钮有命中和落空。这不是微信验证。
- 校验器从磁盘文件和有限排除白名单重建字节、分类和合计，不相信任意 `excluded` / `reason`。白名单只有 `project.config.json` 的 `project-config` 和非 Worker `*.map` 的 `sourcemap`。它用 JavaScript parser 拒绝 ESM、TypeScript 残留和未转换的 `import()`，不用字符串正则。`require ('../game.js')`、`require('../' + 'game.js')`、`const r = require` 的跨域取值、字符串里的假 `require`、`subPackages`、两个清单字段同时存在、独立包跨 root、exclude-all 零体积、`export const`、类型标注和 `import()`，都有专属断言。改坏副本后先按磁盘重写报告字节。非法排除不计入重算合计。
- watch 在提交产物之前更新监听路径。外部 `close()` 等待正在进行的 tick，返回后不再写盘或回调。tick 内部调用 `close()` 不等待自己。tick 拒绝进入 `onError` / `WATCH_FLUSH`，没有未处理拒绝。测试用 Promise gate，不用 sleep 竞态。
- 小程序回归仍在同一轮 259 个测试里：`gold-demo`、`coverage-app`、`build`、`platform`、`fake-adapter`，以及既有 plan/analyze/rewrite/watch/npm/cache。`project.config.json` 已存在时插件返回 `preserve: true`，不覆盖内容。weapp 的写出路径没有改成 wegame 的目录替换。第五轮 5 个测试覆盖 CJS 与 weapp 的延迟 `require`。第六轮 7 个测试覆盖跨进程代次、旧对象释放、校验失败时保留活动代、不同入口、watch 内部关闭和外部关闭。

## 本地复核当时未验证的项目

以下是第七轮复核时的清单；模拟器项目的后续结果以 [模拟器验收](./wegame-simulator-validation.md) 为准。

| 级别 | 状态 | 手动步骤 |
| --- | --- | --- |
| 开发者工具导入、基础库、各按钮与独立编译 | 未验证 | 见 `example/minigame/README.md`。导入 `dist` 或 `dist-worker-subpackage`，基础库至少 3.4.9，替换真实小游戏 AppID |
| 真机主包与独立分包冷启动 | 未验证 | 开发者工具预览到真机后重复 README 的点击、加载、Worker 和开放域步骤 |
| 预下载后的真实下载与失败重试 | 未验证 | 真机断网或弱网下点 Stage 2，确认失败文案和重试。模拟器里的失败是测试注入 |
| Worker 消息往返 | 未验证 | 真机点 Worker，应看到 `worker total 20` |
| 开放域显示 | 未验证 | 真机点 Open data，主画面出现开放域绘制的 `local` 分数。这不是好友排行 |
| 视区、DPR 与逻辑坐标 | 未验证 | 开发者工具里改变模拟器尺寸后，点 Play、Stage 2 和独立包按钮的边缘。自动化只在 Node 模拟宿主里用 640×960 DPR 2 和 480×640 DPR 3 |
| 正式版并行预下载 | 未验证 | `parallelPreloadSubpackages` 只声明了 `stage-one`。W8 说明效果只在正式版出现 |
| 微信上传包大小 | 未验证 | `reports/size.json` 是本地字节预算，不是上传口径 |

没有登录、支付、广告或好友排行云权限。demo 不代表微信全部业务 API。本记录不是第七轮独立复核结论。第一轮、第二轮、第三轮、第四轮、第五轮和第六轮复核原文仍是未通过的历史证据。
