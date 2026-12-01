# 微信小游戏支持：Grok 开发任务

依据：[已修订设计](../../wegame-design.md)、[独立证据核验](./wegame-evidence-review.md)。本文件中的 API、诊断名和测试文件名是待实现约定，不是现有能力。主协调者负责派发 Grok；开发完成后交 Orca Codex review，再修复复核。本阶段没有派发或修改实现。

## 全局约束和配置约定（design）

沿用 core/cli 图驱动结构，不迁移 Vite，不为小游戏走 app/pages/router。`target: 'wegame'`，`platform: 'wx'`；默认 weapp 保持兼容，fake/custom adapter 测试不可破坏。每个任务提交可 review 的源码与真实测试证据，但本流程不要求 git commit，不发布。

建议配置形状：

```js
defineConfig({
  target: 'wegame',
  platform: 'wx',
  src: 'src',
  // wegame 时 entry 可省略；源 game.json 为唯一平台清单
  output: { dir: 'dist', clean: true },
  compile: { js: { target: 'es2018', module: 'commonjs' } },
  subPackage: { shared: 'main' },
  game: {
    assets: ['assets/**', 'stages/**/assets/**', 'standalone/assets/**'],
  },
  plugins: [projectConfig({ projectname: 'mpbuild-minigame', appId: '填写真实小游戏 appid' })],
})
```

实现约束：新增 `game.assets: string[]` 按 src 相对 glob 扩展、保留相对路径，定义允许的 glob 子集并测试；所有声明目录分包下非源码资源也需保留，无 JS 引用不应被丢弃。它是工具资源清单，不写入 game.json。源脚本/TS声明/测试/map 不作为资源盲目复制；Worker 下非 JS 输出必须诊断。Worker/开放域入口由 game.json 发现。需要跨包共享的二进制资源应显式放到相应包资源路径；不要猜测字符串并自动搬移。

`entry` 在 weapp 继续按原有要求；wegame 不接受用 entry.router 重定义清单。wegame 传入冲突的 entry 时明确报错。为 Worker 两种 demo 变体使用不同 src 根、各有完整 game.json，避免靠插件在构建后修改 game.json 造成图和产物不一致。可用 `MINIGAME_VARIANT=worker-subpackage` 选择 src 与 output；最小重复的演示源码从公共源码导入，输出必须仍自足。

目标策略建议新增可选入口发现/产物检查能力或独立 target strategy，避免给所有第三方 adapter 增加必填方法。内部 PackageInfo 增加稳定 id、kind（main/normal/independent/worker）、root 类型（directory/file）、source entry→固定 output entry 映射；执行域另建字段（main/open-data/worker），不要用 owner='shared' 表示实体包。具体类型名称可调整，但必须覆盖这些语义。

## T1：平台策略、配置与入口发现

依赖：无。范围：`packages/core/src/target/{index,wegame}.ts`、`types.ts`、`config/{schema,load,entry}.ts`、`compiler.ts`、`graph/{entries,builder,walk,suite}.ts`、`plugin/project-config.ts`、`index.ts`；测试新增 `__tests__/wegame-config.test.ts`、`wegame-entry.test.ts`。

实现：

- game.json 读取/透传未知字段，两种 subpackages 字段分别支持，双字段拒绝；主 game.ts/game.js、目录 game.ts/game.js、single.js 声明对应 single.ts/single.js；同名 TS/JS 同时存在诊断，不能不确定选择。独立目录入口、开放域 index、Worker 全目录脚本全部进入根集合。
- 规范化开头/末尾 `/` 为包根相对路径（官方独立示例有 `/moduleB/`），输出固定合法相对路径；拒绝 `..`、空根、保留内部 id、重叠根、重复 name/root、文件/目录冲突、符号链接逃出允许源根。规范化后再次查重。其收紧部分标为工具约束。
- `parallelPreloadSubpackages` 引用 name 必须存在；开放域不得落分包，Worker/开放域/普通包重叠拒绝；workers 字符串及 path/isSubpackage 对象校验。独立文件组合首版可明确拒绝。
- 自动生成 minigame project.config；不编造 gameRoot。已有配置保留，但 compileType 或根路径冲突要失败诊断，不能产出“成功”却导错项目。平台清单/固定入口冲突应 error，不采用哈希改名。
- 错误在 emit/clean 前终止，CLI 非零；诊断含具体配置字段或源码路径。

