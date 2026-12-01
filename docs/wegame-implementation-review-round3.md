# 微信小游戏实现独立 review（第三轮）

日期：2026-12-01（Asia/Shanghai）。基线：当前共享工作区及 `wegame-review-fixes-round2.md` 所述修复；保留前两轮原报告。**结论：不通过，本轮本地工程仍不可交付。** 本轮发现可重复的源码/用户文件丢失与最终模块审计缺口，不是因为缺少真机验收而阻止交付。

本轮只新增此报告，没有修改实现，没有提交、发布或启动 worker。正常测试刷新了忽略的构建产物；破坏性配置与产物注入全部在 `/tmp` 脚本创建的系统临时项目/副本中执行，没有破坏仓库源码或用户数据。

## 审查范围和方法

读取修复矩阵、validation、第二轮报告；审查新增 `compile/output-boundary.ts`、`wegame/final-tree.ts`、`wegame/audit-tree.ts`，以及 compiler/size/watcher/types、插件 staged API、demo 主域/开放域严格代理、verifier 和故障自测。核对新增 14 测试、原 review 测试、gold-demo 断言变化、打包文件和发布类型。没有 `.codegraph/`，未使用 CodeGraph。

重跑旧反例并独立增加危险输出根、连续构建未管理文件、报告硬链接、残留 ESM/TS、staged Buffer 修改等反例。没有新增平台事实推断；开放域和 Canvas 官方规则沿用前两轮已核验的小游戏来源。本轮没有开发者工具、真机或上传验证。

## R2-N1–N8 逐项复核

| 第二轮编号 | 状态 | 实际证据 |
| --- | --- | --- |
| N1 输出边界 | **open** | 插件 `../outside.txt`、子目录 symlink、报告指向 dist 的 symlink 已拒绝且外部字节不变；但输出根等于源码/项目根或 symlink 指向源码仍被接受并删除源文件，报告硬链接未做 inode 检查，见 R3-F1/F5。 |
| N2 报告失败和事务 | **closed（所述失败路径）** | 报告父级普通文件现在报 WEGAME_SIZE_REPORT；commitOutput 在移动旧目录并写出首文件后，第二次独占写同名文件触发 EEXIST，旧输出和旧报告均恢复。失败返回 hold 且不 remember。没有验证磁盘满/进程死亡；文档限定进程存活恢复，不要求 crash atomicity。危险根另见 F1。 |
| N3 最终树脚本审计 | **open** | 原 Worker 插件跨域反例已报 WEGAME_DOMAIN_BOUNDARY，未生成非法文件；但 extractor 接受 TS/ESM 源语法却用于未转换的最终 JS，且计划内文件跳过诊断，见 F3/F4。 |
| N4 preserve | **closed（显式 preserve）** | 原 clean-preserve 反例现在保留；定向测试嵌套 preserve 和失败后字节不变通过。另有未管理文件被下一轮删除的相邻回归 F2，不把该回归混同于显式 preserve。 |
| N5 开放域退出 | **closed** | stopOpenData 取消 RAF/释放引用，不再 getContext；严格主域 proxy 的旧 demo 探针输出 openData ok、restart ok；两变体模拟测试还验证迟到消息不合成、重进再合成、Play、首次 Canvas 交接和关卡输入。 |
| N6 verifier | **原排除/逃逸漏洞 closed，整体 open** | exclude-all 明确报 not allowlisted；require 别名明确报 require escape；源码从真实文件重算 bytes/classification/totals 并比较多余 bucket 键。新增 `export const` 与字面量动态 import 假通过，见 F3。 |
| N7 watcher close | **closed（公开契约的本轮覆盖）** | 更新独立 gate 探针：释放前 close 未返回，释放后完成；重复 close 完成。定向测试内部 close 不死锁、拒绝走 onError，通过且无 unhandled rejection。源码以 AsyncLocalStorage 区分内部回调，不要求内部 await 自己；未据此声称所有文件系统事件已覆盖。 |
| N8 staged API/契约 | **读本轮内容 closed，隔离缺口 open** | 冷/热 staged 快照测试通过，types 和文档明确 outputDir 是上一轮；read/list API 在打包类型中。旧直接读 outputDir 探针仍读旧值，这是已明确的契约变化；但返回内部可变 Buffer 导致 F4。 |

