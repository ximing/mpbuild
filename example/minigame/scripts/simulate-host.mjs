import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import vm from 'node:vm'

const exampleRoot = join(dirname(fileURLToPath(import.meta.url)), '..')

const BUILTINS = new Set(['fs', 'path', 'os', 'crypto', 'module', 'http', 'https', 'child_process', 'net', 'url', 'util'])

export function simulate(dist) {
  const errors = []
  const game = JSON.parse(readFileSync(join(dist, 'game.json'), 'utf8'))
  const workerSubpackage = typeof game.workers === 'object' && game.workers?.isSubpackage === true
  const boot = bootMain(dist, workerSubpackage)
  const texts = () => boot.canvas.texts.join('\n')
  const ns = () => boot.ns
  if (boot.host.platformStamp !== 'keep') errors.push('platform GameGlobal was replaced')
  if (boot.host.exec?.['stage-one'] !== 99 || boot.host.exec?.leaked !== 1) {
    errors.push('host fields were reset: ' + JSON.stringify(boot.host.exec))
  }
  if (!texts().includes('menu')) errors.push('main did not draw the menu')
  if (boot.canvases.length !== 1 || boot.canvases[0]?.onscreen !== true) {
    errors.push('first createCanvas was not the only onscreen canvas: ' + boot.canvases.length)
  }
  if (ns().exec['stage-one'] || ns().exec['stage-two'] || ns().exec.bonus) {
    errors.push('startup executed a subpackage: ' + JSON.stringify(ns().exec))
  }
  tap(boot, 'preload')
  if (!texts().includes('preload downloaded')) errors.push('preload did not report downloaded: ' + texts())
  if (ns().exec.bonus) errors.push('preload executed the bonus package')
  tap(boot, 'loadBonus')
  if ((ns().exec.bonus ?? 0) !== 1) errors.push('load bonus exec ' + ns().exec.bonus)
  if (!texts().includes('bonus-ready')) errors.push('bonus label missing')
  boot.wx.failNext = 'stage-two'
  tap(boot, 'stageTwo')
  if (!texts().includes('load-fail stage-two')) errors.push('injected load failure was not visible')
  if (!texts().includes('progress stage-two 40%')) errors.push('failed load hid progress: ' + texts())
  if (ns().exec['stage-two']) errors.push('failed load still executed stage-two')
  tap(boot, 'stageTwo')
  if ((ns().exec['stage-two'] ?? 0) !== 1) errors.push('retry did not execute stage-two')
  if (!texts().includes('loaded stage-two')) errors.push('stage-two success missing')
  if (!texts().includes('stage-two scene')) errors.push('stage-two scene was not painted')
  if (!texts().includes('progress stage-two 100%')) errors.push('stage-two progress missing: ' + texts())
  boot.canvas.tap(76, 354)
  if (!texts().includes('stage-two hit')) errors.push('stage-two press did not hit: ' + texts())
  if (texts().includes('score:25') || texts().includes('loaded stage-one')) {
    errors.push('stage-two changed the score before stage-one')
  }
  tap(boot, 'stageOne')
  if ((ns().exec['stage-one'] ?? 0) !== 1) errors.push('stage-one did not execute on load')
  if (boot.host.exec['stage-one'] !== 99) errors.push('stage load wrote the host exec field')
  if (!texts().includes('loaded stage-one score:25')) errors.push('shared score was not 25 after stage-one: ' + texts())
  if (!texts().includes('stage-one scene')) errors.push('stage-one scene was not painted')
  if (!texts().includes('DRAWN:stages/one/assets/badge.png')) errors.push('stage-one badge was not drawn')
  if (ns().assetOk !== 'badge') errors.push('stage-one asset was not loaded')
  const session = boot.realm.load(join(dist, 'shared/session.js'))
  const before = ns().exec['stage-one']
  session.gameGlobal()
  session.gameGlobal()
  if (ns().exec['stage-one'] !== before || boot.host.platformStamp !== 'keep') {
    errors.push('repeat gameGlobal reset business or platform state')
  }
  tap(boot, 'play')
  tap(boot, 'target')
  tap(boot, 'target')
  tap(boot, 'target')
  if (!texts().includes('ended') || !texts().includes('score:30')) errors.push('play loop did not end at 30: ' + texts())
  if (!texts().includes('audio ok') || !texts().includes('image ok')) errors.push('image or audio status missing: ' + texts())
  if (!texts().includes('DRAWN:assets/target.png')) errors.push('main image was not drawn')
  tap(boot, 'restart')
  tap(boot, 'play')
  boot.canvas.tap(8, 8)
  boot.canvas.tap(8, 8)
  boot.canvas.tap(8, 8)
  if (!texts().includes('failed')) errors.push('three misses did not fail the round')
  const compositesBefore = boot.canvas.texts.filter((line) => line.startsWith('COMPOSITED:')).length
  tap(boot, 'openData')
  if (boot.syncOpenDelivery) errors.push('open data postMessage ran listeners synchronously')
  if (!texts().includes('open local')) errors.push('open data status missing')
  if (!boot.openTexts().some((line) => line.startsWith('local '))) errors.push('open data canvas was not drawn')
  if (!boot.canvas.texts.some((line) => line.startsWith('COMPOSITED:local'))) {
    errors.push('open data was not composited on the next frame: ' + texts())
  }
  if (boot.openPostedBack) errors.push('open data sent a message back to the main domain')
  let mainContextForbidden = false
  try {
    boot.mainShared.getContext('2d')
  } catch (err) {
    mainContextForbidden = String(err instanceof Error ? err.message : err).includes('forbidden')
  }
  if (!mainContextForbidden) errors.push('main domain shared canvas allowed getContext')
  const compositesAfter = boot.canvas.texts.filter((line) => line.startsWith('COMPOSITED:')).length
  tap(boot, 'restart')
  boot.deliverLateOpen({ score: 999 })
  const compositesLate = boot.canvas.texts.filter((line) => line.startsWith('COMPOSITED:')).length
  if (compositesLate !== compositesAfter || compositesAfter <= compositesBefore) {
    errors.push('open data kept compositing after restart')
  }
  tap(boot, 'openData')
  const compositesReenter = boot.canvas.texts.filter((line) => line.startsWith('COMPOSITED:')).length
  if (compositesReenter <= compositesLate) errors.push('re-enter did not composite open data')
  tap(boot, 'play')
  if (!texts().includes('playing')) errors.push('leaving open data did not reach play')
  tap(boot, 'worker')
  if (!texts().includes('worker total 20')) errors.push('worker result missing: ' + texts())
  if (boot.workerTouchedWx) errors.push('worker called wx')
  const cold = bootCold(dist)
  if (cold.host.platformStamp !== 'keep') errors.push('cold start replaced GameGlobal')
  if (!cold.canvas.texts.some((line) => line === 'standalone' || line.includes('solo-ready'))) {
    errors.push('independent cold start did not draw: ' + cold.canvas.texts.join(' | '))
  }
  if (!cold.canvas.texts.includes('DRAWN:standalone/assets/mark.png')) {
    errors.push('standalone image was not drawn')
  }
  if (cold.loadedMain) errors.push('independent cold start loaded the main package immediately')
  cold.canvas.tap(116, 240)
  if (!cold.loadedMain) errors.push('__GAME__ did not execute the main package')
  if (cold.canvases.length !== 1 || cold.canvases[0]?.onscreen !== true) {
    errors.push('main package did not reuse the onscreen canvas: ' + cold.canvases.length)
  }
  if (cold.canvas.handlers.length !== 1) errors.push('old input listener was still bound: ' + cold.canvas.handlers.length)
  if (!cold.canvas.texts.includes('menu')) errors.push('main menu was not painted on the shared canvas')
  if (cold.layout) cold.canvas.tap(cold.layout.play.x + cold.layout.play.w / 2, cold.layout.play.y + cold.layout.play.h / 2)
  if (!cold.canvas.texts.includes('playing')) errors.push('shared canvas did not enter play after __GAME__')
  const dpr = bootMain(dist, false, { windowWidth: 640, windowHeight: 960, pixelRatio: 2 })
  if (dpr.canvas.width !== 640 || !dpr.canvas.transforms.includes(2)) {
    errors.push('main viewport did not apply dpr: ' + dpr.canvas.width + ' ' + dpr.canvas.transforms.join(','))
  }
  if (!dpr.canvas.rects.some((rect) => rect.w === 140 && rect.h === 32)) errors.push('main buttons were not filled')
  const dprTexts = () => dpr.canvas.texts.join('\n')
  dpr.canvas.tap(20, 408)
  if (dprTexts().includes('playing')) errors.push('viewport edge clientX 20 hit play')
  dpr.canvas.tap(172, 408)
  if (!dprTexts().includes('playing')) errors.push('viewport clientX 172 missed play: ' + dprTexts())
  const solo = bootCold(dist, { windowWidth: 480, windowHeight: 640, pixelRatio: 3 })
  if (solo.canvas.width !== 960 || !solo.canvas.transforms.includes(3)) {
    errors.push('standalone viewport did not apply dpr: ' + solo.canvas.width)
  }
  if (!solo.canvas.rects.some((rect) => rect.w === 200 && rect.h === 40)) errors.push('standalone button was not filled')
  solo.canvas.tap(12, 320)
  if (solo.loadedMain) errors.push('standalone viewport miss loaded main')
  solo.canvas.tap(174, 320)
  if (!solo.loadedMain) errors.push('standalone viewport hit did not load main')
  if (workerSubpackage) {
    const earlyBoot = bootMain(dist, true)
    let early = false
    try {
      earlyBoot.wx.createWorker('workers/compute/index.js')
    } catch (err) {
      early = String(err instanceof Error ? err.message : err).includes('before workers preload')
    }
    if (!early) errors.push('worker subpackage allowed createWorker before preload')
  }
  return errors
}

