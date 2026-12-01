# 微信小游戏第五轮复核修复

日期：2026-12-01。本文映射 [第五轮复核](./wegame-implementation-review-round5.md) 的唯一新阻断 R5-F1。复核原文保持为未通过的历史证据，没有改成通过。第四轮 [复核修复](./wegame-review-fixes-round4.md) 的 53 个文件、247 个测试不能证明这项已经消失。第六轮独立复核尚未进行。

本轮没有提交，没有发布，也没有启动 reviewer。`/tmp/mpbuild-review-round5.mjs` 未改。脚本退出码 0 只表示探针跑完并捕获了异常，不能记为构建通过。正式结论来自下面的诊断、字节和命令。R4-F1 的输入保护、输出根和报告拒绝没有回退。开发者工具、真机、真实 DPR、真实下载和微信上传计量仍未验证。副本清理只保证进程还活着时能删掉活动代次，不是崩溃级原子性。

## 命令

| 命令 | 退出码 | 结果 |
| --- | --- | --- |
| `pnpm build` | 0 | core `tsc -p tsconfig.build.json`，随后 cli `tsc` |
| `pnpm --filter @mpbuild/core test` | 0 | Vitest 54 个文件、252 个测试，0 失败。无未处理拒绝。新增 `wegame-review-round5.test.ts` 5 个测试 |
| `pnpm -C example/minigame run build` | 0 | `example/minigame/dist` |
| `pnpm -C example/minigame run verify` | 0 | 打印 `verified`、`simulated`、`self-test failures detected` |
| `pnpm -C example/minigame run build:worker-subpackage` | 0 | `example/minigame/dist-worker-subpackage` |
| `pnpm -C example/minigame run verify:worker-subpackage` | 0 | 同上三步 |
| `pnpm pack:check` | 0 | 再次构建后 `npm pack --dry-run`。core `mpbuild-core-5.0.0`，206 个文件，包 141.1 kB，解包 677.6 kB，shasum `d095ae345eff8613534ca19b362e5c9162ed8a48`。cli `mpbuild-cli-5.0.0`，7 个文件，3.3 kB，解包 10.0 kB，shasum `2a32230a43555c443178406e38a9a3c57cf043cc`。未留下 tarball，未发布 |

`self-test failures detected` 表示临时副本上的故意破坏被校验器拒绝。正式产物没有被改坏。两个变体是先后分别构建和校验的。npm 的 unknown env config 警告不是失败。

游戏源码本轮没有改，体积与第四轮相同。这是 mpbuild 本地字节预算，不是微信上传大小。23 个计入文件，14 个排除项（只有 sourcemap 和 `project.config.json`）。

- 默认：`example/minigame/reports/size.json`。主包 19220，普通分包 `stages/one` 1803、`stages/two` 1485、`single.js` 675，独立分包 `standalone` 7078，Worker 0，合计 30261。`game.js` 14383 字节，`build-flags.js` 279 字节。
- Worker 分包：`example/minigame/reports/size-worker-subpackage.json`。主包 18315，普通分包与独立分包同上，Worker 943，合计 30299。`game.js` 14383 字节，`build-flags.js` 283 字节。

## R5-F1

第四轮为了打破 ESM 叶子缓存，把跟踪到的每条本地边都改写成同目录 `.mpbuild-cfg-*`，并在 `import()` 返回后立刻删除这些副本。插件 `generate` 里稍后执行的字面量 `require('./payload.json')` 因此抛 `MODULE_NOT_FOUND`。wegame 与 weapp 走同一条 `loadConfig`。配置把 `import.meta.url` 存下来、`generate` 再去读这个 URL 时，副本已经不在，得到 `ENOENT`。直接 Node import 原始 CJS 配置再调用同一个 `generate` 仍返回 `YES`。顶层就 `require` 的对照也能构建。跟踪到 `payload.json` 只说明它在保护集和 watch 重载列表里，不表示加载时可以把它执行掉。

现在字面量 `require()` 保持原说明符。调用发生时按所在模块目录解析到项目里的原文件。加载阶段调用 `delete require.cache`，不执行这些模块，所以副作用仍留到第一次真正 `require`。同一进程里不重载就再 `run()` 一次，会命中 `require.cache`，副作用计数保持为 1。

静态 `import`、`export ... from`、`export *` 和 `import x = require()` 仍可能改写，因为只给父模块加查询串不能让 Node 丢掉叶子 URL 的缓存。规则是：

- 每条需要改写的本地说明符，按文件解析再 `realpath` 之后就是跟踪到的目标时，该入口在本进程的第一次求值直接 `import` 原文件。`import.meta.url` 就是这个源文件。这次不写副本。裸包名（例如 `node:fs`）不参与这次判断。
- TypeScript 无扩展名，以及 `.js` 对到 `.ts`，不是 Node 对原文件的解析。第一次也写同目录代次副本，并把说明符改成实际文件名。
- 同一入口之后的求值都用 `.mpbuild-cfg-<pid>-<time>-<rand>-<index><ext>`。只改写静态 import / re-export。这时 `import.meta.url` 是这次实际执行的副本，不是源路径。同目录 `new URL('./asset', import.meta.url)` 只能说明相邻文件还能解析，不能当成完整文件身份仍是源文件。
- JSON 和只被 `require` 的目标仍进入 `configDeps`，不复制，也不改写。