## 阻断 findings

### R3-F1 · P1 · 未校验输出根与输入根重叠，整体替换可删除整个源码/项目

位置：`packages/core/src/compiler.ts:93`、`:287`（调用 commitOutput）；`packages/core/src/compile/output-boundary.ts:130`、`:149`、`:175`、`:213`。

在独立临时项目，src/game.ts 为 `export const boot=1`，src/USER.txt 为 USER，分别使用：

```js
output: { dir: 'src', clean: true }
output: { dir: '.', clean: true }
// 或 output.dir='dist'，dist 是指向 src 的 symlink
```

三个构建均 errors=[]。第一个及 symlink 变体删除 src/game.ts、src/USER.txt，只留下编译后的输出；`.` 变体还删除 mpbuild.config.mjs。当前边界检查只验证“文件在配置的输出根内”，不验证输出根本身是否可以整体替换；commitRoot 显式跟随根 symlink，成功后删除备份。

复现：`node /tmp/mpbuild-review-round3.mjs` 的 danger src / danger . / danger symlink。输出 `source TS survives false`，根目录变体 `config survives false`。这是成功路径的数据丢失，回滚机制不会触发。

修复建议：在构建/提交前拒绝输出物理根与项目根、src、子项目/依赖输入树、配置文件等受保护输入的危险重叠；至少禁止输出等于/包含输入根、指向输入的根 symlink。对允许的源码内输出子目录需明确隔离策略。所有比较同时考虑词法和实际祖先，不能只围绕写入目标验证“在 output 内”。测试必须证明源码/配置/用户文件哈希不变并返回诊断。

### R3-F2 · P1 · 未管理用户文件被记入 lastDests，第二轮 clean:false 将其删除

位置：`packages/core/src/compiler.ts:315`；`packages/core/src/wegame/final-tree.ts:80`、`:95`。

配置 `output:{dir:'dist',clean:false}`，预置 dist/USER.txt，创建一个 compiler 并连续调用两次 run。第一次 errors=[] 且 USER.txt 存在；第二次 errors=[] 但文件消失，无需改源码。原因是 result.dests 把 assembled.files 全部记成编译器拥有的产物；下一轮既没有 planned write 又没有显式 preserve 的项都被当作 stale。

复现：同脚本 unmanaged，输出 `unmanaged first true`、`unmanaged second false`。watch 也使用同一个 lastDests/assemble 流程，用户文件在首次被观察后会成为下一轮清理对象。

修复建议：分离“最终树用于校验/计量”和“编译器拥有、可删除的产物”。不把未管理文件因为被读取/重新写回就升级为 managed；连续三轮与 watch 增删源码测试应保留用户文件，同时真正撤销的受管产物应清理。

### R3-F3 · P1 · 最终 JS 审计与 verifier 仍接受不可执行的模块格式

位置：`packages/core/src/wegame/audit-tree.ts:43`；`packages/core/src/wegame/script.ts:18`；`example/minigame/scripts/verify-output.mjs:82`、`:98`。

插件直接输出 extra.js，以下三例全部 errors=[] 且原样写盘：

```js
export const x=1;
const x:number=1;
import('./dep.js'); // 插件同时输出 dep.js
```

前两例通过 Node vm.Script 的纯 JS/CJS 解析分别失败为 `Unexpected token 'export'`、`Missing initializer in const declaration`。不是要求执行业务代码，而是最终文件已不是承诺的普通 JS/CommonJS。extractWegameScript 用 TypeScript parser 提取源码依赖，合法 TS/ESM 不会产生 format 诊断；该结果不能直接作为最终产物合法性检查。第三例仍为未转换 import()，不符合插件“只能字面量相对 require”的新契约。

