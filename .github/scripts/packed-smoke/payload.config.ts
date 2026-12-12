import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { postgresAdapter } from '@payloadcms/db-postgres'
import { buildConfig } from 'payload'
import { viewCounterPlugin } from 'payload-view-counter'

const root = path.dirname(fileURLToPath(import.meta.url))

export default buildConfig({
  admin: {
    user: 'users',
    importMap: { baseDir: root, importMapFile: path.join(root, 'app/(payload)/admin/importMap.js') },
  },
  collections: [
    { slug: 'users', auth: true, fields: [] },
    {
      slug: 'posts',
      access: { read: () => true },
      fields: [{ name: 'id', type: 'text', required: true }, { name: 'title', type: 'text', required: true }],
    },
    { slug: 'serials', access: { read: () => true }, fields: [] },
  ],
  db: postgresAdapter({
    allowIDOnCreate: true,
    pool: { connectionString: process.env.DATABASE_URL },
    schemaName: process.env.SMOKE_SCHEMA,
  }),
  plugins: [viewCounterPlugin({
    collections: { posts: { canEdit: ({ req }) => req.user?.email === 'editor@example.test' }, serials: true },
    pruneCron: false,
  })],
  secret: process.env.PAYLOAD_SECRET ?? 'packed-smoke-only',
})