副本留到这一代退役。退役点是：同入口下一次成功加载、`releaseConfig`、外部 watch `close`，以及进程 `exit` 上的同步删除。下一次成功加载先登记新代次，再只删除同目录里不属于任何活动代次的 `.mpbuild-cfg-*`。加载失败只删除这一次写下的文件，不扫掉上一代表还在用的副本。第一次 `import` 失败也会记入已求值集合，因为 Node 会缓存失败的 ESM 求值；重试走新副本。`releaseConfig` 不清除这个集合，否则会再次 import 到已经缓存的旧 URL。

tick 内部调用 `close()` 得到 `nested`，不调用 `releaseConfig`。当前回调的剩余语句还要读这些副本。外部 `close()` 得到 `stopped` 之后才释放。监听器忽略以 `.mpbuild-cfg-` 开头的文件名，副本写到被监听的配置旁边时不会再触发一轮。

公开 API 是 `releaseConfig(config: { configPath?: string })`，从 `@mpbuild/core` 导出。它按配置入口的 realpath 丢掉当前代次。只加载一次、并且说明符已经是实际文件的库调用不会产生副本，不调用也可以。CLI 的 `inspect graph`、`analyze` 和单次 `build` 在 `finally` 里调用。`dev`、`--watch` 和 `build --watch` 一直等到进程退出，由下一次成功加载或 `exit` 清理。`kill -9` 可能留下副本；下次加载该目录时会清掉不属于活动代次的 `.mpbuild-cfg-*`。`importFresh` 使用的 `.mpbuild-fresh-*` 是另一个前缀，不在这套清理里。没有任何项目内依赖时仍走原来的 `importFresh`。

## 支持边界

跟踪的静态形式和第四轮相同，本轮没有扩大：

- `import`、`export { ... } from`、`export * from`。`import type` 和全部说明符都是 type-only 的跳过。
- CJS 与 TypeScript 里的字面量 `require()`。文本不改写。ESM 不把 `require()` 当依赖。
- `import x = require('./a')`。
- ESM 只认确切文件。CJS 与 TypeScript 的扩展名回退仍按第四轮。

不跟踪，也不声称已经覆盖：动态 `import()`、非字面量 `require`、裸包名、`node_modules`、项目根之外的文件、`resolve.alias`、配置对象里的 `entry` 字符串。读文件或解析失败时仍加载配置，并给出警告 `CONFIG_DEPS_UNTRACKED`。从零依赖变成有依赖的同一次进程没有单独处理。

## 探针

`pnpm build` 之后原样执行 `node /tmp/mpbuild-review-round5.mjs`。进程退出码 0。退出码不是通过条件。原先失败的三项现在是：

```text
lazy-cjs loaded deps ['payload.json'] errors [] temporary files []
eager-cjs loaded deps ['payload.json'] errors [] temporary files []
ts-static loaded deps ['settings.ts'] errors [] temporary files [两个 .mpbuild-cfg-*.ts]
meta-self loaded deps ['dep.mjs'] errors [] temporary files []
lazy-weapp loaded deps ['payload.json'] errors [] temporary files []
```

直接 import 原始 CJS 配置再调用 `generate` 仍打印 `YES`。`meta-self` 没有 `ENOENT`，也没有临时文件，因为 `./dep.mjs` 已经是实际文件，第一次求值用的是源模块。`ts-static` 的 `./settings` 没有扩展名，第一次就必须写副本才能让 Node 找到 `settings.ts`；探针不调用 `releaseConfig`，所以这两个 `.mpbuild-cfg-*.ts` 会留在临时项目里。这是这条路径的预期，不是 `MODULE_NOT_FOUND`。

## 修复矩阵

| 项 | 修改 | 回归 | 结果 | 仍未验证 |
| --- | --- | --- | --- | --- |
| R5-F1 延迟 require | `require()` 不改写；加载时只丢 `require.cache` | CJS 插件首次 `generate` 与再次 `run()` 都写出 `YES`，副作用在加载后仍是未执行，第二次 `run()` 不重复执行。weapp 同例写出 `YES`。真实 watch 把 payload 从 `ONE` 改到 `TWO` 后产物用新值，`close` 后没有 `.mpbuild-cfg-*` | 通过 | 动态 `import()`、裸包名、根外文件、`resolve.alias` |
| R5-F1 模块身份与副本寿命 | 第一次确切文件用原 URL；之后和 TypeScript 扩展名回退用代次副本。`releaseConfig`、外部 `close`、下次成功加载、进程 `exit` 退役 | `import.meta.url` 第一次可读且 realpath 等于源配置；下一代是 `.mpbuild-cfg-*` 且可读；再下一代加载成功后上一代 `ENOENT`。稍后加载失败只留下空的临时文件集合，拒绝的是本次错误，没有未处理拒绝。R4 的输出根、报告和 root 反例仍拒绝 | 通过 | 开发者工具、真机、真实 DPR、真实下载、上传计量；`kill -9` 后的残留要等下次加载才扫掉 |

根、源码、npm、shared、demo 和 watch 的既有测试在同一轮 252 个测试里通过。weapp 的写出路径没有改成 wegame 的目录替换。
