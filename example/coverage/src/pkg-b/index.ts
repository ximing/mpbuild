export {}

const shared = require<string>('/utils/shared')

Page({
  data: {
    kind: '普通分包',
    root: 'pkg-b',
    title: '共享模块归属 B',
    description: '这里读取与 pkg-a 相同的源码，但产物归 pkg-b 所有，不依赖另一个分包。',
    value: shared,
    source: 'src/utils/shared.ts',
    output: 'pkg-b/utils/shared.js',
    relation: 'shared → pkg-b',
    note: 'shared 默认采用 duplicate 策略；无需手动把公共代码提升到主包。',
  },

  copyValue() {
    wx.setClipboardData({ data: this.data.value })
  },

  goBack() {
    wx.navigateBack({ fail: () => wx.reLaunch({ url: '/pages/home/index' }) })
  },
})
