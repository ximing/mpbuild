export {}

const shared = require<string>('/utils/shared')

Page({
  data: {
    kind: '普通分包',
    root: 'pkg-a',
    title: '共享模块归属 A',
    description: '当前页面通过 src 根路径引用 shared.ts。mpbuild 会为 pkg-a 生成自己的模块副本。',
    value: shared,
    source: 'src/utils/shared.ts',
    output: 'pkg-a/utils/shared.js',
    relation: 'shared → pkg-a',
    note: '打开 pkg-b 对比相同返回值；analyze 中两处 placements 都属于 shared-dup-marker。',
  },

  copyValue() {
    wx.setClipboardData({ data: this.data.value })
  },

  goBack() {
    wx.navigateBack({ fail: () => wx.reLaunch({ url: '/pages/home/index' }) })
  },
})
