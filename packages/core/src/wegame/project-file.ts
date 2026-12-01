import { existsSync, readFileSync } from 'node:fs'
import { diagnostic, type Diagnostic } from '../diagnostic/index.js'

/** 已有 project.config.json 不覆盖。compileType / 根字段冲突则失败。 */
export function diagnoseExistingProjectConfig(file: string): Diagnostic | undefined {
  if (!existsSync(file)) {
    return undefined
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(readFileSync(file, 'utf8')) as unknown
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    return diagnostic({
      code: 'WEGAME_PROJECT_CONFIG',
      severity: 'error',
      message: `WEGAME_PROJECT_CONFIG: cannot parse ${file}: ${message}. Fix compileType to game or remove the file.`,
      file,
    })
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return diagnostic({
      code: 'WEGAME_PROJECT_CONFIG',
      severity: 'error',
      message: `WEGAME_PROJECT_CONFIG: ${file} must be a JSON object`,
      file,
    })
  }
  const data = parsed as Record<string, unknown>
  if (data.compileType !== 'game') {
    return diagnostic({
      code: 'WEGAME_PROJECT_CONFIG',
      severity: 'error',
      message: `WEGAME_PROJECT_CONFIG: compileType is '${String(data.compileType)}'; set it to game or remove ${file} so mpbuild can generate it. The output directory is imported directly.`,
      file,
    })
  }
  if ('gameRoot' in data) {
    return diagnostic({
      code: 'WEGAME_PROJECT_CONFIG',
      severity: 'error',
      message: `WEGAME_PROJECT_CONFIG: gameRoot is not a documented minigame project field. Remove it and import the directory that contains game.json.`,
      file,
    })
  }
  const root = data.miniprogramRoot
  if (root !== undefined && root !== './' && root !== '') {
    return diagnostic({
      code: 'WEGAME_PROJECT_CONFIG',
      severity: 'error',
      message: `WEGAME_PROJECT_CONFIG: miniprogramRoot '${String(root)}' was not verified for minigame. Use './' or omit it and import this output directory.`,
      file,
    })
  }
  return undefined
}
