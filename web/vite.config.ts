import react from '@vitejs/plugin-react'
import { defineConfig, loadEnv } from 'vite'

export default defineConfig(({ command, mode }) => {
  // The agent's testnet key reaches the page only on the local dev server.
  // Builds never contain it, in any mode, and ask for a key instead.
  const env = command === 'serve' && mode === 'development' ? loadEnv(mode, '..', 'AGENT_') : {}
  return {
    plugins: [react()],
    define: { __AGENT_SECRET__: JSON.stringify(env.AGENT_SECRET ?? '') },
    server: { fs: { allow: ['.', '../config'] } },
    build: { chunkSizeWarningLimit: 1500 },
  }
})
