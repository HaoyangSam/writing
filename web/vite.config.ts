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
    },
  }
})
