import type { ListItem } from '#core/client'

type ItemStatus = 'queued' | 'generating' | 'done' | 'failed'

/** A queue row plus its transient per-item generation status (never persisted). */
export interface QueueItem extends ListItem {
  status: ItemStatus
  error?: string
  result?: { id: string; audioUrl: string; skippedTags?: string[] }
  /**
   * Where the row came from (005 source column): `'upload'` carries the uploaded
   * filename in {@link QueueItem.sourceName}; `'text'` is an ad-hoc typed entry.
   */
  source: 'upload' | 'text'
  /** The uploaded file's name when `source === 'upload'`; absent for typed rows. */
  sourceName?: string
  /**
   * Set once the row's metadata is edited individually (US3). Tells
   * {@link useQueue.applyMetadataToPending} to leave this row alone so its per-row
   * metadata survives generation instead of being overwritten by the shared form set.
   */
  metadataEdited?: boolean
  /**
   * The Preview of this item's values (pcsontos/issue-tracker#262), in the Gateway's own bytes: it
   * becomes the Recording. In memory only, never in a saved queue file.
   */
  audio?: Blob
}
