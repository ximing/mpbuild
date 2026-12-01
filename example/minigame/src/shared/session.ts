export const DEMO_NAMESPACE = 'mpbuildDemo'

export interface DrawContext {
  fillRect(x: number, y: number, w: number, h: number): void
  fillText(text: string, x: number, y: number): void
  drawImage(image: unknown, x: number, y: number, w?: number, h?: number): void
  fillStyle: string
  font: string
}

export interface StageApi {
  name: string
  enter(): number
  paint?(ctx: DrawContext): void
  press?(x: number, y: number): boolean
}

export interface ScreenSlot {
  canvas: { width: number; height: number; getContext(kind: '2d'): DrawContext }
  release(): void
}

export interface MpGlobal {
  exec: Record<string, number>
  stages: Record<string, StageApi>
  bonus?: { label: string }
  mainBooted: boolean
  assetOk?: string
  assetError?: string
  requestRender?: () => void
  stageTwoNote?: string
  screen?: ScreenSlot
}

/** 只在官方 GameGlobal 上初始化自有命名空间，不替换平台对象。重复调用不重置状态。 */
export function gameGlobal(): MpGlobal {
  const host = globalThis as typeof globalThis & { GameGlobal?: Record<string, unknown> }
  if (host.GameGlobal == null || typeof host.GameGlobal !== 'object') {
    host.GameGlobal = {}
  }
  const root = host.GameGlobal
  const current = root[DEMO_NAMESPACE]
  if (current != null && typeof current === 'object') {
    return current as MpGlobal
  }
  const created: MpGlobal = { exec: {}, stages: {}, mainBooted: false }
  root[DEMO_NAMESPACE] = created
  return created
}

let score = 0

export function addScore(amount: number): number {
  score += amount
  return score
}

export function readScore(): number {
  return score
}

export function resetScore(): void {
  score = 0
}

export function markLoaded(name: string): void {
  const global = gameGlobal()
  global.exec[name] = (global.exec[name] ?? 0) + 1
}
