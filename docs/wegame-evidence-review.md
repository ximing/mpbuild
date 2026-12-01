# 微信小游戏设计独立核验报告

日期：2026-11-30；源码基线：`132582c`，共享工作区；第一阶段仅改文档，未实现、未提交、未发布。结论：修订后的方案可进入开发，不能按“仅更换 app 为 game”实现；包/执行域闭包、Worker 产物约束和增量重建是阻断性交付项。

## 方法与证据等级

使用 CSI 独立会话 `wegame-review-57ae`、自有后台标签组“小游戏规范独立核验”，逐页导航并读取 `main.innerText`，没有激活用户窗口；这些标签可按用户要求关闭。没有 `.codegraph/`，依用户要求跳过 CodeGraph。源码用带行号读取与 rg 定位；行号指本次基线，后续实现应以符号名定位。

- **verified**：本次实际读到的官方文本或源码事实。只证明列出的命题。
- **design**：mpbuild 的实现/保守限制，不能冒充微信规则。
- **unresolved**：官方文本不足、跨页表述需谨慎或尚需宿主实测；同时给出不依赖假设的实现路径。

本次没有构建或运行测试；以下源码缺陷是静态分析，不声称已跑出复现。最初一次文件枚举使用不存在的 `packages/core/test`，rg 报路径不存在；随后改为实际 `packages/core/src/__tests__`，并已读到测试布局。这是搜索路径错误，不是测试失败。官方页面读取均返回 CSI success；猜测的 require URL 实际返回了 require 文档。没有失败命令被作为测试通过证据。

## 官方事实核验（逐项关联源码）

