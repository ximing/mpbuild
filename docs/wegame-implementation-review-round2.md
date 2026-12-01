# 微信小游戏实现独立 review（第二轮）

日期：2026-12-01（Asia/Shanghai）。基线：当前共享工作区，第一轮报告及 `wegame-review-fixes.md` 所述修复后实现。**结论：不通过，本轮不可交付。** R1/R2/R3/R7/R8 的原始缺陷已有修复；仍有输出数据保护、最终脚本审计、开放域真实 API 和校验器阻断，不能用新增测试数或开发者报告替代关闭证据。

本轮只新增本报告，没有修改实现、历史报告，没有提交或发布。破坏性反例运行在系统临时目录，demo 校验反例使用副本；正常测试刷新了忽略的构建产物。未启动其他 worker。没有 `.codegraph/`，未使用 CodeGraph。

## 范围与验证等级

读取修复矩阵、最新 validation、原 review，并对照 compiler/staging/emit、wegame AST/rewrite/size/plan、watcher、插件契约、demo 主入口/独立入口/关卡/开放域/Worker、模拟宿主和 verifier/selftest。检查了新增测试与原 gold-demo diff。官方事实沿用 evidence-review 的来源，并用自己的 CSI 后台会话 `wegame-review-r2-6ce0` 重新读取小游戏渲染和开放数据域文档，未激活用户窗口。

这是源码、Node 宿主、文件产物和真实 chokidar 的本地工程 review；不是开发者工具、真机、真实下载、上传体积或微信审核验证。没有把小程序 Canvas 文档用于推导小游戏规则。

## 旧问题逐项结论

| 原编号 | 状态 | 本轮独立证据与剩余项 |
| --- | --- | --- |
| R1 | closed（原问题） | 重跑旧 repro：中文/emoji 前缀与转义 JSON 路径均输出 `.json.js`；读取 UTF-8 span 转换及 rewrite miss 诊断；定向测试的 minify/缓存用例通过。 |
| R2 | closed（核心源码入口） | 旧 repro 中 TS import-equals 纳入 JSON 包装依赖，require 别名拒绝为 `WEGAME_REQUIRE_ESCAPE`，import.meta 拒绝为 `WEGAME_MODULE_FORMAT` 且既有 USER 文件保留；但插件/保留 JS 未经过同等审计，见 R2-N3，verifier 见 R2-N6。 |
| R3 | closed（project.config） | 定向真实 watcher 用例保留用户 appid/setting，项目配置的显式保留逻辑成立；通用插件 `preserve:true` 有新缺陷 R2-N4。 |
| R4 | open | 旧预算失败现在保留最后成功输出；诊断失败在 remember 之前 hold；但路径逃逸、报告写入失败、clean 保留破坏仍见 R2-N1/N2/N4。 |
| R5 | open | Worker `.map` 插件反例拒绝为 `WEGAME_WORKER_OUTPUT`；独立目录 extra 现在按实际路径归属；但最终 JS 闭包与跨域边仍漏审计 R2-N3，符号链接边界见 N1。 |
| R6 | 原监听迁移 closed，生命周期 open | 旧真实 watcher 脚本切换 src 后新目录修改被监听并输出 99；定向测试覆盖 output/target、后来加入的 npm/projects/plugin 文件。close 不等待进行中的构建，见 R2-N7。 |
| R7 | closed | 旧空 GameGlobal 反例现在通过；命名空间初始化不依赖 host.exec，宿主保留字段/重复调用测试通过。 |
| R8 | closed（原画布移交） | 独立包保存首次上屏 canvas，主入口复用并解除独立输入监听；两变体模拟测试通过，官方首次画布规则重新核验。DPR 真实显示见下方限制。 |
| R9 | open | 异步消息与 RAF 合成已补上；退出清理新增主域调用 sharedCanvas.getContext 禁令违反，见 R2-N5。 |
| R10 | open | 直接 require 的空格/换行及非字面量旧反例已拒绝；AST/root 边界/两清单字段有检查；但 require 逃逸与任意排除报告仍通过，见 R2-N6。 |
| P2 demo 完整性 | 部分 closed，平台显示待核验 | 已有真实 enter/paint/press、资源 drawImage、下载进度/失败显示；本地两变体测试通过。退出开放域仍阻断；DPR/视区的真实显示一致性不能仅凭同公式 mock 判定通过。 |

