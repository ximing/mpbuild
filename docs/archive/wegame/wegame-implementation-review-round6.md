# 微信小游戏实现独立复核（第六轮）

日期：2026-12-01（Asia/Shanghai）。基线：当前共享工作区、第五轮修复矩阵与最新 validation。**结论：R5-F1 原始失败已关闭，但新增代次生命周期存在三个可复现阻断，整体仍不通过，暂不可交付。** 这不是因缺少微信平台实测而拒绝交付。

本轮只新增本报告，未改实现或历史记录；未提交、发布、启动 worker。所有破坏性清理反例仅涉及本轮系统临时项目。原 `/tmp/mpbuild-review-round5.mjs` 保留并原样执行。

## 原问题与正常路径

| 项目 | 本轮结果 |
| --- | --- |
| R5-F1 首次/重复延迟 require | **closed**：旧 lazy-cjs/lazy-weapp 均 errors=[]；独立真实编译器探针在 loadConfig 后副作用计数 undefined，连续两次 run 输出 ONE、计数仍为 1。没有提前执行 payload。 |
| wegame 和 weapp 真实 watch | **pass**：独立 `/tmp/mpbuild-review-r6-watch.mjs` 对两种 target 分别修改 payload，均输出 TWO，计数变成 2，外部 close 完成。 |
| import.meta 活动配置读取 | **正常单配置路径 pass**：旧 meta-self 无 ENOENT；定向测试依次加载 one/two/three，副本在当前代存活，成功切换后旧代清理。受下方跨进程/错误释放/失败切换影响时仍会失效。 |
| ESM 传递重载/R4 输入保护 | **pass**：定向 7 项 R4 回归通过，旧 R4 三损坏样例仍拒绝且输入保留；配置叶子真实 watch 重载通过。 |
| 零依赖 → 有依赖 | 独立同进程 `.mjs` 和 commonjs `.js` 分别从 src=one 改为静态依赖提供 src=two，loadConfig 均返回 two，未复现开发者矩阵所提示的旧值问题。本项不列为 finding。 |

## 新 findings

### R6-F1 · P1 · sweep 会删除另一个存活进程的活动代次

位置：`packages/core/src/config/deps.ts:248`（sweep）、`:263` 起遍历前缀和删除；触发点包括首次加载的 sweep 及 `:206` 的代次登记后 sweep。

keep 集合仅来自本进程 live Map；目录里任何 `.mpbuild-cfg-*` 且不在此集合的文件都会被删除。虽然名字包含 pid，清理没有检查所属进程或该进程是否仍存活。

复现 `/tmp/mpbuild-review-round6.mjs` 的 foreign-process：父进程加载同一配置两次使当前代使用副本，插件保存 import.meta.url 并在 generate 时读取；读取先为 YES。随后另起一个普通 Node 子进程，仅对相同项目调用 loadConfig 并正常退出（exit 0），父进程再次调用当前插件即 ENOENT。

```text
foreign before YES
child exit 0
foreign after ENOENT
```

没有 kill、竞争注入、外部修改源码或未声明动态依赖。这对应正常 dev 存活时另开 build/inspect 的场景。把他进程的活动副本当成崩溃垃圾删除违反活动代次保护，不能用进程退出清理的约定解释。

修复方向：只清理本进程明确拥有且已退役的文件；若需回收跨进程崩溃残留，需可靠的所有权/存活协议，不能仅依前缀和本地 Map 判断。回归用两个真实进程，保证第二进程加载/释放后第一进程插件仍可读其活动 URL。

### R6-F2 · P1 · releaseConfig(旧对象) 实际释放当前新代次

位置：`packages/core/src/config/load.ts:132`–`:133`；`packages/core/src/config/deps.ts:146`–`:154`；`compiler.ts:555`–`:560`。

公开 API 接收 config 对象，但只抽取 configPath，并删除该入口 live Map 的**当前**记录，没有该对象所属代次的标识。下列顺序完全可复现：

```js
const stale = await loadConfig(root);
const active = await loadConfig(root);
// active 插件读取活动副本成功
releaseConfig(stale);
// active 插件读取活动副本抛 ENOENT
```

探针输出 `stale before YES`、`stale after ENOENT`。旧代已被下一次加载退役，其稍后释放本应至多幂等地释放旧资源，不应使新对象失效。旧 watcher 的外部 close、库调用者的 finally 都可能通过同一 API 触发此问题。

矩阵承认按入口释放，但源码注释又称“丢掉 config 这一代”；仅补充说明不足以解决实际对象之间的错误释放。修复方向：config 持有代次 token/专属 disposer，释放只匹配该 token；reload 原地刷新时明确转移所有权，陈旧 token 释放不得影响新代。若允许多个消费者共享，应有相应持有/退役约定。