| 项目与等级 | 官方依据与结论 | 源码关联及实施影响 |
| --- | --- | --- |
| 配置 aliases：verified | [小游戏配置](https://developers.weixin.qq.com/minigame/dev/reference/configuration/app.html) 明确根 game.json，subpackages 也可写 subPackages；这里 aliases 指这两个字段别名，不是另有运行时 `aliases` 配置 | `compiler.ts:84`、`graph/entries.ts` 仍是 app/pages；两种拼写单独支持，双字段同时出现拒绝是 design |
| 项目配置：verified / unresolved | [小游戏项目配置](https://developers.weixin.qq.com/minigame/dev/devtools/projectconfig.html) compileType 有效值 minigame/gamePlugin；字段表列出 miniprogramRoot 相对路径，说明文字仍称“小程序源码目录”，没有 gameRoot | `plugin/project-config.ts:18,31` 保留旧文件且固定 miniprogram；改为 target 策略。默认配置与 game.js 同目录，直接导入；更复杂根路径布局实际工具行为未测，不把未列出的 gameRoot 写入 |
| 目录/文件包：verified | [分包加载](https://developers.weixin.qq.com/minigame/dev/guide/base-ability/subPackage/useSubPackage) root 可以是目录或 JS 文件；目录入口 game.js，目录资源一起打包，未声明内容进入主包 | `plan/plan.ts:127,208` 把 package 当目录前缀；`single.js` 不能输出为 single.js/single.js，额外依赖也不能误归单文件包 |
| 包体限制：verified；计量：unresolved | [分包加载](https://developers.weixin.qq.com/minigame/dev/guide/base-ability/subPackage/useSubPackage) 总 30M、主 4M、独立单包 4M、普通单包不另限；没有给出 M 到字节换算和本地产物到上传包的等价公式 | `types.ts:106`、`target/weapp.ts:42` 仅旧字段，搜索未见实际 sizeLimits 消费。新增本地文件字节报告；不要宣称等同上传统计 |
| 统计差异：verified | [项目配置](https://developers.weixin.qq.com/minigame/dev/devtools/projectconfig.html) packOptions.include/ignore、uploadWithSourceMap、过滤无依赖文件等影响打包；bigPackageSizeSupport 的小游戏 8M 是预览/真机调试设置 | 不得拿调试放宽值替代上传 4M；报告 extras、map、排除项、归属，最终以微信打包统计为准 |
| 加载执行：verified | [分包加载](https://developers.weixin.qq.com/minigame/dev/guide/base-ability/subPackage/useSubPackage) loadSubpackage 下载后自动执行，preDownloadSubpackage 只下载，后者指南最低基础库 3.4.9 | `graph/extract.ts:72` 的 import() 只是依赖边，没有平台加载协议；不得转同步 require 假装支持分包 |
| 独立包：verified | [独立分包](https://developers.weixin.qq.com/minigame/dev/guide/base-ability/independent-sub-packages.html) 冷启动不下载主包；静态内容不能依赖主/其他包；同时展示 loadSubpackage 的 __GAME__ 与其他分包加载 | `graph/analyze.ts:161` 只查主包双向边，遗漏独立→其他包；必须区分静态闭包和显式运行时 API。该页“预下载”叙述不能解释为 loadSubpackage 不执行 |
| 普通包共享：unresolved / design | [分包加载](https://developers.weixin.qq.com/minigame/dev/guide/base-ability/subPackage/useSubPackage) 未给出完整的普通包相互同步 require 规则，不能从小程序文档套规则 | `plan/plan.ts:73`、`compile/rewrite.ts:155` 不能证明宿主支持。首版普通包可使用主包共享；主→分包和普通包间同步引用拒绝，明确为工具保守加载策略 |
| 开放域隔离：verified | [开放数据域](https://developers.weixin.qq.com/minigame/dev/guide/open-ability/opendata/basic.html) index.js、双向禁止 require、只能主域向开放域发消息；默认 offscreenCanvas 宽高仅主域设置，主域 drawImage 到主屏 | `types.ts:35` 无 domain，`plan/plan.ts:78` 直接 shared main 不适用开放域；公共源码复制后检查最终依赖闭包，严禁跨域回退 |
| 开放域包位置：verified | [分包加载](https://developers.weixin.qq.com/minigame/dev/guide/base-ability/subPackage/useSubPackage) openDataContext 目录不可成为分包或位于分包下 | 配置发现阶段做目录重叠诊断；普通开放域内容计入上传主包，但运行模块不能与主域合并 |
| Worker 配置：verified | [Worker](https://developers.weixin.qq.com/minigame/dev/guide/base-ability/workers.html) 字符串，或对象 path/isSubpackage；false 等同字符串；普通模式进入首包，分包 v2.27.3 起支持 | `types.ts:94` 的页面 suite 不能覆盖 Worker 全目录脚本入口；不要只扫描主入口 import |
| Worker 加载：verified | [Worker](https://developers.weixin.qq.com/minigame/dev/guide/base-ability/workers.html) 分包模式 preDownloadSubpackage({packageType:'workers'}) 成功后 createWorker；过早创建报错 | 不把 Worker 加入普通 subpackages/name 加载路径；普通/专用分包两种构建变体分别测试；与普通预下载 3.4.9 版本说明分开 |
| Worker 输出/上下文：verified | [Worker](https://developers.weixin.qq.com/minigame/dev/guide/base-ability/workers.html) 仅 require 目录内文件、目录仅 JS、动态入口、无 wx、最大并发 1；目录脚本由平台最终合成 JS | `compile/emit.ts:141` 默认生成 map，不符合目录仅 JS；关闭/外置 map，JSON 转 JS，资源报错，源 TS 不复制。平台合并不代表 mpbuild 必须再打一个 bundle |
| CJS：verified；JSON：unresolved | [模块化](https://developers.weixin.qq.com/minigame/dev/guide/base-ability/module.html) module.exports/exports、GameGlobal；[require](https://developers.weixin.qq.com/minigame/dev/reference/api/require.html) 相对路径/npm，不支持绝对路径；两页均未确认 JSON 加载 | `compile/transform.ts:28,57` CJS 可复用但 JSON 仍是 JSON；`rewrite.ts:144` componentRelative=false 会生成绝对路径。wegame 强制相对 JS require；JSON 模块生成 JS 包装，不以 Node 测试替代微信证明 |
| npm / Web 环境：verified / design | [Adapter](https://developers.weixin.qq.com/minigame/dev/guide/runtime/adapter.html) 原生无 DOM/BOM；weapp-adapter 为官方参考实现但不内置、视作自行引入第三方层，且模拟不完整 | npm 解析与复制可复用，`plugin/npm-compat.ts` 不能当作任意 npm 库可运行保证；demo 用无 Node/DOM 依赖的包，拒绝已知 Node builtins |
| 并行预下载：verified | [并行下载](https://developers.weixin.qq.com/minigame/dev/guide/performance/perf-action-start-parallel-download.html) 数组对象 name，后续 loadSubpackage 复用下载，只有正式版生效，仅代码分包 | 配置保留并校验名称；demo 不能拿开发版截图证明下载优化 |
| Vite：verified / design | [入门](https://vite.dev/guide/) 当前生产后端 Rolldown、开发 ESM/HMR；[构建](https://vite.dev/guide/build) 库模式多入口支持 cjs、build --watch；默认面向浏览器 | 不迁移 Vite 是工程选择，不能写成 Vite 无法构建 CJS。已有 mpbuild 包归属仍需实现，迁移不是微信规范方案 |
| 平台验证：verified | [运行环境](https://developers.weixin.qq.com/minigame/dev/guide/runtime/env.html) 最终表现以客户端为准 | Node 模拟宿主只验证加载策略，不是微信规范认证；本阶段没有开发者工具/真机结果 |

表中源码统一相对于 `packages/core/src/`；官方事实仅采用小游戏路径，不采用小程序分包文档。部分小游戏文档本身沿用“小程序”字样/示例，不据其示例扩展为小游戏额外能力。

## 阻断风险的源码链条

1. **传递 shared 错位**：`graph/analyze.ts:65-119` 先计算触及集合却最终只留 owner；两个包 p/q→shared A→B 时 A、B 都 owner=shared。`plan/plan.ts:87-104` 给 B 查看直接入边 A.owner 得到 shared，随后 `destPathFor:155` 生成 shared/B。文件实际位于未声明根，微信会归主包；既不是 p/q 内复制，也不是明确的主包共享。应保留包触及集合，按固定点求完整 placement 闭包，不可把 shared 作为实体包。
2. **独立闭包丢失**：主包与独立包都引用同一公共源码时 `analyze.ts:109` main 优先；`plan.ts:74` 只输出主包。现有 `pushIndependentPackageEdges:181` 会对直接出根到 main 报错，却不完成合法公共源码复制，也漏其他分包。先区分公共源码与已声明包内容，再复制独立域全闭包，检查最终输出边。
3. **错误被路径回退掩盖**：`compile/rewrite.ts:155-160` 同包目标不存在就拿 matches[0]；必须用明确允许关系选择主包目标，隔离域缺目标必须报错。`replaceQuotedSpecifier:181` 全局替换字符串也会改到非模块字面量；增加“同文案字符串不能改”测试，采用 AST/准确模块位置重写。
4. **单文件包不等于目录**：`plan.ts:208` 针对目录剥前缀，缺少 source single.ts→output single.js 的声明映射；采用根类型和固定输出路径。首版可仅支持自包含文件包并对依赖报错，必须在文档明确这一工具限制，不能把依赖放主包后假装闭包已支持。
5. **资源与统计**：`graph/walk.ts:201-205` 已用原字节哈希；`compile/emit.ts:47-54` 已用原字节写出；`plugin/copy.ts:28-34` 也是 Buffer。真正缺口是未引用资源发现、图/输出清单的包归属、跨隔离包复制及最终 extras 统计。路径字面量不是 import，复制资源不能自动重写任何业务字符串；共享资源必须显式归属/映射。
6. **配置 JSON vs 模块 JSON**：`transform.ts:99` 仅 JSON.parse/stringify，不是 JS 模块。新增 JSON 数据模块身份和虚拟 JS placement，保留平台配置，避免同名 a.js 与 a.json 生成冲突；默认导入/require 的值等价必须测。
7. **缓存/watch/app 假设**：`compiler.ts:65,84,96,119`、`config/load.ts:85`、`graph/walk.ts:230,366,410,414,460`、`graph/patch.ts:81,93,186` 都需要新入口策略；目前新增文件仅补 suite、GC 从 entries 出发，独立根和资源需要明确根集合。`compile/cache.ts:58-85` 有 platform 但无 target/domain/JSON 输出策略；若 transform 行为新增这些维度，需加 cache key 或输出阶段明确隔离；当前 rewrite 是缓存之后执行，不能误报所有路径必然被缓存。
8. **错误后仍输出**：`compiler.ts:156-174` 无严重诊断短路，run 仍调用 emit；小游戏规范错误必须在清理/输出前终止，避免失败构建留下似乎可用的新产物。`emit.ts:176-191` clean 会删除整棵非保留目录，不能声称当前已经保护所有用户文件；watch/增量只删除生成清单记录的文件，clean 行为独立文档化。

## 未决项与保守交付门槛

- 原生 JSON require：未核验支持，也未证明不支持；使用 JS 包装规避。后续若要开放原生模式，须记录开发者工具版本/基础库/客户端及实际样例。
- 普通包相互静态引用的完整宿主边界：未决。首版禁止工具无法保证下载顺序的边，明确诊断是工具限制；不得为扩大“支持”静默提升入口。
- 体积 M 的精确换算、压缩/合包/忽略处理后的微信统计：未决。建议本地保守预算用十进制 4,000,000 / 30,000,000 bytes，报告标为 mpbuild budget；展示原始字节，不能说超本地预算就一定被微信拒绝，也不能说本地预算内就通过上传。
- 根目录：compileType 已核验，miniprogramRoot 在小游戏项目配置页列明；非同目录布局尚未工具实测。默认输出目录直接导入，配置不写 gameRoot；已有不一致配置报错而不覆盖用户数据。
- 独立单 JS 文件包的组合能力本次未找到专门确认：demo 独立包使用目录，单文件使用普通分包；可保守拒绝 independent+file 并标为工具限制。
- 后续平台验收必须分级记录：构建/产物验证、模拟宿主、开发者工具、真机冷启动、正式版并行下载。缺少哪一级就写未验证；本次核验完成不代表后几级通过。

可派发顺序：T1 配置与入口 → T2 包/域归属 → T3 JS/JSON/资源输出 → T4 Worker/开放域与统计 → T5 watch → T6 完整 demo → T7 全量回归和报告 → 独立 Codex review → Grok 修复/复核。详见任务文档。
