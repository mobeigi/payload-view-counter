import { getPayload } from 'payload'
import config from './payload.config.ts'

const payload = await getPayload({ config })
try {
  for (const email of ['editor@example.test', 'reader@example.test']) {
    await payload.create({ collection: 'users', data: { email, password: 'packed-smoke-only-password' } })
  }
  for (const id of ['browser-post', 'encoded/a ? id']) {
    await payload.create({ collection: 'posts', data: { id, title: id } })
  }
  await payload.create({ collection: 'serials', data: { id: -2_147_483_648 } })
} finally {
  await payload.destroy()
}

// Older adapters keep a reconnect client alive after Payload is destroyed.
process.exit(0)
