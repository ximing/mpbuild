# 微信小游戏第六轮复核修复

日期：2026-12-01。本文映射 [第六轮复核](./wegame-implementation-review-round6.md) 的 R6-F1、R6-F2 和 R6-F3。复核原文保持为未通过的历史证据，没有改成通过。第五轮 [复核修复](./wegame-review-fixes-round5.md) 的 54 个文件、252 个测试不能证明这三项已经消失。第七轮独立复核尚未进行。

本轮没有提交，没有发布，也没有启动 reviewer。`/tmp/mpbuild-review-round6.mjs` 和 `/tmp/mpbuild-review-r6-watch.mjs` 未改。脚本退出码 0 只表示探针跑完并捕获了异常，不能记为通过。正式结论来自下面的诊断、字节和命令。R5-F1 的延迟 `require` 和 R4-F1 的输入保护没有回退。开发者工具、真机、真实 DPR、真实下载和微信上传计量仍未验证。本进程只删除自己登记并退役的文件，不承诺崩溃残留会被自动回收。

## 命令

| 命令 | 退出码 | 结果 |
| --- | --- | --- |
| `pnpm build` | 0 | core `tsc -p tsconfig.build.json`，随后 cli `tsc` |
| `pnpm --filter @mpbuild/core test` | 0 | Vitest 55 个文件、259 个测试，0 失败。无未处理拒绝。新增 `wegame-review-round6.test.ts` 7 个测试 |
| `pnpm -C example/minigame run build` | 0 | `example/minigame/dist` |
| `pnpm -C example/minigame run verify` | 0 | 打印 `verified`、`simulated`、`self-test failures detected` |
| `pnpm -C example/minigame run build:worker-subpackage` | 0 | `example/minigame/dist-worker-subpackage` |
| `pnpm -C example/minigame run verify:worker-subpackage` | 0 | 同上三步 |
| `pnpm pack:check` | 0 | 再次构建后 `npm pack --dry-run`。core `mpbuild-core-5.0.0`，206 个文件，包 142.7 kB，解包 682.5 kB，shasum `d8beac626674b94a125c639f07157b8d88785e90`。cli `mpbuild-cli-5.0.0`，7 个文件，3.3 kB，解包 10.0 kB，shasum `2a32230a43555c443178406e38a9a3c57cf043cc`。未留下 tarball，未发布 |

`self-test failures detected` 表示临时副本上的故意破坏被校验器拒绝。正式产物没有被改坏。两个变体是先后分别构建和校验的。npm 的 unknown env config 警告不是失败。CLI 源码本轮没有改，cli shasum 与第五轮记录相同。

游戏源码本轮没有改，体积与第五轮相同。这是 mpbuild 本地字节预算，不是微信上传大小。23 个计入文件，14 个排除项（只有 sourcemap 和 `project.config.json`）。

- 默认：`example/minigame/reports/size.json`。主包 19220，普通分包 `stages/one` 1803、`stages/two` 1485、`single.js` 675，独立分包 `standalone` 7078，Worker 0，合计 30261。`game.js` 14383 字节，`build-flags.js` 279 字节。
- Worker 分包：`example/minigame/reports/size-worker-subpackage.json`。主包 18315，普通分包与独立分包同上，Worker 943，合计 30299。`game.js` 14383 字节，`build-flags.js` 283 字节。

## 代次资源

三条阻断是同一套所有权问题，不再按路径扫描或按 `configPath` 猜测当前代。

每个成功返回的配置对象带一个不可枚举的代次 token。这个 token 只指向本进程为这次加载登记的文件列表。对象展开和 `Object.assign` 都不会复制它。`reloadConfig` 在写完新字段之后，把 token 从临时对象移到被原地更新的那个对象上。临时对象再释放是空操作。

加载分成三步：

1. 创建候选。需要副本时才把入口和静态 import / re-export 写到同目录 `.mpbuild-cfg-<pid>-<序号>-<time>-<rand>-<index><ext>`。字面量 `require()` 仍不改写，加载阶段只丢掉 `require.cache`，不执行这些模块。
2. 校验。schema、target、`entry` 是否必填，以及 `loadAppEntry`，都在激活之前完成。
3. 激活。全部成功后，这一代成为该入口的活动代，并只删除本进程登记的上一代文件。任一步失败只删除这一次的候选。

