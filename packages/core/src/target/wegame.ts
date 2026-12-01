import type { TargetAdapter } from '../types.js'

/**
 * 微信小游戏目标。条件编译仍用 platform wx。
 * 伴生套件全部标成 script，避免按小程序去找 wxml/wxss。
 * 体积预算在 wegame/size.ts，不用这里的 subKb 当作普通分包 4M。
 */
export const wegameAdapter: TargetAdapter = {
  id: 'wegame',
  ifdefToken: 'wx',
  suite: {
    script: 'script',
    json: 'script',
    template: 'script',
    style: 'script',
    scriptModule: 'script',
  },
  sourceExts: {
    script: ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs'],
    json: ['.json'],
    template: [],
    style: [],
    'script-module': [],
    asset: ['.png', '.jpg', '.jpeg', '.gif', '.webp', '.mp3', '.wav', '.m4a', '.aac', '.bin', '.ogg'],
  },
  emitExt: {
    script: '.js',
    json: '.json',
    template: '',
    style: '',
    'script-module': '.js',
    asset: '',
  },
  templateTags: [],
  jsonPathFields: [],
  projectConfigFile: 'project.config.json',
  appJson: { pages: 'pages', subPackages: 'subPackages' },
  npmPackageFields: ['main', 'module'],
  sizeLimits: { mainKb: 4000, subKb: 30000, totalKb: 30000 },
  npmCompat: 'none',
  externalSpecifiers: /^(plugin:|https?:|data:|wxfile:|\/\/)/,
  independentEdge: 'ignore',
}

export const WEGAME_JSON_MODULE = 'mpbuildJsonModule'
