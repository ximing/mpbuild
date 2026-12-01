# 微信小游戏模拟器实测（2026-12-01）

本记录来自真实微信开发者工具模拟器，不是 Node 模拟宿主。按用户要求不做真机验收。普通分包、单文件分包、预下载、两种 Worker、开放数据域和游戏交互已运行；独立分包冷启动尚未验证，因此不能宣称所有工程特性已完成平台验收。

## 环境与依据

- 微信开发者工具 2.02.2609250，CLI 连接端口 65414，wechatide skill 0.3.11。
- 默认工程 `example/minigame`，基础库 3.18.1；Worker 分包工程 `example/minigame/dist-worker-subpackage`，基础库 3.18.0。
- 模拟器 iPhone 12/13 (Pro)，运行时 `platform: devtools`，窗口 390×844，DPR 3。
- 使用 `simulator_refresh`、`automation_game_action`、`automation_evaluate`、`simulator_screenshot` 和 `get_simulator_console`。刷新命令成功只证明触发刷新；下表同时核对了画面或运行时结果。
- 本机操作依据：[wechatide skill](/Users/ximing/Downloads/wechatide-skill/SKILL.md) 与 [automator](/Users/ximing/Downloads/wechatide-skill/skills/automator/SKILL.md)。后者明确以 `game` / `gamePlugin` 分流小游戏。

## 修复与勘误

1. 用户导入的是 `example/minigame`，而 `game.json` 在 `dist/`。根工程配置补上 `miniprogramRoot: "dist/"`，模拟器已正常显示游戏。直接导入 `dist` 时使用 `./`。
2. 早期设计和核验将 `compileType` 记成 `minigame`，该结论有误。生成器、校验器、测试和当前文档已改为 `game`；实际开发者工具使用该值运行成功。历史 review 保留为历史，不能用其中旧结论覆盖本次实测。已有输出配置被保留，因此旧用户工程需要显式修正，构建不会擅自覆盖用户配置。
3. Stage 2 命中文字和开放域文字原本与背景颜色接近，已改成浅色。开放域逐帧合成前清理目标区域，消除文字重影。
4. 分包成功回调之后，迟到的进度事件曾把画面改回 50%；现在成功显示 100%，并忽略已完成后的进度事件。移除重复基础库状态行，避免与进度文字重叠。

## 实测矩阵

截图保存在 `docs/assets/wegame-simulator/`。预下载、结束和失败截图记录的是显示修复前同一功能的实测；Stage 2、重试和开放域截图是修复后复测。

| 检查 | 实际结果 | 证据 |
| --- | --- | --- |
| 主包启动与本地图片 | 显示菜单，`image ok` | [Stage 2](../../assets/wegame-simulator/stage-two.jpg) |
| Stage 1 普通目录分包 | `loaded stage-one score:25`，共享分数 25，关卡图片可见，完成进度 100% | [重试成功](../../assets/wegame-simulator/load-retry.jpg) |
| Stage 2 普通目录分包 | 加载后点击关卡按钮显示 `stage-two hit`，分数不变，完成进度 100% | [Stage 2](../../assets/wegame-simulator/stage-two.jpg) |
| 单文件分包预下载 | `preload downloaded`，`exec bonus 0`，尚未执行 | [预下载](../../assets/wegame-simulator/preload.jpg) |
| 单文件分包执行 | 点 Load bonus 后 `bonus-ready`，`exec bonus 1` | [加载](../../assets/wegame-simulator/bonus.jpg) |
| 普通 Worker | 点 Worker 后 `worker total 20` | 默认工程实际画面已读取 |
| Worker 专用分包 | `worker total 20`；再次点击仍正常 | [Worker](../../assets/wegame-simulator/worker-subpackage.jpg)，调用追踪见下文 |
| 开放数据域 | 主域传分数 25，开放域绘制 `local 25`，主域合成可见；退出后可继续游戏 | [开放域复测](../../assets/wegame-simulator/open-data.jpg) |
| 三次命中 | `ended`、`score:30`、`audio ok` | [结束](../../assets/wegame-simulator/game-ended.jpg)；未通过人耳确认声音 |
| 三次未命中、Restart | `failed`、`score:0`；Restart 回到菜单 | [失败](../../assets/wegame-simulator/game-failed.jpg) |
| 分包失败与重试 | 临时注入 Stage 1 下载失败，显示 `load-fail stage-one`；恢复真实 API 后点击成功 | [注入失败](../../assets/wegame-simulator/load-failure-injected.jpg)、[重试](../../assets/wegame-simulator/load-retry.jpg) |

Worker 专用分包的临时透传追踪记录如下。包装函数调用原生 API，没有伪造下载结果；采集后已恢复原函数。

```json
[
  { "call": "preDownloadSubpackage", "packageType": "workers" },
  { "call": "downloadSuccess" },
  { "call": "createWorker", "path": "workers/compute/index.js" }
]
```

失败测试仅临时替换运行时 `wx.loadSubpackage` 的 Stage 1 分支并调用 fail，未改源码；截图之后恢复原 API，再执行真实加载。它验证 UI 失败分支和恢复能力，不证明真实断网或弱网行为。

正常操作后控制台 `grep -iE "error|fail"` 返回空。排查期间不适用于小游戏的 runtime_info 调用曾超时，工具顶层上下文中的 require 探针也曾失败；这些不能记为游戏运行错误，也不能隐去后宣称全部调试调用成功。业务状态读取使用实际游戏上下文。

## 构建回归与平台打包

- `pnpm build`：退出 0。
- 最后一次 `pnpm --filter @mpbuild/core test`：09:53:35 开始，55 文件 / 259 测试通过，退出 0；包含两种 demo 的真实 CLI 构建、输出校验和模拟宿主检查。该轮包含开放域重影修复。
- 在用户改为仅模拟器之前，曾执行开发者工具预览打包，返回成功：total 15960、main 10349、single.js 338、stages/one 1018、stages/two 753、standalone 3502。这是当时版本的预览返回值，后续 UI 修改会改变大小；不是当前产物的正式上传计量，也不证明真机运行。

## 未验证与范围

- **独立分包 cold start → `__GAME__` 接管**：当前 CLI 未提供切换独立分包编译入口的参数。需在开发者工具选择独立分包 `standalone` 的自定义编译入口后，再检查独立画面、资源与主包接管。已请求用户切换，尚未收到完成反馈；Node 测试通过不能替代此项。
- 正式版 `parallelPreloadSubpackages` 的实际并行下载不在开发版模拟器可验证范围内。
- 未验证其他模拟器尺寸、旋转及安全区域适配；当前截图可见顶部内容接近刘海，界面拉伸也仍是 demo 的显示限制。
- 真实网络失败、最低基础库、客户端差异、声音实际可听性、正式上传与审核未验证。
- 示例覆盖构建工程能力，不覆盖登录、支付、广告、好友排行榜等全部微信业务 API。