`releaseConfig(config)` 只退役这个对象上的 token。同一入口后一次成功的 `loadConfig` 已经把旧代标成退役，所以再释放旧对象是空操作，不会碰到新对象的文件。重复释放也是空操作。只有 `configPath`、没有 token 的对象不会删除任何文件。同一入口同时只有一个活动代次；两个 `loadConfig` 结果不共享一代。复制出来的对象没有释放身份。

本进程 `exit` 只删除自己还登记着的文件。没有目录扫描，也不再把不在本进程 live 表里的 `.mpbuild-cfg-*` 当成垃圾。另一个存活进程的活动副本会留下来。`kill -9` 留下的文件也不会在下次加载时被回收。这不是崩溃级原子性。

tick 内部 `close()` 仍返回 `nested`，不释放。外部 `close()` 返回 `stopped` 之后，才释放 compiler 持有的那个配置对象。CLI 的 `inspect graph`、`analyze` 和单次 `build` 仍在 `finally` 里释放自己拿到的对象。`dev` / `--watch` 保持到进程退出。

## 支持边界

跟踪的静态形式没有扩大，延迟 `require` 仍到调用时才执行。不跟踪动态 `import()`、非字面量 `require`、裸包名、`node_modules`、项目根之外的文件、`import type`、`resolve.alias` 和配置对象里的 `entry` 字符串。说明符已经是实际文件时，同一进程该入口的第一次求值仍直接 import 原文件，`import.meta.url` 就是该源文件。之后的求值，以及 TypeScript 无扩展名或 `.js` 对到 `.ts`，仍用代次副本；那时 `import.meta.url` 是这次实际执行的副本。同目录能解析相邻文件，不等于完整文件身份仍是源路径。

## 探针

`pnpm build` 之后原样执行 `node /tmp/mpbuild-review-round6.mjs`。进程退出码 0。退出码不是通过条件。原先三处 ENOENT 现在是：

```text
foreign before YES
child exit 0
foreign after YES
stale before YES
stale after YES
schema rejected ZodError
old generation after failed load YES
zero initial mjs one
zero next mjs two
zero initial js one
zero next js two
```

`node /tmp/mpbuild-review-r6-watch.mjs` 同样退出码 0。wegame 与 weapp 都是：加载后副作用计数 `undefined`，连续两次 `run` 输出 `ONE` 且计数为 1，watch 把 payload 改成 `TWO`，外部 `close` 后计数为 2。没有 `TIMEOUT` 或 `ERROR`。

## 修复矩阵

| 项 | 修改 | 回归 | 结果 | 仍未验证 |
| --- | --- | --- | --- | --- |
| R6-F1 只清理本进程拥有且退役的文件 | 去掉按目录前缀扫描。`exit` 和释放只删登记过的路径 | 父进程活动插件在子进程对同一项目加载两次、释放并退出后仍读到 YES。事先放好的 `.mpbuild-cfg-not-this-process.mjs` 仍在 | 通过 | 跨进程崩溃残留回收。没有可靠所有权协议，不做 |
| R6-F2 释放绑定到对象代次 | token 不可枚举。`reloadConfig` 显式转移。`releaseConfig` 不再按 `configPath` 删除当前代 | 释放旧对象两次后新对象仍是 YES。成功的下一次加载让旧副本 `ENOENT`，新对象仍可读。再释放旧对象不影响新对象。重复释放新对象不抛错。只有 `configPath` 的对象不删文件。不同项目根互不影响。`reloadConfig` 失败后原地对象仍可读，成功转移后的释放才会删掉它的副本 | 通过 | 同一代次的多个持有者。复制对象不会得到释放身份 |
| R6-F3 校验成功后才换代 | 候选、完整 `loadConfig`、激活退役分开 | 已有活动副本时，schema（`ZodError`）、`UNKNOWN_TARGET`、`ENTRY_LOAD` 都只删候选。旧插件仍是 YES，临时文件数量不变。watch 在 tick 内 `close` 返回后副本仍在；外部 `close` 才删掉它，且没有死锁 | 通过 | 开发者工具、真机、真实 DPR、真实下载、上传计量 |

根、源码、npm、shared、demo 和 watch 的既有测试在同一轮 259 个测试里通过。weapp 的写出路径没有改成 wegame 的目录替换。
