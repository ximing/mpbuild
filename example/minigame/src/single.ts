const DEMO_NAMESPACE = 'mpbuildDemo'

interface DemoState {
  exec: Record<string, number>
  stages: Record<string, unknown>
  bonus?: { label: string }
  mainBooted: boolean
}

const host = globalThis as typeof globalThis & { GameGlobal?: Record<string, unknown> }
if (host.GameGlobal == null || typeof host.GameGlobal !== 'object') {
  host.GameGlobal = {}
}
const root = host.GameGlobal
const existing = root[DEMO_NAMESPACE]
const ns: DemoState =
  existing != null && typeof existing === 'object'
    ? (existing as DemoState)
    : { exec: {}, stages: {}, mainBooted: false }
if (existing == null || typeof existing !== 'object') {
  root[DEMO_NAMESPACE] = ns
}
ns.exec.bonus = (ns.exec.bonus ?? 0) + 1
ns.bonus = { label: 'bonus-ready' }
