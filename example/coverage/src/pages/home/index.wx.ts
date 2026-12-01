import aliasMod from '@utils/alias-mod'
const covId = require<typeof import('cov-id')>('cov-id')
import { coverageMark } from './coverage-mark'
import {
  categories,
  commands,
  createFeatures,
  packages,
  pipeline,
  type CategoryId,
  type Feature,
  type TabId,
} from './demo-data'

const platformA = require<string>('/utils/a')
const npmValue = covId('npm-ready')
const initialFeatures = createFeatures({
  coverageMark,
  platformA,
  aliasMod,
  npmValue,
  npmMarker: covId.marker,
})

function filterFeatures(features: Feature[], category: CategoryId): Feature[] {
  return category === 'all' ? features : features.filter((feature) => feature.category === category)
}

function updateFeature(features: Feature[], id: string, result: string, output?: string): Feature[] {
  return features.map((feature) =>
    feature.id === id ? { ...feature, result, output: output ?? feature.output } : feature,
  )
}

function dataset(event: WechatMiniprogram.TouchEvent, key: string): string {
  return String(event.currentTarget.dataset[key] ?? '')
}

Page({
  data: {
    activeTab: 'features' as TabId,
    activeCategory: 'all' as CategoryId,
    activePipeline: 0,
    pipeline,
    pipelineCurrent: pipeline[0],
    categories,
    features: initialFeatures,
    visibleFeatures: initialFeatures,
    expandedId: 'typescript',
    dynamicState: 'idle' as 'idle' | 'loading' | 'loaded' | 'error',
    packages,
    commands,
    copiedFeature: '',
    copiedCommand: '',
    badgeTone: 'success',
    componentFeedback: '当前状态：success',
    genericSelected: false,
    genericFeedback: '尚未选择',
    platformProof: 'wx-on',
    tabs: [
      { id: 'features', label: '能力', count: initialFeatures.length },
      { id: 'packages', label: '分包', count: packages.length },
      { id: 'commands', label: '命令', count: commands.length },
    ],
  },

  onShow() {
    // @ifdef wx
    console.log('wx-on')
    // @endif
    // @ifdef mt
    console.log('mt-on')
    // @endif
  },

  switchTab(event: WechatMiniprogram.TouchEvent) {
    const activeTab = dataset(event, 'id') as TabId
    this.setData({ activeTab })
  },

  selectPipeline(event: WechatMiniprogram.TouchEvent) {
    const activePipeline = Number(dataset(event, 'index'))
    this.setData({
      activePipeline,
      pipelineCurrent: pipeline[activePipeline] ?? pipeline[0],
    })
  },

  filterFeatures(event: WechatMiniprogram.TouchEvent) {
    const activeCategory = dataset(event, 'id') as CategoryId
    this.setData({
      activeCategory,
      visibleFeatures: filterFeatures(this.data.features, activeCategory),
      expandedId: '',
    })
  },

  toggleFeature(event: WechatMiniprogram.TouchEvent) {
    const id = dataset(event, 'id')
    this.setData({ expandedId: this.data.expandedId === id ? '' : id })
  },

  async runDynamicImport() {
    if (this.data.dynamicState === 'loading') {
      return
    }

    const loadingFeatures = updateFeature(this.data.features, 'dynamic', '正在加载 dyn.ts…')
    this.setData({
      dynamicState: 'loading',
      features: loadingFeatures,
      visibleFeatures: filterFeatures(loadingFeatures, this.data.activeCategory),
    })

    try {
      const module = await import('./dyn')
      const loadedFeatures = updateFeature(
        this.data.features,
        'dynamic',
        `加载成功 · ${module.default}`,
        'dyn.ts → dyn.js · 已执行',
      )
      this.setData({
        dynamicState: 'loaded',
        features: loadedFeatures,
        visibleFeatures: filterFeatures(loadedFeatures, this.data.activeCategory),
      })
    } catch {
      const failedFeatures = updateFeature(
        this.data.features,
        'dynamic',
        '加载失败，请重新构建后再试',
        'dist/pages/home/dyn.js · 未加载',
      )
      this.setData({
        dynamicState: 'error',
        features: failedFeatures,
        visibleFeatures: filterFeatures(failedFeatures, this.data.activeCategory),
      })
    }
  },

  onBadgeChange(event: WechatMiniprogram.CustomEvent<{ tone: string }>) {
    this.setData({
      badgeTone: event.detail.tone,
      componentFeedback: `当前状态：${event.detail.tone}`,
    })
  },

  onGenericSelect(event: WechatMiniprogram.CustomEvent<{ label: string; selected: boolean }>) {
    this.setData({
      genericSelected: event.detail.selected,
      genericFeedback: event.detail.selected ? `已选择：${event.detail.label}` : '已取消选择',
    })
  },

  copyFeature(event: WechatMiniprogram.TouchEvent) {
    const id = dataset(event, 'id')
    const feature = this.data.features.find((item) => item.id === id)
    if (!feature) {
      return
    }
    wx.setClipboardData({
      data: feature.code,
      success: () => this.setData({ copiedFeature: id }),
    })
  },

  openPackage(event: WechatMiniprogram.TouchEvent) {
    const path = dataset(event, 'path')
    if (path) {
      wx.navigateTo({ url: path })
    }
  },

  copyCommand(event: WechatMiniprogram.TouchEvent) {
    const id = dataset(event, 'id')
    const command = commands.find((item) => item.id === id)
    if (!command) {
      return
    }
    wx.setClipboardData({
      data: command.command,
      success: () => this.setData({ copiedCommand: id }),
    })
  },

  onShareAppMessage() {
    return {
      title: 'mpbuild 小程序构建实验室',
      path: '/pages/home/index',
    }
  },
})
