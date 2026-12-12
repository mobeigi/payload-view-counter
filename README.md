<p align="center">
<img src="https://i.imgur.com/oBcyUGZ.png" height="110" alt="" />
</p>
<h3 align="center">Payload View Counter</h3>
<p align="center">Track view counts for Payload CMS collections.</p>
<h2></h2>
<br />

<p align="center">
<a href="https://github.com/mobeigi/payload-view-counter/releases"><img src="https://img.shields.io/github/release/mobeigi/payload-view-counter.svg?style=flat-square" alt="Latest release" /></a>
<a href="https://github.com/mobeigi/payload-view-counter/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/mobeigi/payload-view-counter/ci.yml?style=flat-square" alt="CI status" /></a>
<a href="https://github.com/mobeigi/payload-view-counter/issues"><img src="https://img.shields.io/github/issues/mobeigi/payload-view-counter.svg?style=flat-square" alt="Issues" /></a>
<a href="https://github.com/mobeigi/payload-view-counter/pulls"><img src="https://img.shields.io/github/issues-pr/mobeigi/payload-view-counter.svg?style=flat-square" alt="Pull requests" /></a>
<a href="LICENSE"><img src="https://img.shields.io/github/license/mobeigi/payload-view-counter.svg?style=flat-square" alt="MIT licence" /></a>
</p>

## Description

Add view counters to blog posts, downloads, or other Payload collections, with
optional deduplication by visitor IP. A collection can have multiple counters,
and editors can adjust their totals in the Payload admin.

## Requirements

- Payload CMS `3.83.0` or later in the 3.x series.
  - Use matching versions of `payload`, `@payloadcms/db-postgres`, and `@payloadcms/ui`.
- PostgreSQL via `@payloadcms/db-postgres`.
- React 19.
- Node.js 22, 24, or 26.

## Instructions

### Install and configure

```sh
npm install payload-view-counter
```

Add the plugin to `buildConfig({ plugins: [...] })`:

```ts
import { viewCounterPlugin } from 'payload-view-counter'

viewCounterPlugin({
  collections: {
    posts: {
      counters: [{ name: 'views' }],
    },
  },
})
```

