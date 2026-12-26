import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import Database from 'better-sqlite3'
import type { Format, Generation, LibraryFilterValues, LibraryQuery, Metadata, Model } from '../shared/types'
import {
  DEFAULT_PAGE_SIZE,
  MAX_PAGE_SIZE,
  type BulkCleanFilter,
  type FileStamp,
  type GenerationRepository,
  type LibraryListResult,
  type NewGenerationRecord,
} from './repository'

interface ExtraTags {
  languages?: string[]
  customText?: { description: string; value: string }[]
  customUrl?: { description: string; url: string }[]
  // 006 · R-TAGS — extra editable fields packed into the same JSON column (no new
  // SQL column / migration). Existing rows without these keys read back empty.
  notes?: string
  encodedBy?: string
  albumArtist?: string
  composer?: string
  bpm?: number
  rating?: number
}

interface GenerationRow {
  id: string
  text: string
  voiceId: string
  model: string | null
  format: string | null
  speed: number | null
  createdAt: string
  path: string | null
  tag_title: string | null
  tag_artist: string | null
  tag_album: string | null
  tag_genre: string | null
  tag_comment: string | null
  tag_recorded_at: string | null
  tag_track: string | null
  tags_extra: string | null
}

// Columns added after 001 (guarded ALTER for DBs created by an earlier version).
const NEW_COLUMNS: readonly { name: string; ddl: string }[] = [
  { name: 'path', ddl: 'path TEXT' },
  { name: 'model', ddl: 'model TEXT' },
  { name: 'format', ddl: 'format TEXT' },
  { name: 'speed', ddl: 'speed REAL' },
  { name: 'tag_title', ddl: 'tag_title TEXT' },
  { name: 'tag_artist', ddl: 'tag_artist TEXT' },
  { name: 'tag_album', ddl: 'tag_album TEXT' },
  { name: 'tag_genre', ddl: 'tag_genre TEXT' },
  { name: 'tag_comment', ddl: 'tag_comment TEXT' },
  { name: 'tag_recorded_at', ddl: 'tag_recorded_at TEXT' },
  { name: 'tag_track', ddl: 'tag_track TEXT' },
  { name: 'tags_extra', ddl: 'tags_extra TEXT' },
  { name: 'file_mtime', ddl: 'file_mtime REAL' },
  { name: 'file_size', ddl: 'file_size INTEGER' },
]

const SELECT = `
  SELECT id, text, voice_id AS voiceId, created_at AS createdAt, path, model, format, speed,
         tag_title, tag_artist, tag_album, tag_genre, tag_comment, tag_recorded_at, tag_track, tags_extra
  FROM generations`

// Paths are dated (`audio/YYYY/MM/DD/<slug>.<ext>`), so ordering by the raw `path`
// would let the folder prefix dominate and degrade "sort by Filename" into
// creation-date order (FR-014 wants the filename). This extracts the basename:
// `rtrim(path, <path without '/'>)` strips characters from the right until the
// last '/' (the only character not in the trim set), leaving the folder prefix,
// which `replace` then removes. A path with no '/' trims to '' and `replace`
// with an empty needle returns the path unchanged — i.e. already a basename.
const PATH_BASENAME = `replace(path, rtrim(path, replace(path, '/', '')), '')`

// Allow-list mapping the public sort keys to fixed column/expression SQL. Never
// interpolate a user-supplied string — only these fixed snippets are reachable.
const SORT_COLUMNS: Record<NonNullable<LibraryQuery['sort']>, string> = {
  createdAt: 'created_at',
  title: 'tag_title',
  voice: 'voice_id',
  format: 'format',
  // 006 · R-FILTER — additive sort keys over already-existing columns. "Filename"
  // sorts by the stored file's BASENAME; "Year" + "Date" both sort by tag_recorded_at.
  filename: PATH_BASENAME,
  artist: 'tag_artist',
  album: 'tag_album',
  recordedAt: 'tag_recorded_at',
  track: 'tag_track',
  genre: 'tag_genre',
  comment: 'tag_comment',
}

