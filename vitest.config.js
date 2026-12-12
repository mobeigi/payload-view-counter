import { loadEnv } from 'payload/node'
import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

loadEnv(fileURLToPath(new URL('./dev', import.meta.url)))

export default defineConfig({ test: { hookTimeout: 30_000, testTimeout: 30_000 } })
