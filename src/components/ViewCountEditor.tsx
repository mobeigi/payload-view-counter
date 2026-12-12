'use client'

import { Button } from '@payloadcms/ui'
import { useRouter } from 'next/navigation.js'
import { useEffect, useId, useRef, useState } from 'react'

import { MAX_VIEW_COUNT } from '../count.js'
import './viewCounter.css'

export function ViewCountEditor({ endpoint, initialCount, label, snapshot }: {
  endpoint?: string
  initialCount: number
  label: string
  snapshot: string
}) {
  const router = useRouter()
  const inputId = useId()
  const inputRef = useRef<HTMLInputElement>(null)
  const [saved, setSaved] = useState<{ count: number; snapshot: string } | null>(null)
  const [draft, setDraft] = useState<string | null>(null)
  const [isUpdating, setIsUpdating] = useState(false)
  const [error, setError] = useState('')
  const count = saved?.snapshot === snapshot ? saved.count : initialCount
  const isEditing = Boolean(endpoint) && draft !== null

  useEffect(() => {
    if (isEditing) inputRef.current?.focus()
  }, [isEditing])

  async function updateCount() {
    if (!endpoint) return
    const nextCount = Number(draft)
    if (!draft || !Number.isInteger(nextCount) || nextCount < 0 || nextCount > MAX_VIEW_COUNT) {
      setError('Enter a non-negative whole number.')
      return
    }
    setIsUpdating(true)
    setError('')
    try {
      const response = await fetch(endpoint, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ count: nextCount }),
      })
      if ([401, 403, 404].includes(response.status)) {
        setError('You no longer have permission to edit this view count, or the document is unavailable.')
        return
      }
      if (response.status === 422) {
        setError('This count update was rejected.')
        return
      }
      if (!response.ok) throw new Error('Count update failed')
      const { count } = await response.json() as { count: number }
      setSaved({ count, snapshot })
      setDraft(null)
      router.refresh()
    } catch {
      setError('Could not update the view count. Please try again.')
    } finally {
      setIsUpdating(false)
    }
  }

  return (
    <div className="field-type payload-view-counter">
      <div className="payload-view-counter__label">
        <label className="field-label" htmlFor={inputId}>{label}</label>
        {endpoint && <div className="payload-view-counter__actions">
          {isEditing ? (
            <>
              <Button type="button" buttonStyle="none" disabled={isUpdating} onClick={() => void updateCount()}>
                {isUpdating ? 'Updating…' : 'Update count'}
              </Button>
              <Button type="button" buttonStyle="none" disabled={isUpdating} onClick={() => {
                setDraft(null)
                setError('')
              }}>
                Cancel
              </Button>
            </>
          ) : (
            <Button type="button" buttonStyle="none" onClick={() => setDraft(String(count))}>Edit count</Button>
          )}
        </div>}
      </div>
      <div className={`field-type number${isEditing ? '' : ' read-only'}`}>
        <div className="field-type__wrap">
          <input
            ref={inputRef}
            id={inputId}
            type="number"
            min={0}
            max={MAX_VIEW_COUNT}
            step={1}
            value={isEditing ? draft : String(count)}
            disabled={!isEditing || isUpdating}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') event.preventDefault()
            }}
          />
        </div>
      </div>
      {error && <p role="alert">{error}</p>}
    </div>
  )
}
