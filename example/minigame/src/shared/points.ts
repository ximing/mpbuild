import { pointsFor } from 'mini-score'
import { addScore } from './session'

export function award(kind: 'hit' | 'clear'): number {
  return addScore(pointsFor(kind))
}

export function lookup(kind: 'hit' | 'clear'): number {
  return pointsFor(kind)
}
