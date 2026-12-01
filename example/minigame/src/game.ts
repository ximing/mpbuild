import { workerMode } from './build-flags'
import { award, lookup } from './shared/points'
import { gameGlobal, readScore, resetScore, type StageApi } from './shared/session'

export interface Rect {
  x: number
  y: number
  w: number
  h: number
}

export const layout = {
  width: 320,
  height: 480,
  play: { x: 16, y: 188, w: 140, h: 32 },
  stageOne: { x: 164, y: 188, w: 140, h: 32 },
  stageTwo: { x: 16, y: 226, w: 140, h: 32 },
  preload: { x: 164, y: 226, w: 140, h: 32 },
  loadBonus: { x: 16, y: 264, w: 140, h: 32 },
  openData: { x: 164, y: 264, w: 140, h: 32 },
  worker: { x: 16, y: 302, w: 140, h: 32 },
  restart: { x: 164, y: 302, w: 140, h: 32 },
  target: { x: 160, y: 390, r: 26 },
}

type Mode = 'menu' | 'playing' | 'failed' | 'ended'

interface CanvasContext {
  fillRect(x: number, y: number, w: number, h: number): void
  clearRect(x: number, y: number, w: number, h: number): void
  fillText(text: string, x: number, y: number): void
  beginPath(): void
  arc(x: number, y: number, r: number, start: number, end: number): void
  fill(): void
  drawImage(image: unknown, x: number, y: number, w?: number, h?: number): void
  setTransform?(a: number, b: number, c: number, d: number, e: number, f: number): void
  fillStyle: string
  font: string
}

interface WxImage {
  src: string
  width: number
  height: number
  onload: null | (() => void)
  onerror: null | (() => void)
}

interface WxAudio {
  src: string
  play(): void
  onError(cb: () => void): void
}

interface ProgressUpdate {
  progress: number
  totalBytesWritten?: number
  totalBytesExpectedToWrite?: number
}

interface SubpackageTask {
  name?: string
  packageType?: string
  success?: (res?: unknown) => void
  fail?: (err: { errMsg: string }) => void
  complete?: () => void
}

interface SubpackageHandle {
  onProgressUpdate?(cb: (res: ProgressUpdate) => void): void
}

interface WorkerHandle {
  onMessage(cb: (message: { total: number }) => void): void
  postMessage(message: { samples: number[] }): void
  terminate(): void
}

interface SystemInfo {
  windowWidth: number
  windowHeight: number
  pixelRatio: number
}

interface GameCanvas {
  width: number
  height: number
  getContext(kind: '2d'): CanvasContext
}

interface SharedCanvas {
  width: number
  height: number
  getContext(kind: '2d'): CanvasContext
}

interface WxApi {
  createCanvas?: () => GameCanvas
  onTouchStart?: (cb: (event: { touches: Array<{ clientX?: number; x?: number; clientY?: number; y?: number }> }) => void) => void
  offTouchStart?: (cb: (event: { touches: Array<{ clientX?: number; x?: number; clientY?: number; y?: number }> }) => void) => void
  getSystemInfoSync?: () => SystemInfo
  createImage?: () => WxImage
  createInnerAudioContext?: () => WxAudio
  loadSubpackage?: (task: SubpackageTask) => SubpackageHandle | void
  preDownloadSubpackage?: (task: SubpackageTask) => void
  getOpenDataContext?: () => { canvas: SharedCanvas; postMessage(message: { score: number }): void }
  createWorker?: (path: string) => WorkerHandle
}

declare const wx: WxApi
declare function requestAnimationFrame(cb: () => void): number
declare function cancelAnimationFrame(id: number): void

const lines: string[] = []
let mode: Mode = 'menu'
let misses = 0
let imageState = 'image pending'
let audioState = 'audio pending'
let loadState = 'idle'
let preloadState = 'preload idle'
let workerState = 'worker idle'
let workerHandle: WorkerHandle | undefined
let sharedCanvas: SharedCanvas | undefined
let mainImage: WxImage | undefined
let screenCanvas: GameCanvas | undefined
let screenCtx: CanvasContext | undefined
let activeStage: StageApi | undefined
let rafId = 0
let redraw = (): void => undefined

function setLine(prefix: string, value: string): void {
  const next = lines.filter((line) => !line.startsWith(prefix))
  next.push(prefix + value)
  lines.length = 0
  lines.push(...next)
}

export function hitRect(x: number, y: number, rect: Rect): boolean {
  return x >= rect.x && x < rect.x + rect.w && y >= rect.y && y < rect.y + rect.h
}