The default counter records every accepted visit. [Enable deduplication](#examples)
if you want to limit repeat visits by IP.
Publicly readable documents accept unauthenticated registrations. Counts measure
accepted requests, not verified people. Apply rate limits at your proxy or app
if you need to limit automated traffic.

If you use PostgreSQL schema push (Payload's default in development), start
your app to create the counter and dedupe cache tables. For a migration-managed
database, run these commands from your Payload app:

```sh
npx payload migrate:create add_view_counters
# Review the generated migration before applying it.
npx payload migrate
```

Payload regenerates the admin import map in development. To regenerate it on demand:

```sh
npx payload generate:importmap
```

### Register visits

Mount `RegisterView` on a public detail page. It also works on statically generated pages:

```tsx
import { RegisterView } from 'payload-view-counter/client'

<RegisterView collection="posts" id={post.id} />
```

Deduplicated counters require a usable visitor IP. If the request has no usable
IP, registration returns `400`. See [`resolveClientIP`](#plugin-options) for
proxy setup.

`RegisterView` sends a background `POST /api/posts/:id/view-counter/:counter/`.
For a custom trigger, such as a download click, send a `POST` from your event
handler. Registration uses the collection's read access. A `204` can mean the
visit was counted or skipped, including when it was deduplicated. Collections
with REST endpoints disabled cannot be tracked.

If the CMS is on a different origin, set `apiBase="https://cms.example.com/api"`
and allow your site's origin in the CMS CORS configuration. `RegisterView`
doesn't send CMS session cookies cross-origin, so use it for public registration
in this setup.

### Read totals

On the server, apply your normal Payload access rules when loading documents.
The counter helpers do not check document access.

```ts
import { getViewCount } from 'payload-view-counter'

const total = await getViewCount(payload, { collection: 'posts', id: post.id })
```

For a list, use `getViewCounts` to read all requested IDs in one query:

```ts
import { getViewCounts } from 'payload-view-counter'

const totals = await getViewCounts(payload, {
  collection: 'posts',
  ids: posts.docs.map(({ id }) => id),
})
const total = totals.get(String(post.id)) ?? 0
```

Totals default to zero, and the returned `Map` uses string IDs. Cached and
statically generated pages need a fresh read or regeneration to show new totals.

### Edit a count in the admin

The sidebar is read-only unless you configure `canEdit` for the collection.
**Edit count → Update count** requires both `canEdit` approval and Payload
collection update access. It updates the count without publishing or creating
a document version.

To add a list column, include `<counterName>Live` (for example, `viewsLive`) in the
collection's `admin.defaultColumns` alongside your other columns. The list and
sidebar show new totals when they render again.

Registration and corrections check access against the stored document in the
request's locale. They exclude Trash and ignore the `draft` query flag, so an
unpublished draft revision does not replace the stored document for these checks.
Corrections pass no document `data` to `access.update` because they only change the counter.

## Configuration

### Plugin options

| Option | Valid values | Default | Description |
| --- | --- | --- | --- |
| `enabled` | `true`<br>`false` | `true` | Set `false` to skip plugin setup and omit its storage collections from the schema. |
| `collections` | Object keyed by existing collection slugs, each set to:<br>`true`<br>A collection options object | Required | `collections: {}` also omits the storage collections. Both `posts: true` and `posts: {}` add the default `views` counter. |
| `pruneCron` | `true`<br>`false` | `true` | Prune expired dedupe cache entries every five minutes. On serverless or with your own scheduler, set `false` and call `pruneViewCache(payload)` from a scheduled task. |
| `resolveClientIP` | Sync or async function receiving a `PayloadRequest` and returning:<br>An IP string<br>`null`<br>`undefined` | No resolver | Read the IP from a trusted source. Takes precedence over `trustForwardedFor`. |
| `trustForwardedFor` | `true`<br>`false` | `false` | Use the last `X-Forwarded-For` entry. Enable only if your trusted proxy controls that entry. |

### Collection options

Set these under `collections.<slug>`.

| Option | Valid values | Default | Description |
| --- | --- | --- | --- |
| `counters` | Array of counter options objects | `[{ name: 'views' }]` | An empty array leaves the collection untracked. |
| `canEdit` | Sync or async function returning:<br>`true`<br>`false` | No manual edits | A correction requires `true` and collection update access. |
| `shouldRegisterView` | Sync or async function returning:<br>`true`<br>`false` | No hook | Return `false` to skip the registration before deduplication and the count write. |
| `afterViewRegistered` | Sync or async function returning nothing | No hook | Runs only when a registration increments the total. |
| `beforeManualCountUpdate` | Sync or async function returning:<br>`true`<br>`false`<br>No value | No hook | Return `false` to reject a manual correction. |
| `afterManualCountUpdate` | Sync or async function returning nothing | No hook | Runs after a manual correction. Use it to invalidate application caches if needed. |

Each hook receives `{ collection, counter, id, req }`. `afterViewRegistered`
also receives the new `count`; `beforeManualCountUpdate` and
`afterManualCountUpdate` receive the requested and saved `count`, respectively.
Before-hooks run after an initial access check and outside the counter write
transaction. Their own writes aren't rolled back if the counter write is denied
or fails. Keep access rules and `canEdit` side-effect-free; they can run more
than once. Forward `req` to Local API calls inside them so they can share the
permission check's transaction. A failure in
either after-hook doesn't undo the counter write.

### Counter options

Set these on each entry in `counters`.

| Option | Valid values | Default | Description |
| --- | --- | --- | --- |
| `name` | Starts with a lowercase ASCII letter, followed by ASCII letters, digits, or underscores; unique within the collection | `'views'` | Identifies the counter in requests and read helpers. |
| `label` | String | Generated from `name` | Sets the label in the Payload admin. For example, `unique_views` becomes `Unique views`. |
| `excludeCrawlers` | `true`<br>`false` | `true` | Skip requests with a recognized crawler user agent or no user agent. |
| `dedupe` | `false`<br>An object with optional `windowMs` | `false` | Use an object to deduplicate by IP for this document and counter. Requires `resolveClientIP` or `trustForwardedFor: true`. |
| `dedupe.windowMs` | Positive safe integer in milliseconds<br>`null` | `86400000` (24 hours) | Time before the same visitor can count again. `null` counts the visitor once and retains their cache entry indefinitely. Prefer a finite window. |

### `RegisterView` props

| Prop | Valid values | Default | Description |
| --- | --- | --- | --- |
| `collection` | Tracked collection slug | Required | The collection containing the document. |
| `id` | Numeric document ID<br>String document ID | Required | The document whose counter to increment. |
| `counter` | Configured counter name | `'views'` | Set this when registering a different counter. |
| `apiBase` | Relative URL including the Payload API route<br>Absolute URL including the Payload API route | `'/api'` | Use an absolute URL for a separate CMS origin. |
| `locale` | A locale configured in Payload | Payload's default locale | Sets the locale for registration access checks. |

### Examples

Replace `collections.posts.counters` in the setup above with one of these arrays.

**One-hour deduplication behind a trusted proxy:** Opt in only when clients
cannot control the last `X-Forwarded-For` entry. Otherwise, supply a
`resolveClientIP` function that uses a trusted source.

```ts
viewCounterPlugin({
  trustForwardedFor: true,
  collections: {
    posts: { counters: [{ name: 'views', dedupe: { windowMs: 3_600_000 } }] },
  },
})
```

**Include crawlers:** Disable the default crawler filter.

```ts
[{ name: 'views', excludeCrawlers: false }]
```

**Indefinite unique views:** With a trusted IP source configured, count each IP
once per document.

```ts
[
  // Prefer a finite window: these cache entries never expire.
  { name: 'unique_views', dedupe: { windowMs: null } },
]
```

**Two counters:** With a trusted IP source configured, `views` counts every
accepted visit. `unique_views` counts the same IP at most once per document in
a rolling 24-hour window. Both totals are cumulative.

```ts
[
  { name: 'views', dedupe: false },
  { name: 'unique_views', dedupe: {} }, // Uses the default rolling 24-hour dedupe window.
]
```

To record both totals on the same page, mount a `RegisterView` for each counter
and pass `counter="unique_views"` to the second one.

## Caveats

- `enabled: false` and `collections: {}` do not delete data themselves, but a
  schema push or migration can drop the omitted tables. To pause registration
  while keeping the schema, leave the counters configured and use
  `shouldRegisterView: () => false`. Scheduled pruning still runs.
- **Rotating `PAYLOAD_SECRET` invalidates existing dedupe cache entries.** The
  cache uses IP fingerprints keyed by the secret. Totals stay intact, but
  returning visitors can count again. Finite entries still expire on schedule.
  Entries with no expiry remain until removed. Changing the dedupe window
  doesn't alter existing entries.

## Development

```sh
# Set up the demo.
yarn install --immutable

# Create a local environment file, then set DATABASE_URL to a disposable PostgreSQL database.
cp -n dev/.env.example dev/.env

# Regenerate types and the admin import map after changing the demo config.
yarn generate:types
yarn generate:importmap

# Start the demo. Stop it before running tests against the same database.
yarn dev

# Test and package the plugin.
yarn lint
yarn test
yarn build
yarn pack --out payload-view-counter.tgz
```

## Contributions
Contributions are always welcome!  
Just make a [pull request](../../pulls).

## Licence
[MIT](LICENSE)
