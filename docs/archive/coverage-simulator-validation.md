# 小程序 coverage 回归（2026-12-01）

## 问题与修复

开发者工具报 `usingComponents.badge` 指向 `../../components/badge/index.js`，找不到组件。磁盘上组件文件存在，但组件声明需要的是一组同名文件的基础路径，不能把 JS 模块入口直接当成组件路径。

`compile/rewrite.ts` 的 JSON 重写此前直接采用 JS placement 路径；现仅对 `/usingComponents/<name>` 和 `/componentGenerics/<name>/default` 去除输出 `.js` 后缀。相对路径和 `componentRelative: false` 的根路径均适用，外部 plugin 地址保持不变，脚本 require 仍保留 `.js`。构建后的首页配置为：

```json
{
  "usingComponents": { "badge": "../../components/badge/index" },
  "componentGenerics": {
    "item": { "default": "../../components/generic-item/index" },
    "slot": true
  }
}
```

过去测试只检查包含 badge/generic-item，甚至 rewrite 单测期待 `.js`，所以测试通过并未证明平台接受。现在改成完整路径断言。首页新增实际 `<badge/>` 与 `<template is="cov"/>` 渲染，以便确认声明之外的运行效果。

## 本地回归

- `pnpm build`：退出 0。
- coverage 通过仓库 CLI 重建；不修改用户已有 AppID。
- `pnpm --filter @mpbuild/core test`：最后一轮 10:02:04 开始，55 文件 / 259 测试通过，退出 0。覆盖小程序、小游戏、coverage 常规/压缩构建、跨项目依赖、分包复制、npm、TS、平台后缀、样式、watch 等。
- `git diff --check`：通过。

第一轮回归出现两项测试失败并已处理：coverage 错误地固定期待 touristappid，改为断言保留已有 AppID；小游戏 watch 测试在产物替换间隙读取 project.config.json，改为共同等待脚本和配置、关闭 watcher 后核对稳定结果。后者未更改编译器行为，也不表示输出目录替换支持任意并发读取。

## 微信开发者工具实测

使用现有端口 65414，工程 `example/coverage/dist`，基础库 3.18.0。通过 wechatide 的刷新、导航、运行时信息、元素文本、截图和控制台命令检查。

| 页面 | 结果 |
| --- | --- |
| `pages/home/index` | 正常启动；截图显示 part-marker、红色 badge、tpl-marker、wx-tpl |
| `pages/extra/index` | 跨项目页面正常进入，元素文本为 extra |
| `pkg-a/index` | 普通分包进入成功，元素文本为 pkg-a |
| `pkg-b/index` | 普通分包进入成功，元素文本为 pkg-b |
| `pkg-ind/index` | 独立分包页面导航成功，元素文本为 pkg-ind；这不是独立包冷启动验收 |

![首页组件与模板实测](../assets/coverage-simulator/home.jpg)

最后返回首页。控制台 error/fail 过滤结果为空；仍有示例中 `slot: true` 未实例化的 generic 警告，不影响页面显示。自动化工具的 badge selector 未命中、callMethod onShow 调用失败，故组件渲染以截图为证，没有把工具方法调用成功当成运行时证明。页面内部依赖导出的逐项值没有通过自动化读取验证；其输出结构由本地集成测试覆盖。

本次修复确认用户报告的组件路径错误已消除，并完成上述构建和模拟器回归。没有进行真机、平台审核、全部基础库版本或独立分包冷启动验证。
