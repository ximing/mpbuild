# mpbuild 微信小游戏示例

本地工程已通过 [Codex 独立复核](../../docs/wegame-implementation-review-round7.md)。完整依据和命令结果见 [验收记录](../../docs/wegame-validation.md)；后续 [开发者工具模拟器实测](../../docs/wegame-simulator-validation.md) 已覆盖普通分包、预下载、两种 Worker 和开放域；独立分包冷启动仍待验证，真机未验证。

这个目录演示 mpbuild 的 `target: 'wegame'`。它是一个可点击的小游戏构建样例，覆盖普通分包、自包含单文件分包、独立分包、开放数据域和 Worker。它不实现登录、支付、广告或好友排行云权限，也不能代表微信全部 API。

构建产物来自仓库里的 CLI，不是手工拼接的。先在仓库根安装依赖并编译 CLI：

```sh
pnpm install
pnpm build
pnpm -C example/minigame run build
pnpm -C example/minigame run verify
pnpm -C example/minigame run build:worker-subpackage
pnpm -C example/minigame run verify:worker-subpackage
```

`verify` 会检查真实输出、跑一个 Node 模拟宿主，并故意改坏临时副本以确认校验器会失败。模拟宿主不是微信，也不是真机。

`pnpm -C example/minigame run watch` 监听默认变体。

## 源码

默认源码在 `src/`。`game.json` 是平台清单。`build-flags.ts` 里 `workerMode` 为 `direct`，主包直接 `createWorker`。

Worker 专用分包变体不改构建后的 `game.json`。`scripts/build.mjs` 把 `src/` 复制到 `src-worker-subpackage/`，再盖上 `variants/worker-subpackage/game.json` 和 `workerMode = 'subpackage'`，然后让 CLI 编译这个独立源码根。输出在 `dist-worker-subpackage/`。

`vendor/mini-score` 是无 DOM、无 Node 内置模块的本地 npm 包，经 `file:` 依赖安装。主包、分包和 Worker 都会用到它的 JSON 表。

`subPackage.shared` 是 `main`：主包和普通分包共用 `src/shared` 的一份单例。独立分包、开放数据域和 Worker 各自复制闭包，不和主包共享运行时状态。

单文件分包 `single.js` 只允许自包含脚本。这是工具限制，不是微信禁止文件分包依赖。独立分包必须是目录。

## 开发者工具手动验收

如果导入的是本示例目录 `example/minigame`（而不是 `dist`），根目录的 `project.config.json` 必须设置 `"miniprogramRoot": "dist/"`；Worker 分包变体对应 `"dist-worker-subpackage/"`。否则工具会在工程根目录寻找 `game.json`，出现“未找到 game.json 文件，或者文件读取失败”。导入 `dist` 本身时，源码根目录则是 `./`。先执行上述构建命令，再编译。

模拟器已执行的步骤和截图见上述实测记录；第 8 项独立入口冷启动仍待验证，正式版并行预下载不属于模拟器可验证范围。

1. 用微信开发者工具导入 `example/minigame/dist` 或 `dist-worker-subpackage`。不要填 `gameRoot`。`project.config.json` 的 `compileType` 应为 `game`。
2. 把 `appid` 从 `replace-with-real-minigame-appid` 换成你自己的小游戏 AppID。仓库不保存真实 AppID。
3. 调试基础库至少 3.4.9。普通分包预下载文档从 3.4.9 起；Worker 专用分包从 2.27.3 起。两者不是同一个最低版本。
4. 主画面应出现菜单、分数和本地目标图。点 Play，点中橙色圆加 10 分，三次命中结束；连续三次点空失败；Restart 回到菜单。听得到 `assets/hit.wav`。资源失败时画面写 `image error` 或 `audio error`。
5. Stage 1 / Stage 2 是可玩关卡，加载成功后会调用 `enter`。加载过程显示 `progress <name> <percent>%`。Stage 2 画出 `stage-two scene`，点中关卡按钮只显示 `stage-two hit`，不加分。Stage 1 用 `drawImage` 画出 `stages/one/assets/badge.png`，并把共享分数加上 JSON 表里的 25。Preload 只显示已下载，bonus 执行次数不变；Load bonus 之后次数加一，并显示 `bonus-ready`。
6. Open data 只演示主域设共享画布尺寸、异步 `postMessage`、开放域 `onMessage` 绘制、主域在下一帧 `drawImage` 合成。离开该模式只取消帧循环并丢掉共享画布引用，主域不调用 `sharedCanvas.getContext`。开放域不能反向发消息。画面上的分数是本地示例，不是好友排行。独立分包冷启动画出 `standalone/assets/mark.png`，加载 `__GAME__` 后把同一块上屏画布交给主包，并解绑自己的触摸监听。触摸坐标按窗口尺寸换到 320×480 逻辑坐标。模拟宿主按域区分 API：主域拿到的共享画布拒绝 `getContext`，开放域自己的 `wx.getSharedCanvas` 仍可绘制。这不是微信开发者工具或真机验证。
7. Worker 按钮在默认产物里直接创建 `workers/compute/index.js`。专用分包产物要先 `preDownloadSubpackage({ packageType: 'workers' })` 成功再创建。再次点击会先 `terminate`。
8. 独立分包冷启动：编译模式选择自定义，入口目录填 `standalone`。它应画出自己的画面、`solo-ready` 和 `standalone/assets/mark.png`，不依赖主包先启动。按钮会 `loadSubpackage({ name: '__GAME__' })`，成功后主包菜单出现在同一块上屏画布上。
9. `parallelPreloadSubpackages` 声明了 `stage-one`。正式版才会并行预下载；开发版里看得到配置，不能据此声称下载已经变快。

体积报告在 `reports/size.json` 和 `reports/size-worker-subpackage.json`。数字是 mpbuild 的本地字节预算，不是微信上传包大小。普通分包没有单独的 4MB 上限。
