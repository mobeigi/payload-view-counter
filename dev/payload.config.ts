import { postgresAdapter } from '@payloadcms/db-postgres'
import path from 'node:path'
import { buildConfig } from 'payload'
import { viewCounterPlugin } from 'payload-view-counter'
import type { CollectionOptions } from 'payload-view-counter'
import { fileURLToPath } from 'node:url'

const dirname = path.dirname(fileURLToPath(import.meta.url))

export const buildDemoConfig = (postOptions: CollectionOptions = {}) => buildConfig({
  admin: {
    user: 'users',
    importMap: {
      baseDir: dirname,
      importMapFile: path.resolve(dirname, 'app/(payload)/admin/importMap.js'),
    },
  },
  collections: [
    { slug: 'users', auth: true, fields: [] },
    {
      slug: 'posts',
      access: { read: ({ req }) => req.user ? true : { _status: { equals: 'published' } } },
      fields: [{ name: 'title', type: 'text', required: true }],
      versions: { drafts: true },
    },
    {
      slug: 'projects',
      access: { read: () => true },
      fields: [{ name: 'title', type: 'text', required: true }],
    },
  ],
  db: postgresAdapter({ pool: { connectionString: process.env.DATABASE_URL } }),
  plugins: [
    viewCounterPlugin({
      collections: {
        posts: {
          counters: [{ dedupe: false }, { name: 'unique_views', dedupe: { windowMs: null } }],
          canEdit: ({ req }) => req.user?.collection === 'users',
          ...postOptions,
        },
        projects: {
          counters: [
            { dedupe: { windowMs: 60_000 } },
            { name: 'crawler_views', dedupe: false, excludeCrawlers: false },
          ],
        },
      },
      // Only for the local demo. In production, set this behind a trusted proxy.
      trustForwardedFor: true,
    }),
  ],
  secret: process.env.PAYLOAD_SECRET ?? 'local-template-only',
  typescript: { outputFile: path.resolve(dirname, 'payload-types.ts') },
})

export default buildDemoConfig()
