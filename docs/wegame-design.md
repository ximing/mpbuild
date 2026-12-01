# 微信小游戏构建支持：技术方案与验收依据

状态：小游戏目标已在仓库实现。2026-11-30 的设计依据见 [核验报告](./wegame-evidence-review.md) 和 [开发任务](./wegame-tasks.md)。2026-12-01 的第一轮实现复核发现了 R1–R10 与 P2，修复记录见 [复核修复](./wegame-review-fixes.md)。同一天的第二轮独立复核发现了 R2-N1 至 R2-N8，修复记录见 [第二轮复核修复](./wegame-review-fixes-round2.md)。第三轮发现了 R3-F1 至 R3-F5，修复记录见 [第三轮复核修复](./wegame-review-fixes-round3.md)。第四轮发现了 R4-F1，修复记录见 [第四轮复核修复](./wegame-review-fixes-round4.md)。第五轮发现了 R5-F1，修复记录见 [第五轮复核修复](./wegame-review-fixes-round5.md)。第六轮发现了 R6-F1、R6-F2 和 R6-F3，修复记录见 [第六轮复核修复](./wegame-review-fixes-round6.md)。前六轮复核保留为历史证据。[第七轮独立复核](./wegame-implementation-review-round7.md)已通过，所有已报告阻断关闭，可按本地工程验证范围交付。后续开发者工具实测与配置勘误见 [模拟器验收](./wegame-simulator-validation.md)。真机未验证。

本文区分平台事实、仓库现状、设计决策和待验证项。文档通过核验不代表实现完成；构建通过不代表真机、上传审核或正式版功能已经验证。

## 1. 目标与交付范围

在 mpbuild 5.x 增加微信小游戏构建目标，保留小程序行为，交付 `example/minigame`。该示例应覆盖以下构建能力，而非宣称实现微信所有业务 API：

- TypeScript/JavaScript 主入口、CommonJS 输出、JSON 配置及 npm 依赖。
- 普通目录分包、单 JS 文件分包、独立分包与共享依赖。
- 图片/音频等本地资源的保留、包归属和体积核验。
- 开放数据域、普通 Worker 和 Worker 分包（互斥配置通过示例构建变体覆盖）。
- 分包加载、预下载、并行预下载声明及失败处理示例。
- 项目配置、增量构建、配置/资源变化和陈旧产物清理。
- 可重复运行的产物规范校验、正反例测试和运行验证说明。

不以浏览器 DOM 模拟替代微信运行环境；不承诺任意 Web npm 库可直接运行。不将真机、后台权限、合法 appid、正式版下载效果伪装成自动化测试结果。

## 2. 官方证据索引

以下页面已通过 CSI 在用户 Chrome 中阅读。引用是规范依据；具体实现建议见后文，不属于官方承诺。网页可能更新，独立核验需重新核对关键条款并记录差异。

