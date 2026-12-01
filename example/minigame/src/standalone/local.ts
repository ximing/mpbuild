import { banner } from '../shared/banner'
import { gameGlobal } from '../shared/session'

export interface Rect {
  x: number
  y: number
  w: number
  h: number
}

export const soloLayout = {
  width: 320,
  height: 480,
  loadMain: { x: 16, y: 220, w: 200, h: 40 },
}

interface CanvasContext {
  fillRect(x: number, y: number, w: number, h: number): void
  fillText(text: string, x: number, y: number): void
  drawImage(image: unknown, x: number, y: number, w?: number, h?: number): void
  setTransform?(a: number, b: number, c: number, d: number, e: number, f: number): void
  fillStyle: string
  font: string
}

interface SoloImage {
  src: string
  onload: null | (() => void)
  onerror: null | (() => void)
}

interface SoloCanvas {
  width: number
  height: number
  getContext(kind: '2d'): CanvasContext
}

interface SystemInfo {
  windowWidth: number
  windowHeight: number
  pixelRatio: number
}

interface SoloWx {
  createCanvas(): SoloCanvas
  onTouchStart(cb: (event: { touches: Array<{ clientX?: number; x?: number; clientY?: number; y?: number }> }) => void): void
  offTouchStart?(cb: (event: { touches: Array<{ clientX?: number; x?: number; clientY?: number; y?: number }> }) => void): void
  getSystemInfoSync?: () => SystemInfo
  createImage?: () => SoloImage
  loadSubpackage(options: { name: string; success?: () => void; fail?: (err: { errMsg: string }) => void }): void
}

declare const wx: SoloWx

export function bootStandalone(): { lines: string[] } {
  const lines = ['standalone', banner]
  if (typeof wx === 'undefined' || !wx.createCanvas) {
    lines.push('api-missing createCanvas')
    return { lines }
  }
  const info = systemInfo()
  const canvas = wx.createCanvas()
  canvas.width = Math.round(soloLayout.width * info.pixelRatio)
  canvas.height = Math.round(soloLayout.height * info.pixelRatio)
  const ctx = canvas.getContext('2d')
  ctx.setTransform?.(info.pixelRatio, 0, 0, info.pixelRatio, 0, 0)
  let mark: SoloImage | undefined
  let ignore = false
  const draw = () => {
    ctx.fillStyle = '#102018'
    ctx.fillRect(0, 0, soloLayout.width, soloLayout.height)
    ctx.fillStyle = '#f4f7f2'
    ctx.font = '18px sans-serif'
    lines.forEach((line, index) => ctx.fillText(line, 16, 40 + index * 28))
    if (mark) {
      ctx.drawImage(mark, 16, 80, 32, 32)
    }
    ctx.fillStyle = '#ef9f27'
    ctx.fillRect(soloLayout.loadMain.x, soloLayout.loadMain.y, soloLayout.loadMain.w, soloLayout.loadMain.h)
    ctx.fillStyle = '#1b1408'
    ctx.fillText('load __GAME__', soloLayout.loadMain.x + 12, soloLayout.loadMain.y + 26)
  }
  if (wx.createImage) {
    const image = wx.createImage()
    image.onload = () => {
      mark = image
      lines.push('mark ok')
      draw()
    }
    image.onerror = () => {
      lines.push('mark error')
      draw()
    }
    image.src = 'standalone/assets/mark.png'
  }
  const onTouch = (event: { touches: Array<{ clientX?: number; x?: number; clientY?: number; y?: number }> }) => {
    if (ignore) {
      return
    }
    const touch = event.touches[0]
    if (!touch) {
      return
    }
    const point = toLogical(touch, info)
    const rect = soloLayout.loadMain
    const hit =
      point.x >= rect.x && point.x < rect.x + rect.w && point.y >= rect.y && point.y < rect.y + rect.h
    if (!hit) {
      return
    }
    if (!wx.loadSubpackage) {
      lines.push('api-missing loadSubpackage')
      draw()
      return
    }
    wx.loadSubpackage({
      name: '__GAME__',
      success: () => {
        lines.push('main loaded')
      },
      fail: (err) => {
        lines.push(err.errMsg)
        draw()
      },
    })
  }
  wx.onTouchStart(onTouch)
  gameGlobal().screen = {
    canvas,
    release() {
      ignore = true
      wx.offTouchStart?.(onTouch)
    },
  }
  draw()
  return { lines }
}

function systemInfo(): { windowWidth: number; windowHeight: number; pixelRatio: number } {
  const fallback = { windowWidth: soloLayout.width, windowHeight: soloLayout.height, pixelRatio: 1 }
  if (typeof wx === 'undefined' || !wx.getSystemInfoSync) {
    return fallback
  }
  const info = wx.getSystemInfoSync()
  return {
    windowWidth: info.windowWidth || fallback.windowWidth,
    windowHeight: info.windowHeight || fallback.windowHeight,
    pixelRatio: info.pixelRatio || 1,
  }
}

function toLogical(
  touch: { clientX?: number; x?: number; clientY?: number; y?: number },
  info: { windowWidth: number; windowHeight: number },
): { x: number; y: number } {
  const clientX = touch.clientX ?? touch.x ?? -1
  const clientY = touch.clientY ?? touch.y ?? -1
  return {
    x: clientX * (soloLayout.width / info.windowWidth),
    y: clientY * (soloLayout.height / info.windowHeight),
  }
}
