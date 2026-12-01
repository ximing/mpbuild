export {}

const local = require<string>('./local')

Page({
  data: {
    kind: '独立分包',
    root: 'pkg-ind',
    title: '独立运行边界',
    description: '这个页面只引用同目录的 local.ts，不依赖主包或其他分包模块。',
    value: local,
    source: 'src/pkg-ind/local.ts',
    output: 'pkg-ind/local.js',
    relation: 'local → pkg-ind',
    note: 'entry.js 中 independent: true 生成独立分包配置，本地依赖仍进入同一张构建图。',
  },

  copyValue() {
    wx.setClipboardData({ data: this.data.value })
  },

  goBack() {
    wx.navigateBack({ fail: () => wx.reLaunch({ url: '/pages/home/index' }) })
  },
})
