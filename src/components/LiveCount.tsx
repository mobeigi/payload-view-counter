import { randomUUID } from 'node:crypto'
import type { DefaultServerCellComponentProps, UIFieldServerComponent } from 'payload'

import { authorizeCounter } from '../access.js'
import { counterURL } from '../counterURL.js'
import { getViewCount } from '../database.js'
import type { CollectionOptions } from '../types.js'
import { ViewCountEditor } from './ViewCountEditor.js'

export const LiveCountField: UIFieldServerComponent = async ({ collectionSlug, field, id, payload, req }) => {
  const collection = payload.config.collections.find(({ slug }) => slug === collectionSlug)?.slug
  const counter: unknown = field.admin?.custom?.viewCounter
  if (id === undefined || !collection || typeof counter !== 'string') {
    return <p>Save the document to see its view count.</p>
  }
  const canEdit = payload.collections[collection].config.custom?.viewCounterCanEdit as CollectionOptions['canEdit']
  let endpoint: string | undefined
  if (req.user && canEdit) {
    const access = await authorizeCounter({ collection, counter, id, req }, 'update', canEdit)
    if (!access.denied && access.id !== null) {
      endpoint = counterURL(payload.config.routes.api, collection, id, counter, req.locale ?? undefined)
    }
  }
  const count = await getViewCount(payload, { collection, id, counter })

  return (
    <ViewCountEditor
      key={`${collection}/${id}/${counter}`}
      endpoint={endpoint}
      initialCount={count}
      snapshot={randomUUID()}
      label={typeof field.label === 'string' ? field.label : 'Views'}
    />
  )
}

export async function LiveCountCell({ collectionConfig, field, payload, rowData }: DefaultServerCellComponentProps) {
  const id: unknown = rowData?.id
  const counter: unknown = ('admin' in field ? field.admin?.custom?.viewCounter : undefined)
  if ((typeof id !== 'number' && typeof id !== 'string') || typeof counter !== 'string') return null
  const count = await getViewCount(payload, { collection: collectionConfig.slug, id, counter })
  return count.toLocaleString('en')
}
