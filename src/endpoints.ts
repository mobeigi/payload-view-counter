import { createHmac } from 'node:crypto'
import { isIP } from 'node:net'
import crawlerAgents from 'crawler-user-agents'
import type { CollectionSlug, Endpoint } from 'payload'

import { authorizeCounter } from './access.js'
import { MAX_VIEW_COUNT } from './count.js'
import { CounterAtLimit, incrementCount, lockTarget, parseCounterID, setCount, withCounterTransaction } from './database.js'
import type { CounterTransaction } from './database.js'
import type { CollectionOptions, Counter, ViewCounterChange, ViewCounterOptions, ViewCounterRequest } from './types.js'

const botPatterns = crawlerAgents.map(({ pattern }) => new RegExp(pattern, 'i'))
const noContent = () => new Response(null, { status: 204 })
const notFound = () => Response.json({ error: 'Document not found.' }, { status: 404 })
const forbidden = () => Response.json({ error: 'You do not have permission to edit this counter.' }, { status: 403 })

async function authorizedTarget(
  target: ViewCounterRequest,
  operation: 'read' | 'update',
  canEdit?: CollectionOptions['canEdit'],
): Promise<ViewCounterRequest | Response> {
  const result = await authorizeCounter(target, operation, canEdit)
  if (result.denied) return forbidden()
  return result.id === null ? notFound() : { ...target, id: result.id }
}

async function writeForDocument(
  target: ViewCounterRequest,
  authorize: (target: ViewCounterRequest) => Promise<ViewCounterRequest | Response>,
  beforeWrite: ((target: ViewCounterRequest) => Promise<Response | undefined>) | undefined,
  write: (transaction: CounterTransaction, id: number | string) => Promise<number | null>,
): Promise<ViewCounterChange | Response | null> {
  const { collection, id, req } = target
  if (beforeWrite) {
    const current = await withCounterTransaction(req, () => authorize(target))
    if (current instanceof Response) return current

    // Release the preflight connection before calling a hook that may need one.
    const rejected = await beforeWrite(current)
    if (rejected) return rejected
  }

  return withCounterTransaction(req, async (transaction) => {
    // Hooks can take time or change the document themselves. Only the final
    // decision, made on the primary with the target row locked, permits a write.
    if (!(await lockTarget(transaction, req.payload, collection, id))) return notFound()
    const current = await authorize(target)
    if (current instanceof Response) return current
    const count = await write(transaction, current.id)
    return count === null ? null : { ...current, count }
  })
}

async function notify(
  callback: ((change: ViewCounterChange) => void | Promise<void>) | undefined,
  change: ViewCounterChange,
) {
  if (!callback) return
  try {
    await callback(change)
  } catch (error) {
    change.req.payload.logger.error({
      err: error,
      msg: `View counter callback failed for ${change.collection}/${change.id}/${change.counter}`,
    })
  }
}

function canonicalIP(raw: string | null | undefined) {
  const address = raw?.trim()
  if (!address) return null
  if (isIP(address) === 4) return address
  if (isIP(address) !== 6 || address.includes('%')) return null
  const canonical = new URL(`http://[${address}]`).hostname.slice(1, -1)
  const mapped = /^::ffff:([a-f0-9]{1,4}):([a-f0-9]{1,4})$/.exec(canonical)
  if (!mapped) return canonical
  const high = Number.parseInt(mapped[1], 16)
  const low = Number.parseInt(mapped[2], 16)
  return [high >> 8, high & 255, low >> 8, low & 255].join('.')
}

export const counterPath = '/:id/view-counter/:counter'

export function endpointsFor(
  collection: CollectionSlug,
  counters: ReadonlyMap<string, Counter>,
  options: CollectionOptions,
  resolveClientIP: ViewCounterOptions['resolveClientIP'],
): Endpoint[] {
  const path = counterPath
  return [
    {
      path,
      method: 'post',
      handler: async (req) => {
        const name = req.routeParams?.counter
        const counter = typeof name === 'string' ? counters.get(name) : undefined
        if (!counter) return Response.json({ error: 'Counter not found.' }, { status: 404 })
        const id = parseCounterID(req.payload, collection, req.routeParams?.id)
        if (id === null) return Response.json({ error: 'Invalid document ID.' }, { status: 400 })

        const userAgent = req.headers.get('user-agent') ?? ''
        if (counter.excludeCrawlers && (!userAgent || botPatterns.some((pattern) => pattern.test(userAgent)))) {
          return noContent()
        }

        let visitor: null | { key: string; windowMs: number | null } = null
        if (counter.dedupe) {
          const address = canonicalIP(await resolveClientIP?.(req))
          if (!address) return Response.json({ error: 'Client IP unavailable.' }, { status: 400 })
          visitor = {
            key: createHmac('sha256', req.payload.secret).update(address).digest('hex'),
            windowMs: counter.dedupe.windowMs,
          }
        }

        const before = options.shouldRegisterView
        const result = await writeForDocument(
          { req, collection, id, counter: counter.name },
          (target) => authorizedTarget(target, 'read'),
          before && (async (target) => await before(target) ? undefined : noContent()),
          (transaction, storedID) => incrementCount({
            transaction, payload: req.payload, collection, id: storedID, counter: counter.name, visitor,
          }),
        ).catch((error: unknown) => {
          if (error instanceof CounterAtLimit) return null
          throw error
        })
        if (result instanceof Response) return result
        if (result) await notify(options.afterViewRegistered, result)
        return noContent()
      },
    },
    {
      path,
      method: 'patch',
      handler: async (req) => {
        if (!req.user) return Response.json({ error: 'Sign in to edit the view count.' }, { status: 401 })
        const name = req.routeParams?.counter
        const counter = typeof name === 'string' ? counters.get(name) : undefined
        if (!counter) return Response.json({ error: 'Counter not found.' }, { status: 404 })
        if (!options.canEdit) return forbidden()
        const id = parseCounterID(req.payload, collection, req.routeParams?.id)
        if (id === null) return Response.json({ error: 'Invalid document ID.' }, { status: 400 })

        const body: unknown = await req.json?.().catch(() => null)
        const count = body && typeof body === 'object' && 'count' in body ? body.count : undefined
        if (typeof count !== 'number' || !Number.isInteger(count) || count < 0 || count > MAX_VIEW_COUNT) {
          return Response.json({ error: 'Enter a non-negative whole number.' }, { status: 400 })
        }
        const before = options.beforeManualCountUpdate
        const result = await writeForDocument(
          { req, collection, id, counter: counter.name },
          (target) => authorizedTarget(target, 'update', options.canEdit),
          before && (async (target) => {
            if (await before({ ...target, count }) === false) {
              return Response.json({ error: 'This count update was rejected.' }, { status: 422 })
            }
          }),
          (transaction, storedID) => setCount(transaction, req.payload, collection, storedID, counter.name, count),
        )
        if (result instanceof Response) return result
        if (!result) return notFound()
        await notify(options.afterManualCountUpdate, result)
        return Response.json({ count: result.count })
      },
    },
  ]
}
