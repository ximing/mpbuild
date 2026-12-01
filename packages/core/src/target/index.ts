import type { TargetAdapter } from '../types.js'
import { weappAdapter } from './weapp.js'
import { wegameAdapter } from './wegame.js'

export { weappAdapter, wegameAdapter }

export function getTargetAdapter(id: string): TargetAdapter {
  if (id === 'weapp') {
    return weappAdapter
  }
  if (id === 'wegame') {
    return wegameAdapter
  }
  const error = Object.assign(new Error(`UNKNOWN_TARGET: ${id}`), {
    code: 'UNKNOWN_TARGET',
  })
  throw error
}