function tap(boot, name) {
  const rect = boot.layout[name]
  if (!rect) throw new Error('missing layout ' + name)
  if (name === 'target') {
    boot.canvas.tap(rect.x, rect.y)
    return
  }
  boot.canvas.tap(rect.x + rect.w / 2, rect.y + rect.h / 2)
}

function bootMain(dist, workerSubpackage, system) {
  const scheduler = makeScheduler()
  const canvases = []
  const openCanvas = makeCanvas()
  openCanvas.shared = true
  const openListeners = []
  let openLoaded = false
  let openPostedBack = false
  let mainShared
  let syncOpenDelivery = false
  let openEpoch = 0
  let workersReady = !workerSubpackage
  let workerTouchedWx = false
  let failNext = ''
  const downloaded = new Set()
  const host = {
    platformStamp: 'keep',
    exec: { leaked: 1, 'stage-one': 99 },
  }
  const info = system ?? { windowWidth: 320, windowHeight: 480, pixelRatio: 1 }
  const openWx = {
    getSharedCanvas: () => openCanvas,
    onMessage(fn) {
      openListeners.push(fn)
    },
    postMessage() {
      openPostedBack = true
    },
  }
  const openRealm = createRealm(dist, { wx: openWx, GameGlobal: { platformStamp: 'open' } }, scheduler)
  let mainRealm
  const wx = {
    createCanvas() {
      const canvas = makeCanvas()
      canvas.onscreen = canvases.length === 0
      canvas.tap = (x, y) => {
        for (const fn of canvas.handlers) fn({ touches: [{ clientX: x, clientY: y }] })
        scheduler.flush()
      }
      canvases.push(canvas)
      return canvas
    },
    onTouchStart(fn) {
      const canvas = canvases[0]
      canvas?.handlers.push(fn)
    },
    offTouchStart(fn) {
      for (const canvas of canvases) {
        const index = canvas.handlers.indexOf(fn)
        if (index >= 0) canvas.handlers.splice(index, 1)
      }
    },
    getSystemInfoSync: () => info,
    createImage: () => makeImage(dist),
    createInnerAudioContext: () => makeAudio(dist),
    loadSubpackage(task) {
      const listeners = []
      scheduler.queueMicrotask(() => {
        if (failNext && task.name === failNext) {
          failNext = ''
          for (const fn of listeners) fn({ progress: 40 })
          task.fail?.({ errMsg: 'injected failure' })
          task.complete?.()
          return
        }
        for (const fn of listeners) fn({ progress: 100 })
        executePackage(dist, mainRealm, task.name)
        task.success?.({})
        task.complete?.()
      })
      return {
        onProgressUpdate(fn) {
          listeners.push(fn)
        },
      }
    },
    preDownloadSubpackage(task) {
      if (task.packageType === 'workers') {
        workersReady = true
        task.success?.({})
        return
      }
      if (task.name) downloaded.add(task.name)
      task.success?.({})
    },
    getOpenDataContext() {
      if (!openLoaded) {
        openRealm.load(join(dist, 'open-data/index.js'))
        openLoaded = true
      }
      const mainCanvas = mainDomainSharedCanvas(openCanvas)
      mainShared = mainCanvas
      return {
        canvas: mainCanvas,
        postMessage(message) {
          const epoch = openEpoch
          scheduler.queueMicrotask(() => {
            openEpoch += 1
            for (const listener of openListeners) listener(message)
          })
          if (openEpoch !== epoch) syncOpenDelivery = true
        },
      }
    },
    createWorker(script) {
      if (workerSubpackage && !workersReady) {
        throw new Error('createWorker before workers preload')
      }
      return makeWorker(dist, script, () => {
        workerTouchedWx = true
      }, scheduler)
    },
  }
  Object.defineProperty(wx, 'failNext', {
    set(value) {
      failNext = value
    },
  })
  mainRealm = createRealm(dist, { wx, GameGlobal: host }, scheduler)
  const exports = mainRealm.load(join(dist, 'game.js'))
  const canvas = canvases[0]
  return {
    canvas,
    canvases,
    wx,
    host,
    realm: mainRealm,
    global: mainRealm.sandbox,
    get ns() {
      return host.mpbuildDemo
    },
    layout: exports.layout,
    openTexts: () => openCanvas.texts,
    get openPostedBack() {
      return openPostedBack
    },
    get mainShared() {
      return mainShared
    },
    get syncOpenDelivery() {
      return syncOpenDelivery
    },
    get workerTouchedWx() {
      return workerTouchedWx
    },
    deliverLateOpen(message) {
      syncOpenDelivery = false
      for (const listener of openListeners) listener(message)
      scheduler.flush()
    },
  }
}

