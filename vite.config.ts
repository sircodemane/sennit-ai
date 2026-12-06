import path from 'node:path'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

const root = path.resolve(import.meta.dirname, 'web')

export default defineConfig({
  root,
  plugins: [react()],
  build: {
    outDir: path.resolve(import.meta.dirname, 'dist', 'web'),
    emptyOutDir: true,
  },
  server: {
    // dev:server allows exactly this origin (--dev-origin), so the port must not drift.
    port: 5173,
    strictPort: true,
    proxy: {
      // changeOrigin sets Host to the Sennit port, which its request checks expect.
      // Server-sent events pass through as long as nothing compresses or buffers them.
      '/api': {
        target: 'http://127.0.0.1:7373',
        changeOrigin: true,
        configure: (proxy) => {
          proxy.on('proxyRes', (proxyRes) => {
            if (String(proxyRes.headers['content-type']).startsWith('text/event-stream')) proxyRes.headers['cache-control'] = 'no-cache, no-transform'
          })
        },
      },
    },
  },
})