## 本轮 findings（稳定编号）

### R2-N1 · P1 · 输出边界只作字符串检查，能写坏输出目录以外文件和入口

位置：`packages/core/src/compiler.ts:516`、`:631`、`:281`；`packages/core/src/compile/emit.ts:235`。

`finalEntries` 对目录外文件直接跳过统计，但提交仍写入所有 StagedFile。插件返回 `destPath: ctx.outputDir + '/../outside.txt'`、content 为 overwritten，构建 errors=[]，原 outside.txt 用户数据变成 overwritten。不是插件自行写盘，而是编译器接受返回值后写盘。

两个符号链接反例同样 errors=[]：clean:false 输出 `dist/shared -> ../outside`，源码 require('./shared/a.js') 后覆盖 outside/a.js；配置 `sizeReport:'report-link/game.js'` 且 report-link 指向 dist，报告路径通过词法检查，最终 game.js 被 JSON 报告覆盖。后者成功构建却无法执行主入口。

复现：`node /tmp/mpbuild-review-round2.mjs` 的 plugin-outside / output-symlink / report-symlink。修复建议：提交前统一校验所有写入、保留、删除、报告目标的规范化边界，检查真实祖先路径与符号链接，拒绝穿越/循环及物理目标冲突；不要静默排除后继续写入。用临时用户文件证明失败后内容不变。

### R2-N2 · P1 · sizeReport I/O 失败发生在提交之后，失败仍替换产物

位置：`packages/core/src/compiler.ts:257`、`:266`、`:298`。

先成功构建 module.exports=1，再改入口为 99，放置普通文件 `blocked` 并配置 `sizeReport:'blocked/report.json'`。run 抛出 EEXIST，然而 dist/game.js 已变为 99。内存 staging 只解决诊断阶段，不能支持当前文档的完整失败保留承诺；此失败也没有更新 remember，磁盘与最后成功图不一致。

复现：上述脚本 report-io，输出 `report failure EEXIST output changed true`。修复建议：报告及全部输出纳入提交准备/事务，提前发现不可用目标，并处理写入/清理阶段失败的回滚或明确可保障的提交协议；用 report 目标父级为普通文件的确定性用例验收，不能只测预算诊断。

### R2-N3 · P1 · 最终树只检查 Worker 扩展名，不审计插件和保留脚本的模块边

位置：`packages/core/src/compiler.ts:229`、`:244`；`packages/core/src/wegame/size.ts:100`。

清单 workers='workers'，插件生成 `workers/extra.js` 内容 `module.exports=require('../game.js')`。构建 errors=[]，越过 Worker 域的 JS 成功输出。源码阶段的 AST/闭包校验不覆盖 generated.writes，finalEntries 只留下 path/bytes；现有 Worker checker 只拒绝非 .js。已有未管理/保留 JS 也不能因此获得模块合法性保证。

复现：脚本 extra-worker-js。修复建议：校验完整最终树（staged + plugin + preserved/unmanaged）的 JS AST/实际目标、域和独立包边界，拒绝 require 逃逸、动态加载及未支持 builtin，并明确插件 JS 是否允许引入新依赖；在统一诊断后才提交。Worker 仅 JS 是必要条件，不是充分条件。

### R2-N4 · P1 · clean 忽略插件 preserve:true，删除明示保留的用户文件

位置：`packages/core/src/compiler.ts:523`；`packages/core/src/compile/emit.ts:230`。

插件返回 `{destPath:outputDir+'/USER.txt',preserve:true}`，首次运行的 compiler 使用默认 clean:true。结果 errors=[]，USER.txt 被删除。clean 分支的预期树只考虑 preserveNames；cleanOutputDir 也只收到 preserveNames，preservePaths 仅用于后面的陈旧产物删除。

复现：脚本 preserve-clean，输出 `preserve:true survives clean? false`。修复建议：clean、统计和提交采用同一份最终保留集合，覆盖嵌套路径；保留文件仍须接受路径/域/Worker/预算检查。保留 project.config 的专例不能代替通用 preserve 契约。

