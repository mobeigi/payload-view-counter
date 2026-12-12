import { randomInt, randomUUID } from 'node:crypto'
import { postgresAdapter } from '@payloadcms/db-postgres'
import { sql } from '@payloadcms/db-postgres/drizzle'
import type { CollectionConfig, Payload, Where } from 'payload'
import { buildConfig, getPayload, handleEndpoints } from 'payload'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'

import { counterURL } from '../src/counterURL.js'
import { MAX_VIEW_COUNT } from '../src/count.js'
import { getViewCount, getViewCounts, pruneViewCache, viewCounterPlugin } from '../src/index.js'
import type { ViewCounterChange, ViewCounterRequest } from '../src/index.js'

let payload: Payload
const origin = 'https://site.example.test'
const password = 'test-fixture-not-for-production'
const poolSize = 4
let token: string
const shouldRegisterView = vi.fn(async ({ req }: ViewCounterRequest) => !req.headers.has('x-skip-view'))
const afterViewRegistered = vi.fn()
const beforeManualCountUpdate = vi.fn(async ({ count }: ViewCounterChange) => count !== 13)
const afterManualCountUpdate = vi.fn()

const localizedAccess = (): Where => ({ title: { equals: 'Visible' } })
const projects: CollectionConfig = {
  slug: 'projects',
  fields: [{ name: 'title', type: 'text', required: true, localized: true }],
  access: { read: localizedAccess, update: localizedAccess },
  trash: true,
}
const disabled: CollectionConfig = { slug: 'disabled', endpoints: false, fields: [] }
const config = buildConfig({
  admin: { user: 'users' },
  cors: [origin],
  db: postgresAdapter({
    idType: 'uuid',
    pool: { connectionString: process.env.DATABASE_URL, max: poolSize, connectionTimeoutMillis: 3_000 },
  }),
  localization: { defaultLocale: 'en', locales: ['en', 'fr'] },
  collections: [
    { slug: 'users', auth: true, fields: [] },
    {
      slug: 'posts',
      access: {
        read: ({ req, isReadingStaticFile }) => isReadingStaticFile === false && (req.user ? true : { _status: { equals: 'published' } }),
        update: ({ data }) => data === undefined ? { _status: { equals: 'published' } } : false,
      },
      fields: [{ name: 'title', type: 'text', required: true }],
      versions: { drafts: true },
    },
    projects,
    disabled,
    { slug: 'numeric-ids', access: { read: () => true }, fields: [{ name: 'id', type: 'number', required: true }] },
    { slug: 'text-ids', access: { read: () => true }, fields: [{ name: 'id', type: 'text', required: true }] },
    {
      slug: 'virtual-access',
      access: { read: () => ({ postTitle: { equals: 'Public target' } }) },
      fields: [
        { name: 'post', type: 'relationship', relationTo: 'posts', required: true },
        { name: 'postTitle', type: 'text', virtual: 'post.title' },
      ],
    },
  ],
  plugins: [viewCounterPlugin({
    collections: {
      posts: {
        counters: [{}, { name: 'unique_views', dedupe: { windowMs: null } }],
        canEdit: ({ req }) => req.user?.collection === 'users',
        shouldRegisterView,
        afterViewRegistered,
        beforeManualCountUpdate,
        afterManualCountUpdate,
      },
      projects: {
        counters: [{ dedupe: { windowMs: 60_000 } }, { name: 'crawler_views', excludeCrawlers: false }],
        canEdit: ({ req }) => req.user?.collection === 'users',
      },
      disabled: { counters: [] },
      'numeric-ids': { canEdit: ({ req }) => req.user?.collection === 'users' },
      'text-ids': true,
      'virtual-access': true,
    },
    trustForwardedFor: true,
    pruneCron: false,
  })],
  secret: process.env.PAYLOAD_SECRET ?? 'local-template-only',
})

