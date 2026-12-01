import { award, lookup } from '../../shared/points'
import { gameGlobal, markLoaded, type DrawContext, type StageApi } from '../../shared/session'

interface WxImage {
  src: string
  onload: null | (() => void)
  onerror: null | (() => void)
}

declare const wx: {
  createImage?: () => WxImage
}

markLoaded('stage-one')

let badge: WxImage | undefined

const stage: StageApi = {
  name: 'stage-one',
  enter() {
    return award('clear')
  },
  paint(ctx: DrawContext) {
    ctx.fillStyle = '#f4f7f2'
    ctx.font = '14px sans-serif'
    ctx.fillText('stage-one scene', 16, 348)
    if (badge && gameGlobal().assetOk === 'badge') {
      ctx.drawImage(badge, 16, 360, 32, 32)
    }
  },
}
gameGlobal().stages['stage-one'] = stage

if (typeof wx !== 'undefined' && wx.createImage) {
  const image = wx.createImage()
  badge = image
  image.onload = () => {
    gameGlobal().assetOk = 'badge'
    gameGlobal().requestRender?.()
  }
  image.onerror = () => {
    gameGlobal().assetError = 'badge'
    gameGlobal().requestRender?.()
  }
  image.src = 'stages/one/assets/badge.png'
}

export const stageOneClear = lookup('clear')
