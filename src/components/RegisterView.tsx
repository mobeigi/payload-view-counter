'use client'

import { useEffect, useRef } from 'react'
import type { CollectionSlug } from 'payload'

import { counterURL } from '../counterURL.js'

export type RegisterViewProps = {
  collection: CollectionSlug
  id: number | string
  counter?: string
  /** Include `/api` (or your configured API route). An absolute URL can serve a static export. */
  apiBase?: string
  /** Locale for collection access checks. Defaults to Payload's API locale. */
  locale?: string
}

export function RegisterView({ collection, id, counter = 'views', apiBase = '/api', locale }: RegisterViewProps) {
  const lastRequest = useRef<string>(undefined)
  const url = counterURL(apiBase, collection, id, counter, locale)
  useEffect(() => {
    if (url === lastRequest.current) return
    lastRequest.current = url
    void fetch(url, { method: 'POST', keepalive: true }).catch(() => {
      // A failed analytics request must not affect the page.
    })
  }, [url])
  return null
}