beforeAll(async () => {
  if (!process.env.DATABASE_URL) throw new Error('Set DATABASE_URL to a disposable PostgreSQL database')
  payload = await getPayload({ config })
  const email = `view-counter-${randomUUID()}@example.test`
  await payload.create({ collection: 'users', data: { email, password } })
  const login = await rest('/api/users/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password }),
  })
  expect(login.status).toBe(200)
  token = (await login.json()).token
  expect(token).toBeTruthy()
})

afterAll(async () => {
  await payload?.destroy()
})

function rest(path: string, init?: RequestInit) {
  return handleEndpoints({ config, request: new Request(`http://localhost${path}`, init) })
}

async function hit(
  collection: string,
  id: number | string,
  counter: string,
  options: {
    userAgent?: string
    skip?: boolean
    count?: number
    authorized?: boolean
    locale?: string
    origin?: string
    noIP?: boolean
    draft?: boolean
  } = {},
) {
  const method = options.count === undefined ? 'post' : 'patch'
  const url = new URL(counterURL('/api/', collection, id, counter, options.locale), 'http://localhost')
  if (options.draft) url.searchParams.set('draft', 'true')
  return rest(`${url.pathname}${url.search}`, {
    method: method.toUpperCase(),
    headers: {
      'user-agent': options.userAgent ?? 'Mozilla/5.0',
      ...(options.noIP ? {} : { 'x-forwarded-for': '192.0.2.40' }),
      ...(options.skip ? { 'x-skip-view': 'true' } : {}),
      ...(options.authorized ? { authorization: `JWT ${token}` } : {}),
      ...(options.origin ? { origin: options.origin } : {}),
      ...(method === 'patch' ? { 'Content-Type': 'application/json' } : {}),
    },
    body: method === 'patch' ? JSON.stringify({ count: options.count }) : undefined,
  })
}

test('keeps independent counters and does not let a publish or restore reset dedupe', async () => {
  const post = await payload.create({ collection: 'posts', data: { title: 'Tracked post', _status: 'published' } })
  expect(post).not.toHaveProperty('views')
  expect(await getViewCount(payload, { collection: 'posts', id: post.id })).toBe(0)
  const { docs: [version] } = await payload.findVersions({
    collection: 'posts', where: { parent: { equals: post.id } },
  })
  const requests = await Promise.all(Array.from({ length: 8 }, () => hit('posts', post.id, 'unique_views')))
  expect(requests.every((response) => response.status === 204)).toBe(true)
  await hit('posts', post.id, 'views')
  await hit('posts', post.id, 'views')
  await hit('posts', post.id, 'views', { userAgent: 'Googlebot/2.1' })

  await payload.update({ collection: 'posts', id: post.id, data: { title: 'Edit' } })
  await payload.restoreVersion({ collection: 'posts', id: version.id })
  await hit('posts', post.id, 'unique_views')
  await pruneViewCache(payload)
  await hit('posts', post.id, 'unique_views')
  expect(await getViewCount(payload, { collection: 'posts', id: post.id })).toBe(2)
  expect(await getViewCount(payload, { collection: 'posts', id: post.id, counter: 'unique_views' })).toBe(1)

  await payload.delete({ collection: 'posts', id: post.id })
  expect((await hit('posts', post.id, 'unique_views')).status).toBe(404)
  expect((await payload.count({
    collection: 'view-counter-cache',
    where: { targetCollection: { equals: 'posts' }, targetId: { equals: String(post.id) } },
  })).totalDocs).toBe(0)
  expect(await getViewCount(payload, { collection: 'posts', id: post.id })).toBe(0)
})

