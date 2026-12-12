import js from '@eslint/js'
import tseslint from 'typescript-eslint'

export default [
  { ignores: ['**/.next/**', '**/importMap.js', '**/payload-types.ts', 'dist/**'] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  { files: ['**/*.js', '**/*.mjs'], languageOptions: { globals: { process: 'readonly' } } },
]
