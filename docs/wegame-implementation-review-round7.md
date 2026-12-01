# 微信小游戏实现独立复核（第七轮）

日期：2026-12-01（Asia/Shanghai）。基线：当前共享工作区、第六轮修复矩阵与最新 validation。**结论：通过本轮独立实现复核，R6-F1/F2/F3 全部关闭，未发现新的可复现阻断；可以按本地工程验证范围交付。** 该结论不等于微信开发者工具/真机验收或官方认证。

本轮只新增本报告，没有修改实现、历史报告或旧反例，没有提交、发布或启动 worker。正常构建/测试刷新了忽略的产物；独立反例使用系统临时项目，没有破坏用户文件。

## 范围与方法

读取 `wegame-review-fixes-round6.md`、最新 validation，审查 `config/deps.ts`、`config/load.ts` 的候选、激活、token、转移和释放逻辑，以及新增 `wegame-review-round6.test.ts`。对照前轮 CLI finally、外部/内部 watch close 的接入约定。原样运行 `/tmp/mpbuild-review-round6.mjs` 和 `/tmp/mpbuild-review-r6-watch.mjs`，另重跑 R4 输入保护探针；没有只以脚本退出码作关闭依据。随后独立运行完整 core 测试和打包检查。

## 三个 finding 的关闭证据

| 编号 | 状态 | 源码及实际结果 |
| --- | --- | --- |
| R6-F1 跨进程误删 | **closed** | `deps.ts:212` 的 retireGeneration 只处理本进程 generations 中登记的文件，`:308` 的 exit hook 也只遍历本进程代次；已取消目录前缀扫描。原父子进程探针中 child exit=0，父进程在子进程加载退出前后均读取 YES。新增测试还覆盖子进程加载两次、显式释放、退出，以及未归本进程拥有的同前缀文件保留。 |
| R6-F2 旧对象误释放新代 | **closed** | `deps.ts:196` 通过配置绑定 token 释放，不按 configPath 猜当前代；token 不可枚举，`:235` 附近的 bindGeneration 使用独立 symbol。原 stale-release 探针前后均 YES。测试覆盖旧对象重复 release、无 token 对象、不同入口，以及成功换代后旧 token 释放不影响新代；当前对象 release 后自己的副本确实消失。 |
| R6-F3 校验失败误退役旧代 | **closed** | `load.ts:105` 起在 try 中完成 schema、target、必需 entry 与 loadAppEntry，再在 `:136` 激活和绑定；catch 只 discard 候选。原探针 schema rejected ZodError 后旧活动插件仍 YES。测试进一步覆盖 UNKNOWN_TARGET、ENTRY_LOAD，旧代可读且临时文件集合不变；reload 失败不破坏原地对象。 |

原探针本轮实际输出：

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

最近临时根：`/var/folders/z0/16_1lbwd7t92fy2h7vrlgf3h0000gn/T/mpbuild-r6-OoY61i`。这里 ZodError 是主动注入的预期失败，不是被忽略的测试错误；通过条件是旧活动代仍为 YES。

## 相关回归及生命周期边界

- **成功 reload 转移**：`load.ts:163` 的 Object.assign 之后显式 moveConfigGeneration，将不可枚举身份从临时对象移到 compiler 持有对象。成功 reload 后释放当前对象能删除其副本；失败 reload 保留旧绑定。完整测试覆盖此路径。
- **释放约定**：同入口只有一个 active 代次，后一次成功加载可退役上一代，这是已声明契约。本轮不要求多个旧结果无限存活。对象展开/只有 configPath 的对象不具有释放身份；重复 release 是空操作。
- **watch/CLI**：tick 内部 close 不提前销毁当前回调使用的代次，外部 close 等待活动 tick 后释放。新增测试中 nested close 后副本仍在，外部 close 后副本删除且没有死锁。CLI inspect/analyze/单次 build 的 finally 继续释放自己取得的对象；长期 watch 保持到 close/进程退出。
- **延迟 require**：独立真实 watcher 探针对 wegame、weapp 均得到 load 后副作用计数 undefined，连续两次 run 输出 ONE 且计数 1；payload 修改后输出 TWO，close 后计数 2。没有 TIMEOUT、ERROR 或提前执行副作用。
- **ESM/输入保护**：全量回归中传递 ESM 叶子修改能触发重载；原 R4 三个损坏样例仍分别被 OUTPUT_ROOT/SIZE_REPORT 拒绝，copy 输入和配置模块不变。显式 entry 冲突继续拒绝，不列为新问题。
- **清理边界**：退出只清理本进程登记的文件，不扫描或回收 kill-9 残留。此边界明确且可接受；未把跨进程垃圾回收或崩溃原子性作为新增要求。候选文件在写入前登记，加载/校验失败沿本代记录清理。

静态依赖跟踪边界延续已有说明：不承诺任意动态 import、非字面量 require、裸包/根外配置模块或 resolve.alias；源码副本运行时 import.meta.url 可为当前代副本，活动期间可读，退役后不再保证。没有将这些已声明边界扩展成平台功能要求。

## 本轮独立命令记录

| 命令 | 退出码及证据 |
| --- | --- |
| `pnpm build` | **0**，core 与 cli 编译通过。 |
| `node /tmp/mpbuild-review-round6.mjs` | **0**，三个原失败点全部由 ENOENT 变为 YES；零→有依赖 mjs/js 均 one→two。 |
| `node /tmp/mpbuild-review-r6-watch.mjs` | **0**，wegame/weapp 的真实 watch、首次/重复 require 与副作用时序均符合上述结果。 |
| `node /tmp/mpbuild-review-round4.mjs` | **0**，copy-output 报 WEGAME_OUTPUT_ROOT；copy-report/imported-config 报 WEGAME_SIZE_REPORT，源输入保持不变。 |
| `pnpm --filter @mpbuild/core test` | **0**，**55 文件、259 测试通过**，约 13 秒，无 unhandled rejection。覆盖全部既有 review 回归、真实 watcher、事务与所有权、最终字节审计、weapp/custom adapter 及发布文件测试。 |
| 两种 demo 的 build/verify | 本轮全量中的 `wegame-demo.test.ts` 通过；它分别执行普通 Worker 与 Worker 分包的真实 CLI build、verify-output、simulate-host、verify-selftest，各子进程均断言 **0**。不只是检查文件存在。 |
| `pnpm pack:check` | **0**，core/cli build 与 npm pack dry-run 完成。npm 有环境配置 warning，命令未失败；没有发布。 |

所有本轮 shell 命令退出 0。主动注入的 schema/target/entry 错误与故障自测属于负例，断言旧代保留或目标诊断，不等同于正式 demo 构建错误。原脚本保留不改，没有通过调整退出码隐藏失败。

## 交付结论与证据等级

本次聚焦变更没有留下未关闭的实现 finding；结合前轮已关闭问题及本轮全量回归，**建议协调者交付当前本地可构建工程及 `example/minigame` 完整 demo**，附上运行说明、产物校验命令和已知边界。无需继续为本轮问题安排修复，也无需用户再次授权。

两种 demo 的本地构建、文件/包/域约束检查、故障自测和 Node 严格宿主执行已验证；本地大小报告是原始字节预算，不是微信上传统计。开发者工具导入、真机冷启动、DPR 实际显示与触摸、真实下载/弱网、设备 Worker/开放域、正式版并行预下载及微信上传体积仍未验证。它们应如实写入交付限制，**不阻止本地工程范围交付**，也不能据现有结果宣称微信官方审核通过、全 API 支持或平台全功能认证。
