import { defineConfig } from 'tsdown'

// dsh-backlog 构建：src/*.ts -> lib/*.js，逐文件镜像（不打包），
// 测试直接 import lib/store.js，宿主按 main/exports 拿 lib/index.js。
export default defineConfig({
  entry: ['src/**/*.ts'],
  root: 'src',
  outDir: 'lib',
  format: 'esm',
  platform: 'node',
  target: 'node22',
  unbundle: true,
  clean: true,
  dts: true,
  sourcemap: false,
  // platform: 'node' 默认产出 .mjs，而 main/exports/测试全部认 .js。
  fixedExtension: false,
  deps: {
    neverBundle: ['@deepseek-ai/dsh-tools'],
  },
})
