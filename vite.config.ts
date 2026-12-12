import { defineConfig } from 'vitest/config'

export default defineConfig({
  // Relative paths so the packed app works from any folder inside the Even app
  // and from a GitHub Pages project path (/repo-name/).
  base: './',
  server: { host: true, port: 5173 },
  build: { target: 'esnext' },
  test: { environment: 'node' },
})
