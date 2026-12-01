# 微信小游戏实现独立复核（第四轮）

日期：2026-12-01（Asia/Shanghai）。范围：当前共享工作区、`wegame-review-fixes-round3.md` 和最新 validation 所对应实现。**结论：不通过，尚不可交付；剩余一个实际输入保护集缺口 R4-F1。** 第三轮旧反例全部已有修复表现，源码/产物格式、所有权、Buffer 隔离及进程内回滚在本轮覆盖范围内通过；不通过原因是新增确定性输入文件损坏反例，不是尚未进行平台实测。

本轮只新增本报告，保留前三轮及历史修复报告；没有改实现、提交、发布或启动 worker。反例全部在系统临时项目执行，未破坏正式源码或用户文件；正常构建/测试刷新了忽略的构建产物。

## 方法与范围

读取第三轮修复矩阵、validation、新增 `wegame-review-round3.test.ts`、修改后的 watch 测试；审查 output-boundary/final-tree/audit-tree/script、compiler 保护集/预监听/staged API、copy 插件、配置加载和 verifier。旧 `/tmp/mpbuild-review-round3.mjs` 与 `/tmp/mpbuild-review-r3-verifier.mjs` 原样执行，未修改。补充独立 `/tmp/mpbuild-review-round4.mjs` 检查真实输入来源遗漏。没有 `.codegraph/`，未使用 CodeGraph；本轮没有引入新平台事实，没有用小程序规则推导小游戏。

## 第三轮问题逐项关闭情况

| 原编号 | 状态 | 独立证据 |
| --- | --- | --- |
| R3-F1 输出根保护 | 旧样例 closed，范围仍 open | 旧脚本 `output=src`、`.`、symlink→src 均报 WEGAME_OUTPUT_ROOT，TS、USER、配置都保留；新增测试 source 子目录、projects、引用 npm 根也通过。插件 generate 输入未被纳入保护，见 R4-F1。 |
| R3-F2 未管理所有权 | closed | 旧脚本连续 run 的 USER 两轮都存在；全量测试中的三轮 run、撤销分包、真实 watch 脚本/资源增删/Worker 新增均通过。final-tree 返回 files/ownedRels，compiler:343 只把 ownedRels 记为下轮可清理产物。 |
| R3-F3 最终格式/校验器 | closed | 原插件 export/TS 分别报 WEGAME_MODULE_FORMAT，残留 import() 报 WEGAME_DYNAMIC_SPECIFIER；旧 verifier 注入分别报 esm syntax/dynamic import，精确同步元数据。inspectFinalScript 使用 JS parser 并包含 ExportDeclaration 等 ESM 节点，源码 TS/ESM 转换及 shared 正例未回归。 |
| R3-F4 可变 staged Buffer | closed | 原探针 fill/write 后最终 game.js 保留 boot=1，无 require('fs')；compiler 暂存、读出和插件接收 Buffer 都复制。auditFinalTree 无条件合并最终 diagnostics，builtin/逃逸/格式和边界不再因 planned 身份跳过。全量相关负例/合法 shared 通过。 |
| R3-F5 报告别名/输入冲突 | 旧样例 closed，范围仍 open | 报告硬链接到源码/已有输出、主配置路径均报 WEGAME_SIZE_REPORT；合法旧报告替换 inode 而保留其他硬链接字节。实际配置依赖和插件源文件未进入保护集，仍可被报告直接替换，见 R4-F1。 |
| after-move 回滚 | covered/pass | 新测试在目录移动、第一次 game.js 独占写成功后，重复同一路径造成 EEXIST，恢复 OLD/REPORT 且无 backup 残留。本轮全量测试通过，源码与该路径一致；没有把报告父级普通文件的预检失败算作回滚。 |

## R4-F1 · P1 · 保护集遗漏已声明的插件输入和已加载的配置依赖

位置：`packages/core/src/compiler.ts:189`–`:206`（保护集只收 graph.sourcePath/extraWatchFiles 与 configPath）、`:242`（其后才运行 generate）、`:302`（报告继续使用旧保护集）；`packages/core/src/plugin/copy.ts:32`–`:34`；`packages/core/src/config/load.ts:58`–`:59`、`config/import-fresh.ts:20`。

`collectGeneratePlugins` 返回的 watchFiles 没有并入保护集、也没有在插件运行后重新检查输出根。内置 copy 已通过 addWatchFile 正确告诉编译器读了哪些文件，因此这里并非要求推测任意插件内部 I/O。配置 loader 则仅保留入口 configPath，没有记录静态导入/re-export 的本地配置依赖。

### 复现 A：内置 copy 的输入被输出目录替换移走

临时项目包含 src/game.ts、src/game.json 和 media/source.txt（内容 ORIGINAL），通过 loadConfig 得到配置后使用：

```js
config.output.dir = 'media'; // clean:true
config.plugins = [copy('media/source.txt')];
await createCompiler(config).run();
```

结果 errors=[]，media/source.txt 消失，字节被复制到 media/media/source.txt。source 原路径被成功提交删除，下次同一 copy 读取不到原文件。插件本身没有自行写盘；compiler 在已获知输入路径之后仍执行目录替换。

### 复现 B：正常 dist 下报告覆盖 copy 输入

