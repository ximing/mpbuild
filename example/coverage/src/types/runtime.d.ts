declare function require<T = unknown>(id: string): T

declare module 'cov-id' {
  interface CovId {
    (value: string): string
    marker: string
  }

  const covId: CovId
  export = covId
}