### R2-N5 · P1 · 关闭开放域画面调用主域禁止的 sharedCanvas.getContext

位置：`example/minigame/src/game.ts:215`（实际禁止调用在 221）；模拟器放行点 `example/minigame/scripts/simulate-host.mjs:245`。

官方[小游戏开放数据域限制](https://developers.weixin.qq.com/minigame/dev/guide/open-ability/opendata/basic.html)明确两种模式下主域 sharedCanvas 均不能调用 getContext。当前 stopOpenData 在主域取 context 并 clearRect；点击开放域后重开/进入其他状态会走此路径。现有 mock 向两个域暴露同一宽松 canvas，掩盖错误。

独立复现 `node /tmp/mpbuild-review-r2-demo.mjs`：只把主域收到的 openDataContext.canvas 包一层拒绝 getContext 的 Proxy，开放域自己的 wx.getSharedCanvas 保持正常，结果 `openData ok`、`restart main domain getContext forbidden`。这是依官方规则的严格模拟反例，不是真机错误日志。

修复建议：主域取消合成/释放引用即可；若需要清空，发消息让开放域清理，或使用官方允许的主域重设尺寸机制并处理重绘。模拟器按域区分 API 能力，测试退出、重进、RAF 撤销及画面更新。

### R2-N6 · P1 · verifier 的报告及 AST 仍有可重复假通过

位置：`example/minigame/scripts/verify-output.mjs:89`、`:149`、`:160`。

两个独立副本均返回 errors=[]：

1. 将 report.files 全部移入 excluded，counted:false、reason:'anything'，files=[]，所有 totals 置 0；磁盘文件没有变化。校验器只合并清单确认覆盖，对 excluded 不重新判定允许排除的集合/字节/归属，报告零体积获通过。
2. open-data/index.js 添加 `const r=require; r('../game.js');`，准确更新该文件字节及 main/total；跨域访问通过。AST 只查直接调用名，没有核心审计的 require 逃逸限制。

复现：上述脚本 verifier exclude-all / verifier alias-require。所有相关字节汇总同步，排除了无关 size 告警干扰。修复建议：从真实文件与有限排除白名单重建统计，再逐字段比较（含多余 package totals）；对所有 JS 实施 require 值逃逸/动态依赖保守诊断。保留现有自测的明确错误匹配，并加入这两种故障。

### R2-N7 · P2 · watcher.close 未等待活动构建，测试真实出现 unhandled rejection

位置：`packages/core/src/watch/watcher.ts:163`、`:204`、`:261`。

定向四文件测试出现 20 assertions passed 但退出 1：活动 flush 在临时目录已被 afterEach 清理时继续提交，ENOENT 栈来自 emit.writeIfChanged → executeWegame → applyWatchTick → flush。单独复跑 wegame-review.test.ts 退出 0，说明有时序因素，不能将第一次失败删除或写成成功。

另做确定性 gate 插件反例：第二轮 generate 等待一个 Promise，等它进入后 await watcher.close，close 已返回；释放 Promise 后输出从 1 变成 99。命令 `node /tmp/mpbuild-review-r2-close.mjs`，打印 `close returned before pending generate finished` 与关闭后的 99。证明不只是测试清理方式偶发。flush 的 void Promise 也没有异常传递。

修复建议：close 等待/安全取消活动 tick 并禁止关闭后提交；避免 onTick 自身关闭死锁，明确生命周期；将异步失败交给诊断/错误通道。增加 gate 测试，无固定 sleep 竞争。原版本也有类似生命周期弱点，不将其冒称全部由这次修改引入，但本次验收必须处理实际失败。

### R2-N8 · P2 · staging 改变 generate 插件读取 outputDir 的时序

位置：`packages/core/src/compiler.ts:211`。

旧主流程 emit 完成后才调用 generate；新 wegame 流程在提交前调用，仍提供真实 outputDir。先构建 1、改成 99，让插件读取 outputDir/game.js 作为 snapshot.txt，成功构建后 snapshot 仍是 1。冷构建读文件则可能不存在。这不是要求提前写正式目录，而是当前插件接口没有提供本轮 staged 内容的读取语义。

复现：脚本 plugin-reads-output。建议提供明确的 staged 读取 API/临时视图，或将此限制作为有版本和迁移说明的插件契约，并检查项目现有插件兼容性；不能对外宣称所有既有 generate 语义保持不变。

## 本轮命令与结果

| 命令 | 实际结果 |
| --- | --- |
| `pnpm build` | 0，core/cli TypeScript 构建通过。 |
| `node /tmp/mpbuild-review-repro.mjs` | 0，保留旧脚本；中文/转义/TS/逃逸/import.meta/Worker map 原例修复表现如上。脚本 0 是采样完成，不代表每条功能通过。 |
| `node /tmp/mpbuild-review-watch.mjs` | 0，真实 src 迁移监听及预算失败保留成功。 |
| `pnpm --filter @mpbuild/core exec vitest run src/__tests__/wegame-review.test.ts src/__tests__/wegame-demo.test.ts src/__tests__/gold-demo.test.ts src/__tests__/fake-adapter.test.ts` | **1**，4 文件/20 断言通过，但 1 个 unhandled rejection；已解释于 N7。demo 测试执行了两变体 build/verify。 |
| `pnpm --filter @mpbuild/core exec vitest run src/__tests__/wegame-review.test.ts` | 0，13 测试通过；不能覆盖前次非零事实。 |
| `node /tmp/mpbuild-review-round2.mjs` | 0，9 组反例/行为探针完成，输出见 N1–N4/N6/N8；report-io 主动捕获 EEXIST。最近 fixtures：`/var/folders/z0/16_1lbwd7t92fy2h7vrlgf3h0000gn/T/mpbuild-r2-CzlipB`。 |
| `node /tmp/mpbuild-review-r2-demo.mjs` | 0，捕获预期主域 getContext 禁令错误，见 N5。 |
| `node /tmp/mpbuild-review-r2-close.mjs` | 0，确定性复现关闭后继续写盘，见 N7。 |

CSI evaluate 首次误用了 expression 参数，返回 `success:false, code is required`，随后改为 code 成功读取官方 main.innerText；未将失败响应当作证据。本轮没有重新跑全量 217 测试和 pack:check，开发者报告中的 0 仍仅是开发者证据；已有阻断不靠重复全部命令消除。

gold-demo.test.ts 唯一相关断言变化是 expected undefined → `{destPath,preserve:true}`，并新增原文件字节不变断言。这是合理契约更新，不是降低 gold 输出要求；但通用 clean-preserve 契约本身尚有 N4。weapp gold 与 fake adapter 定向断言通过，不能据此断言全部发布文件已在本轮重新验证。

## 剩余限制与下一轮验收

官方[小游戏渲染](https://developers.weixin.qq.com/minigame/dev/guide/base-ability/render.html)确认首次 createCanvas 为上屏、后续离屏。此页不提供足以独立确认当前 `canvas.width=320*DPR`、`setTransform(DPR)`、clientX 映射与实际屏幕显示宽度之间关系的细节；链接到的通用 Canvas 页面包含小程序内容，没有据此推断小游戏 DPR。当前模拟器的输入与实现共享缩放假设，不能证明真机触摸落点正确。应补可追溯小游戏显示规范依据或开发者工具/设备实际截图、视区/DPR/触摸点记录；本轮将其保留为未验证，不编造一个确定的缩放 bug。

普通/独立包、Worker 两变体、共享单例、JSON 包装、字节 checksum、真实关卡和下载时序已有本地覆盖，但最终树新增脚本及 verifier 漏洞使“所有产物已验证”的表述不成立。大小报告只代表 mpbuild 本地字节预算，不是微信上传统计。

建议修复顺序：N1/N2/N4 输出边界和提交/保留协议 → N3 完整最终树审计 → N6 独立 verifier → N5 demo 官方语义 → N7 watcher 生命周期 → N8 插件读取契约；再复跑本报告全部反例、两变体严格宿主、weapp/custom 回归、全量测试及 pack:check。没有必要再次向用户申请授权；由协调者交 Grok 修复后再独立复核。