完成标准：省略 entry 的 wegame 可发现所有入口；weapp 原行为仍过；缺入口/重叠/非法配置负例明确失败且不覆盖既有输出。运行 `pnpm --filter @mpbuild/core exec vitest run src/__tests__/wegame-config.test.ts src/__tests__/wegame-entry.test.ts src/__tests__/target.test.ts src/__tests__/fake-adapter.test.ts src/__tests__/router-entry.test.ts`。

## T2：包与执行域、共享和隔离闭包

依赖：T1。范围：`graph/{analyze,extract,fingerprint}.ts`、`plan/plan.ts`、`compile/rewrite.ts`、`types.ts`；新增 `wegame-plan.test.ts`、`wegame-boundary.test.ts`。

实现：保留入口触及包集合，按包/域生成全闭包 placement，处理环直到固定点；shared 是注解而非路径。`shared: main` 普通包共用主包单例；`duplicate` 按真实触及集合复制并文档说明状态不共享，不能默认声称单例等价。独立/开放域/Worker 永远不因 main 策略共享运行时实例，其公共源码与 npm 传递闭包复制到域内。

静态引用其他已声明包的业务源码禁止（工具保守规则），公共源码如 src/shared 则可复制。主→分包、普通→普通同步边拒绝；普通→主共享允许；主/开放域互相引用禁止。保留显式 wx.loadSubpackage，不把名称字符串当静态依赖，也不拒绝独立包加载 __GAME__/普通包。import() 不自动代表下载；首版拒绝跨包动态 import，非字面量 require/import 要可操作诊断，不能漏图后成功。避免将局部同名 require 当宿主 require；如果不支持需明确限制。

单文件普通包首版采用自包含限制：有本地/npm/JSON 依赖时报 `WEGAME_FILE_PACKAGE_DEPENDENCY`（或同义稳定诊断），不静默生成额外依赖到主包；可后续用包内 bundler 扩展，但不是本次最低交付必要条件。demo 文件包必须有真实执行效果。

重写必须选同域同包或明示允许的主包 placement，禁止 matches[0] 回退；每条输出边目标存在且符合规则。按 AST/精确语法位置重写模块路径，不能把文案字符串或 wx API 参数同名文本改掉。

必测：p/q→A→B、p/q→A↔B、main+p+q 共享、main+independent 共用 npm→JSON、两个独立包分别复制、开放域共享源码、Worker 共享源码、跨域/跨包负例、single.ts 精确映射、自包含执行、含依赖拒绝。以实际计划和写出路径证明不存在伪 shared 包、丢边或错误主包回退。运行 `pnpm --filter @mpbuild/core exec vitest run src/__tests__/wegame-plan.test.ts src/__tests__/wegame-boundary.test.ts src/__tests__/plan.test.ts src/__tests__/analyze.test.ts src/__tests__/rewrite.test.ts`。

## T3：CJS、JSON、资源和 npm 输出

依赖：T2。范围：`compile/{transform,emit,rewrite,cache}.ts`、`resolve/resolver.ts`、`graph/{walk,extract}.ts`、资源发现模块、`plugin/copy.ts`（按需）；新增 `wegame-output.test.ts`。

- wegame 禁止 es6 模块输出；全部 `.js`、相对 require，无 Node builtins，无遗留 Web HMR/import.meta/动态模块语法。对无法静态证明的任意第三方运行行为不要承诺全兼容，demo 选择纯 JS npm 包并锁定版本或本地 file fixture。
- 被脚本消费的 JSON 生成 CJS 包装（例如 `data.json.js`，仍须冲突检查），覆盖 require/default import、Unicode、数组/标量、传递 npm JSON、重复引用身份；平台配置仍是 `.json`。不能依赖 Node 原生 JSON require 来蒙混通过。
- asset 保留已有 Buffer hash/write 路径，新增完整发现、包归属和按原字节复制；PNG/音频包含非 UTF-8 字节，SHA-256 与源一致。复制到独立域的资源必须提供明确路径，验证实际 demo 路径；不把二进制当 JS require。
- 输出清单记录生成文件、source、package、domain、byte size，包含 extras；每个实际生成文件只归属一个上传包，同源码副本计多次。冲突发现应在写入前，避免 extras 覆盖入口/资源。
- JSON 策略/目标相关 transform 缓存纳入 key；缓存前后路径重写一致，第二次缓存构建产物与冷构建一致。

