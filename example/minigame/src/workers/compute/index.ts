import { pointsFor } from 'mini-score'
import { trace } from './path'

declare const worker: {
  onMessage(cb: (message: { samples: number[] }) => void): void
  postMessage(message: { total: number }): void
}

worker.onMessage((message) => {
  const total = trace(message.samples) + pointsFor('hit')
  worker.postMessage({ total })
})
