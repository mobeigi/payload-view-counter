#!/usr/bin/env bash
set -euo pipefail
export NEXT_TELEMETRY_DISABLED=1

archive="$1"
root="$PWD"
tsc="$root/node_modules/typescript/bin/tsc"
dev_version() {
  node -p 'require("./package.json").devDependencies[process.argv[1]]' "$1"
}
payload_version=${2:-$(dev_version payload)}
next_version=$(dev_version next)
toolchain=()
for package in react react-dom typescript @types/node @types/react @types/react-dom sass; do
  toolchain+=("$package@$(dev_version "$package")")
done

consumer=$(mktemp -d)
cd "$consumer"
npm init -y >/dev/null
npm pkg set type=module
npm install --no-audit --no-fund "$archive" \
  "payload@$payload_version" "@payloadcms/db-postgres@$payload_version" \
  "@payloadcms/ui@$payload_version" "@payloadcms/next@$payload_version" "next@$next_version" \
  "${toolchain[@]}" @playwright/test@1.55.0

# Use a separate schema so the browser fixture can run beside the REST tests.
export SMOKE_SCHEMA="packed_smoke_${payload_version//./_}"

cat > check.mts <<'EOF'
import { getViewCount, viewCounterPlugin } from 'payload-view-counter'
import type { ViewCounterOptions } from 'payload-view-counter'
import { RegisterView } from 'payload-view-counter/client'
import type { RegisterViewProps } from 'payload-view-counter/client'
import { LiveCountCell, LiveCountField } from 'payload-view-counter/rsc'

const options: ViewCounterOptions = { collections: { posts: true } }
export const props: RegisterViewProps = { collection: 'posts', id: 1, locale: 'en' }
export const config = viewCounterPlugin(options)
export { getViewCount, RegisterView, LiveCountCell, LiveCountField }
EOF
node "$tsc" --module nodenext --noEmit --strict --skipLibCheck check.mts
node --input-type=module <<'EOF'
import assert from 'node:assert/strict'
import { access, readFile } from 'node:fs/promises'
import { viewCounterPlugin } from 'payload-view-counter'
import { RegisterView } from 'payload-view-counter/client'

assert.equal(typeof viewCounterPlugin, 'function')
assert.equal(typeof RegisterView, 'function')
const rsc = new URL(import.meta.resolve('payload-view-counter/rsc'))
await access(rsc)
await access(new URL('../components/viewCounter.css', rsc))
const packageRoot = new URL('./node_modules/payload-view-counter/', import.meta.url)
const manifest = JSON.parse(await readFile(new URL('package.json', packageRoot), 'utf8'))
assert.equal(manifest.types, './dist/index.d.ts')
await access(new URL(manifest.types, packageRoot))
EOF

# Build the actual Payload admin against the installed tarball.
cp -r "$root/dev/app" .
cp "$root/.github/scripts/packed-smoke/"{payload.config.ts,seed.ts,smoke.mjs} .
mkdir -p 'app/(payload)/smoke'
cp "$root/.github/scripts/packed-smoke/page.tsx" 'app/(payload)/smoke/'
cat > next.config.mjs <<'EOF'
import { fileURLToPath } from 'node:url'
import { withPayload } from '@payloadcms/next/withPayload'

export default withPayload({
  experimental: { cpus: 2 },
  outputFileTracingRoot: fileURLToPath(new URL('.', import.meta.url)),
  webpack(config) {
    config.resolve.alias['@payload-config'] = fileURLToPath(new URL('./payload.config.ts', import.meta.url))
    return config
  },
})
EOF
cat > tsconfig.json <<'EOF'
{
  "compilerOptions": {
    "module": "esnext",
    "moduleResolution": "bundler",
    "paths": { "@payload-config": ["./payload.config.ts"] },
    "skipLibCheck": true,
    "noEmit": true,
    "allowImportingTsExtensions": true
  }
}
EOF
PAYLOAD_CONFIG_PATH=./payload.config.ts ./node_modules/.bin/payload generate:importmap
PAYLOAD_CONFIG_PATH=./payload.config.ts ./node_modules/.bin/payload generate:types
cat >> check.mts <<'EOF'

// @ts-expect-error This slug is not in the consumer's generated Payload types.
export const invalidProps: RegisterViewProps = { collection: 'missing-collection', id: 1 }
EOF
node "$tsc" --ignoreConfig --module nodenext --noEmit --strict --skipLibCheck check.mts payload-types.ts
cat > styles.d.ts <<'EOF'
declare module '@payloadcms/next/css'
declare module '*.scss'
EOF
NODE_ENV=development node seed.ts
./node_modules/.bin/next build --webpack
if ! node -e 'process.exitCode = require("node:fs").existsSync(require("playwright").chromium.executablePath()) ? 0 : 1'; then
  ./node_modules/.bin/playwright install chromium
fi
node smoke.mjs