完成标准：模拟加载器只加载 JS、禁止绝对路径/Node模块、不提供 document/window；真实输出可执行 JSON/npm 逻辑；资产 checksum、模块缓存身份、cold/warm 对比通过。运行 `pnpm --filter @mpbuild/core exec vitest run src/__tests__/wegame-output.test.ts src/__tests__/npm.test.ts src/__tests__/copy.test.ts src/__tests__/cache.test.ts src/__tests__/emit-delta.test.ts`。

## T4：Worker、开放数据域及体积报告

依赖：T3。范围：target/plan/emit、包体积检查模块、diagnostic、必要 CLI 报告；新增 `wegame-context.test.ts`、`wegame-size.test.ts`。

- Worker 全目录脚本输出，动态 createWorker 路径保持；普通模式计主包，isSubpackage=true 计独立的 Worker 专用包（不是 independent 游戏分包）。对象 false 与字符串等效。worker 目录仅 `.js`，不带 map/package.json/源 TS/图片；JSON 模块包装为 JS，源码资源产生明确错误。
- 非压缩和压缩两种模式均正确，map 关闭或放在导入项目根以外，不能以只测 minify 掩盖违规。
- 开放域 index.js 及闭包保留独立域，计上传主包；与主域无相互 require。普通 package 和 domain 是两维，不能给开放域新增 subpackages 声明。
- 最终输出按文件路径归包（目录边界、单文件精确匹配、Worker 专用根），汇总主/普通/独立/Worker/总量，含 plugins extras。将未管理文件、map、project config 的计量处理显式列出，避免“报告少于真实目录”。报告写入项目根外如 example/minigame/reports，避免自计量。
- 本地 conservative budget 可用 main/independent 4,000,000、total 30,000,000 bytes；这是工具预算，普通包不设单独 4M。阈值 injectable 便于小 fixture 测边界，报告原始字节/预算/未模拟微信压缩与 include-ignore 行为。不得按这份报告宣称上传必过。

完成标准：覆盖普通 Worker 字符串/对象 false、专用分包 true、多入口、传递 npm/JSON、map 禁入、非 JS 负例、独立资源体积、extras、重复副本、4M 普通包允许但总预算限制。运行 `pnpm --filter @mpbuild/core exec vitest run src/__tests__/wegame-context.test.ts src/__tests__/wegame-size.test.ts`。

## T5：watch、重载和安全清理

依赖：T4。范围：`compiler.ts`、`watch/{watcher,tick,diff}.ts`、`graph/{patch,fingerprint,walk}.ts`、`config/load.ts`、生成清单管理；新增 `wegame-watch.test.ts`。

小游戏清单/包边界/域变化可先采用完整重建以保证正确，普通脚本可复用增量；明确记录性能权衡。game.json 改动、新增/删除分包与 Worker 脚本、未引用资源新增/删除、worker 模式切换、target 切换必须被感知。入口删除不能只从 entries 消失后宣告成功；error 保留最后有效构建并恢复后重建。插件输出撤销也清理。增量只删生成清单中的陈旧文件，保留用户文件；output.clean 的全量清理行为另行说明。

完成标准：真实 watcher 集成测试以事件/内容完成条件等候，不能只 mock applyWatchTick；每种变化后与干净重建的文件清单和 SHA 对比，watch close 无泄漏。缓存命中与 target/JSON/domain 策略变化不混用。运行 `pnpm --filter @mpbuild/core exec vitest run src/__tests__/wegame-watch.test.ts src/__tests__/watch-reload.test.ts src/__tests__/watch-extra.test.ts src/__tests__/watch-npm.test.ts src/__tests__/watch-tick.test.ts`。

## T6：完整可构建小游戏 demo 与可重复校验

依赖：T1–T5。范围：`example/minigame/**`、按需 `pnpm-workspace.yaml`/锁文件、core 新增 `wegame-demo.test.ts`；不要手工拼 dist。使用仓库 CLI `node ../../packages/cli/bin/mpb.js build`，不能旧版全局 mpb。

交付两种构建变体：默认输出 `dist`、Worker 分包输出 `dist-worker-subpackage`。package scripts 至少 build、build:worker-subpackage、verify、verify:worker-subpackage、watch；环境变量切换可用 Node wrapper 保持可移植性。若 example 不加入 workspace，选本地 file npm fixture 避免未锁定网络依赖，并 README 写明安装方式。

真实功能：