function systemInfo(): SystemInfo {
  const fallback = { windowWidth: layout.width, windowHeight: layout.height, pixelRatio: 1 }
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

function pointOf(touch: { clientX?: number; x?: number; clientY?: number; y?: number }): { x: number; y: number } {
  const info = systemInfo()
  const clientX = touch.clientX ?? touch.x ?? -1
  const clientY = touch.clientY ?? touch.y ?? -1
  return {
    x: clientX * (layout.width / info.windowWidth),
    y: clientY * (layout.height / info.windowHeight),
  }
}

function draw(ctx: CanvasContext, canvas: { width: number; height: number }): void {
  ctx.fillStyle = '#132018'
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  ctx.fillStyle = '#f4f7f2'
  ctx.font = '14px sans-serif'
  const status = [
    mode,
    'score:' + readScore(),
    loadState,
    preloadState,
    'exec bonus ' + String(gameGlobal().exec.bonus ?? 0),
    gameGlobal().bonus?.label ?? 'bonus idle',
    workerState,
    imageState,
    audioState,
  ]
  status.forEach((line, index) => {
    ctx.fillText(line, 16, 20 + index * 16)
  })
  lines.forEach((line, index) => {
    ctx.fillText(line, 16, 168 + index * 14)
  })
  paintButton(ctx, layout.play, 'Play')
  paintButton(ctx, layout.stageOne, 'Stage 1')
  paintButton(ctx, layout.stageTwo, 'Stage 2')
  paintButton(ctx, layout.preload, 'Preload')
  paintButton(ctx, layout.loadBonus, 'Load bonus')
  paintButton(ctx, layout.openData, 'Open data')
  paintButton(ctx, layout.worker, 'Worker')
  paintButton(ctx, layout.restart, 'Restart')
  activeStage?.paint?.(ctx)
  if (mode === 'playing' || mode === 'failed' || mode === 'ended') {
    ctx.fillStyle = mode === 'playing' ? '#ef9f27' : '#8d9a92'
    ctx.beginPath()
    ctx.arc(layout.target.x, layout.target.y, layout.target.r, 0, Math.PI * 2)
    ctx.fill()
    if (mainImage && imageState === 'image ok') {
      ctx.drawImage(mainImage, layout.target.x - 12, layout.target.y - 12, 24, 24)
    }
  }
}

function paintButton(ctx: CanvasContext, rect: Rect, label: string): void {
  ctx.fillStyle = '#d7e2d6'
  ctx.fillRect(rect.x, rect.y, rect.w, rect.h)
  ctx.fillStyle = '#132018'
  ctx.fillText(label, rect.x + 8, rect.y + 22)
}

function stopOpenData(): void {
  // 主域禁止 sharedCanvas.getContext。取消合成并丢掉引用即可：
  // 下一帧主画面自己重绘，不再 drawImage 这块共享画布。
  // 若必须清空共享画布上的像素，应 postMessage 让开放域 clearRect，不能在主域取 context。
  if (rafId !== 0 && typeof cancelAnimationFrame === 'function') {
    cancelAnimationFrame(rafId)
  }
  rafId = 0
  sharedCanvas = undefined
}

function boot(): void {
  const global = gameGlobal()
  global.mainBooted = true
  global.requestRender = () => redraw()
  if (typeof wx === 'undefined' || !wx.onTouchStart) {
    setLine('status ', 'api-missing createCanvas')
    return
  }
  const handed = global.screen
  const canvas = handed ? handed.canvas : wx.createCanvas?.()
  if (!canvas) {
    setLine('status ', 'api-missing createCanvas')
    return
  }
  if (handed) {
    handed.release()
    global.screen = undefined
  }
  const info = systemInfo()
  canvas.width = Math.round(layout.width * info.pixelRatio)
  canvas.height = Math.round(layout.height * info.pixelRatio)
  const ctx = canvas.getContext('2d')
  ctx.setTransform?.(info.pixelRatio, 0, 0, info.pixelRatio, 0, 0)
  screenCanvas = canvas
  screenCtx = ctx
  const render = () => draw(ctx, canvas)
  redraw = render
  if (wx.createImage) {
    const image = wx.createImage()
    image.onload = () => {
      imageState = 'image ok'
      render()
    }
    image.onerror = () => {
      imageState = 'image error'
      render()
    }
    image.src = 'assets/target.png'
    mainImage = image
  } else {
    imageState = 'api-missing createImage'
  }
  let audio: WxAudio | undefined
  if (wx.createInnerAudioContext) {
    audio = wx.createInnerAudioContext()
    audio.src = 'assets/hit.wav'
    audio.onError(() => {
      audioState = 'audio error'
      render()
    })
  } else {
    audioState = 'api-missing createInnerAudioContext'
  }
  const playHit = () => {
    if (!audio) {
      return
    }
    audioState = 'audio ok'
    audio.play()
  }
  wx.onTouchStart((event) => {
    const touch = event.touches[0]
    if (!touch) {
      return
    }
    const point = pointOf(touch)
    if (hitRect(point.x, point.y, layout.restart)) {
      stopOpenData()
      resetScore()
      misses = 0
      mode = 'menu'
      loadState = 'idle'
      activeStage = undefined
      render()
      return
    }
    if (hitRect(point.x, point.y, layout.play)) {
      stopOpenData()
      resetScore()
      misses = 0
      mode = 'playing'
      activeStage = undefined
      render()
      return
    }
    if (hitRect(point.x, point.y, layout.stageOne)) {
      stopOpenData()
      loadPackage('stage-one', () => {
        const stage = gameGlobal().stages['stage-one']
        if (stage) {
          stage.enter()
        }
        activeStage = stage
        loadState = 'loaded stage-one score:' + readScore()
      })
      render()
      return
    }
    if (hitRect(point.x, point.y, layout.stageTwo)) {
      stopOpenData()
      loadPackage('stage-two', () => {
        const stage = gameGlobal().stages['stage-two']
        if (stage) {
          stage.enter()
        }
        activeStage = stage
        loadState = 'loaded stage-two'
      })
      render()
      return
    }
    if (hitRect(point.x, point.y, layout.preload)) {
      stopOpenData()
      preloadBonus()
      render()
      return
    }
    if (hitRect(point.x, point.y, layout.loadBonus)) {
      stopOpenData()
      loadPackage('bonus', () => {
        loadState = 'loaded bonus ' + (gameGlobal().bonus?.label ?? '')
      })
      render()
      return
    }
    if (hitRect(point.x, point.y, layout.openData)) {
      showOpenData()
      render()
      return
    }
    if (hitRect(point.x, point.y, layout.worker)) {
      stopOpenData()
      startWorker()
      render()
      return
    }
    if (activeStage?.press?.(point.x, point.y)) {
      render()
      return
    }
    if (mode !== 'playing') {
      return
    }
    const dx = point.x - layout.target.x
    const dy = point.y - layout.target.y
    if (dx * dx + dy * dy <= layout.target.r * layout.target.r) {
      award('hit')
      playHit()
      if (readScore() >= lookup('hit') * 3) {
        mode = 'ended'
      }
    } else {
      misses += 1
      if (misses >= 3) {
        mode = 'failed'
      }
    }
    render()
  })
  render()
}

function loadPackage(name: string, done: () => void): void {
  if (!wx.loadSubpackage) {
    loadState = 'api-missing loadSubpackage'
    return
  }
  loadState = 'loading ' + name
  let completed = false
  const handle = wx.loadSubpackage({
    name,
    success: () => {
      completed = true
      setLine('progress ', name + ' 100%')
      done()
      redraw()
    },
    fail: () => {
      completed = true
      loadState = 'load-fail ' + name
      redraw()
    },
    complete: () => undefined,
  })
  handle?.onProgressUpdate?.((res) => {
    if (completed) return
    setLine('progress ', name + ' ' + res.progress + '%')
    redraw()
  })
}

function preloadBonus(): void {
  if (!wx.preDownloadSubpackage) {
    preloadState = 'api-missing preDownloadSubpackage'
    return
  }
  wx.preDownloadSubpackage({
    name: 'bonus',
    success: () => {
      preloadState = 'preload downloaded'
      redraw()
    },
    fail: () => {
      preloadState = 'preload fail'
      redraw()
    },
  })
}

function showOpenData(): void {
  if (!wx.getOpenDataContext || !screenCtx) {
    loadState = 'api-missing getOpenDataContext'
    return
  }
  const open = wx.getOpenDataContext()
  open.canvas.width = 180
  open.canvas.height = 48
  sharedCanvas = open.canvas
  open.postMessage({ score: readScore() })
  const ctx = screenCtx
  const tick = (): void => {
    rafId = requestAnimationFrame(() => {
      if (!sharedCanvas) {
        return
      }
      ctx.fillStyle = '#132018'
      ctx.fillRect(16, 420, 180, 48)
      ctx.drawImage(sharedCanvas, 16, 420, 180, 48)
      tick()
    })
  }
  if (rafId !== 0 && typeof cancelAnimationFrame === 'function') {
    cancelAnimationFrame(rafId)
  }
  tick()
  loadState = 'open local ' + readScore()
}

function startWorker(): void {
  const spawn = () => {
    if (!wx.createWorker) {
      workerState = 'api-missing createWorker'
      return
    }
    if (workerHandle) {
      workerHandle.terminate()
    }
    workerHandle = wx.createWorker('workers/compute/index.js')
    workerHandle.onMessage((message) => {
      workerState = 'worker total ' + message.total
      redraw()
    })
    workerHandle.postMessage({ samples: [1, 2, 3, 4] })
  }
  if (workerMode === 'subpackage') {
    if (!wx.preDownloadSubpackage) {
      workerState = 'api-missing preDownloadSubpackage'
      return
    }
    wx.preDownloadSubpackage({
      packageType: 'workers',
      success: spawn,
      fail: () => {
        workerState = 'workers package not ready'
        redraw()
      },
    })
    return
  }
  spawn()
}

boot()