独立 verifier 副本追加 `export const reviewExport=1` 到 game.js，精确更新文件 bytes/main/total，返回 []。SWC 节点是 ExportDeclaration，当前 ESM 拒绝列表漏掉它。追加 `import('./shared/session.js')` 同样返回 []，没有转换或拒绝动态 import。

复现：`node /tmp/mpbuild-review-round3.mjs` 的 extra-esm/ts/dynamic；`node /tmp/mpbuild-review-r3-verifier.mjs` 输出 `export []`、`import []`，无体积误差掩盖。

修复建议：源码提取与最终 JS/CJS 合法性检查分开；最终树使用 JS parser，并穷尽 ESM/export/import()/TS 语法的拒绝策略，或显式转换后重新建边/审计。verifier 做同等独立检查。保留源码 import 经编译器转换的正常能力，不要一刀切禁用源代码模块语法。

### R3-F4 · P1 · readStagedFile 暴露内部 Buffer，计划内最终审计跳过错误

位置：`packages/core/src/compiler.ts:622`；`packages/core/src/wegame/audit-tree.ts:44`、`:49`、`:62`。

插件不返回任何生成文件，只调用：

```js
const b=ctx.readStagedFile('game.js');
b.fill(32);
b.write("require('fs');");
```

构建 errors=[]，最终 game.js 为 `require('fs');`。readStagedFile 返回原始 content Buffer；stagePlan 的审计早于插件，后续 auditFinalTree 又因文件在计划内忽略 extracted.diagnostics、builtin 和不在 allowed 集中的边。因此声明为“读取”的 API 可在无诊断下改变本轮产物，最终树并未真正复核全部字节。

复现：同脚本 mutate-staged，输出 `written require('fs');`。这是插件 API 隔离与构建正确性问题，不把插件执行环境视作恶意代码安全沙箱。

修复建议：返回 Buffer 副本/只读快照并避免插件返回 Buffer 再被外部持有修改的隐患；无论计划来源，提交前最终字节都必须重新接受语法、builtin、逃逸和未计划依赖校验。计划允许集只能豁免合法 shared 边，不应成为忽略非法新边的理由。

### R3-F5 · P1 · 报告路径未检查 inode/输入冲突，硬链接可覆盖源文件

位置：`packages/core/src/compile/output-boundary.ts:96`、`:110`、`:173`。

inspectReportTarget 只比较 realpath 字符串与产物路径 Set；realpath 不合并硬链接，报告不进入 final-tree 的 dev:ino 检查。临时项目将 report.json 硬链接到 src/game.ts，配置 sizeReport='report.json'，构建 errors=[]，src/game.ts 被报告 JSON 覆盖。另将 report.json 链到已有 dist/game.js 也没有冲突诊断；该变体因目录换新，最终 game.js 是新 inode，不会被报告覆盖，不能把它误报为入口损坏，但“报告同物理文件全部预检拒绝”的矩阵声明不成立。

复现：同脚本 report-source-hardlink，输出 `source replaced by report true`；report-hardlink 同样 errors=[]。没有符号链接竞争或权限注入。

修复建议：报告目标与受保护输入/产物做 dev:ino 检查，避免跟随已有别名覆盖其他文件；考虑以安全临时文件替换报告而非原 inode truncate，同时明确合法覆盖旧报告的规则。补直接报告路径碰撞输入、symlink/hardlink 指向输入、已有输出别名等负例。

## 命令证据及非零解释

