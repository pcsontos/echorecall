import type {
  BulkCleanFilter,
  Format,
  Generation,
  LibraryFilterValues,
  LibraryQuery,
  Metadata,
  Model,
} from '../shared/types'

// Client-safe type lives in shared/types so the UI can use it too; re-exported
// here for server consumers that import everything library-related from one place.
export type { BulkCleanFilter } from '../shared/types'

/** What a stored file looked like on disk: its modification time (ms) and size (bytes). */
export interface FileStamp {
  mtime: number
  size: number
}

export interface NewGenerationRecord {
  id: string
  text: string
  voiceId: string
  model: Model | null
  format: Format
  speed: number | null
  createdAt: string
  /** Stored audio path relative to the data dir. */
  path: string
  metadata: Metadata
  /** The file as EchoRecall wrote it, see {@link GenerationRepository.fileStamp}. */
  file?: FileStamp
}

/** A page of library rows plus the unpaginated match count (FR-036). */
export interface LibraryListResult {
  rows: Generation[]
  /** Total rows matching the query, ignoring pagination. */
  total: number
}

/** Default page size when a query omits `pageSize` (FR-036). */
export const DEFAULT_PAGE_SIZE = 20

/** Upper bound on `pageSize` so a crafted request can't pull the whole table. */
export const MAX_PAGE_SIZE = 100

/** Port: persistence for generation metadata. */
export interface GenerationRepository {
  insert(record: NewGenerationRecord): void
  /**
   * Composable server-side query (FR-034–036): free-text search, voice/format
   * filter, an inclusive `createdAt` range, an allow-listed sort in either
   * direction, and LIMIT/OFFSET pagination. Returns the requested page plus the
   * full (unpaginated) `total`. An empty query lists everything newest-first.
   */
  list(query?: LibraryQuery): LibraryListResult
  /**
   * The distinct genres and languages of the whole Library, unordered and as stored (the
   * filters match exactly); blank values are left out.
   */
  filterValues(): LibraryFilterValues
  /** Every id in the Library, newest first. */
  ids(): string[]
  get(id: string): Generation | undefined
  /**
   * The file as it was when EchoRecall last wrote or Re-read it; a file that looks
   * different now was changed outside. `undefined` when never recorded (rows from before
   * the Re-read).
   */
  fileStamp(id: string): FileStamp | undefined
  /** Whether a row points to this stored `path`, even if the file is missing. */
  hasPath(path: string): boolean
  /**
   * Update the mutable parts of a row in place (FR-030/031): the stored `path`
   * (after a rename) and/or the embedded {@link Metadata} set (replaced whole, so
   * cleared fields are removed), and the recorded {@link FileStamp}. Other fields are immutable. Only the keys present
   * on `patch` are written.
   * @returns true if the row exists (and was updated).
   */
  update(id: string, patch: { path?: string; metadata?: Metadata; file?: FileStamp }): boolean
  /** @returns true if a row was removed. */
  delete(id: string): boolean
  /**
   * Delete every row matching the filter and return the removed rows so the
   * caller can delete their stored audio files (FR-037). Returns `[]` when
   * nothing matches.
   */
  bulkDelete(filter: BulkCleanFilter): Generation[]
}
