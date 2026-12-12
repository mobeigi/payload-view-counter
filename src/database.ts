import { randomUUID } from 'node:crypto'
import type { PostgresAdapter } from '@payloadcms/db-postgres'
import { getTableColumns, is, sql } from '@payloadcms/db-postgres/drizzle'
import { PgTable } from '@payloadcms/db-postgres/drizzle/pg-core'
import type { CollectionSlug, Payload, PayloadRequest, Where } from 'payload'
import toSnakeCase from 'to-snake-case'

import { MAX_VIEW_COUNT } from './count.js'

export const cacheSlug = 'view-counter-cache'
export const totalsSlug = 'view-counter-totals'

type CounterDatabase = Pick<PostgresAdapter, 'drizzle' | 'tableNameMap' | 'tables'>
export type CounterTransaction = Pick<CounterDatabase['drizzle'], 'execute'>

export class CounterAtLimit extends Error {}

type CounterLocation = {
  collection: CollectionSlug
  counter?: string
}

function postgres(payload: Payload): CounterDatabase {
  if (payload.db.name !== 'postgres') {
    throw new Error('payload-view-counter requires @payloadcms/db-postgres')
  }
  return payload.db
}

function tableFor(db: CounterDatabase, collection: string) {
  const name = db.tableNameMap.get(toSnakeCase(collection))
  const table: unknown = name ? db.tables[name] : undefined
  if (!is(table, PgTable)) {
    throw new Error(`Missing PostgreSQL table for ${collection}`)
  }
  return table
}

function usesNativeUUID(payload: Payload, collection: CollectionSlug) {
  return !payload.collections[collection]?.customIDType && payload.db.idType?.startsWith('uuid')
}

export function counterDocumentKey(payload: Payload, collection: CollectionSlug, id: number | string) {
  const key = String(id)
  return usesNativeUUID(payload, collection) ? key.toLowerCase() : key
}

export function parseCounterID(payload: Payload, collection: CollectionSlug, value: unknown) {
  if (typeof value !== 'string' || !value) return null
  const customType = payload.collections[collection].customIDType
  if ((customType ?? payload.db.defaultIDType) === 'number') {
    if (!value.trim()) return null
    const id = Number(value)
    if (!Number.isFinite(id)) return null
    if (customType === 'number') return id
    return Number.isInteger(id) && id >= -2_147_483_648 && id <= 2_147_483_647 ? id : null
  }
  if (usesNativeUUID(payload, collection) && !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(value)) {
    return null
  }
  return counterDocumentKey(payload, collection, value)
}

/** Read one counter on the server. A document without a totals row has zero views. */
export async function getViewCount(
  payload: Payload,
  { id, ...location }: CounterLocation & { id: number | string },
): Promise<number> {
  const counts = await getViewCounts(payload, { ...location, ids: [id] })
  return counts.get(String(id)) ?? 0
}

/** Read a counter for a list of documents in one query. Map keys are string IDs. */
export async function getViewCounts(
  payload: Payload,
  { collection, counter = 'views', ids }: CounterLocation & { ids: readonly (number | string)[] },
): Promise<Map<string, number>> {
  const keys = new Map(ids.map((id) => [String(id), counterDocumentKey(payload, collection, id)]))
  if (!keys.size) return new Map()

  const db = postgres(payload)
  const totals = tableFor(db, totalsSlug)
  const result = await db.drizzle.execute<{ id: string; count: number }>(sql`
    SELECT target_id AS id, total::double precision AS count
    FROM ${totals}
    WHERE target_collection = ${collection} AND counter_name = ${counter}
      AND target_id = ANY(${sql.param([...new Set(keys.values())])}::text[])
  `)
  const totalsByKey = new Map(result.rows.map(({ id, count }) => [id, count]))
  return new Map([...keys].map(([id, key]) => [id, totalsByKey.get(key) ?? 0]))
}

export async function withCounterTransaction<T>(
  req: PayloadRequest,
  write: (transaction: CounterTransaction) => Promise<T>,
): Promise<T> {
  const { drizzle } = postgres(req.payload)
  const sessions = req.payload.db.sessions
  if (!sessions) throw new Error('payload-view-counter requires PostgreSQL transaction sessions')
  const previousTransaction = req.transactionID

  // Own the Drizzle transaction so older Payload adapters cannot swallow COMMIT
  // errors. Register it so Payload operations using req read from the same primary.
  return drizzle.transaction(async (transaction) => {
    const id = randomUUID()
    let ended = false
    const endSession = async () => { ended = true }
    sessions[id] = { db: transaction, reject: endSession, resolve: endSession }
    req.transactionID = id
    try {
      const result = await write(transaction)
      if (ended || sessions[id]?.db !== transaction) throw new Error('The view counter transaction was ended by a Payload operation')
      return result
    } finally {
      delete sessions[id]
      req.transactionID = previousTransaction
    }
  }, { isolationLevel: 'read committed' })
}

// Block changes to the stored document while allowing concurrent counter requests.
export async function lockTarget(transaction: CounterTransaction, payload: Payload, collection: CollectionSlug, id: number | string) {
  const table = tableFor(postgres(payload), collection)
  const idColumn = getTableColumns(table).id
  const result = await transaction.execute(sql`
    SELECT ${idColumn} FROM ${table} WHERE ${idColumn} = ${id} FOR SHARE
  `)
  return result.rows.length > 0
}