同一文件布局，output 使用正常 dist，`game.sizeReport='media/source.txt'`、`plugins=[copy('media/source.txt')]`。结果 errors=[]，media/source.txt 从 ORIGINAL 变成 size report JSON。报告采用 rename 替换避免写穿硬链接，但不能避免替换遗漏保护的输入目录项。

### 复现 C：报告覆盖已被配置入口加载的模块

```js
// mpbuild.config.mjs
export { default } from './settings.mjs';

// settings.mjs
export default {
  target: 'wegame', src: 'src',
  game: { sizeReport: 'settings.mjs' }
};
```

正常 loadConfig → createCompiler → run，errors=[]，settings.mjs 被报告 JSON 覆盖。该文件是本次配置加载的实际输入，不是假设用户随意把报告写到不相关文件。再次在新进程加载配置将无法按原模块执行。

独立复现命令：`node /tmp/mpbuild-review-round4.mjs`。实际输出：

```text
copy-output []
copy input survives false relocated true
copy-report []
copy input replaced by report true
entry-report [ 'WEGAME_ENTRY_CONFLICT' ]
entry replaced false
imported-config []
imported config replaced true
```

最近临时根：`/var/folders/z0/16_1lbwd7t92fy2h7vrlgf3h0000gn/T/mpbuild-r4-mCn0jf`。entry-report 是排除项：显式 entry 配置已有 WEGAME_ENTRY_CONFLICT，**不将其列为缺陷**。三个失败样例都正常完成构建且未输出 error；不存在读未生成文件造成的 ENOENT。

修复建议：保留现有早期预检，在 generate 完成后把本轮已登记输入（以及仍相关的输入来源）合并，提交前重新验证 output/report，路径与 inode 检查使用同一完整集合；跟踪配置加载的本地依赖，至少覆盖已支持的静态 import/re-export 输入，避免只保护入口。为声明输入定义统一来源和规范化规则，不要为 media/settings 字符串写特判。补上输入不变哈希、旧输出不变、正常 copy+合法报告成功的回归，再独立复核。

本项不要求把插件运行当成安全沙箱，也不要求保护任意未声明、不可追踪的外部业务文件；这里覆盖的是内置插件明确登记及配置实际加载的输入。

## watch 测试与提交语义审查

新增预监听在提交前用新图更新 watch target；提交后成功 remember，失败 hold，再由回调更新监听目标。本轮全量中 src/output/target 往返、后来新增的 npm/projects/plugin 文件、损坏清单失败恢复、外部 close 等待/内部 close 不死锁、拒绝走错误通道全部通过，没有 unhandled rejection。未发现本轮可复现的监听迁移回归。

修改后的 wegame-watch 测试在看到新 game.js 时也等待 USER.txt 恢复，符合目前“提交中可短暂缺文件、进程存活失败可恢复”的目录替换协议。断言仍要求用户字节一致、撤销产物消失、最终树匹配 clean build，并未删除用户保护断言；因此这个等待调整是合理的，不认定为掩盖第三轮的跨轮永久丢文件。这里不声称目录切换对外部读者全程原子，也不要求未承诺的 crash atomicity。

## 本轮命令和退出码

| 命令 | 结果 |
| --- | --- |
| `pnpm build` | 0，core/cli tsc 通过。 |
| `pnpm --filter @mpbuild/core test` | 0，**52 文件、240 测试**全部通过，约 12 秒，无未处理拒绝。包括 after-move 回滚、全部旧 review 回归、真实 watcher、weapp/custom adapter、发布类型。 |
| `node /tmp/mpbuild-review-round3.mjs` | 0，旧探针完成；逐项拒绝/保留输出见关闭矩阵。未出现 ENOENT，未把采样 exit0 单独作为关闭证据。 |
| `node /tmp/mpbuild-review-r3-verifier.mjs` | 0，输出 `export ['esm syntax in game.js']`、`import ['game.js dynamic import']`，旧假通过关闭。 |
| `node /tmp/mpbuild-review-round4.mjs` | 0，采集完成，但三个输入破坏样例 errors=[]；不能把 0 解释为实现通过。 |
| 两种 demo build/verify | 由本轮 `wegame-demo.test.ts` 运行真实 CLI 与 verify 完成，测试通过；含静态校验、严格宿主与故障自测。 |
| `pnpm pack:check` | 0，core/cli build + npm pack dry-run 完成，没有发布。npm 输出若干未知环境配置 warning，不影响退出码；未将 warning 隐藏为错误或当成平台验证。 |

本轮运行命令没有非零退出。新增格式故障自测先同步 bytes，再检查目标诊断；旧报告/体积错误没有替代实际模块格式失败。项目发布 files=dist 及新模块/types 在构建和打包路径中，未发现打包缺文件。

## 交付建议与限制

将 **R4-F1** 交 Grok 修复后再复核；已有 F2/F3/F4、回滚与正常 demo 结果可保留，不需要因多轮历史从头重做全部功能设计。当前全量测试和两种 demo 成功不能覆盖已复现的输入破坏，因此仍不能宣布本地工程交付。

开发者工具导入、真机冷启动、DPR 实际显示/触摸、真实下载及弱网、设备 Worker/开放域、正式版并行预下载、微信上传计量仍未验证；本地宿主和字节预算不是平台验收。本报告没有把这些未验证项变成无限实现要求，也没有要求登录/支付等非构建业务 API。后续若消除实际阻断，可按本地工程证据等级交付，并保留这些明确限制，不宣称官方认证或微信全功能支持。