function bootCold(dist, system) {
  const scheduler = makeScheduler()
  const canvases = []
  let loadedMain = false
  let mainExports
  const host = { platformStamp: 'keep', exec: { leaked: 1 } }
  const info = system ?? { windowWidth: 320, windowHeight: 480, pixelRatio: 1 }
  const realm = createRealm(dist, {}, scheduler)
  const wx = {
    createCanvas() {
      const canvas = makeCanvas()
      canvas.onscreen = canvases.length === 0
      canvas.tap = (x, y) => {
        for (const fn of canvas.handlers) fn({ touches: [{ clientX: x, clientY: y }] })
        scheduler.flush()
      }
      canvases.push(canvas)
      return canvas
    },
    onTouchStart(fn) {
      canvases[0]?.handlers.push(fn)
    },
    offTouchStart(fn) {
      for (const canvas of canvases) {
        const index = canvas.handlers.indexOf(fn)
        if (index >= 0) canvas.handlers.splice(index, 1)
      }
    },
    getSystemInfoSync: () => info,
    createImage: () => makeImage(dist),
    loadSubpackage(task) {
      scheduler.queueMicrotask(() => {
        if (task.name === '__GAME__') {
          loadedMain = true
          mainExports = realm.load(join(dist, 'game.js'))
          task.success?.()
          return
        }
        task.fail?.({ errMsg: 'missing ' + task.name })
      })
      return { onProgressUpdate() {} }
    },
  }
  realm.sandbox.wx = wx
  realm.sandbox.GameGlobal = host
  realm.load(join(dist, 'standalone/game.js'))
  return {
    canvas: canvases[0],
    canvases,
    host,
    get layout() {
      return mainExports?.layout
    },
    get loadedMain() {
      return loadedMain
    },
  }
}