test('isolates collections and accepts visits after a finite window expires', async () => {
  const project = await payload.create({ collection: 'projects', data: { title: 'Visible' } })
  await hit('projects', project.id, 'views')
  await hit('projects', project.id, 'views')
  await hit('projects', project.id, 'crawler_views', { userAgent: 'Googlebot/2.1' })
  expect(await getViewCounts(payload, { collection: 'projects', ids: [project.id, '0'] })).toEqual(
    new Map([[String(project.id), 1], ['0', 0]]),
  )
  expect(await getViewCount(payload, { collection: 'projects', id: project.id, counter: 'crawler_views' })).toBe(1)

  const where = { targetCollection: { equals: 'projects' }, targetId: { equals: String(project.id) } }
  await payload.update({ collection: 'view-counter-cache', where, data: { expiresAt: new Date(0).toISOString() } })
  await hit('projects', project.id, 'views')
  expect(await getViewCount(payload, { collection: 'projects', id: project.id })).toBe(2)
  await payload.update({ collection: 'view-counter-cache', where, data: { expiresAt: new Date(0).toISOString() } })
  expect(await pruneViewCache(payload)).toBeGreaterThan(0)
  await payload.delete({ collection: 'projects', id: project.id })
})

test('calls the registration and correction hooks for their own events', async () => {
  vi.clearAllMocks()
  const post = await payload.create({ collection: 'posts', data: { title: 'Hook test', _status: 'published' } })
  const location = { collection: 'posts' as const, id: post.id, counter: 'unique_views' }

  await hit('posts', post.id, 'unique_views', { skip: true })
  expect(await getViewCount(payload, location)).toBe(0)
  await hit('posts', post.id, 'unique_views')
  await hit('posts', post.id, 'unique_views')
  expect(shouldRegisterView).toHaveBeenCalledTimes(3)
  expect(afterViewRegistered).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ ...location, count: 1 }))
  expect(beforeManualCountUpdate).not.toHaveBeenCalled()
  expect(afterManualCountUpdate).not.toHaveBeenCalled()

  expect((await hit('posts', post.id, 'unique_views', { count: 13, authorized: true })).status).toBe(422)
  expect(await getViewCount(payload, location)).toBe(1)
  const result = await hit('posts', post.id, 'unique_views', { count: 42, authorized: true })
  expect(await result.json()).toEqual({ count: 42 })
  expect(await getViewCount(payload, location)).toBe(42)
  expect(beforeManualCountUpdate).toHaveBeenCalledTimes(2)
  expect(afterManualCountUpdate).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ ...location, count: 42 }))
  expect(afterViewRegistered).toHaveBeenCalledTimes(1)
})

test('keeps disabled REST routes disabled and rejects enabling counters on them', async () => {
  expect((await rest('/api/disabled')).status).toBe(501)
  expect((await hit('disabled', randomUUID(), 'views')).status).toBe(501)
  const plugin = viewCounterPlugin({ collections: { disabled: true } })
  expect(() => plugin({ db: postgresAdapter({ pool: {} }), collections: [disabled], secret: 'fixture' }))
    .toThrow('Cannot track disabled: its Payload REST endpoints are disabled')
})

test('only exposes counter columns that are included in the host list settings', async () => {
  const slug = 'posts'
  const plugin = viewCounterPlugin({ collections: { [slug]: true } })
  const fields = [{ name: 'title', type: 'text' }] satisfies CollectionConfig['fields']
  const db = postgresAdapter({ pool: {} })
  const automatic = await plugin({ db, collections: [{ slug, fields }], secret: 'fixture' })
  const explicit = await plugin({
    db, collections: [{ slug, fields, admin: { defaultColumns: ['title', 'viewsLive'] } }], secret: 'fixture',
  })
  expect(automatic.collections?.[0].admin?.defaultColumns).toBeUndefined()
  expect(automatic.collections?.[0].fields).toContainEqual(expect.objectContaining({
    name: 'viewsLive', admin: expect.objectContaining({ disableListColumn: true }),
  }))
  expect(explicit.collections?.[0].admin?.defaultColumns).toEqual(['title', 'viewsLive'])
  expect(explicit.collections?.[0].fields).toContainEqual(expect.objectContaining({
    name: 'viewsLive', admin: expect.objectContaining({ disableListColumn: false }),
  }))
})