1. Canvas 上可游玩的点击目标/得分/失败或结束/重新开始循环，菜单有清晰状态和触摸命中区域；本地图片显示、音效可触发，资源错误可见。
2. 两个普通目录分包作为关卡，至少一个含本地资源；展示 shared 状态及传递 npm/JSON 使用。加载 API 成功后才切关卡，进度、失败、重试可见；加载入口只注册功能，主包不静态 import 分包。
3. 普通单文件包自包含，加载后可见玩法或效果；预下载按钮只显示下载状态，执行计数不增加，另按钮 load 后增加。若无法真实模拟下载失败，提供明确标注的测试注入，不能假称宿主错误。
4. 独立目录包自有 Canvas/输入/资源/闭包，可在开发者工具自定义独立编译条件下冷启动；有显式加载 __GAME__ 的可选操作。主包不存在的模拟宿主也可执行该入口，不能仅测从主包加载。
5. 开放域默认 offscreenCanvas：主域尺寸设定→postMessage→开放域 wx.onMessage 绘制→主域 drawImage。可用本地示例分数，标明不是已拉取真实好友排行；不做反向消息或使用无权限 API。
6. Worker 消息计算分数/轨迹，显示返回结果；普通直接 createWorker，专用分包先 packageType:workers 预下载成功再创建；重新创建先 terminate，Worker 内不调用 wx。
7. parallelPreloadSubpackages 有效 name 声明，后续 load 路径存在；说明正式版效果未验证。建议基础库至少 3.4.9，API 缺失有可见提示/降级。

`scripts/verify-output.mjs` 必须读取实际 game.json/project config 和文件树，检查入口映射、无 app/pages、相对 require 可解析、域闭包、Worker 仅 JS、普通单文件精确包、资产 SHA、清单/体积一致、无残留源 TS/ESM/Node builtin，发现问题 exit 1。可用 AST 扫描避免注释/字符串误报，动态调用需显式白名单及原因。独立的模拟宿主按 JS 模块缓存、包下载与执行分离验证：启动不执行关卡，预下载不执行，load 执行后 success；独立 cold start；Worker 创建顺序。此模拟器是项目测试，不是微信实现。

产物校验脚本必须有自测：在临时副本删除一个传递依赖、污染 Worker 为 map、改变 PNG 一字节、改 compileType、添加非法跨域引用，均能失败；不得改 demo 正式输出或预写“通过”。

完成标准：仓库新机器依 README 命令构建两种变体，所有文件来自构建，校验及模拟场景通过。README 写开发者工具导入目录、真实 appid 位置、基线基础库、独立编译条件和逐功能手动验收，不内置私密 appid/token。

## T7：回归、交付记录与独立 review 门槛

依赖：T6。范围：测试/缺陷修复、`docs/archive/wegame/wegame-implementation-review.md` 或最终验收文档、demo README。先完成开发和测试，再交协调者派 Codex review；不能把此阶段文档核验当作实现 review。

从仓库根运行（新增 demo scripts 按 T6 实现；以下是交付目标，不表示现在存在）：

```sh
pnpm build
pnpm --filter @mpbuild/core test
pnpm -C example/minigame run build
pnpm -C example/minigame run verify
pnpm -C example/minigame run build:worker-subpackage
pnpm -C example/minigame run verify:worker-subpackage
pnpm pack:check
```

另以 `pnpm --filter @mpbuild/core exec vitest run src/__tests__/gold-demo.test.ts src/__tests__/coverage-app.test.ts src/__tests__/build.test.ts src/__tests__/platform.test.ts src/__tests__/fake-adapter.test.ts` 快速定位小程序回归（全量通过后无需重复跑）。不得随意给 legacy weapp 更换体积限制以“修复”小游戏测试。

每条命令记录工作目录、退出码、通过/失败/跳过计数、产物目录；非零必须解释并修复，未能修复就是未完成，不得把测试基础设施失败写成通过。记录冷/热构建、两种 Worker、非压缩/压缩、watch 产物等价和负例断言。只改 Markdown 不替代这些实施证据。

平台验收表分别记录：开发者工具版本/基础库/导入成功与各交互；真机主包与独立冷启动；预下载后执行；Worker 消息；开放域显示；正式版并行下载。无法运行就写“未验证+具体复现步骤”，不能宣称真机通过或“全功能官方认证”。不属于构建职责的登录、支付、广告、排行榜云权限等无需冒充已实现；demo 的可玩流程和上述构建能力仍必须完整。

review 重点：T2 的传递闭包/单例/隔离，JSON CJS 与路径重写，Worker 无非 JS 文件，资源归属/字节，单文件包依赖拒绝，配置冲突、watch 删除恢复以及真实 demo。Codex 发现阻断问题→协调者派 Grok 修复→Codex 复核，保留未验证的宿主边界。没有新的用户确认环节。