function executePackage(dist, realm, name) {
  const game = JSON.parse(readFileSync(join(dist, 'game.json'), 'utf8'))
  if (name === '__GAME__') {
    realm.load(join(dist, 'game.js'))
    return
  }
  const list = Array.isArray(game.subpackages) ? game.subpackages : game.subPackages
  const item = (list ?? []).find((pkg) => pkg.name === name)
  if (!item) throw new Error('unknown package ' + name)
  const root = String(item.root).replace(/^\/+|\/+$/g, '')
  const entry = root.endsWith('.js') ? root : join(root, 'game.js')
  realm.load(join(dist, entry))
}

function makeWorker(dist, script, onWx, scheduler) {
  const inbound = []
  const outbound = []
  let terminated = false
  const worker = {
    onMessage(fn) {
      inbound.push(fn)
    },
    postMessage(message) {
      if (terminated) return
      for (const fn of outbound) fn(message)
    },
  }
  const realm = createRealm(dist, {
    worker,
    wx: new Proxy(
      {},
      {
        get() {
          onWx()
          throw new Error('wx is not available in a worker')
        },
      },
    ),
    GameGlobal: {},
  }, scheduler)
  realm.load(join(dist, script))
  return {
    onMessage(fn) {
      outbound.push(fn)
    },
    postMessage(message) {
      if (terminated) return
      for (const fn of inbound) fn(message)
    },
    terminate() {
      terminated = true
      inbound.length = 0
      outbound.length = 0
    },
  }
}

