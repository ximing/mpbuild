import { defineConfig, projectConfig } from '../../packages/core/dist/index.js'

const workerPackage = process.env.MINIGAME_VARIANT === 'worker-subpackage'

export default defineConfig({
  target: 'wegame',
  platform: 'wx',
  src: workerPackage ? 'src-worker-subpackage' : 'src',
  output: {
    dir: workerPackage ? 'dist-worker-subpackage' : 'dist',
    npm: 'npm',
    clean: true,
    componentRelative: true,
  },
  compile: { js: { target: 'es2018', module: 'commonjs' } },
  subPackage: { shared: 'main' },
  game: {
    assets: ['assets/**', 'stages/**/assets/**', 'standalone/assets/**'],
    sizeReport: workerPackage ? 'reports/size-worker-subpackage.json' : 'reports/size.json',
  },
  plugins: [
    projectConfig({
      projectname: 'mpbuild-minigame',
      appId: 'replace-with-real-minigame-appid',
    }),
  ],
})
