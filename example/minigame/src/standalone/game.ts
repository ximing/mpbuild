import { bootStandalone } from './local'
import { gameGlobal } from '../shared/session'

const ns = gameGlobal()
if (!ns.mainBooted) {
  bootStandalone()
} else {
  ns.exec.standalone = (ns.exec.standalone ?? 0) + 1
}