test('requires a trusted IP source only for counters with dedupe', async () => {
  const plugin = viewCounterPlugin({ collections: { projects: { counters: [{ dedupe: {} }] } } })
  expect(() => plugin({ db: postgresAdapter({ pool: {} }), collections: [projects], secret: 'fixture' }))
    .toThrow('requires resolveClientIP or trustForwardedFor')
  const post = await payload.create({ collection: 'posts', data: { title: 'No proxy', _status: 'published' } })
  expect((await hit('posts', post.id, 'views', { noIP: true })).status).toBe(204)
  expect((await hit('posts', post.id, 'unique_views', { noIP: true })).status).toBe(400)
})

test('honors localized access, authentication, and the configured public CORS origin', async () => {
  const project = await payload.create({ collection: 'projects', data: { title: 'Hidden' }, locale: 'en' })
  await payload.update({ collection: 'projects', id: project.id, data: { title: 'Visible' }, locale: 'fr' })
  expect((await hit('projects', project.id, 'views')).status).toBe(404)
  const registration = await hit('projects', project.id, 'views', { locale: 'fr', origin })
  expect(registration.status).toBe(204)
  expect(registration.headers.get('Access-Control-Allow-Origin')).toBe(origin)
  expect((await hit('projects', project.id, 'views', { count: 10, locale: 'fr' })).status).toBe(401)
  expect((await hit('projects', project.id, 'views', { count: 10, authorized: true })).status).toBe(404)
  expect((await hit('projects', project.id, 'views', { count: 10, authorized: true, locale: 'fr' })).status).toBe(200)
  expect(await getViewCount(payload, { collection: 'projects', id: project.id })).toBe(10)
})

test('uses the stored row for access even when the request asks for a draft', async () => {
  const draft = await payload.create({ collection: 'posts', draft: true, data: { title: 'Unpublished' } })
  expect((await hit('posts', draft.id, 'views', { draft: true })).status).toBe(404)
  expect((await hit('posts', draft.id, 'views', { count: 5, authorized: true, draft: true })).status).toBe(404)
  const post = await payload.create({ collection: 'posts', data: { title: 'Published', _status: 'published' } })
  await payload.update({ collection: 'posts', id: post.id, draft: true, data: { title: 'Draft title' } })
  expect((await hit('posts', post.id, 'views', { draft: true })).status).toBe(204)
  expect((await hit('posts', post.id, 'views', { count: 2, authorized: true, draft: true })).status).toBe(200)
})

test('does not register or correct counts for documents in Trash', async () => {
  const project = await payload.create({ collection: 'projects', data: { title: 'Visible' } })
  await payload.update({ collection: 'projects', id: project.id, data: { deletedAt: new Date().toISOString() } })
  expect((await hit('projects', project.id, 'views')).status).toBe(404)
  expect((await hit('projects', project.id, 'views', { count: 2, authorized: true })).status).toBe(404)
  expect(await getViewCount(payload, { collection: 'projects', id: project.id })).toBe(0)
})

async function withAvailableConnections<T>(available: number, run: () => Promise<T>) {
  const pool = payload.db.pool
  const checkedOut = pool.totalCount - pool.idleCount
  const held: Array<() => void> = []
  try {
    // Some adapter versions keep a connection checked out.
    for (let index = checkedOut; index < poolSize - available; index++) {
      const client = await pool.connect()
      held.push(() => client.release())
    }
    return await run()
  } finally {
    for (const release of held) release()
  }
}

test('before-hooks can call the Local API without req when only one connection is available', async () => {
  const post = await payload.create({ collection: 'posts', data: { title: 'Hook connection', _status: 'published' } })
  const readWithoutReq = async () => {
    const document = await payload.findByID({ collection: 'posts', id: post.id })
    return document.id === post.id
  }
  await withAvailableConnections(1, async () => {
    shouldRegisterView.mockImplementationOnce(readWithoutReq)
    expect((await hit('posts', post.id, 'views')).status).toBe(204)
    beforeManualCountUpdate.mockImplementationOnce(readWithoutReq)
    expect((await hit('posts', post.id, 'views', { count: 5, authorized: true })).status).toBe(200)
  })
  expect(await getViewCount(payload, { collection: 'posts', id: post.id })).toBe(5)
})