export async function setCount(transaction: CounterTransaction, payload: Payload, collection: CollectionSlug, id: number | string, counter: string, count: number) {
  const db = postgres(payload)
  const totals = tableFor(db, totalsSlug)
  const result = await transaction.execute<{ count: number }>(sql`
    INSERT INTO ${totals} (target_collection, target_id, counter_name, total)
    VALUES (${collection}, ${counterDocumentKey(payload, collection, id)}, ${counter}, ${count})
    ON CONFLICT (target_collection, target_id, counter_name)
    DO UPDATE SET total = EXCLUDED.total
    RETURNING total::double precision AS count
  `)
  return result.rows[0]?.count ?? null
}

export async function incrementCount({
  transaction,
  payload,
  collection,
  id,
  counter,
  visitor,
}: {
  transaction: CounterTransaction
  payload: Payload
  collection: CollectionSlug
  id: number | string
  counter: string
  visitor: null | { key: string; windowMs: number | null }
}) {
  const db = postgres(payload)
  const totals = tableFor(db, totalsSlug)
  const targetId = counterDocumentKey(payload, collection, id)
  const expires = visitor?.windowMs == null
    ? sql`NULL`
    : sql`statement_timestamp() + (${visitor.windowMs}::double precision * interval '1 millisecond')`
  const accepted = visitor
    ? sql`INSERT INTO ${tableFor(db, cacheSlug)} AS cache
        (target_collection, target_id, counter_name, visitor_key, expires_at)
      VALUES (${collection}, ${targetId}, ${counter}, ${visitor.key}, ${expires})
      ON CONFLICT (target_collection, target_id, counter_name, visitor_key)
      DO UPDATE SET expires_at = EXCLUDED.expires_at
        WHERE cache.expires_at <= statement_timestamp()
      RETURNING 1`
    : sql`SELECT 1`

  // The unique cache key arbitrates duplicates; cache and total commit together.
  const result = await transaction.execute<{ accepted: boolean; count: number | null }>(sql`
    WITH accepted AS (${accepted}), incremented AS (
      INSERT INTO ${totals} AS counts (target_collection, target_id, counter_name, total)
      SELECT ${collection}, ${targetId}, ${counter}, 1 FROM accepted
      ON CONFLICT (target_collection, target_id, counter_name)
      DO UPDATE SET total = counts.total + 1 WHERE counts.total < ${MAX_VIEW_COUNT}
      RETURNING total::double precision AS count
    )
    SELECT EXISTS (SELECT 1 FROM accepted) AS accepted, (SELECT count FROM incremented) AS count
  `)
  const { accepted: eligible, count } = result.rows[0]
  // Roll back the cache claim as well if the total cannot be incremented.
  if (eligible && count === null && visitor) throw new CounterAtLimit()
  return count
}

/** Remove expired cache rows in batches. Indefinite entries have no expiry. */
export async function pruneViewCache(payload: Payload): Promise<number> {
  const db = postgres(payload)
  const cache = tableFor(db, cacheSlug)
  const batchSize = 1_000
  const cutoff = new Date().toISOString()
  let removed = 0
  let batch: number
  do {
    const result = await db.drizzle.execute(sql`
      WITH expired AS (
        SELECT id FROM ${cache} WHERE expires_at <= ${cutoff}
        ORDER BY expires_at LIMIT ${batchSize} FOR UPDATE SKIP LOCKED
      )
      DELETE FROM ${cache} AS cache USING expired WHERE cache.id = expired.id
    `)
    batch = result.rowCount ?? 0
    removed += batch
  } while (batch === batchSize)
  return removed
}

export async function findAccessibleID(req: PayloadRequest, collection: CollectionSlug, id: number | string, access: boolean | Where) {
  if (!access) return null
  const conditions: Where[] = [{ id: { equals: id } }]
  const config = req.payload.collections[collection].config
  if (typeof access === 'object') conditions.push(normalizeAccessWhere(req.payload, config.flattenedFields, access))
  if ('trash' in config && config.trash === true) conditions.push({ deletedAt: { exists: false } })
  const doc = await req.payload.db.findOne<{ id: number | string }>({
    collection,
    locale: req.locale ?? undefined,
    where: { and: conditions },
    select: { id: true },
    req,
  })
  return doc?.id ?? null
}

// Match Payload's virtual relationship path normalization without running
// document read hooks while the counter transaction holds a row lock.
function normalizeAccessWhere(payload: Payload, fields: Payload['collections'][CollectionSlug]['config']['flattenedFields'], where: Where): Where {
  const entries = Object.entries(where).map(([key, value]) => {
    if (['and', 'or'].includes(key.toLowerCase()) && Array.isArray(value)) {
      return [key, value.map((clause) => normalizeAccessWhere(payload, fields, clause))] as const
    }
    const segments = key.split('.')
    let currentFields = fields
    for (const [index, segment] of segments.entries()) {
      const field = currentFields.find(({ name }) => name === segment)
      if (!field) break
      if ('virtual' in field && typeof field.virtual === 'string' && field.virtual) segments[index] = field.virtual
      if ('flattenedFields' in field) currentFields = field.flattenedFields
      if ((field.type === 'relationship' || field.type === 'upload') && typeof field.relationTo === 'string') {
        currentFields = payload.collections[field.relationTo]?.config.flattenedFields ?? currentFields
      }
    }
    return [segments.join('.'), value] as const
  })
  const normalized: Where = Object.fromEntries(entries)
  // A virtual path and its real path can both appear in the same rule.
  return Object.keys(normalized).length === entries.length
    ? normalized
    : { and: entries.map(([key, value]) => ({ [key]: value })) }
}
