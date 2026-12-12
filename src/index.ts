import { Cron } from 'croner'
import type { CollectionConfig, CollectionSlug, Plugin, UIField } from 'payload'
import { flattenTopLevelFields } from 'payload/shared'
import toSnakeCase from 'to-snake-case'

import { cacheSlug, counterDocumentKey, pruneViewCache, totalsSlug } from './database.js'
import { counterPath, endpointsFor } from './endpoints.js'
import type { CollectionOptions, Counter, CounterOptions, ViewCounterOptions } from './types.js'

export { getViewCount, getViewCounts, pruneViewCache } from './database.js'
export type { CollectionOptions, CounterOptions, ViewCounterChange, ViewCounterOptions, ViewCounterRequest } from './types.js'

const DAY_MS = 24 * 60 * 60 * 1000
const privateCollection = () => ({
  admin: { hidden: true },
  access: { create: () => false, read: () => false, update: () => false, delete: () => false },
  lockDocuments: false,
  timestamps: false,
} satisfies Pick<CollectionConfig, 'admin' | 'access' | 'lockDocuments' | 'timestamps'>)

const targetFields = ['targetCollection', 'targetId', 'counterName']
const targetAddressFields = () =>
  targetFields.map((name) => ({ name, type: 'text' as const, required: true }))

const privateCache = (): CollectionConfig => ({
  ...privateCollection(),
  slug: cacheSlug,
  indexes: [{ fields: [...targetFields, 'visitorKey'], unique: true }],
  fields: [
    ...targetAddressFields(),
    { name: 'visitorKey', type: 'text', required: true },
    { name: 'expiresAt', type: 'date', index: true },
  ],
})

const privateTotals = (): CollectionConfig => ({
  ...privateCollection(),
  slug: totalsSlug,
  indexes: [{ fields: [...targetFields], unique: true }],
  fields: [
    ...targetAddressFields(),
    { name: 'total', type: 'number', required: true, min: 0, defaultValue: 0 },
  ],
})

function normalizeCounter({ name = 'views', label, excludeCrawlers = true, dedupe }: CounterOptions): Counter {
  if (!/^[a-z][a-zA-Z0-9_]*$/.test(name)) {
    throw new Error(`Invalid view counter name: ${name}`)
  }
  const windowMs = dedupe && dedupe.windowMs !== undefined ? dedupe.windowMs : DAY_MS
  if (windowMs !== null && (!Number.isSafeInteger(windowMs) || windowMs <= 0)) {
    throw new Error(`Invalid dedupe window for ${name}`)
  }
  const words = toSnakeCase(name).replaceAll('_', ' ')
  return {
    name,
    label: label ?? (words.charAt(0).toUpperCase() + words.slice(1)),
    excludeCrawlers,
    dedupe: dedupe ? { windowMs } : false,
  }
}

function adminCounterField(counter: Counter, collection: CollectionConfig): UIField {
  const name = `${counter.name}Live`
  return {
    name,
    type: 'ui',
    label: counter.label,
    admin: {
      position: 'sidebar',
      disableListColumn: !collection.admin?.defaultColumns?.includes(name),
      components: {
        Cell: 'payload-view-counter/rsc#LiveCountCell',
        Field: 'payload-view-counter/rsc#LiveCountField',
      },
      custom: { viewCounter: counter.name },
    },
  }
}

function configureCollection(
  collection: CollectionConfig,
  options: CollectionOptions,
  resolveClientIP: ViewCounterOptions['resolveClientIP'],
): CollectionConfig {
  const counters = new Map<string, Counter>()
  const fields = [...collection.fields]
  const settings = options.counters ?? [{}]
  if (!settings.length) return collection
  if (collection.endpoints === false) {
    throw new Error(`Cannot track ${collection.slug}: its Payload REST endpoints are disabled`)
  }
  const conflictingEndpoint = collection.endpoints?.find(({ path, method }) =>
    path === counterPath && (method === 'post' || method === 'patch'),
  )
  if (conflictingEndpoint) {
    throw new Error(`Endpoint ${conflictingEndpoint.method.toUpperCase()} ${collection.slug}${counterPath} conflicts with the view counter`)
  }
  const names = new Set(flattenTopLevelFields(fields, true).map(({ name }) => name))

  for (const setting of settings) {
    const counter = normalizeCounter(setting)
    if (counters.has(counter.name)) throw new Error(`Duplicate counter ${collection.slug}.${counter.name}`)
    counters.set(counter.name, counter)
    if (counter.dedupe && !resolveClientIP) {
      throw new Error(`IP deduplication for ${collection.slug}.${counter.name} requires resolveClientIP or trustForwardedFor: true`)
    }

    const adminField = adminCounterField(counter, collection)
    if (names.has(adminField.name)) {
      throw new Error(`Field ${collection.slug}.${adminField.name} conflicts with the view counter`)
    }
    names.add(adminField.name)
    fields.push(adminField)
  }

  return {
    ...collection,
    custom: { ...collection.custom, viewCounterCanEdit: options.canEdit },
    fields,
    endpoints: [
      ...(collection.endpoints ?? []),
      ...endpointsFor(collection.slug as CollectionSlug, counters, options, resolveClientIP),
    ],
    hooks: {
      ...collection.hooks,
      afterDelete: [
        ...(collection.hooks?.afterDelete ?? []),
        async ({ id, req }) => {
          const where = {
            targetCollection: { equals: collection.slug },
            targetId: { equals: counterDocumentKey(req.payload, collection.slug as CollectionSlug, id) },
          }
          await req.payload.db.deleteMany({ collection: cacheSlug, req, where })
          await req.payload.db.deleteMany({ collection: totalsSlug, req, where })
        },
      ],
    },
  }
}

export const viewCounterPlugin = (options: ViewCounterOptions): Plugin => (config) => {
  if (options.enabled === false || !Object.keys(options.collections).length) return config
  if (config.db?.name !== 'postgres') {
    throw new Error('payload-view-counter requires @payloadcms/db-postgres')
  }
  const collections = config.collections ?? []
  const slugs = new Set(collections.map(({ slug }) => slug))
  for (const slug of [cacheSlug, totalsSlug]) {
    if (slugs.has(slug)) throw new Error(`Collection slug ${slug} is reserved by payload-view-counter`)
  }
  for (const slug of Object.keys(options.collections)) {
    if (!slugs.has(slug)) throw new Error(`Unknown view counter collection: ${slug}`)
  }
  const resolveClientIP = options.resolveClientIP ?? (options.trustForwardedFor === true
    ? ({ headers }) => headers.get('x-forwarded-for')?.split(',').at(-1)
    : undefined) satisfies ViewCounterOptions['resolveClientIP']
  return {
    ...config,
    collections: [
      ...collections.map((collection) => {
        const target = options.collections[collection.slug as CollectionSlug]
        return target ? configureCollection(collection, target === true ? {} : target, resolveClientIP) : collection
      }),
      privateCache(),
      privateTotals(),
    ],
    onInit: options.pruneCron === false ? config.onInit : async (payload) => {
      await config.onInit?.(payload)
      // Payload calls stop() on shutdown; its Croner version can differ from ours.
      const crons: { stop(): void }[] = payload.crons
      crons.push(new Cron('*/5 * * * *', { protect: true, unref: true }, async () => {
        try {
          await pruneViewCache(payload)
        } catch (error) {
          payload.logger.error({ err: error, msg: 'Could not prune the view counter cache' })
        }
      }))
    },
  }
}