| 命令/探针 | 本轮退出码及结果 |
| --- | --- |
| `pnpm build` | 0，core/cli tsc 通过。 |
| `pnpm --filter @mpbuild/core exec vitest run src/__tests__/wegame-review-round2.test.ts src/__tests__/wegame-review.test.ts src/__tests__/wegame-demo.test.ts src/__tests__/gold-demo.test.ts src/__tests__/fake-adapter.test.ts` | 0，5 文件 34 测试通过，没有 unhandled rejection；demo 测试运行两种变体 build/verify。 |
| 原 `node /tmp/mpbuild-review-round2.mjs` | **1**，前三类边界探针已得到拒绝；旧脚本继续读本次被拒绝、未生成的 dist/game.js 导致 ENOENT。不是新构建器异常，也不是全部探针完成。原文件保持不变。 |
| `node /tmp/mpbuild-review-r3-old.mjs` | 0，只在副本对上述产物读取加 exists 判断；全部旧探针跑完：目录外、子 symlink、报告 symlink、Worker 跨域均拒绝；显式 preserve 保留；报告父级文件被拒绝；旧 verifier 两漏洞拒绝；旧 outputDir 读取仍旧值，符合新契约。 |
| `node /tmp/mpbuild-review-r2-demo.mjs` | 0，严格主域代理下 openData/restart 均 ok。 |
| `node /tmp/mpbuild-review-r3-close.mjs` | 0，原 gate 脚本的更新副本；释放前 close pending=true，释放后 close completed=true，重复 close 成功。旧日志尾句仍叫 after close output mutated，但其 99 是在 close 完成前提交，不能据文案误判；原旧脚本 await close 再 release 会自锁，故未直接运行。 |
| `node /tmp/mpbuild-review-round3.mjs` | 0，收集 F1–F5 反例，非通过标记；最近项目位于 `/var/folders/z0/16_1lbwd7t92fy2h7vrlgf3h0000gn/T/mpbuild-r3-QsCjzv`。 |
| `node /tmp/mpbuild-review-r3-verifier.mjs` | 0，两种非法模块格式返回 []；副本 `/var/folders/z0/16_1lbwd7t92fy2h7vrlgf3h0000gn/T/mpbuild-r3-verify-H14F0u`。 |
| 独立 commitOutput 回滚探针（Node ESM） | 0，依次对相同 rel='game.js' 写 NEW/DUP，第二次 open('wx') 在目录移动和首写后触发 EEXIST；捕获后读到 OLD/REPORT，证实实际回滚。目录 `…/T/mpbuild-r3-rollback-zztQxo`。 |
| core/cli 各执行 `npm pack --dry-run --json` | 均 0；core 202 文件、cli 7 文件；core 包含 output-boundary、audit-tree、final-tree 的 JS/.d.ts 及 types.d.ts；未发布、未生成 tarball。 |

本轮未重复全量 231 测试。开发者全量报告仅作为背景，独立定向测试与具体反例更直接决定此次结论。未把非零命令记成通过。

## 文档及验收边界

修复矩阵中“报告同一物理文件全部预检”和“未管理文件保留”需按 F5/F2 修正。原 rollback 新测试名声称目录已移动，但其 blocked/report.json 在 commitOutput 开始 readFile 就可能抛 ENOTDIR；单靠该测试不能证明回滚，故本轮补了真正 after-move 的 EEXIST 探针。历史报告和本轮开发记录原文均未改写。

gold-demo 的修改仍仅是 preserve 契约及原字节不变断言，没有发现放宽 gold 输出要求；weapp/custom adapter 的独立定向测试通过。发布文件存在不等于平台运行通过。

待修复顺序：F1/F5 保护输出根和报告的输入边界 → F2 区分受管/未管理产物 → F4 不可变 staged 读取和最终重新审计 → F3 最终 JS/CJS 与 verifier 格式检查。修复后重跑本报告探针及必要回归，再请独立复核；不需再向用户申请授权。

开发者工具导入、真机主/独立包冷启动、DPR 与屏幕实际显示/触摸、真实下载与弱网、Worker/开放域设备运行、正式版并行预下载、上传计量仍未验证。上述状态不自动转化为无限代码需求，不要求登录/支付等非构建业务 API；即使本地工程后续通过，也只能按相应本地证据等级交付，不能宣称微信审核或官方全功能认证。
