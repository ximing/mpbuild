# 微信小游戏实现复核修复

日期：2026-12-01。本文映射 [实现复核](./wegame-implementation-review.md) 的 R1–R10 和“其他明确验收缺口”P2。复核原文保持为未通过的历史证据，没有改成通过。2026-11-30 的 204 个测试不是本表的验收依据。

本轮没有提交，没有发布，也没有启动第二轮 reviewer。开发者工具和真机未跑，见 [验收记录](./wegame-validation.md) 的未验证表。

## 命令

| 命令 | 退出码 | 结果 |
| --- | --- | --- |
| `pnpm build` | 0 | core 与 cli 的 `tsc` 通过 |
| `pnpm --filter @mpbuild/core test` | 0 | 50 个文件，217 个测试，0 失败 |
| `pnpm -C example/minigame run build` | 0 | `example/minigame/dist` |
| `pnpm -C example/minigame run verify` | 0 | `verified`、`simulated`、`self-test failures detected` |
| `pnpm -C example/minigame run build:worker-subpackage` | 0 | `example/minigame/dist-worker-subpackage` |
| `pnpm -C example/minigame run verify:worker-subpackage` | 0 | 同上三步 |
| `pnpm pack:check` | 0 | `npm pack --dry-run`，未发布 |

`/tmp/mpbuild-review-repro.mjs`、`/tmp/mpbuild-review-watch.mjs`、`/tmp/mpbuild-review-demo.mjs` 未改。对应断言在 `packages/core/src/__tests__/wegame-review.test.ts`、`example/minigame/scripts/simulate-host.mjs` 和 `example/minigame/scripts/verify-selftest.mjs`。

## 修复矩阵

