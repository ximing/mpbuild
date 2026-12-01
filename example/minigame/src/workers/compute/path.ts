export function trace(samples: number[]): number {
  return samples.reduce((sum, value) => sum + value, 0)
}
