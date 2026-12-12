import type { CollectionSlug, PayloadRequest } from 'payload'

export type CounterOptions = {
  /** The counter identifier. Defaults to `views`. */
  name?: string
  label?: string
  /** Defaults to excluding crawlers. */
  excludeCrawlers?: boolean
  /** Disabled by default. An object enables dedupe with a 24-hour window unless set; `null` never expires. */
  dedupe?: false | { windowMs?: number | null }
}

export type ViewCounterRequest = {
  collection: CollectionSlug
  counter: string
  id: number | string
  req: PayloadRequest
}

export type ViewCounterChange = ViewCounterRequest & { count: number }

export type CollectionOptions = {
  /** Defaults to one `views` counter. */
  counters?: CounterOptions[]
  /** Required to allow manual count corrections, in addition to collection update access. */
  canEdit?: (args: ViewCounterRequest) => boolean | Promise<boolean>
  /** Returning false skips this visit. Dedupe is still applied after this check. */
  shouldRegisterView?: (args: ViewCounterRequest) => boolean | Promise<boolean>
  /** Runs after an accepted view has incremented the total. */
  afterViewRegistered?: (args: ViewCounterChange) => void | Promise<void>
  /** Returning false rejects this manual correction. */
  beforeManualCountUpdate?: (args: ViewCounterChange) => boolean | void | Promise<boolean | void>
  /** Runs after an explicit correction, never after a page view. */
  afterManualCountUpdate?: (args: ViewCounterChange) => void | Promise<void>
}

export type ViewCounterOptions = {
  enabled?: boolean
  collections: Partial<Record<CollectionSlug, true | CollectionOptions>>
  /** Prune expired dedupe entries every five minutes. Defaults to true. */
  pruneCron?: boolean
  /** Return the visitor's IP from a trusted source when using IP deduplication. */
  resolveClientIP?: (req: PayloadRequest) => string | null | undefined | Promise<string | null | undefined>
  /** Use the last X-Forwarded-For entry when a trusted proxy controls it. Defaults to false. */
  trustForwardedFor?: boolean
}

export type Counter = {
  name: string
  label: string
  excludeCrawlers: boolean
  dedupe: false | { windowMs: number | null }
}
