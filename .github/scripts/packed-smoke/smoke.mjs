import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { createServer } from 'node:net'
import { expect, chromium } from '@playwright/test'

const portProbe = createServer().listen(0, '127.0.0.1')
await once(portProbe, 'listening')
const { port } = portProbe.address()
await new Promise((resolve, reject) => portProbe.close((error) => error ? reject(error) : resolve()))
const baseURL = `http://127.0.0.1:${port}`
const server = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'start', '-H', '127.0.0.1', '-p', String(port)], {
  stdio: 'inherit',
})

let browser
try {
  await expect.poll(async () => {
    if (server.exitCode !== null) throw new Error(`Next.js exited with ${server.exitCode}`)
    return fetch(`${baseURL}/smoke`).then(({ ok }) => ok, () => false)
  }, { timeout: 30_000 }).toBe(true)
  browser = await chromium.launch()
  // The default headless Chromium user agent is classified as a crawler.
  const context = await browser.newContext({ baseURL, userAgent: 'Mozilla/5.0' })
  const page = await context.newPage()
  const endpoint = '/api/posts/browser-post/view-counter/views'
  const registration = page.waitForResponse((response) =>
    new URL(response.url()).pathname.replace(/\/$/, '') === endpoint &&
    response.request().method() === 'POST' && ![307, 308].includes(response.status()),
  )
  await page.goto('/smoke')
  expect((await registration).status()).toBe(204)

  for (const path of [
    `/api/posts/${encodeURIComponent('encoded/a ? id')}/view-counter/views/`,
    '/api/serials/-2147483648/view-counter/views/',
  ]) {
    const response = await context.request.post(path, { headers: { 'User-Agent': 'Mozilla/5.0' } })
    expect(response.status(), path).toBe(204)
  }

  async function signIn(context, email) {
    const response = await context.request.post('/api/users/login', {
      data: { email, password: 'packed-smoke-only-password' },
    })
    expect(response.ok()).toBe(true)
  }

  const adminPath = '/admin/collections/posts/browser-post'
  await signIn(context, 'editor@example.test')
  await page.goto(adminPath)
  const count = page.getByRole('spinbutton', { name: 'Views', exact: true })
  await expect(count).toHaveValue('1')
  await page.getByRole('button', { name: 'Edit count' }).click()
  await count.fill('7')
  await page.getByRole('button', { name: 'Update count' }).click()
  await expect(count).toHaveValue('7')
  await expect(count).toBeDisabled()
  await page.reload()
  await expect(count).toHaveValue('7')

  const reader = await browser.newContext({ baseURL })
  await signIn(reader, 'reader@example.test')
  const readOnly = await reader.newPage()
  await readOnly.goto(adminPath)
  const readOnlyCount = readOnly.getByRole('spinbutton', { name: 'Views', exact: true })
  await expect(readOnlyCount).toHaveValue('7')
  await expect(readOnlyCount).toBeDisabled()
  await expect(readOnly.getByRole('button', { name: 'Edit count' })).toHaveCount(0)
  expect((await reader.request.patch(endpoint, { data: { count: 8 } })).status()).toBe(403)
} finally {
  await browser?.close()
  server.kill()
}
