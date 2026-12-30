import type { ListItem } from '#core/client'

/**
 * The audio of a Preview: `id` when the server has it (pcsontos/issue-tracker#276), `blob`, the
 * Gateway's own bytes, when this page made it. Always `markRaw`, as it is told apart by identity.
 */
export type PreviewAudio = { id: string; blob?: undefined } | { id?: string; blob: Blob }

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
   * `applyMetadataToPending` of useQueue to leave this row alone so its per-row
   * metadata survives generation instead of being overwritten by the shared form set.
   */
  metadataEdited?: boolean
  /**
   * The Preview of this item's values (pcsontos/issue-tracker#262): it becomes the Recording. A saved
   * queue file holds its id only.
   */
  audio?: PreviewAudio
}
