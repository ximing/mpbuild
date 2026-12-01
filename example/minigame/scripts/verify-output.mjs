import { createHash } from 'node:crypto'
import { existsSync, lstatSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(join(root, '../../packages/core/package.json'))
const { parseSync } = require('@swc/core')

const BUILTINS = new Set([
  'fs', 'path', 'os', 'crypto', 'module', 'child_process', 'net', 'http', 'https', 'url', 'util', 'stream',
  'buffer', 'events', 'tty', 'zlib', 'vm', 'worker_threads', 'assert',
])

export function verifyOutput(dist, srcDir, reportPath) {
  const errors = []
  const gamePath = join(dist, 'game.json')
  const projectPath = join(dist, 'project.config.json')
  if (!existsSync(join(dist, 'game.js'))) errors.push('missing game.js')
  if (!existsSync(gamePath)) errors.push('missing game.json')
  if (!existsSync(projectPath)) errors.push('missing project.config.json')
  if (errors.length) return errors
  const game = JSON.parse(readFileSync(gamePath, 'utf8'))
  const project = JSON.parse(readFileSync(projectPath, 'utf8'))
  if (game.pages || (game.subPackages && game.subpackages)) errors.push('game.json must not mix page manifest fields')
  if (Array.isArray(game.subpackages) && Array.isArray(game.subPackages)) {
    errors.push('game.json has both subpackages and subPackages')
  }
  if (game.pages) errors.push('game.json has pages')
  if (existsSync(join(dist, 'app.js')) || existsSync(join(dist, 'app.json'))) errors.push('miniprogram app output leaked')
  if (project.compileType !== 'game') errors.push('compileType is ' + project.compileType)
  if ('gameRoot' in project) errors.push('project config invented gameRoot')
  if (project.miniprogramRoot !== undefined && project.miniprogramRoot !== './' && project.miniprogramRoot !== '') {
    errors.push('miniprogramRoot is not ./')
  }
  const packages = readPackages(game, errors)
  for (const file of ['stages/one/game.js', 'stages/two/game.js', 'standalone/game.js', 'single.js', 'open-data/index.js', 'workers/compute/index.js', 'workers/compute/path.js']) {
    if (!existsSync(join(dist, file))) errors.push('missing entry ' + file)
  }
  if (existsSync(join(dist, 'single.js')) && statSync(join(dist, 'single.js')).isDirectory()) {
    errors.push('single.js was emitted as a directory')
  }
  const workerRoot = normalizeRoot(typeof game.workers === 'string' ? game.workers : game.workers?.path)
  const workerSubpackage = typeof game.workers === 'object' && game.workers.isSubpackage === true
  const openRoot = normalizeRoot(game.openDataContext)
  if (workerRoot) {
    for (const file of walk(join(dist, workerRoot), join(dist, workerRoot), errors)) {
      if (!file.endsWith('.js')) errors.push('worker output is not js: ' + file)
    }
  }
  if (workerSubpackage && packages.some((item) => item.name === 'workers')) {
    errors.push('worker subpackage was added to subpackages')
  }
  const preload = Array.isArray(game.parallelPreloadSubpackages) ? game.parallelPreloadSubpackages : []
  const names = new Set(packages.map((item) => item.name))
  for (const item of preload) {
    if (!names.has(item.name)) errors.push('parallel preload missing ' + item.name)
  }
  for (const file of walk(dist, dist, errors)) {
    if (file.endsWith('.ts') || file.endsWith('.tsx') || (file.endsWith('.map') && workerRoot && file.startsWith(workerRoot + '/'))) {
      errors.push('forbidden output ' + file)
    }
    if (!file.endsWith('.js')) continue
    const code = readFileSync(join(dist, file), 'utf8')
    let ast
    try {
      ast = parseSync(code, { syntax: 'ecmascript' })
    } catch (err) {
      errors.push('syntax error in ' + file + ': ' + (err instanceof Error ? err.message : String(err)))
      continue
    }
    const specs = []
    walkAst(ast, (node, parent) => {
      if (node.type === 'MetaProperty' && node.kind === 'import.meta') {
        errors.push('import.meta in ' + file)
      }
      if (node.type === 'Identifier' && node.value === 'require') {
        const isProperty = parent?.type === 'MemberExpression' && parent.property === node
        const isCallee = parent?.type === 'CallExpression' && parent.callee === node
        if (!isProperty && !isCallee) errors.push(file + ' require escape')
      }
      if (node.type === 'ImportDeclaration' || node.type === 'ExportAllDeclaration' || node.type === 'ExportDefaultDeclaration' || node.type === 'ExportNamedDeclaration' || node.type === 'ExportDefaultExpression' || node.type === 'ExportDeclaration' || (typeof node.type === 'string' && node.type.startsWith('Ts'))) {
        errors.push('esm syntax in ' + file)
      }
      if (node.type === 'ImportDeclaration' || node.type === 'ExportAllDeclaration') {
        specs.push(takeSpecifier(node.source, file, errors))
        return
      }
      if (node.type === 'ExportNamedDeclaration' && node.source != null) {
        specs.push(takeSpecifier(node.source, file, errors))
        return
      }
      if (node.type !== 'CallExpression') return
      const callee = node.callee
      const imported = callee?.type === 'Import'
      const required = callee?.type === 'Identifier' && callee.value === 'require'
      if (imported) {
        errors.push(file + ' dynamic import')
        return
      }
      if (!required) return
      const first = Array.isArray(node.arguments) ? node.arguments[0]?.expression : undefined
      if (!first || first.type !== 'StringLiteral') {
        errors.push(file + ' non-literal require')
        return
      }
      specs.push(first.value)
    })
    for (const spec of specs) {
      if (!spec) continue
      if (spec.startsWith('/') || spec.startsWith('node:') || BUILTINS.has(spec.split('/')[0])) {
        errors.push(file + ' requires blocked specifier ' + spec)
        continue
      }
      if (!spec.startsWith('.')) {
        errors.push(file + ' has bare specifier ' + spec)
        continue
      }
      const abs = resolve(dirname(join(dist, file)), spec)
      const rel = relative(dist, abs).replace(/\\/g, '/')
      if (rel.startsWith('..') || !existsSync(abs)) {
        errors.push(file + ' -> ' + spec + ' does not resolve inside dist')
        continue
      }
      const boundary = boundaryOf(file, packages, workerRoot, openRoot)
      const targetBoundary = boundaryOf(rel, packages, workerRoot, openRoot)
      if (boundary.kind === 'open-data' || boundary.kind === 'worker' || boundary.kind === 'independent') {
        if (targetBoundary.kind !== boundary.kind || targetBoundary.root !== boundary.root) {
          errors.push(file + ' escapes ' + boundary.kind + ' ' + boundary.root + ' via ' + spec)
        }
      }
      if (boundary.kind === 'normal' && targetBoundary.kind === 'normal' && boundary.root !== targetBoundary.root) {
        errors.push(file + ' crosses into another normal package via ' + spec)
      }
      if (boundary.kind === 'normal' && (targetBoundary.kind === 'independent' || targetBoundary.kind === 'worker' || targetBoundary.kind === 'open-data' || targetBoundary.kind === 'file')) {
        errors.push(file + ' enters ' + targetBoundary.kind + ' via ' + spec)
      }
      if (boundary.kind === 'main' && (targetBoundary.kind === 'normal' || targetBoundary.kind === 'independent' || targetBoundary.kind === 'worker' || targetBoundary.kind === 'open-data' || targetBoundary.kind === 'file')) {
        errors.push('main ' + file + ' statically enters ' + targetBoundary.kind + ' via ' + spec)
      }
      if (boundary.kind === 'file') errors.push('file package has a dependency ' + spec)
    }
  }
  for (const asset of ['assets/target.png', 'assets/hit.wav', 'stages/one/assets/badge.png', 'standalone/assets/mark.png']) {
    const source = readFileSync(join(srcDir, asset))
    const output = readFileSync(join(dist, asset))
    const a = createHash('sha256').update(source).digest('hex')
    const b = createHash('sha256').update(output).digest('hex')
    if (a !== b) errors.push('checksum mismatch ' + asset)
  }
  if (!existsSync(reportPath)) errors.push('missing size report ' + reportPath)
  else {
    const report = JSON.parse(readFileSync(reportPath, 'utf8'))
    if (report.budgetKind !== 'mpbuild-local-bytes') errors.push('size report is not labeled as a local budget')
    const disk = new Set(walk(dist, dist, errors))
    const listed = new Map()
    for (const file of [...(report.files ?? []), ...(report.excluded ?? [])]) {
      if (listed.has(file.path)) errors.push('report lists ' + file.path + ' twice')
      listed.set(file.path, file)
    }
    for (const file of disk) {
      if (!listed.has(file)) errors.push('report omits ' + file)
    }
    for (const [file] of listed) {
      if (!disk.has(file)) errors.push('report lists missing ' + file)
    }
    const totals = { main: 0, normal: {}, independent: {}, worker: 0, total: 0 }
    for (const file of disk) {
      const row = listed.get(file)
      if (!row) continue
      const bytes = statSync(join(dist, file)).size
      if (bytes !== row.bytes) errors.push('report bytes mismatch ' + file)
      const allowed = exclusionAllowlist(file, workerRoot)
      if (allowed) {
        if (row.counted !== false || row.reason !== allowed) {
          errors.push('excluded reason ' + file + ' expected ' + allowed)
        }
        continue
      }
      if (row.counted === false || (report.excluded ?? []).some((item) => item.path === file)) {
        errors.push('excluded file is not allowlisted: ' + file)
        continue
      }
      const expected = classify(file, packages, workerRoot, workerSubpackage, openRoot)
      if (row.upload !== expected.upload || row.domain !== expected.domain || row.kind !== expected.kind) {
        errors.push('classification ' + file + ' expected ' + expected.upload + '/' + expected.domain + '/' + expected.kind)
      }
      totals.total += bytes
      if (expected.upload === 'worker') totals.worker += bytes
      else if (expected.kind === 'independent') totals.independent[expected.upload] = (totals.independent[expected.upload] ?? 0) + bytes
      else if (expected.kind === 'normal') totals.normal[expected.upload] = (totals.normal[expected.upload] ?? 0) + bytes
      else totals.main += bytes
    }
    if (totals.total !== report.totals?.total) errors.push('report total ' + report.totals?.total + ' != ' + totals.total)
    if (totals.main !== report.totals?.main) errors.push('report main ' + report.totals?.main + ' != ' + totals.main)
    if (totals.worker !== report.totals?.worker) errors.push('report worker ' + report.totals?.worker + ' != ' + totals.worker)
    compareBuckets('normal', totals.normal, report.totals?.normal, errors)
    compareBuckets('independent', totals.independent, report.totals?.independent, errors)
    const inside = relative(dist, reportPath)
    if (inside !== '' && !inside.startsWith('..') && !isAbsolute(inside)) errors.push('size report is inside the output')
    if (workerSubpackage && !(report.totals?.worker > 0)) {
      errors.push('worker subpackage was not metered separately')
    }
  }
  return errors
}

function isAbsolute(value) {
  return value.startsWith('/')
}

function takeSpecifier(node, file, errors) {
  if (!node || node.type !== 'StringLiteral' || typeof node.value !== 'string') {
    errors.push(file + ' non-literal import')
    return ''
  }
  return node.value
}

function readPackages(game, errors) {
  const list = Array.isArray(game.subpackages) ? game.subpackages : Array.isArray(game.subPackages) ? game.subPackages : []
  return list.map((item) => {
    const root = normalizeRoot(item.root)
    if (!root) errors.push('empty subpackage root')
    const file = root.endsWith('.js')
    return {
      name: item.name,
      root,
      kind: item.independent ? 'independent' : file ? 'file' : 'normal',
    }
  })
}

function classify(rel, packages, workerRoot, workerSubpackage, openRoot) {
  const boundary = boundaryOf(rel, packages, workerRoot, openRoot)
  if (boundary.kind === 'worker') {
    return { upload: workerSubpackage ? 'worker' : 'main', domain: 'worker', kind: 'worker' }
  }
  if (boundary.kind === 'open-data') return { upload: 'main', domain: 'open-data', kind: 'main' }
  if (boundary.kind === 'independent') return { upload: boundary.root, domain: 'main', kind: 'independent' }
  if (boundary.kind === 'normal' || boundary.kind === 'file') return { upload: boundary.root, domain: 'main', kind: 'normal' }
  return { upload: 'main', domain: 'main', kind: 'main' }
}

function boundaryOf(rel, packages, workerRoot, openRoot) {
  const hits = []
  if (workerRoot && under(rel, workerRoot)) hits.push({ kind: 'worker', root: workerRoot })
  if (openRoot && under(rel, openRoot)) hits.push({ kind: 'open-data', root: openRoot })
  for (const pkg of packages) {
    const matched = pkg.kind === 'file' ? rel === pkg.root : under(rel, pkg.root)
    if (matched) hits.push({ kind: pkg.kind, root: pkg.root })
  }
  hits.sort((a, b) => b.root.length - a.root.length)
  return hits[0] ?? { kind: 'main', root: '' }
}

function under(rel, root) {
  return rel === root || rel.startsWith(root + '/')
}

function exclusionAllowlist(rel, workerRoot) {
  const base = rel.split('/').pop() ?? rel
  if (base === 'project.config.json') return 'project-config'
  if (base.endsWith('.map') && !(workerRoot && (rel === workerRoot || rel.startsWith(workerRoot + '/')))) return 'sourcemap'
  return ''
}

function compareBuckets(label, expected, actual, errors) {
  const keys = new Set([...Object.keys(expected ?? {}), ...Object.keys(actual ?? {})])
  for (const name of keys) {
    const want = expected?.[name] ?? 0
    const got = actual?.[name] ?? 0
    if (want !== got) errors.push('report ' + label + ' ' + name + ' != ' + want)
  }
}

function walkAst(node, visit, parent, seen = new WeakSet()) {
  if (node === null || typeof node !== 'object' || seen.has(node)) return
  seen.add(node)
  if (Array.isArray(node)) {
    for (const item of node) walkAst(item, visit, parent, seen)
    return
  }
  if (typeof node.type === 'string') visit(node, parent)
  for (const value of Object.values(node)) walkAst(value, visit, node, seen)
}

function normalizeRoot(value) {
  if (typeof value !== 'string') return ''
  return value.replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+$/, '')
}

function walk(dir, base = dir, errors) {
  const out = []
  for (const name of readdirSync(dir)) {
    const abs = join(dir, name)
    const info = lstatSync(abs)
    const rel = relative(base, abs).replace(/\\/g, '/')
    if (info.isSymbolicLink()) {
      errors?.push('symlink in output ' + rel)
      continue
    }
    if (info.isDirectory()) out.push(...walk(abs, base, errors))
    else if (info.isFile()) out.push(rel)
  }
  return out
}

function main() {
  const variant = process.argv.includes('--variant') && process.argv[process.argv.indexOf('--variant') + 1] === 'worker-subpackage'
  const dist = join(root, variant ? 'dist-worker-subpackage' : 'dist')
  const src = join(root, variant ? 'src-worker-subpackage' : 'src')
  const report = join(root, variant ? 'reports/size-worker-subpackage.json' : 'reports/size.json')
  const errors = verifyOutput(dist, src, report)
  if (errors.length) {
    for (const error of errors) console.error(error)
    process.exit(1)
  }
  console.log('verified ' + dist)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main()
}
