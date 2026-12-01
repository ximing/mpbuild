import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { verifyOutput } from './verify-output.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')

function syncReport(copy, report) {
  const rows = [...(report.files ?? []), ...(report.excluded ?? [])]
  for (const row of rows) {
    const abs = join(copy, row.path)
    if (existsSync(abs) && statSync(abs).isFile()) row.bytes = statSync(abs).size
  }
  const totals = { main: 0, normal: {}, independent: {}, worker: 0, total: 0 }
  for (const file of report.files ?? []) {
    if (!file.counted) continue
    totals.total += file.bytes
    if (file.upload === 'worker') totals.worker += file.bytes
    else if (file.kind === 'independent') totals.independent[file.upload] = (totals.independent[file.upload] ?? 0) + file.bytes
    else if (file.kind === 'normal') totals.normal[file.upload] = (totals.normal[file.upload] ?? 0) + file.bytes
    else totals.main += file.bytes
  }
  report.totals = totals
}

function expectDiagnostic(label, dist, src, reportPath, mutate, needle) {
  const copy = mkdtempSync(join(tmpdir(), 'mpbuild-minigame-'))
  const beside = join(dirname(copy), 'size-report.json')
  try {
    cpSync(dist, copy, { recursive: true })
    const report = JSON.parse(readFileSync(reportPath, 'utf8'))
    mutate(copy, report)
    syncReport(copy, report)
    writeFileSync(beside, JSON.stringify(report))
    const errors = verifyOutput(copy, src, beside)
    if (!errors.some((error) => error.includes(needle))) {
      throw new Error(label + ' missing "' + needle + '"\n' + errors.join('\n'))
    }
    if (errors.some((error) => error.includes('bytes mismatch') || error.includes('report total') || error.includes('report main'))) {
      throw new Error(label + ' failed through the size report instead of ' + needle + '\n' + errors.join('\n'))
    }
  } finally {
    rmSync(copy, { recursive: true, force: true })
    rmSync(beside, { force: true })
  }
}

function expectAccept(label, dist, src, reportPath, mutate) {
  const copy = mkdtempSync(join(tmpdir(), 'mpbuild-minigame-'))
  const beside = join(dirname(copy), 'size-report.json')
  try {
    cpSync(dist, copy, { recursive: true })
    const report = JSON.parse(readFileSync(reportPath, 'utf8'))
    mutate(copy, report)
    syncReport(copy, report)
    writeFileSync(beside, JSON.stringify(report))
    const errors = verifyOutput(copy, src, beside)
    if (errors.length) throw new Error(label + ' was rejected\n' + errors.join('\n'))
  } finally {
    rmSync(copy, { recursive: true, force: true })
    rmSync(beside, { force: true })
  }
}

function dropReportFile(report, path) {
  report.files = (report.files ?? []).filter((file) => file.path !== path)
  report.excluded = (report.excluded ?? []).filter((file) => file.path !== path)
}

