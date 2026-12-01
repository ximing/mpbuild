# 微信小游戏实现独立 review（第一轮）

日期：2026-12-01（Asia/Shanghai）。审查基线：`132582c` 加当前共享工作区全部实现变更及未跟踪文件。结论：**不通过，本轮不可交付；退回 Grok 修复后再独立复核。** 已有构建和测试成功可复现，但存在成功构建后依赖丢失、watch 删除用户项目配置、demo 宿主语义不成立等阻断问题。

本轮只新增本报告；未修改实现、未提交、未发布。测试生成/刷新了忽略的构建产物，破坏性反例均在系统临时目录副本执行，未破坏正式 demo 或用户文件。

## 范围和方法

先读 `wegame-validation.md`、设计与任务文档及 demo README，然后检查 tracked diff，以及 `packages/core/src/wegame/*.ts`、`target/wegame.ts`、全部新增 wegame 测试和 helper、demo 源码/脚本/配置/本地 npm 包/资源。没有 `.codegraph/`，依约不使用 CodeGraph。检查了 resolver 的共享改动及现有 weapp/custom adapter 回归，没有发现删改既有测试来降低要求的 diff。

额外通过独立 CSI 后台会话 `wegame-impl-review-d9af` 读取官方小游戏 [wx.createCanvas](https://developers.weixin.qq.com/minigame/dev/api/render/canvas/wx.createCanvas.html) 与 [Touch](https://developers.weixin.qq.com/minigame/dev/api/device/touch-event/Touch.html)，没有激活用户窗口。前者明确首次画布为上屏、后续为离屏；后者明确 clientX/clientY 是可见视区坐标。其他平台事实沿用上一轮逐页核验的官方来源，不从小程序文档推导。

这里代码路径均相对于仓库根；行号对应本轮实现。P1 表示应在交付前修复的功能/数据保护问题，P2 表示明确的验收或可靠性缺口；都不是微信审核裁定。

## 阻断 findings

### R1 · P1：中文/转义字符串使模块路径重写静默失效

位置：`packages/core/src/wegame/rewrite.ts:82`、`:90`（`literalRange`）。

SWC span 是 UTF-8 字节位置，代码却用 UTF-16 string.slice，且要求原始 literal 字面文本等于解码后的 value，失败时静默跳过。用以下入口和 `data.json` 构建，diagnostics 无 error，产物有 `data.json.js`，却仍 require 不存在的 `data.json`：

```js
const title = '中文🎉'; module.exports = require('./data.json');
// 第二个独立样例：
module.exports = require('./da\u0074a.json');
```

本轮实际输出分别保留 `require('./data.json')` 和 `require('./da\u0074a.json')`，冷构建即可复现。独立包/Worker 的复制路径也依赖此逻辑，后果不限于 JSON。

修复：转换字节偏移到字符偏移，或用 AST 修改 literal 后生成代码；保留业务字符串不被替换。任何有 rewrite 计划却无法定位的边必须报错，最终 JS 再解析并核对依赖目标。补中文/emoji 在 require 前、转义路径、minify 和缓存两次构建测试。

### R2 · P1：依赖审计漏 TS import-equals、require 别名及编译引入的 Node builtin

位置：`packages/core/src/wegame/script.ts:42`（AST 分支仅 ImportDeclaration/Export*/CallExpression）、`packages/core/src/compile/emit.ts:156`（仅检查残留 import.meta）。

三个独立样例都构建成功：

```ts
import data = require('./data.json'); export const x = data;
```

产物含 `require('./data.json')`，但没有任何 data JSON/JS 文件；`const load=require; module.exports=load('./data.json')` 也漏图且无错误。第三个入口 `console.log(import.meta.url)` 经 SWC 生成 `require("url").pathToFileURL(__filename).toString()`；源图没有这条边，编译后 import.meta 字符串消失，Node builtin 禁令失效。

修复：处理 TS import-equals 的外部模块引用，或明确拒绝；require 作为一等值的逃逸须有工具限制诊断，不能“无动态调用”假设为完整图。对 import.meta 做语法级预检，或对变换后的 JS 做真实 AST 模块审计；编译器插入的 require 也要归图/拒绝。负例必须证明构建失败且保留既有输出，或成功输出完整闭包并在仅支持 JS 的宿主中运行。

### R3 · P1：watch 会删除已有且已由用户修改的 project.config.json

位置：`packages/core/src/compiler.ts:221`；配合 `packages/core/src/plugin/project-config.ts:19`。

首次构建插件生成 project.config.json，被记录进 lastExtraDests；下一次插件发现文件存在而返回空结果，extras 清理便 unlink 该文件，没有 preserveNames 保护。反例：同一 compiler.run → 用户将生成配置 appid 改成 `user-value` → applyWatchTick，文件从存在变为不存在，未产生 error。下一轮还可能重新生成占位 appid，丢失用户设置。

这与 README 指导用户替换 AppID 再 watch 直接冲突。修复：区分“插件保留已有文件”和“插件撤销生成文件”，项目配置显式受保护；不能用本轮返回文件列表单独判断可删除性。补真实 watcher 回归：用户修改 AppID/setting，连续多轮脚本和资源变化后字节不变、配置一直存在。

### R4 · P1：失败构建并不保证保留最后成功产物

位置：`packages/core/src/compiler.ts:179`、`:228`、`:241`、`:264`，以及 `:492` 的插件冲突检查。

只有 prepare 阶段错误会提前返回；emit、插件冲突、体积预算、sizeReport 在输出内部的错误均在写盘/清理后发现，并仍调用 remember。实测：上一份输出 game.js 为值 1，源改值 99，main budget=1；run 返回 `WEGAME_SIZE_BUDGET`，但旧 game.js 已被 99 覆盖。这是与设计第 11 节“规范错误在 emit 和 clean 前返回，watch 保留成功产物”不符的可复现反例。

修复：产物及 generate 插件先进入 staging/内存计划，完成变换、冲突、路径/域和预算验证后才提交；失败时 lastGraph/lastPlan/lastDests 也保持上一成功状态。sizeReport 路径这种静态错误应在 prepare 阶段校验。补预算失败、插件碰撞、变换失败、配置失败的输出树 SHA 前后相同测试。

### R5 · P1：插件和已有输出可绕过 Worker 仅 JS 约束，extras 包归属也错误

位置：`packages/core/src/compiler.ts:209`、`:492`；`packages/core/src/wegame/size.ts:73`、`:105`。

反例插件返回 `{destPath: ctx.outputDir + '/workers/bad.map', content:'bad'}`，正常 Worker 项目构建无 error，真实 Worker 目录出现 map。源码扫描和 placement.domain 的 map 禁用都无法约束 generate extras 或保留的用户产物。官方 [Worker 文档](https://developers.weixin.qq.com/minigame/dev/guide/base-ability/workers.html) 的目录仅 JS 要求针对最终目录，不能靠排除统计规避。

另一个插件写 `solo/extra.bin`（solo 为独立包），报告把它标为 `upload:main, domain:main, kind:main`。`extraRels` 全部赋主包，实际文件位置却属于独立包，独立预算漏算、主包多算。未管理文件全部 counted=false，即使在上传目录/分包下且没有明确 ignore 也不会进入预算；它们可保留，但报告不能暗示未计入就不影响包大小。

修复：提交前扫描最终产物集合（含 extras/保留文件），按实际清单路径推导唯一上传包与域；Worker 非 JS 必须失败，包内 extras 正确归属。未管理项要显示其实际包及保守计量/无法判定状态。插件间输出冲突也须统一占用表（当前 occupied 未将已写 extras 追加进去）。补 Worker 图片/map、独立包 extras、两个插件同路径和 clean:false 已有违规文件反例。

### R6 · P1：watch 修改 src 后不会监听新源目录

位置：`packages/core/src/compiler.ts:397`、`:407`、`:420`；`packages/core/src/watch/watcher.ts:120`。

真实 chokidar 反例：配置 src='src' 启动 → 改配置 src='new-src' 后收到第二次回调并构建 → 改 new-src/game.js 为 99，700ms 后无新回调，输出仍是 1。paths/srcDir/projects/keepNpm 在 watcher 创建时固定，reloadConfig 仅重建编译结果，没有同步监听集合。现有三条 wegame-watch 测试并未覆盖任务要求的配置/target 迁移。

修复：配置变更重建或更新 watcher，并同步新的 src、projects、npm 实际文件、插件 watchFiles 和输出排除项；清理旧监听，避免重复事件。补 src 变更、output 变更、target 往返以及新增外部 npm/插件依赖的后续修改测试。

### R7 · P1：demo 把宿主 GameGlobal 的存在当作业务状态已经初始化

位置：`example/minigame/src/shared/session.ts:15`、`src/single.ts:4`；遮掩位置：`example/minigame/scripts/simulate-host.mjs:96`。

小游戏官方 [模块化](https://developers.weixin.qq.com/minigame/dev/guide/base-ability/module.html) 提供 GameGlobal，但不提供 exec/stages/bonus 等业务字段。gameGlobal() 只有当整个 root.GameGlobal 不存在时才初始化；模拟器却替应用预先注入 `{exec:{}, stages:{}, mainBooted:false}`。

只把模拟器初始业务对象改为空 `{}`，保留原 wx 模拟能力，真实 dist/game.js 在首次 draw 读取 exec.bonus 时抛 `Cannot read properties of undefined (reading 'bonus')`；markLoaded 也读不到 exec。故当前成功证据依赖宿主替 demo 做初始化。globalThis 与 GameGlobal 的关系本轮未作为平台承诺；也不应据此替换平台全局对象。

修复：使用官方 GameGlobal 上自有命名空间，幂等初始化每个业务字段，保留平台和其他代码字段；各独立入口和单文件入口均不依赖测试预填。宿主以真实存在但无业务字段的 GameGlobal 启动；增加预存其他字段和重复启动测试。

### R8 · P1：独立冷启动返回主包只画离屏 Canvas，模拟器未执行主包

位置：`example/minigame/src/standalone/local.ts:38`、`:84`；`src/game.ts:165`；模拟器 `scripts/simulate-host.mjs:181`、`:191`。

官方 [wx.createCanvas](https://developers.weixin.qq.com/minigame/dev/api/render/canvas/wx.createCanvas.html) 明确只有第一次创建上屏 Canvas。独立入口已创建第一张，主包加载后再次 createCanvas 得到离屏画布，主菜单不会显示在上屏画布；独立包 success 又 draw 旧画面，旧 touch listener 未解绑。

原 bootCold.loadSubpackage('__GAME__') 只设置 loadedMain=true 并触发 success，完全没执行 game.js，所以“回主包成功”是假阳性。将它改为真实加载 game.js，且 createCanvas 遵守首次上屏/后续离屏后，输出：`canvases:2, onscreenMenu:false, offscreenMenu:true, handlers:2`。

修复：共享/交接既有上屏 Canvas 与触摸监听，独立场景退出时停用旧处理器，主包接管实际上屏渲染。测试必须真正执行主入口、保持同一主域，并断言可见菜单及随后可玩，而不是仅 success 文案。

### R9 · P1：开放域异步消息后没有重绘主屏

位置：`example/minigame/src/game.ts:325`（showOpenData）、`:144`（drawImage）；模拟器 `scripts/simulate-host.mjs:145`。

showOpenData 设置画布尺寸、postMessage 后，触摸回调只立即 render 一次。开放域稍后绘制不会自动将离屏画布重新 drawImage 到主屏，也不能反向发消息。官方 [开放数据域](https://developers.weixin.qq.com/minigame/dev/guide/open-ability/opendata/basic.html) 的默认 offscreenCanvas 示范由主域持续合成。

模拟器 postMessage 同步调用开放域 listener，drawImage 又为空函数，只检查开放域有文本，不检查主屏真的合成。把递送改为 queueMicrotask，并记录 drawImage 当时的像素内容，结果开放域为 `['local 0']`，主屏最后合成却为 `COMPOSITED:` 空内容；无后续交互就不显示。

修复：在展示开放域时用 requestAnimationFrame 合成实际画布，退出场景取消；不能新增不合法的开放域反向消息。用异步队列和可观察绘制快照测试“稍后主屏可见”，而非仅开放域函数被调用。

### R10 · P1：verifier 的语法与边界检查有可重复漏检，自测可能只是捕获大小变化

位置：`example/minigame/scripts/verify-output.mjs:58`、`:78`、`:105`、`:156`；`verify-selftest.mjs:58`。

校验用 regex 匹配 `require(`，不接受空格，非字面量调用也不检查。在临时产物副本的开放域入口追加 `require ('../game.js');` 或 `require('../' + 'game.js');`，同步更新报告的文件 bytes 和 total 排除无关大小告警后，verifyOutput 两次都返回 `[]`。这是违反其宣称隔离检查的可复现漏检。

其他直接代码证据：所有独立分包仅标成字符串 independent，不比较 root，独立→另一个独立包可漏；只遍历 report.files 校验 size，不证明真实文件树与清单完备一致、不核对各包 totals；新增未报告文件可能不被拒绝；readPackages 只读 subpackages，未处理已承诺支持的 subPackages。stripComments 也不区分字符串中的注释样式字符。

自测在追加跨域 require 后保留旧 size report，即使删掉边界检查也能因 size mismatch 失败；只验证 errors.length>0 不能证明被目标规则抓住。修复：AST 遍历所有调用/导出/导入与动态形式，包 root 和 domain 双维检查，完整文件集合及分类/汇总核验。每个故障自测断言专属错误原因，并调整无关元数据，避免误以为体积检查证明边界检查。

## 其他明确验收缺口

- **P2，demo 关卡/资源/进度不足**：`src/game.ts:226` 的 Stage 1 只 enter 加分，Stage 2 加载成功只改字符串，根本不调用其 enter；`src/stages/one/game.ts:24` 只加载图片并设 GameGlobal.assetOk，无任何 drawImage 显示徽章；独立 mark 图片也只写“mark ok”。`loadPackage:288` 丢弃 LoadSubpackageTask，没有 onProgressUpdate。当前存在主包可玩循环，但普通分包还不是任务要求的两关可玩场景/可见资源和加载进度。应实现真实场景切换、资源显示、进度/失败 UI，或明确交回协调者决定范围，不能继续报告 T6 全部完成。
- **P2，坐标验证缺口**：layout 固定 320×480，直接将 clientX/clientY 当逻辑坐标，模拟器也只按 layout 反向产生点击。官方 Touch 是视区坐标；需要在不同视区和 DPR 下定义尺寸/映射并验证可见按钮中心命中。当前没有真机或开发工具结果，不能写已经证明跨屏正常；本条为未覆盖风险，不冒充已做真实设备复现。
- 设计文件开头仍写“尚未实现”，第 11 节却描述已落地；第 11 节的失败保护保证已被 R3/R4 反例推翻。验收记录可保留历史命令成功，但应链接本报告，不能据历史成功继续作可交付结论。

## 独立执行记录

| 命令/检查 | 工作目录 | 退出码与结果 |
| --- | --- | --- |
| `pnpm build` | 仓库根 | 0，core/cli tsc 通过 |
| `pnpm --filter @mpbuild/core test` | 仓库根 | 0，49 文件、204 测试通过；含两种真实 demo CLI 构建、verify/simulate/selftest、小程序及 custom adapter 回归 |
| `npm pack --dry-run --json` | packages/core | 0，190 entries，包含 dist/wegame 全部运行模块/声明及 target/wegame；未发布 |
| 同上 | packages/cli | 0，7 entries，包含 bin/mpb.js 和 dist/index.js；未发布 |
| `git diff --check` | 仓库根 | 0（只覆盖 tracked diff，不把它当新增文件完整性证明） |
| `node /tmp/mpbuild-review-repro.mjs` | 仓库根 | 0，反例收集器正常结束；观察到 R1/R2/R5/R10 问题，不是这些构建行为正确 |
| `node /tmp/mpbuild-review-watch.mjs` | 仓库根 | 0，真实 chokidar 暴露 R6，预算失败覆盖旧产物暴露 R4 |
| `node /tmp/mpbuild-review-demo.mjs` | 仓库根 | 0，严格化模拟观察到 R3/R7/R8/R9；不是微信实测 |
| `file` 检查 demo 二进制 | 仓库根 | 0，PNG 为 1×1 RGBA，WAV 为 8-bit mono 8000Hz；字节复制测试通过不等于资源 UI 已展示 |
| `/Applications` 只读枚举 | 本机 | 未见微信开发者工具，仅 WeChat 等应用；没有声称全机绝对不存在，未启动任何 GUI |

本轮一次读取误用了 `scripts/simulate.mjs`，cat 退出 1（文件不存在）；已改读真实 `simulate-host.mjs`。这是定位文件名错误，不是测试失败，也未将其当成功证据。所有上述 review 反例脚本退出 0 仅表示成功收集证据；实际错误信息/漏诊断已逐条报告。

临时复现脚本保留在 `/tmp/mpbuild-review-{repro,watch,demo}.mjs`；它们从当前仓库的 dist 导入 core，需要先 `pnpm build`，只在 mkdtemp 创建的新项目/产物副本里改文件。脚本可以直接重跑，日志打印每次临时项目路径，样例代码与预期已在 findings 内列出，临时目录清理后仍可按代码重建。

## 已有可保留成果及边界

当前实现确实增加独立 wegame prepare/closure 路径，普通主入口、目录/单文件入口、清单两种拼写、配置冲突诊断、基于闭包的公共源码与 npm/JSON 副本、Buffer 资源复制、Worker placement 关闭 map、普通 Worker/专用分包变体、真实 chokidar、体积报告及带负例的测试。不再是只做入口更名；现有 shared 传递链测试通过，未见实体 shared 伪包复现。tracked 共享代码的 weapp/fake-adapter 回归与打包文件检查本轮通过，这些成果应保留。

但通过测试的是其覆盖范围：闭包计划存在不代表最终 JS 引用已正确重写；正常 placement 正确不代表插件/用户输出正确；同步且预置业务状态的 Node 宿主不能证明微信可运行。原生 JSON require、完整普通包交叉规则、上传计量、开发者工具和真机、正式版并行下载仍按上一轮未决/未验证处理，不宣称微信审核或全 API 认证。

建议修复顺序：先 R3/R4 输出事务与用户数据保护 → R1/R2 模块完整性 → R5/R6 最终目录及 watch → R7/R8/R9 demo 平台语义 → R10 校验器和自测 → 补齐 P2 demo 验收。Grok 修复后重跑既有回归和本报告反例，再交独立 Codex 复核；无需用户再次确认。