| ID | 官方文档 | 已核对事实 |
| --- | --- | --- |
| W1 | [小游戏配置](https://developers.weixin.qq.com/minigame/dev/reference/configuration/app.html) | 根配置为 game.json；支持 subpackages/subPackages、workers、openDataContext、parallelPreloadSubpackages 等 |
| W2 | [分包加载](https://developers.weixin.qq.com/minigame/dev/guide/base-ability/subPackage/useSubPackage) | 主包 4M，独立分包 4M，总计 30M，普通分包不限制单包大小；root 可为目录或 JS 文件；目录入口 game.js；loadSubpackage 下载并执行；preDownloadSubpackage 只下载；开放数据域不能作为分包或位于分包中 |
| W3 | [独立分包](https://developers.weixin.qq.com/minigame/dev/guide/base-ability/independent-sub-packages.html) | 可直接冷启动；不能依赖主包及其他分包中的 JS 和资源；可通过 loadSubpackage 的 __GAME__ 加载主包 |
| W4 | [模块化](https://developers.weixin.qq.com/minigame/dev/guide/base-ability/module.html) | 使用 module.exports/exports 暴露模块；GameGlobal 为小游戏全局对象 |
| W5 | [运行时 Adapter](https://developers.weixin.qq.com/minigame/dev/guide/runtime/adapter.html) | 原生运行环境无 DOM/BOM 与 document/window；weapp-adapter 是需自行引入的第三方适配层，不能保证任意引擎兼容 |
| W6 | [开放数据域](https://developers.weixin.qq.com/minigame/dev/guide/open-ability/opendata/basic.html) | openDataContext 目录入口 index.js；主域和开放数据域不能互相 require；有独立 API 限制 |
| W7 | [多线程 Worker](https://developers.weixin.qq.com/minigame/dev/guide/base-ability/workers.html) | workers 字符串或 {path,isSubpackage}；Worker 只能 require 指定目录中的代码；目录仅放 JS；分包模式先以 packageType: workers 预下载再 createWorker |
| W8 | [并行下载](https://developers.weixin.qq.com/minigame/dev/guide/performance/perf-action-start-parallel-download.html) | parallelPreloadSubpackages 配置 name；只作用于正式版；后续仍通过 loadSubpackage 加载 |
| W9 | [运行环境](https://developers.weixin.qq.com/minigame/dev/guide/runtime/env.html) | 开发者工具只用于调试，最终表现以客户端为准 |
| W10 | [小游戏项目配置](https://developers.weixin.qq.com/minigame/dev/devtools/projectconfig.html) | 早期核验将 compileType 记为 minigame；已由开发者工具实测纠正为 game（见模拟器验收）；列出相对路径字段 miniprogramRoot，未列出 gameRoot；packOptions 和 sourcemap 设置会影响打包 |
| W11 | [require](https://developers.weixin.qq.com/minigame/dev/reference/api/require.html) | 支持相对模块路径及 npm 名称/路径，不支持绝对路径；未明确承诺 JSON 模块 |
| V1 | [Vite 入门](https://vite.dev/guide/) | 开发服务器基于原生 ESM 与 HMR，当前页面描述生产后端为 Rolldown |
| V2 | [Vite 生产构建](https://vite.dev/guide/build) | 支持库模式、多入口、CJS 格式与 build --watch；默认 Web 构建不能视作微信分包实现 |

注意：W1 的 workers 表格描述比 W7 的能力描述简略，具体 Worker 对象配置以 W7 为依据。不得把小程序的旧 2M 分包规则套用到小游戏。字节换算及最终上传包计量口径需在校验器说明中明确；本地输出字节统计不能宣称与微信上传包完全一致。

W2 的普通分包预下载指南标注基础库 3.4.9，W7 的 Worker 专用分包流程标注 2.27.3，不混为同一个最低版本。demo 建议基础库至少 3.4.9，并对 API 缺失显示明确状态。W3 中“预下载”措辞不能覆盖 W2 对 loadSubpackage 自动执行的明确说明。

## 3. 仓库现状及可复用部分

以下是调研时源码事实，核验和实现后应更新状态：

| 源码 | 现状 |
| --- | --- |
| `packages/core/src/compiler.ts` | buildAndPlan 写死 app.js/app.ts，使用 app 路由入口和 virtual:app.json |
| `packages/core/src/graph/entries.ts` | pageScriptsFromAppJson/pageScriptsFromRouter 按页面发现分包入口 |
| `packages/core/src/target/index.ts` | 内置 target 注册仅 weapp |
| `packages/core/src/target/weapp.ts` | 小程序扩展名、JSON 路径、包大小参数等 |
| `packages/core/src/types.ts` | TargetAdapter 为字段表，appJson 字段模型偏页面；尚无执行域模型 |
| `packages/core/src/graph/analyze.ts` | 多源染色；独立包检查主要覆盖与主包的边，不能据此宣称完整小游戏隔离 |
| `packages/core/src/plan/plan.ts` | 支持 shared duplicate/main 与路径重写；需审计传递共享依赖闭包和单例语义 |
| `packages/core/src/graph/extract.ts` | 可识别 import()/require，但没有微信分包下载与执行协议 |
| `packages/core/src/compile/transform.ts` | SWC 支持 TS/JS 转 CommonJS，可复用 |
| `packages/core/src/plugin/project-config.ts` | compileType 固定 miniprogram，需要按 target 输出 |
| `packages/core/src/plugin/copy.ts` | extras 拷贝；graph:true 仍告警且不入图，不能声称资源参与包归属 |

独立复核补充：`plan/plan.ts:87` 只从直接入边读取 owner，传递 shared 节点会产生伪包 shared；`analyze.ts:109` 主包染色优先会丢失独立包的复制需求；`rewrite.ts:155` 找不到同包 placement 时退回第一个目标，可能掩盖隔离错误。`emit.ts:47` 与 `walk.ts:201` 已分别按字节输出和哈希 asset，不能误报为“现有资源全部经 UTF-8 损坏”；缺口是发现、完整归属及 extras 统计。`types.ts:106` 的 sizeLimits 目前没有实际体积检查消费者。详见核验报告的源码表。

复用依赖图、解析器、输出计划、SWC、缓存、watch 的基础设施。新增 target 不能只改文件名：compiler、graph walk、watch、suite、路径重写中所有 app/page 假设均须审计。目标是共享内核、隔离平台策略，保持 weapp 向后兼容。

## 4. 技术选型（设计判断）

采用 `target: 'wegame'`，微信条件编译仍为 `platform: 'wx'`。不整体迁移 Vite。原因是现有图与包归属值得复用，而 Vite 并不免除平台入口、包边界、执行域、资源及加载协议的开发工作。

如果未来需要同时输出 H5，或包内 tree-shaking 成为明确需求，可以加入 Rolldown 等包内打包器；微信包边界仍由 mpbuild 管理。此处不引入未经基准验证的性能结论。

## 5. 入口与配置模型

以源码 `game.json` 为平台配置的单一事实来源，主入口为 `game.ts` 或 `game.js`。保留未知合法配置字段，不向小游戏配置混入小程序 pages/router。具体 mpbuild 配置 API 由 Codex 拆分任务时结合现有 schema 定稿，以下是目标语义，不是已发布 API。

入口发现至少产生：

1. 主入口 -> `game.js`。
2. 普通/独立目录 root -> `<root>/game.js`。
3. 单文件 root -> 精确的声明 JS 输出路径；TS 源与 JS 目标的映射须显式定义并测试。
4. openDataContext -> `<directory>/index.js`。
5. workers -> 指定目录中的 JS/TS 源码，保留 createWorker 的入口输出路径；不能只从主入口 import 闭包猜测 Worker 入口。

目录分包会包含目录资源，不能只保留被 JS import 的文件。单 JS 文件分包若存在额外本地依赖，必须选择包内打包、明确合法的依赖布局或构建时报错；不可把依赖随意写到相邻目录后声称它们属于该单文件包。首版 demo 可用自包含单文件分包，但工具必须对不支持情形给出清晰诊断。

校验 name/root 重复、目录穿越、输出冲突、缺失入口、两个 subpackages 大小写别名同时定义的歧义、开放数据域与分包重叠，以及 workers 配置类型。哪些路径形式平台允许应引用依据；工具自行收紧的规则标记为工具约束。

## 6. 依赖、包与执行域

为节点/入口记录包与执行域，避免把“属于上传主包”误作“可共用运行时模块”。

- 主域主包与普通分包：同步引用和异步加载分开建模。分包入口不应因主入口中的加载声明被染色吸入主包。
- 独立分包：完整闭包，不能依赖主包或其他包中的代码和资源（W3）。共享源码可复制进独立包，但需校验传递闭包及路径。
- 开放数据域：闭包输出在指定目录，禁止跨域 require（W6），不得提升依赖到主域共享目录。
- Worker：闭包输出在 workers 目录，不能引用目录外模块（W7）。资源放置规则单独处理。
- 静态跨包引用的可接受范围需根据平台证据和加载顺序确定，不要捏造“所有普通分包绝对不能互相引用”的平台规则。工具可实行保守诊断，但须说明设计原因。

首版保守设计：普通分包可依赖主包共享模块；禁止主包同步引用分包及普通包之间同步引用，错误明确标为 mpbuild 加载顺序约束，而非微信绝对禁令。独立包允许显式 wx.loadSubpackage('__GAME__' 或普通包名称)；不能用全局禁止跨包 API 的检查误伤官方能力。独立/开放域/Worker 对公共源码的静态引用可编译为本域完整副本，产物必须闭包自足；对其他已声明包的业务源码引用报错。

普通包共享依赖的 duplicate/main 策略必须考虑单例：状态容器、注册表、引擎初始化不能无提示复制。测试主包与多个分包共享、仅多个分包共享、传递共享、循环依赖和独立包复制。

首版业务显式使用 wx.loadSubpackage，预下载示例明确不执行入口。动态 import() 不自动等价于分包 API；不支持的跨包动态导入须报错或明确限制，不能静默转换为提前执行的 require。若提供加载辅助函数，需支持去重、失败重试、并发和入口执行时序，并有测试。

## 7. 产物、资源、项目配置及增量构建

- JS 输出 CommonJS `.js`，不残留 Node 内置依赖、浏览器 HMR 客户端或依赖 DOM 的打包辅助代码；第三方包是否可运行仍需依赖审计。
- JSON 模块消费与平台配置 JSON 是不同用途。W4/W11 未确认微信 require 原生加载 JSON：首版将被脚本引用的 JSON 生成独立 CommonJS JS 包装并重写引用；game.json/project.config.json 保持 JSON。平台原生 JSON 支持仍列为 unresolved，不可仅凭 Node require 成功判定兼容。
- 本地二进制资源按字节复制，保持 demo 使用路径有效；不自动套用 Web public/base 或 URL 内联规则。
- game.json、固定入口及静态加载路径不应被哈希改名。用户资源需有清单或显式 glob，避免把未引用资源全部丢失。
- project.config.json 使用 `compileType: 'game'`（2026-12-01 开发者工具实测与 wechatide automator skill；纠正早期 W10 核验结论）。W10 列出 `miniprogramRoot` 相对路径字段，未列出 `gameRoot`；默认把配置与 game.js/game.json 同放输出根，直接导入该目录，避免猜测 gameRoot。若设置 miniprogramRoot 使用 `./`；非同目录根布局须开发者工具实测。已有配置不静默覆盖，遇到 compileType/根目录冲突须诊断并说明修复方法。
- 体积报告统计实际生成文件，包括 extras；区分普通、独立、Worker 与主包；说明 sourcemap/ignore 与微信上传口径差异。
- watch 覆盖脚本、game.json、分包声明、资源、Worker/开放数据域入口变化与删除，不留下陈旧输出，不删除用户管理的文件。

Worker 输出目录只能包含 `.js`：TS 源须编译，JSON 数据转 JS，禁止复制图片、声明文件、package.json 和 `.map` 到该目录；调试 map 放输出目录外或关闭（不能只依赖压缩开关规避）。Worker 分包独立计量，普通 Worker 计入主包。`componentRelative: false` 不能使小游戏 JS require 变为绝对路径（W11）。

## 8. demo 设计

建议目录（最终实现可调整，但需在 README 给出实际结构）：

```text
example/minigame/
  package.json
  mpbuild.config.mjs
  README.md
  src/
    game.ts
    game.json
    shared/
    assets/
    stages/one/game.ts
    stages/one/assets/
    stages/two/game.ts
    standalone/game.ts
    single.ts
    open-data/index.ts
    workers/compute/index.ts
  scripts/verify-output.mjs
```

主入口使用 wx.createCanvas 展示可辨认的菜单/状态，演示普通分包加载、加载进度/失败、预下载后执行、共享模块和本地资源，并提供可游玩的点击目标计分/重新开始流程。独立包入口本身可显示画面，不能假设主包先初始化。开放数据域采用默认 offscreenCanvas：主域设置尺寸并发送消息，开放域用 wx.onMessage 接收和绘制，主域将共享画布绘制到主屏；开放域不能反向发送消息，不能在其中设置共享画布尺寸。Worker 提供计算与消息往返，重建前 terminate，Worker 内使用 worker 而非 wx。不得使用仅打印成功但不调用实际功能的占位 demo。

Worker 普通模式/分包模式可提供两份配置或明确的构建变体，分别验收。并行预下载只验证声明和后续加载路径，真实效果留正式版验证。

## 9. 验收矩阵与证据等级

| 项目 | 自动化要求 | 平台验证 |
| --- | --- | --- |
| 构建 | core/cli build、相关单元/集成测试、小程序回归全部通过 | 无 |
| demo | 使用仓库 CLI 真实构建，不手工拼产物 | 开发者工具导入成功 |
| 产物结构 | 主入口/game.json/project config、各包入口、资源路径和二进制一致 | 官方工具编译核验 |
| 依赖边界 | 独立包、开放域、Worker 越界负例构建失败；传递依赖不漏文件 | 冷启动/跨域执行验证 |
| 分包执行 | 模拟宿主证明主包启动不提前执行分包，预下载不执行，加载后执行；不得把模拟称为真机 | 真机加载/失败重试 |
| 配置变体 | 普通 Worker 与 Worker 分包均可构建且产物正确 | Worker 消息往返 |
| watch | 脚本、资源、清单变更及删除的集成测试 | 开发工具重编译 |
| 包体积 | 按包报告并测试越限诊断，含复制资源 | 上传口径最终由微信工具确认 |
| 并行下载 | 配置引用合法、分包存在 | 仅正式版可验证效果（W8） |

验收记录必须包含命令、退出码、测试计数/关键断言、实际输出目录、限制及未验证项。测试不得只镜像实现或只检查某个字符串存在；应捕获漏依赖、提前加载、隔离失败、资源丢失等真实风险。禁止声称“通过微信审核”或“完全符合所有微信规范”而无平台证据。

## 10. 实施与审查流程

用户指定：主协调者产出本文 -> Orca Codex 核验并拆分开发任务 -> Orca Grok 实现 -> Orca Codex review -> 修复并复核 -> 交付 demo 与证据。

Codex 文档核验产物建议为 `docs/wegame-evidence-review.md`，逐条列出事实依据、代码依据、设计判断、未决项和必要修正；任务拆分为 `docs/wegame-tasks.md`，列明依赖、修改范围、验收命令与交付物。文档事实问题应在开发前修正。

开发结束后保存 review 及最终验收记录。发现阻断性问题交回 Grok 修复，不能以 review 完成代替修复完成。开发者工具/真机不可用时明确标记未验证，并交付可执行的手动检查步骤。

## 11. 实现落地说明

相对第 5 节的建议 API，实现采用这些可检查的约定：

- 配置字段是 `game.assets`、`game.sizeReport`、`game.budget`。`sizeReport` 必须写在输出目录外。本地预算默认主包与每个独立分包 4,000,000 字节、总计 30,000,000 字节；普通分包不单独设 4MB。报告标明这是 mpbuild 字节预算，不是微信上传口径。
- `entry` 在 wegame 省略。传入字符串或非空对象报 `WEGAME_ENTRY_CONFLICT`。
- 单文件普通分包必须自包含，否则 `WEGAME_FILE_PACKAGE_DEPENDENCY`。`independent` 加文件 root 报 `WEGAME_INDEPENDENT_FILE`。
- 被脚本引用的 JSON 输出为同目录 `*.json.js` 的 `module.exports = ...`。`game.json` 与 `project.config.json` 仍是 JSON。
- Worker 域不写 `.map`。其它脚本在非压缩构建里仍可在输出目录带 map，体积报告把 map 和 project config 列为不计入预算。
- 构建提交分两段，并且只保证进程还活着时能恢复。第一段不碰输出目录。输出可以在项目根里面（例如 `dist`），但不能等于项目根，不能包含项目根，也不能等于、包含或位于源码根、子项目根、被引用依赖包根之内；输出根是符号链接时按物理目标和 `dev:ino` 判断，失败码是 `WEGAME_OUTPUT_ROOT`。其余路径检查仍拒绝目录外、符号链接逃逸、父级是普通文件，以及同一 `dev:ino`。realpath 字符串不能代替 `dev:ino`：硬链接的 realpath 仍是自己的路径。报告必须在输出树和这些受保护根之外；报告路径本身是符号链接、或与源码、配置、输入、受管产物同一 inode，都是 `WEGAME_SIZE_REPORT`。已有的合法报告允许被替换。替换先独占创建临时文件再改名，不截断旧 inode。最终树上每个 JS，包括计划内文件，都用 JavaScript parser 再查语法、Node 内置、`require` 逃逸和依赖；计划允许集只放行合法的 shared 边。源码提取仍用 TypeScript parser，不能把那边的通过当成产物合法。Worker 非 JS 和体积预算也在这一段。插件 `preserve: true` 包括嵌套路径，clean 时仍保留。第二段才提交：把当前输出目录改名备份，写出本轮完整树，再用临时文件替换报告，成功后删除备份。这一段若抛错，会恢复备份；报告只有在这次已经写过时才换回原字节。调用方不 remember 新的图和计划。进程若在改名和恢复之间被杀死，可能留下备份或半成品，这不是崩溃级原子性。
- 输入保护集分两次使用同一套规则。`prepare` 成功后先用图里的源码、`extraWatchFiles`、配置入口和 `configDeps` 做早期预检。`generate` 完成后再把本轮插件 `addWatchFile` 并进去，提交前重新检查输出根和报告。相对路径按项目根解析，然后做真实祖先和 `dev:ino`。上一轮声明、本轮不再声明的文件不留在这套集合里。失败是 `hold()`，不 `remember()`。这里不推测插件没有声明的 I/O，也不为某个目录名写特判。
- 配置依赖只跟踪项目根内、不在 `node_modules` 下、本次会执行的本地静态依赖：`import`、`export ... from`、`export *`，以及 CJS 与 TypeScript 里的字面量 `require`、`import x = require()`，含传递依赖。TypeScript 再试无扩展名和 `.js` 到 `.ts` 的对应文件。路径存 realpath，符号链接别名收成实际文件；硬链接仍靠 `dev:ino`。不跟踪动态 `import()`、非字面量 `require`、裸包名、项目根之外的文件、`import type` 和 `resolve.alias`。配置对象里的 `entry` 字符串不是模块边。解析或读取失败时给出 `CONFIG_DEPS_UNTRACKED` 警告，不能据此声称所有配置依赖都已覆盖。字面量 `require` 保持原说明符，调用时才按所在目录解析到原文件；加载只丢掉这些路径的 `require.cache`，不提前执行它们。静态 `import`、`export ... from`、`export *` 和 `import x = require()` 在说明符已经是实际文件时，同一进程该入口的第一次求值直接 import 原文件，`import.meta.url` 就是该源文件，这次不写副本。TypeScript 无扩展名或 `.js` 对到 `.ts` 不是 Node 的解析，第一次也写成同目录 `.mpbuild-cfg-<pid>-<序号>-<time>-<rand>-<index><ext>`，并把说明符改成实际文件名。之后的求值都用这种代次副本，只改写静态 import / re-export。那时 `import.meta.url` 是这次实际执行的副本；同目录还能解析相邻文件，不等于完整文件身份仍是源路径。候选副本先写在同目录。schema、target、entry 和 resolve 全部成功后才激活这一代，并只删除本进程登记过的上一代文件。任一步失败只删除这一次的候选，已经交给调用方的活动配置继续可用。`releaseConfig` 只释放绑在该对象上的代次。同一入口后来的成功加载已经退役的旧对象再释放是空操作，不会删掉新对象的文件。只有 `configPath`、没有代次绑定的对象不会删除任何文件。同一入口同时只有一个活动代次。复制配置对象不会复制释放身份。`reloadConfig` 把新代次从临时对象移到被原地更新的对象上，不用对象展开；加载失败时被更新的对象仍持有原来的活动代次。tick 内部 `close` 返回 `nested`，不在回调剩余语句跑完前释放。外部 `close` 才释放当前对象上的代次。CLI 的 `inspect graph`、`analyze` 和单次 `build` 在 `finally` 里释放自己拿到的配置对象；`dev` / `--watch` 保持到进程退出。本进程 `exit` 只删除自己还登记着的文件。不扫描目录，也不因为文件名以 `.mpbuild-cfg-` 开头就回收别的进程或崩溃残留。`kill -9` 可能留下副本，下次加载不会自动删掉它们。这不是崩溃级原子性。没有项目内依赖时仍只刷新入口。这些依赖也在 watch 的 `reloadFiles` 里，改动走配置重载。监听器忽略以 `.mpbuild-cfg-` 开头的文件名。
- 最终树和可清理清单是两份。校验和计量看见未管理文件与保留文件；`lastDests` 只记录这次写出的路径。把未管理文件读出再写回不会使它变成可删除产物。`clean: false` 以及第一次成功之后的构建会留下这些文件，并清掉真正撤销的生成产物。第一次 `clean: true` 会换掉整个输出目录，不保留当时已经放在里面的未管理文件。
- wegame 的 `generate` 在提交前运行。`outputDir` 仍是上一轮已经提交的目录；本轮字节要读 `readStagedFile` / `listStagedFiles`。这两个方法返回副本，修改返回的 Buffer 不会改变即将提交的字节；插件交来的内容在进入暂存树时也会复制。weapp 仍在写出之后调用 `generate`，所以它读 `outputDir` 就是本轮，这两个方法可以没有。不能声称全部既有 `generate` 语义没有变化。插件新增的 JS 只能 `require` 本轮最终树里、同一执行域、同一具体包 root 的字面量相对路径。计划内普通包对主包 shared 单例的相对 `require` 仍然合法。
- watch 在提交产物之前把新图交给监听器，避免产物可见而新路径还没加上时丢掉下一次写入。这次更新不提前 remember；提交失败后下一轮仍用旧图。`close()` 从外部调用时会等当前 tick 结束，返回后不再写盘或回调。tick 自己调用 `close()` 不能等待自己，否则死锁；当前回调剩余语句还会跑完。tick 的拒绝进入 `onError` / `WATCH_FLUSH`，不是未处理拒绝。
- 用户已经改过的 `project.config.json` 只诊断、不覆盖。watch 出错时保留上一份成功产物。
- `componentRelative: false` 对 wegame 脚本仍然输出相对 require。
- 示例用 `MINIGAME_VARIANT=worker-subpackage` 复制出第二份源码根，避免构建后再改 `game.json`。

验收记录见 [wegame-validation.md](./wegame-validation.md)。
