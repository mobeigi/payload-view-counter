import { executeAccess } from 'payload'

import { findAccessibleID } from './database.js'
import type { CollectionOptions, ViewCounterRequest } from './types.js'

export async function authorizeCounter(
  target: ViewCounterRequest,
  operation: 'read' | 'update',
  canEdit?: CollectionOptions['canEdit'],
) {
  const { collection, id, req } = target
  const config = req.payload.collections[collection].config
  if (operation === 'update' && (!req.user || !canEdit)) return { denied: true } as const
  // A counter correction does not propose changes to the document itself.
  const allowed = await executeAccess({
    id: id as Parameters<typeof executeAccess>[0]['id'],
    disableErrors: true,
    isReadingStaticFile: false,
    req,
  }, config.access[operation])
  if (operation === 'update' && (!allowed || !(await canEdit?.(target)))) return { denied: true } as const
  return { id: await findAccessibleID(req, collection, id, allowed) }
}
