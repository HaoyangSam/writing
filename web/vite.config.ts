import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'

// 这里不写死任何域名或绝对路径：
// 前端一律以相对路径 /api 发请求，dev 阶段靠下面的 proxy 转发，
// 生产阶段由后端同源托管 static，未来套壳时注入 VITE_API_BASE 即可。
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, '.', '')
  const serverPort = env.SERVER_PORT || '8787'

  return {
    plugins: [react()],
    server: {
      port: Number(env.VITE_DEV_PORT || 5173),
      strictPort: true,
      proxy: {
        '/api': {
          target: `http://127.0.0.1:${serverPort}`,
          changeOrigin: false,
        },
      },
    },
    build: {
      outDir: 'dist',
      sourcemap: false,
      // CodeMirror 的可视层单独成块后约 550KB，属于编辑器本身的固定成本；
      // 它已与业务代码分开缓存，不必按默认 500KB 阈值反复告警。
      chunkSizeWarningLimit: 600,
      rollupOptions: {
        output: {
          // 把不常变的 React / CodeMirror 拆成独立 vendor chunk：
          // 业务代码改动不会让用户重下整个编辑器，也避免单 chunk 过大。
          manualChunks(id) {
            if (!id.includes('node_modules')) return
            if (
              id.includes('node_modules/react/') ||
              id.includes('node_modules/react-dom/') ||
              id.includes('node_modules/scheduler/')
            ) {
              return 'react'
            }
            if (
              id.includes('node_modules/@codemirror/') ||
              id.includes('node_modules/codemirror/') ||
              id.includes('node_modules/@lezer/')
            ) {
              return 'editor'
            }
          },
        },
      },
    },
  }
})