### R6-F3 · P1 · 配置校验失败时旧活动代次已经被删除

位置：`packages/core/src/config/deps.ts:203`–`:207`；`packages/core/src/config/load.ts:96`–`:101`。

importIsolated 只等模块求值成功便 live.set 并 sweep 掉上一代，但 loadConfig 随后还会执行 schema.parse、resolveTarget 和 entry 加载。这些步骤失败时，没有恢复旧代。

复现：先正常加载两次得到一个可读副本的活动配置；把源码配置改成仍能求值但无效的 `{target:'wegame',src:42}`；loadConfig 抛 ZodError。调用仍由使用者持有的旧活动配置插件，读取其保存 URL 却变成 ENOENT。

```text
schema rejected ZodError
old generation after failed load ENOENT
```

这是正常编辑错误的失败恢复路径。现有失败测试只覆盖模块求值阶段 throw，且此前没有正在使用的副本；无法证明“任何下一次加载失败保留旧代”。

修复方向：将候选代次创建、完整配置验证、激活/退役分开，只有 loadConfig 全部成功后才提交代次；失败仅释放候选，旧 config/插件保持可用。补 schema 校验失败和 target/entry 解析失败的真实旧活动代次测试。

## 独立复现与命令

所有新失败由 `/tmp/mpbuild-review-round6.mjs` 稳定复现，最近临时根：`/var/folders/z0/16_1lbwd7t92fy2h7vrlgf3h0000gn/T/mpbuild-r6-iLjXRm`。配置仅静态 import 本地 dep.mjs，插件保存 import.meta.url 并 readFileSync；动态/根外模块不参与。脚本捕获 API 异常以同时收集全部场景，不把 exit 0 作为实现通过证据。

| 命令 | 本轮结果 |
| --- | --- |
| `pnpm build` | 0，core/cli 编译通过。 |
| `pnpm --filter @mpbuild/core exec vitest run src/__tests__/wegame-review-round5.test.ts src/__tests__/wegame-review-round4.test.ts src/__tests__/wegame-demo.test.ts src/__tests__/gold-demo.test.ts` | 0，4 文件 17 测试通过；含两 demo 的真实 CLI build/verify、旧 R4 保护、ESM/CJS 正常重载及 weapp gold，无 unhandled rejection。 |
| `node /tmp/mpbuild-review-round5.mjs` | 0，lazy-cjs/eager-cjs/ts-static/meta-self/lazy-weapp 均构建 errors=[]。TS 无扩展名示例在进程存活期间保留副本，符合新约定；不能再沿用第五轮“立即清空”为通过标准。 |
| `node /tmp/mpbuild-review-round4.mjs` | 0，三个输入损坏样例仍全部拒绝，输入不变。 |
| `node /tmp/mpbuild-review-round6.mjs` | 0，采集到上述三种 ENOENT 失败；独立子进程 exit 0。零→有依赖的 mjs/js 对照均 one→two。 |
| `node /tmp/mpbuild-review-r6-watch.mjs` | 0，两 target 均 after load hits=undefined、repeated ONE hits=1、watch TWO、closed hits=2；没有 TIMEOUT/ERROR。 |

没有重跑全量 252 测试和 pack:check：已有确定性生命周期失败，重复既有通过项不能关闭它。开发者全量和打包记录仅保留为其证据。所有本轮 shell 命令退出 0；ZodError/ENOENT 是探针捕获的实际 API 失败，已明确列出。

## 清理契约与审查边界

CLI inspect/analyze/build 的单次 finally 均调用 releaseConfig；长期 watch 保持活动并由 close/exit 清理，方向合理，但 release 的对象/代次身份需修复 F2。watcher 的内部 close 返回 nested，compiler 不提前释放；外部 stopped 才 release，保留原避免死锁和回调未完成就销毁资源的语义。忽略 `.mpbuild-cfg-*` 文件可避免自身重载循环；本轮正常 watch 探针没有循环。

本进程 live Map 能区分不同入口的已登记代次，但不能以此推断跨进程安全；F1 已用真实进程证明。正常进程 exit 尽力清理与 crash/kill -9 不保证清理是可以明确声明的边界；不能为了回收崩溃残留删除另一个存活进程的资源。本轮不要求实现未承诺的崩溃原子性。

## 交付建议

R5-F1 原始延迟 require 问题可关闭；请将 **R6-F1/F2/F3** 交 Grok 聚焦修复，再验证跨进程隔离、对象代次释放和完整 loadConfig 失败事务。无需从头改小游戏功能，也不需要再次向用户申请授权。

开发者工具、真机、DPR 真实显示/触摸、真实下载及上传计量仍未验证，只作为证据等级限制；不要求新增登录/支付等业务 API。待实际生命周期阻断消除，可按本地工程验证范围交付，不能声称微信官方认证或全部平台 API 支持。
