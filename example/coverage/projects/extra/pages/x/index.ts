import helper from './helper'

Page({
  data: {
    kind: '主包 · 子仓库',
    root: '@extra',
    title: '独立源码目录',
    description: '页面来自 projects/extra，而不是 src/pages。router 通过 @extra 别名把它接入主包。',
    value: helper,
    source: 'projects/extra/pages/x/helper.ts',
    output: '@extra/pages/x/helper.js',
    relation: '@extra → main',
    note: 'projects 配置保留子仓库自己的源码边界，alias 负责把页面与模块连接起来。',
  },

  copyValue() {
    wx.setClipboardData({ data: this.data.value })
  },

  goBack() {
    wx.navigateBack({ fail: () => wx.reLaunch({ url: '/pages/home/index' }) })
  },
})