function createRealm(dist, globals, scheduler) {
  const cache = new Map()
  const sandbox = {
    console,
    Math,
    Object,
    Array,
    String,
    Number,
    JSON,
    Error,
    GameGlobal: globals.GameGlobal,
    wx: globals.wx,
    worker: globals.worker,
    requestAnimationFrame: scheduler.requestAnimationFrame,
    cancelAnimationFrame: scheduler.cancelAnimationFrame,
    queueMicrotask: scheduler.queueMicrotask,
  }
  sandbox.globalThis = sandbox
  vm.createContext(sandbox)
  function load(abs) {
    if (cache.has(abs)) return cache.get(abs).exports
    if (!abs.endsWith('.js')) throw new Error('simulator only loads js: ' + abs)
    if (!existsSync(abs)) throw new Error('missing ' + abs)
    const module = { exports: {} }
    cache.set(abs, module)
    const code = readFileSync(abs, 'utf8')
    const fn = vm.runInContext('(function(require, module, exports) {\n' + code + '\n})', sandbox, { filename: abs })
    fn((spec) => loadSpecifier(abs, spec), module, module.exports)
    return module.exports
  }
  function loadSpecifier(fromFile, spec) {
    if (!spec.startsWith('.')) {
      throw new Error('blocked specifier ' + spec)
    }
    const name = spec.split('/')[0]
    if (BUILTINS.has(name) || spec.startsWith('/') || spec.startsWith('node:')) {
      throw new Error('blocked specifier ' + spec)
    }
    return load(resolve(dirname(fromFile), spec))
  }
  return { load, sandbox, dist }
}

function makeScheduler() {
  const micro = []
  const frames = []
  let seq = 1
  return {
    queueMicrotask(fn) {
      micro.push(fn)
    },
    requestAnimationFrame(fn) {
      const id = seq++
      frames.push({ id, fn })
      return id
    },
    cancelAnimationFrame(id) {
      const index = frames.findIndex((frame) => frame.id === id)
      if (index >= 0) frames.splice(index, 1)
    },
    flush() {
      let guard = 0
      while ((micro.length > 0 || frames.length > 0) && guard < 6) {
        guard += 1
        while (micro.length > 0) micro.shift()()
        const batch = frames.splice(0, frames.length)
        for (const frame of batch) frame.fn(guard)
      }
    },
  }
}

function mainDomainSharedCanvas(canvas) {
  return new Proxy(canvas, {
    get(target, prop, receiver) {
      if (prop === 'getContext') {
        return () => {
          throw new Error('main domain getContext forbidden')
        }
      }
      const value = Reflect.get(target, prop, receiver)
      return typeof value === 'function' ? value.bind(target) : value
    },
    set(target, prop, value) {
      target[prop] = value
      return true
    },
  })
}

function makeCanvas() {
  const texts = []
  const handlers = []
  const rects = []
  const transforms = []
  const canvas = {
    width: 1,
    height: 1,
    texts,
    handlers,
    rects,
    transforms,
    onscreen: false,
    shared: false,
    getContext() {
      return {
        fillRect(x, y, w, h) {
          rects.push({ x, y, w, h })
        },
        clearRect() {
          if (canvas.shared) texts.length = 0
        },
        beginPath() {},
        arc() {},
        fill() {},
        stroke() {},
        drawImage(image) {
          if (image?.shared) {
            const parts = (image.texts ?? []).filter((line) => String(line).startsWith('local'))
            texts.push('COMPOSITED:' + parts.join(' '))
            return
          }
          if (image?._src) texts.push('DRAWN:' + image._src)
        },
        fillText(text) {
          texts.push(String(text))
        },
        setTransform(a) {
          transforms.push(a)
        },
        set fillStyle(_value) {},
        set font(_value) {},
      }
    },
    tap(x, y) {
      for (const fn of handlers) fn({ touches: [{ clientX: x, clientY: y }] })
    },
  }
  return canvas
}

function makeImage(dist) {
  const image = {
    width: 1,
    height: 1,
    onload: null,
    onerror: null,
    _src: '',
    set src(value) {
      this._src = value
      if (existsSync(join(dist, value))) this.onload?.()
      else this.onerror?.()
    },
    get src() {
      return this._src
    },
  }
  return image
}

function makeAudio(dist) {
  const audio = {
    src: '',
    play() {
      if (!existsSync(join(dist, this.src))) this._error?.()
    },
    onError(fn) {
      this._error = fn
    },
  }
  return audio
}

function main() {
  const variant = process.argv.includes('--variant') && process.argv[process.argv.indexOf('--variant') + 1] === 'worker-subpackage'
  const dist = join(exampleRoot, variant ? 'dist-worker-subpackage' : 'dist')
  const errors = simulate(dist)
  if (errors.length) {
    for (const error of errors) console.error(error)
    process.exit(1)
  }
  console.log('simulated ' + dist)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main()
}
