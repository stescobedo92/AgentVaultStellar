import { afterEach, expect, test, vi } from 'vitest'
import viteConfig from '../vite.config'

afterEach(() => vi.unstubAllEnvs())

test('only the local dev server puts the agent key in the page', () => {
  vi.stubEnv('AGENT_SECRET', 'the key')
  const key = (command: 'serve' | 'build', mode: string) => viteConfig({ command, mode }).define?.__AGENT_SECRET__
  expect(key('serve', 'development')).toBe('"the key"')
  expect(key('build', 'production')).toBe('""')
  expect(key('build', 'development')).toBe('""')
})
