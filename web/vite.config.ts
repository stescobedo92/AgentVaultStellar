import react from '@vitejs/plugin-react'
import { defineConfig, loadEnv } from 'vite'

export default defineConfig(({ mode }) => {
  // The agent's testnet key reaches the page only on the local dev server.
  // Production builds never contain it and ask for a key instead.
  const env = mode === 'development' ? loadEnv(mode, '..', 'AGENT_') : {}
  return {
    plugins: [react()],
    define: { __AGENT_SECRET__: JSON.stringify(env.AGENT_SECRET ?? '') },
    server: { fs: { allow: ['.', '../config'] } },
    build: { chunkSizeWarningLimit: 1500 },
  }
})