test.each(['registration', 'correction'])('rechecks access after a %s hook changes the stored row', async (operation) => {
  const post = await payload.create({ collection: 'posts', data: { title: 'About to be unpublished', _status: 'published' } })
  const unpublish = async () => {
    await payload.update({ collection: 'posts', id: post.id, data: { _status: 'draft' } })
    return true
  }
  const correction = operation === 'correction'
  const hook = correction ? beforeManualCountUpdate : shouldRegisterView
  hook.mockImplementationOnce(unpublish)
  const response = await hit('posts', post.id, 'views', correction ? { count: 5, authorized: true } : {})
  expect(response.status).toBe(404)
  expect(await getViewCount(payload, { collection: 'posts', id: post.id })).toBe(0)
})

test('accepts custom numeric IDs and encoded text IDs through REST', async () => {
  const numeric = await payload.create({ collection: 'numeric-ids', data: { id: -randomInt(1, 2 ** 46) - 0.5 } })
  expect((await hit('numeric-ids', numeric.id, 'views')).status).toBe(204)
  expect((await hit('numeric-ids', numeric.id, 'views', { count: 3, authorized: true })).status).toBe(200)
  expect(await getViewCount(payload, { collection: 'numeric-ids', id: numeric.id })).toBe(3)

  const textID = `A/b ? ${randomUUID()}`
  const text = await payload.create({ collection: 'text-ids', data: { id: textID } })
  expect((await hit('text-ids', text.id, 'views')).status).toBe(204)
  expect((await hit('text-ids', textID.toLowerCase(), 'views')).status).toBe(404)
  expect((await hit('text-ids', text.id, 'views', { count: 9, authorized: true })).status).toBe(403)
  expect(await getViewCount(payload, { collection: 'text-ids', id: text.id })).toBe(1)
})

test('evaluates virtual relationship access predicates like a native read', async () => {
  const publicPost = await payload.create({ collection: 'posts', data: { title: 'Public target', _status: 'published' } })
  const privatePost = await payload.create({ collection: 'posts', data: { title: 'Other target', _status: 'published' } })
  for (const [post, status] of [[publicPost, 204], [privatePost, 404]] as const) {
    const doc = await payload.create({ collection: 'virtual-access', data: { post: post.id } })
    expect((await rest(`/api/virtual-access/${doc.id}`)).status).toBe(status === 204 ? 200 : 404)
    expect((await hit('virtual-access', doc.id, 'views')).status).toBe(status)
  }
})

test('reads and cleans up native UUIDs regardless of letter case', async () => {
  const post = await payload.create({ collection: 'posts', data: { title: 'UUID case', _status: 'published' } })
  const upper = String(post.id).toUpperCase()
  const location = { collection: 'posts' as const, counter: 'unique_views' }
  expect((await hit('posts', upper, 'unique_views')).status).toBe(204)
  expect(await getViewCount(payload, { ...location, id: upper })).toBe(1)
  expect((await getViewCounts(payload, { ...location, ids: [upper, post.id] })).get(upper)).toBe(1)
  expect((await rest(`/api/posts/${upper}`, { method: 'DELETE', headers: { authorization: `JWT ${token}` } })).status).toBe(200)
  expect(await getViewCount(payload, { ...location, id: post.id })).toBe(0)
  expect((await payload.count({
    collection: 'view-counter-cache', where: { targetId: { equals: post.id } },
  })).totalDocs).toBe(0)
})