// The columns the free-text `q` searches: source text, the stored filename
// (path), the scalar tags, and the packed multi-value/custom tags (FR-034).
const SEARCH_COLUMNS = [
  'text',
  'path',
  'tag_title',
  'tag_artist',
  'tag_album',
  'tag_genre',
  'tag_comment',
  'tags_extra',
] as const

// The languages of a row, one per table row. A corrupt `tags_extra` counts as no languages,
// instead of failing the whole query; a language stored as text counts as a list of one.
const LANGUAGES_OF_ROW = `json_each(CASE WHEN json_valid(tags_extra) THEN tags_extra END, '$.languages')`

/** Escape LIKE wildcards so a literal `%`/`_`/`\` in the search term is matched as text. */
function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (ch) => `\\${ch}`)
}

/**
 * Build the shared WHERE clause + bound params for {@link LibraryQuery}. Every
 * filter is optional and composes (AND); an empty query yields an empty clause.
 * Used by both `list` (search/filter/sort/page) and `bulkDelete` (its
 * from/to/voiceId subset).
 */
function buildWhere(query: LibraryQuery): { clause: string; params: Record<string, unknown> } {
  const conditions: string[] = []
  const params: Record<string, unknown> = {}

  const q = query.q?.trim()
  if (q) {
    params.q = `%${escapeLike(q)}%`
    const ors = SEARCH_COLUMNS.map((col) => `${col} LIKE @q ESCAPE '\\'`).join(' OR ')
    conditions.push(`(${ors})`)
  }
  if (query.voiceId) {
    params.voiceId = query.voiceId
    conditions.push('voice_id = @voiceId')
  }
  if (query.format) {
    params.format = query.format
    conditions.push('format = @format')
  }
  if (query.from) {
    params.from = query.from
    conditions.push('created_at >= @from')
  }
  if (query.to) {
    params.to = query.to
    conditions.push('created_at <= @to')
  }
  // 006 · R-FILTER — additive, read-only filters over already-existing columns.
  if (query.genre) {
    params.genre = query.genre
    conditions.push('tag_genre = @genre')
  }
  if (query.language) {
    // `languages` is a JSON array inside tags_extra; match a single code precisely
    // via JSON1's json_each (avoids false positives a bare LIKE would hit). A null
    // or absent tags_extra yields no rows from json_each → the row is excluded.
    params.language = query.language
    conditions.push(`EXISTS (SELECT 1 FROM ${LANGUAGES_OF_ROW} WHERE value = @language)`)
  }
  // Recording date targets `tag_recorded_at` (the tag the user sets) — distinct from
  // the `from`/`to` above which target `created_at` (generation time). Rows with a
  // null recordedAt are excluded once either bound is set.
  if (query.recordedFrom) {
    params.recordedFrom = query.recordedFrom
    conditions.push('tag_recorded_at IS NOT NULL AND tag_recorded_at >= @recordedFrom')
  }
  if (query.recordedTo) {
    params.recordedTo = query.recordedTo
    conditions.push('tag_recorded_at IS NOT NULL AND tag_recorded_at <= @recordedTo')
  }

  return { clause: conditions.length ? `WHERE ${conditions.join(' AND ')}` : '', params }
}

/** SQLite-backed generation metadata store (better-sqlite3). */
export class SqliteGenerationRepository implements GenerationRepository {
  private readonly db: Database.Database

