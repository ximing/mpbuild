declare const wx: {
  getSharedCanvas(): { getContext(kind: '2d'): CanvasContext; width: number; height: number }
  onMessage(cb: (message: { score?: number }) => void): void
}

interface CanvasContext {
  clearRect(x: number, y: number, w: number, h: number): void
  fillText(text: string, x: number, y: number): void
  fillStyle: string
  font: string
}

const shared = wx.getSharedCanvas()

wx.onMessage((message) => {
  const ctx = shared.getContext('2d')
  ctx.clearRect(0, 0, shared.width, shared.height)
  ctx.fillStyle = '#f4f7f2'
  ctx.font = '16px sans-serif'
  ctx.fillText('local ' + String(message.score ?? 0), 8, 28)
})