test('a maxed-out counter does not consume a dedupe entry or fire its after-hook', async () => {
  const post = await payload.create({ collection: 'posts', data: { title: 'Count limit', _status: 'published' } })
  const location = { collection: 'posts' as const, id: post.id, counter: 'unique_views' }
  const correct = (count: number) => hit('posts', post.id, 'unique_views', { count, authorized: true })
  expect((await correct(MAX_VIEW_COUNT)).status).toBe(200)
  expect((await correct(MAX_VIEW_COUNT + 1)).status).toBe(400)
  afterViewRegistered.mockClear()
  expect((await hit('posts', post.id, 'unique_views')).status).toBe(204)
  expect(await getViewCount(payload, location)).toBe(MAX_VIEW_COUNT)
  expect(afterViewRegistered).not.toHaveBeenCalled()
  expect((await correct(MAX_VIEW_COUNT - 1)).status).toBe(200)
  expect((await hit('posts', post.id, 'unique_views')).status).toBe(204)
  expect(await getViewCount(payload, location)).toBe(MAX_VIEW_COUNT)
  expect(afterViewRegistered).toHaveBeenCalledTimes(1)
})

test('failed transaction startup or COMMIT never reports success or runs after-hooks', async () => {
  const post = await payload.create({ collection: 'posts', data: { title: 'Transaction failure', _status: 'published' } })
  const location = { collection: 'posts' as const, id: post.id }
  expect((await hit('posts', post.id, 'views', { count: 136, authorized: true })).status).toBe(200)
  afterViewRegistered.mockClear()
  afterManualCountUpdate.mockClear()
  await withAvailableConnections(0, async () => {
    expect((await hit('posts', post.id, 'views')).status).toBe(500)
  })

  // A deferred trigger rejects the COMMIT after the counter SQL returns.
  await payload.db.drizzle.execute(sql`
    CREATE FUNCTION reject_test_view_count() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'Test commit failure'; END; $$;
    CREATE CONSTRAINT TRIGGER reject_test_view_count
      AFTER INSERT OR UPDATE ON view_counter_totals DEFERRABLE INITIALLY DEFERRED
      FOR EACH ROW WHEN (NEW.total = 137) EXECUTE FUNCTION reject_test_view_count();
  `)
  try {
    expect((await hit('posts', post.id, 'views')).status).toBe(500)
    expect((await hit('posts', post.id, 'views', { count: 137, authorized: true })).status).toBe(500)
  } finally {
    await payload.db.drizzle.execute(sql`
      DROP TRIGGER reject_test_view_count ON view_counter_totals;
      DROP FUNCTION reject_test_view_count();
    `)
  }
  expect(await getViewCount(payload, location)).toBe(136)
  expect(afterViewRegistered).not.toHaveBeenCalled()
  expect(afterManualCountUpdate).not.toHaveBeenCalled()
})

test('rejects exact endpoint and flattened field collisions and builds fresh storage configs', async () => {
  const plugin = viewCounterPlugin({ collections: { posts: true } })
  const config = { db: postgresAdapter({ pool: {} }), secret: 'fixture' }
  expect(() => plugin({ ...config, collections: [{
    slug: 'posts', fields: [], endpoints: [{ method: 'post', path: '/:id/view-counter/:counter', handler: () => new Response() }],
  }] })).toThrow('conflicts with the view counter')
  expect(() => plugin({ ...config, collections: [{
    slug: 'posts', fields: [{ type: 'row', fields: [{ name: 'viewsLive', type: 'text' }] }],
  }] })).toThrow('Field posts.viewsLive conflicts')
  const input = { ...config, collections: [{ slug: 'posts', fields: [] }] }
  const first = await plugin(input)
  const second = await plugin(input)
  for (const index of [1, 2]) {
    expect(first.collections?.[index]).not.toBe(second.collections?.[index])
    expect(first.collections?.[index].admin).not.toBe(second.collections?.[index].admin)
    expect(first.collections?.[index].indexes).not.toBe(second.collections?.[index].indexes)
  }
})
