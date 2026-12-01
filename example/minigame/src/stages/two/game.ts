import { gameGlobal, markLoaded, type DrawContext, type StageApi } from '../../shared/session'

markLoaded('stage-two')

export const stageTwoHit = { x: 16, y: 340, w: 120, h: 28 }

const stage: StageApi = {
  name: 'stage-two',
  enter() {
    return 2
  },
  paint(ctx: DrawContext) {
    ctx.fillStyle = '#d7e2d6'
    ctx.fillRect(stageTwoHit.x, stageTwoHit.y, stageTwoHit.w, stageTwoHit.h)
    ctx.fillStyle = '#132018'
    ctx.font = '14px sans-serif'
    ctx.fillText('stage-two scene', 24, 358)
    const note = gameGlobal().stageTwoNote
    if (note) {
      ctx.fillStyle = '#f4f7f2'
      ctx.fillText(note, 16, 390)
    }
  },
  press(x: number, y: number) {
    const box = stageTwoHit
    const hit = x >= box.x && x < box.x + box.w && y >= box.y && y < box.y + box.h
    if (!hit) {
      return false
    }
    gameGlobal().stageTwoNote = 'stage-two hit'
    gameGlobal().requestRender?.()
    return true
  },
}
gameGlobal().stages['stage-two'] = stage