| 项 | 修改 | 回归 | 结果 | 仍未验证 |
| --- | --- | --- | --- | --- |
| R1 | `packages/core/src/wegame/rewrite.ts` 用 SWC 1-based UTF-8 span 定位字面量，转义按 raw 还原。计划边找不到或 span 对不上时返回 `WEGAME_REWRITE_MISS`，不静默保留旧说明符 | `wegame-review.test.ts`：中文/emoji/`\u0074`、minify 后两次构建哈希相同、缺失边 | 通过 | 开发者工具里的压缩脚本 |
| R2 | `wegame/script.ts` 记录 `import = require`，拒绝 `require` 当值和 `import.meta` / `__filename`。`compile/emit.ts` 在改写后用 `auditCompiledScript` 检查 Node 内置和计划外说明符。`graph/walk.ts` 把这些诊断送入图 | 同文件：import-equals 产出 `data.json.js`；逃逸和 `import.meta` 后输出树 SHA 不变且没有 `require("url")`；`require ('./kept.js')` 通过，`require('./' + 'x')` 为 `WEGAME_DYNAMIC_SPECIFIER` | 通过 | 真机模块加载 |
| R3 | `plugin/project-config.ts` 对已有文件返回 `{ preserve: true }`。`compiler.ts` 始终把 `project.config.json` 放进保留集 | 真实 chokidar：写入 `appid: user-value` 和 `setting.customFlag` 后，两次脚本修改和一次资源修改都不改变该文件字节 | 通过 | 开发者工具保存项目配置后的再编译 |
| R4 | `compiler.ts` `executeWegame` 在内存中完成 transform、rewrite、插件生成、路径冲突、最终目录、Worker 约束、预算和 sizeReport 路径检查，成功后才 `commitStagedOutput`。失败走 `hold`，不写盘，不替换上一份 graph/plan/dests | 同一编译器上：主包预算 1 字节且源码改为 `boot = 99`、两个插件写同一 `dup.txt`、`data.json` 为 `{`、用户把 `compileType` 改成 `miniprogram`。失败码分别是 `WEGAME_SIZE_BUDGET`、`WEGAME_OUTPUT_CONFLICT`、`TRANSFORM_FAIL`、`WEGAME_PROJECT_CONFIG`。输出树 SHA 保持失败前的值 | 通过 | 磁盘满或写到一半被杀死的进程级崩溃 |
| R5 | `wegame/size.ts` 按最终相对路径归包。Worker 非 JS 是 `WEGAME_WORKER_OUTPUT`。extras 用自己的 upload。已知包内的未管理文件记 `unmanaged-conservative`。逃出输出目录的条目记 `unmanaged-undetermined` 且不计入 | 插件写入 `workers/bad.map` 与 `workers/pic.png` 失败且不落盘。`clean: false` 下已有 `workers/evil.png` 使下一次构建失败并保留 `boot = 1`。`solo/extra.bin` 计入 `totals.independent.solo`。`USER.bin` 与 `solo/kept.bin` 按包计入 | 通过 | 微信上传工具对 ignore/压缩的实际取舍 |
| R6 | `watch/watcher.ts` 的 `update` 增删路径并在 arm 窗口忽略旧 mtime。`compiler.ts` 用 getter 持有最新 graph，配置重载和 tick 之后调用 `update`。输出目录内的文件不触发监听 | 真实 chokidar：`src` 切到 `new-src` 后旧 `src/game.ts` 不改变产物，新文件能到 99；`dist` 与 `out2` 往返；`wegame` 到独立输出目录的 weapp 再回到 wegame 后源码修改仍重建。npm `pad`、`@kit` 子项目切换、插件 `probe.txt` 都在加入后的下一次修改触发重建 | 通过 | 编辑器原子保存以外的文件系统事件 |
| R7 | `example/minigame/src/shared/session.ts` 在官方 `GameGlobal` 上幂等创建 `mpbuildDemo`，不替换平台对象。`single.ts` 内联同一命名空间。模拟宿主预置 `platformStamp` 和宿主 `exec`，不预填业务状态 | `simulate-host.mjs`：平台字段保持 `keep`，宿主 `stage-one` 保持 99；重复 `gameGlobal()` 不重置执行次数。默认变体和 Worker 分包变体都通过 | 通过 | 开发者工具里的真实 `GameGlobal` |
| R8 | `standalone/local.ts` 记录唯一上屏 canvas 和 `release`。`wx.offTouchStart` 解绑。主包 `game.ts` 优先复用这块 canvas，不再创建第二块。成功加载 `__GAME__` 后不把独立包画面再画上去 | 冷启动后 `canvases.length === 1` 且为 onscreen，监听数为 1，主包菜单出现，再点 Play 进入 `playing`。主包自己的首次 `createCanvas` 也是唯一上屏 canvas | 通过 | 真机独立分包冷启动和触摸 |
| R9 | 主包 `postMessage` 后用 `requestAnimationFrame` 合成共享 canvas。Restart、Play 和其他离开路径调用 `cancelAnimationFrame` 并清空共享 canvas。开放域没有反向 `postMessage` | 模拟宿主把 `postMessage` 放进 microtask，合成发生在后续帧，文本为 `COMPOSITED:local`。Restart 之后迟到消息不再增加合成次数。`openPostedBack` 为假 | 通过 | 真机开放数据域和共享画布 |
| R10 | `scripts/verify-output.mjs` 用 `@swc/core` AST 做语法和相对依赖检查，比较独立包的具体 root，接受 `subpackages` 或 `subPackages`，两边同时存在则报错。磁盘文件与报告双向对齐，并重算 main/normal/independent/worker/total。`verify-selftest.mjs` 先同步无关字节再断言专属诊断 | 删除 JSON 包装是 `does not resolve`。Worker `.map` 是 `worker output is not js`。PNG 改字节是 `checksum mismatch`。`compileType`、带空格的 `require`、拼接 `require`、独立包跨 root、两个清单字段都命中专属文本，且没有用 size mismatch 代替。只含 `require(...)` 字符串和单独的 `subPackages` 被接受。两个变体都通过 | 通过 | 微信开发者工具自己的依赖检查 |
| P2 | `stages/one` 与 `stages/two` 实现 `enter`、`paint`、`press`。主包加载成功后调用 `enter`。Stage 1、主包和独立包对图片调用 `drawImage`。`loadSubpackage` 的 `onProgressUpdate` 写入 `progress <name> <percent>%`。触摸按 `windowWidth/windowHeight` 换成 320×480，canvas 宽度为逻辑宽度乘 DPR。`docs/wegame-design.md` 不再写“尚未实现”，第 11 节改为事务提交。README 与验收记录同步 | 模拟宿主看到 `stage-two scene`、`stage-two hit` 且此时还没有 `score:25`；Stage 1 为 `DRAWN:stages/one/assets/badge.png` 且分数 25。失败加载可见 `progress stage-two 40%`。640×960 DPR 2 下 clientX 20 落空、172 命中；480×640 DPR 3 下独立包按钮同样有落空和命中，并且 `fillRect` 画出了按钮 | 通过 | 开发者工具和真机上的可见命中、进度条和画布 |

## 产物位置

- 默认构建：`example/minigame/dist`，报告 `example/minigame/reports/size.json`。主包 19093，普通分包 1803 / 1485 / 675，独立分包 7078，合计 30134。23 个计入文件，14 个排除项。
- Worker 分包变体：`example/minigame/dist-worker-subpackage`，报告 `example/minigame/reports/size-worker-subpackage.json`。Worker 943，主包 18188，合计 30172。
- `src-worker-subpackage/` 由 `example/minigame/scripts/build.mjs` 从 `src/` 复制生成，不是手改的第二份实现。

## 剩余未验证

开发者工具导入、真机冷启动、真机分包下载与失败重试、真机 Worker、真机开放域、真机视区和 DPR、正式版并行预下载、微信上传包大小。本地预算和 Node 模拟宿主不能代替这些结果。第二轮独立复核尚未进行。