  constructor(dbPath: string) {
    // better-sqlite3 opens a file-backed DB but will not create missing parent
    // directories, so a fresh checkout (where gitignored `data/` does not yet
    // exist) would 500 on first write. ':memory:' and '' have nothing to create.
    if (dbPath !== ':memory:' && dbPath !== '') {
      mkdirSync(dirname(dbPath), { recursive: true })
    }
    this.db = new Database(dbPath)
    this.db.pragma('journal_mode = WAL')
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS generations (
        id              TEXT PRIMARY KEY,
        text            TEXT NOT NULL,
        voice_id        TEXT NOT NULL,
        created_at      TEXT NOT NULL,
        path            TEXT,
        model           TEXT,
        format          TEXT,
        speed           REAL,
        tag_title       TEXT,
        tag_artist      TEXT,
        tag_album       TEXT,
        tag_genre       TEXT,
        tag_comment     TEXT,
        tag_recorded_at TEXT,
        tag_track       TEXT,
        tags_extra      TEXT,
        file_mtime      REAL,
        file_size       INTEGER
      );
      CREATE INDEX IF NOT EXISTS idx_generations_created_at
        ON generations (created_at DESC);
      CREATE TABLE IF NOT EXISTS app_config (
        key   TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
    `)
    this.migrate()
  }

  /**
   * In-place migration for DBs created by 001 (id/text/voice_id/created_at only).
   * Each ADD COLUMN runs only if missing (idempotent); legacy rows are then
   * backfilled with a flat path + mp3 format so they keep listing and playing.
   */
  private migrate(): void {
    const existing = new Set(
      (this.db.prepare('PRAGMA table_info(generations)').all() as { name: string }[]).map(
        (c) => c.name,
      ),
    )
    let migrated = false
    for (const col of NEW_COLUMNS) {
      if (!existing.has(col.name)) {
        this.db.exec(`ALTER TABLE generations ADD COLUMN ${col.ddl}`)
        migrated = true
      }
    }
    // Backfill legacy (001) rows only when columns were actually added — avoids a
    // full-table scan on every construction. 001 only produced MP3 at audio/<id>.mp3.
    if (migrated) {
      this.db.exec(
        `UPDATE generations SET path = 'audio/' || id || '.mp3' WHERE path IS NULL OR path = ''`,
      )
      this.db.exec(`UPDATE generations SET format = 'mp3' WHERE format IS NULL OR format = ''`)
    }
    // Here and not with the table, as a 001 database only has the column by now.
    this.db.exec('CREATE INDEX IF NOT EXISTS idx_generations_path ON generations (path)')
  }

  insert(record: NewGenerationRecord): void {
    this.db
      .prepare(
        `INSERT INTO generations
           (id, text, voice_id, created_at, path, model, format, speed,
            tag_title, tag_artist, tag_album, tag_genre, tag_comment, tag_recorded_at, tag_track, tags_extra,
            file_mtime, file_size)
         VALUES
           (@id, @text, @voiceId, @createdAt, @path, @model, @format, @speed,
            @title, @artist, @album, @genre, @comment, @recordedAt, @track, @extra,
            @fileMtime, @fileSize)`,
      )
      .run({
        id: record.id,
        text: record.text,
        voiceId: record.voiceId,
        createdAt: record.createdAt,
        path: record.path,
        model: record.model ?? null,
        format: record.format,
        speed: record.speed ?? null,
        title: record.metadata.title ?? null,
        artist: record.metadata.artist ?? null,
        album: record.metadata.album ?? null,
        genre: record.metadata.genre ?? null,
        comment: record.metadata.comment ?? null,
        recordedAt: record.metadata.recordedAt ?? null,
        track: record.metadata.track ?? null,
        extra: serializeExtra(record.metadata),
        fileMtime: record.file?.mtime ?? null,
        fileSize: record.file?.size ?? null,
      })
  }

  list(query: LibraryQuery = {}): LibraryListResult {
    const { clause, params } = buildWhere(query)

    const total = (
      this.db.prepare(`SELECT COUNT(*) AS n FROM generations ${clause}`).get(params) as {
        n: number
      }
    ).n

    const column = SORT_COLUMNS[query.sort ?? 'createdAt'] ?? SORT_COLUMNS.createdAt
    const direction = query.order === 'asc' ? 'ASC' : 'DESC'
    // Stable, deterministic tiebreaker; for non-date sorts, newest-first then id.
    const tiebreak = column === 'created_at' ? 'id DESC' : 'created_at DESC, id DESC'

    const pageSize =
      query.pageSize && query.pageSize > 0
        ? Math.min(Math.floor(query.pageSize), MAX_PAGE_SIZE)
        : DEFAULT_PAGE_SIZE
    const page = query.page && query.page > 0 ? Math.floor(query.page) : 1
    const offset = (page - 1) * pageSize

    const rows = this.db
      .prepare(
        `${SELECT} ${clause} ORDER BY ${column} ${direction}, ${tiebreak} LIMIT @limit OFFSET @offset`,
      )
      .all({ ...params, limit: pageSize, offset }) as GenerationRow[]

    return { rows: rows.map(rowToGeneration), total }
  }

  filterValues(): LibraryFilterValues {
    const distinct = (sql: string) =>
      (this.db.prepare(sql).pluck().all() as string[]).filter((value) => value.trim() !== '')
    return {
      genres: distinct('SELECT DISTINCT tag_genre FROM generations WHERE tag_genre IS NOT NULL'),
      languages: distinct(`SELECT DISTINCT value FROM generations, ${LANGUAGES_OF_ROW} WHERE type = 'text'`),
    }
  }

  ids(): string[] {
    return this.db.prepare('SELECT id FROM generations ORDER BY created_at DESC').pluck().all() as string[]
  }

  get(id: string): Generation | undefined {
    const row = this.db.prepare(`${SELECT} WHERE id = ?`).get(id) as GenerationRow | undefined
    return row ? rowToGeneration(row) : undefined
  }

  fileStamp(id: string): FileStamp | undefined {
    const row = this.db
      .prepare('SELECT file_mtime AS mtime, file_size AS size FROM generations WHERE id = ?')
      .get(id) as { mtime: number | null; size: number | null } | undefined
    if (!row || row.mtime === null || row.size === null) return undefined
    return { mtime: row.mtime, size: row.size }
  }

  hasPath(path: string): boolean {
    return this.db.prepare('SELECT 1 FROM generations WHERE path = ?').get(path) !== undefined
  }

  update(id: string, patch: { path?: string; metadata?: Metadata; file?: FileStamp }): boolean {
    const sets: string[] = []
    const params: Record<string, unknown> = { id }
    if (patch.path !== undefined) {
      sets.push('path = @path')
      params.path = patch.path
    }
    if (patch.metadata !== undefined) {
      // Replace the whole tag set: every tag column is rewritten so clearing a
      // field on the editor removes it from the row (FR-023/030).
      const m = patch.metadata
      sets.push(
        'tag_title = @title',
        'tag_artist = @artist',
        'tag_album = @album',
        'tag_genre = @genre',
        'tag_comment = @comment',
        'tag_recorded_at = @recordedAt',
        'tag_track = @track',
        'tags_extra = @extra',
      )
      params.title = m.title ?? null
      params.artist = m.artist ?? null
      params.album = m.album ?? null
      params.genre = m.genre ?? null
      params.comment = m.comment ?? null
      params.recordedAt = m.recordedAt ?? null
      params.track = m.track ?? null
      params.extra = serializeExtra(m)
    }
    if (patch.file !== undefined) {
      sets.push('file_mtime = @fileMtime', 'file_size = @fileSize')
      params.fileMtime = patch.file.mtime
      params.fileSize = patch.file.size
    }
    // Nothing to change: report whether the row exists so callers can still map a
    // missing id to NOT_FOUND.
    if (sets.length === 0) {
      return this.db.prepare('SELECT 1 FROM generations WHERE id = ?').get(id) !== undefined
    }
    return (
      this.db.prepare(`UPDATE generations SET ${sets.join(', ')} WHERE id = @id`).run(params)
        .changes > 0
    )
  }

  delete(id: string): boolean {
    return this.db.prepare('DELETE FROM generations WHERE id = ?').run(id).changes > 0
  }

  bulkDelete(filter: BulkCleanFilter): Generation[] {
    const { clause, params } = buildWhere(filter)
    // Defensive: an empty filter would match the whole table — never bulk-delete
    // everything (the service rejects this before we get here, FR-037).
    if (!clause) return []

    // Select the matching rows and delete them in one transaction so the returned
    // set is exactly what was removed (the caller deletes their audio files).
    const remove = this.db.transaction((): GenerationRow[] => {
      const rows = this.db.prepare(`${SELECT} ${clause}`).all(params) as GenerationRow[]
      this.db.prepare(`DELETE FROM generations ${clause}`).run(params)
      return rows
    })
    return remove().map(rowToGeneration)
  }

  close(): void {
    this.db.close()
  }
}

/** Pack multi-value/custom tags into the `tags_extra` JSON column (null when empty). */
function serializeExtra(metadata: Metadata): string | null {
  const extra: ExtraTags = {}
  if (metadata.languages?.length) extra.languages = metadata.languages
  if (metadata.customText?.length) extra.customText = metadata.customText
  if (metadata.customUrl?.length) extra.customUrl = metadata.customUrl
  // 006 · R-TAGS — pack the extra editable fields into the same JSON blob.
  if (metadata.notes) extra.notes = metadata.notes
  if (metadata.encodedBy) extra.encodedBy = metadata.encodedBy
  if (metadata.albumArtist) extra.albumArtist = metadata.albumArtist
  if (metadata.composer) extra.composer = metadata.composer
  if (typeof metadata.bpm === 'number') extra.bpm = metadata.bpm
  if (typeof metadata.rating === 'number') extra.rating = metadata.rating
  return Object.keys(extra).length > 0 ? JSON.stringify(extra) : null
}

function rowToGeneration(row: GenerationRow): Generation {
  const metadata: Metadata = {}
  if (row.tag_title) metadata.title = row.tag_title
  if (row.tag_artist) metadata.artist = row.tag_artist
  if (row.tag_album) metadata.album = row.tag_album
  if (row.tag_genre) metadata.genre = row.tag_genre
  if (row.tag_comment) metadata.comment = row.tag_comment
  if (row.tag_recorded_at) metadata.recordedAt = row.tag_recorded_at
  if (row.tag_track) metadata.track = row.tag_track
  if (row.tags_extra) {
    try {
      const extra = JSON.parse(row.tags_extra) as ExtraTags
      if (extra.languages?.length) metadata.languages = extra.languages
      if (extra.customText?.length) metadata.customText = extra.customText
      if (extra.customUrl?.length) metadata.customUrl = extra.customUrl
      // 006 · R-TAGS — hydrate the extra editable fields (absent on legacy rows).
      if (typeof extra.notes === 'string') metadata.notes = extra.notes
      if (typeof extra.encodedBy === 'string') metadata.encodedBy = extra.encodedBy
      if (typeof extra.albumArtist === 'string') metadata.albumArtist = extra.albumArtist
      if (typeof extra.composer === 'string') metadata.composer = extra.composer
      if (typeof extra.bpm === 'number') metadata.bpm = extra.bpm
      if (typeof extra.rating === 'number') metadata.rating = extra.rating
    } catch (err) {
      // Degrade gracefully: a corrupt tags_extra payload must not break listing.
      console.error(`[sqlite-repository] malformed tags_extra for row ${row.id}`, err)
    }
  }
  return {
    id: row.id,
    text: row.text,
    voiceId: row.voiceId,
    model: (row.model as Model | null) ?? null,
    // After migration, format is always set; default defensively.
    format: (row.format as Format | null) ?? 'mp3',
    speed: row.speed ?? null,
    createdAt: row.createdAt,
    path: row.path ?? '',
    metadata,
  }
}
