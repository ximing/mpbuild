const NODE_BUILTINS = new Set([
  'assert',
  'async_hooks',
  'buffer',
  'child_process',
  'cluster',
  'console',
  'constants',
  'crypto',
  'dgram',
  'dns',
  'domain',
  'events',
  'fs',
  'http',
  'http2',
  'https',
  'inspector',
  'module',
  'net',
  'os',
  'path',
  'perf_hooks',
  'process',
  'punycode',
  'querystring',
  'readline',
  'repl',
  'stream',
  'string_decoder',
  'sys',
  'timers',
  'tls',
  'tty',
  'url',
  'util',
  'v8',
  'vm',
  'wasi',
  'worker_threads',
  'zlib',
])

/** 裸说明符命中 Node 内置模块。相对路径 `./fs` 不是内置。 */
export function isNodeBuiltin(request: string): boolean {
  if (request.startsWith('.') || request.startsWith('/') || request.includes('://')) {
    return false
  }
  if (request.startsWith('node:')) {
    return true
  }
  const name = request.startsWith('@') ? request : request.split('/')[0]
  return name !== undefined && NODE_BUILTINS.has(name)
}