function main() {
  const variant = process.argv.includes('--variant') && process.argv[process.argv.indexOf('--variant') + 1] === 'worker-subpackage'
  const dist = join(root, variant ? 'dist-worker-subpackage' : 'dist')
  const src = join(root, variant ? 'src-worker-subpackage' : 'src')
  const report = join(root, variant ? 'reports/size-worker-subpackage.json' : 'reports/size.json')
  expectDiagnostic('deleted transitive json wrapper', dist, src, report, (copy, data) => {
    rmSync(join(copy, 'npm/mini-score/tables.json.js'))
    dropReportFile(data, 'npm/mini-score/tables.json.js')
  }, 'does not resolve')
  expectDiagnostic('worker sourcemap', dist, src, report, (copy, data) => {
    const rel = 'workers/compute/index.js.map'
    writeFileSync(join(copy, rel), '{}\n')
    data.excluded = [...(data.excluded ?? []), { path: rel, bytes: 3, upload: 'excluded', domain: 'unknown', kind: 'excluded', counted: false, reason: 'sourcemap' }]
  }, 'worker output is not js')
  expectDiagnostic('png byte', dist, src, report, (copy) => {
    const file = join(copy, 'assets/target.png')
    const bytes = readFileSync(file)
    bytes[bytes.length - 1] ^= 0xff
    writeFileSync(file, bytes)
  }, 'checksum mismatch')
  expectDiagnostic('compileType', dist, src, report, (copy) => {
    const file = join(copy, 'project.config.json')
    const json = JSON.parse(readFileSync(file, 'utf8'))
    json.compileType = 'miniprogram'
    writeFileSync(file, JSON.stringify(json, null, 2))
  }, 'compileType is miniprogram')
  expectDiagnostic('spaced require', dist, src, report, (copy) => {
    writeFileSync(join(copy, 'open-data/index.js'), readFileSync(join(copy, 'open-data/index.js'), 'utf8') + "\nrequire ('../game.js')\n")
  }, 'escapes open-data')
  expectDiagnostic('non-literal require', dist, src, report, (copy) => {
    writeFileSync(join(copy, 'open-data/index.js'), readFileSync(join(copy, 'open-data/index.js'), 'utf8') + "\nrequire('../' + 'game.js')\n")
  }, 'non-literal require')
  expectDiagnostic('independent cross-root', dist, src, report, (copy) => {
    writeFileSync(join(copy, 'standalone/local.js'), readFileSync(join(copy, 'standalone/local.js'), 'utf8') + "\nrequire('../stages/one/game.js')\n")
  }, 'escapes independent')
  expectAccept('string that only looks like require', dist, src, report, (copy) => {
    writeFileSync(join(copy, 'open-data/index.js'), readFileSync(join(copy, 'open-data/index.js'), 'utf8') + '\nconst text = "require(\'../game.js\')"\n')
  })
  expectAccept('subPackages field', dist, src, report, (copy) => {
    const file = join(copy, 'game.json')
    const json = JSON.parse(readFileSync(file, 'utf8'))
    json.subPackages = json.subpackages
    delete json.subpackages
    writeFileSync(file, JSON.stringify(json, null, 2))
  })
  expectDiagnostic('both package fields', dist, src, report, (copy) => {
    const file = join(copy, 'game.json')
    const json = JSON.parse(readFileSync(file, 'utf8'))
    json.subPackages = json.subpackages
    writeFileSync(file, JSON.stringify(json, null, 2))
  }, 'both subpackages and subPackages')
  expectNeedle('exclude-all zero totals', dist, src, report, (_copy, data) => {
    const rows = [...(data.files ?? []), ...(data.excluded ?? [])]
    data.files = []
    data.excluded = rows.map((file) => ({
      ...file,
      counted: false,
      reason: 'anything',
      upload: 'excluded',
      domain: 'unknown',
      kind: 'excluded',
    }))
    data.totals = { main: 0, normal: {}, independent: {}, worker: 0, total: 0 }
    data.note = 'unrelated metadata'
  }, 'not allowlisted: game.js')
  expectDiagnostic('alias require', dist, src, report, (copy) => {
    writeFileSync(join(copy, 'open-data/index.js'), readFileSync(join(copy, 'open-data/index.js'), 'utf8') + '\nconst r = require\nr("../game.js")\n')
  }, 'require escape')
  expectDiagnostic('export const', dist, src, report, (copy) => {
    const file = join(copy, 'game.js')
    writeFileSync(file, readFileSync(file, 'utf8') + '\nexport const reviewExport = 1\n')
  }, 'esm syntax')
  expectDiagnostic('type annotation', dist, src, report, (copy) => {
    const file = join(copy, 'open-data/index.js')
    writeFileSync(file, readFileSync(file, 'utf8') + '\nconst reviewValue: number = 1\n')
  }, 'syntax error')
  expectDiagnostic('dynamic import', dist, src, report, (copy) => {
    const file = join(copy, 'game.js')
    writeFileSync(file, readFileSync(file, 'utf8') + "\nimport('./shared/session.js')\n")
  }, 'dynamic import')
  console.log('self-test failures detected for ' + dist)
}

function expectNeedle(label, dist, src, reportPath, mutate, needle) {
  const copy = mkdtempSync(join(tmpdir(), 'mpbuild-minigame-'))
  const beside = join(dirname(copy), 'size-report.json')
  try {
    cpSync(dist, copy, { recursive: true })
    const report = JSON.parse(readFileSync(reportPath, 'utf8'))
    mutate(copy, report)
    writeFileSync(beside, JSON.stringify(report))
    const errors = verifyOutput(copy, src, beside)
    if (!errors.some((error) => error.includes(needle))) {
      throw new Error(label + ' missing "' + needle + '"\n' + errors.join('\n'))
    }
  } finally {
    rmSync(copy, { recursive: true, force: true })
    rmSync(beside, { force: true })
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main()
}
