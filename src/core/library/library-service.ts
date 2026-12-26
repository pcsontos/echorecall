import { isDeepStrictEqual } from 'node:util'
import type { AudioProperties, Format, Generation, LibraryFilterValues, LibraryQuery, Metadata, MetadataPatch, Model, RecordingEdit, RereadCounts, RereadOutcome } from '../shared/types'
import type { AudioPropertiesReader } from './audio-properties'
import { newId } from '../shared/ids'
import { DomainError, FileChangedError, InvalidFilenameError, NotFoundError } from '../shared/errors'
import { formatInfo } from '../tts/provider'
import { slugify } from '../naming/slug'
import { allocateFilename, datedDir } from '../naming/filename'
import { tagAudio } from '../tagging/tag-audio'
import type { AudioTagger, TagReader } from '../tagging/tagger'
import type { BulkCleanFilter, FileStamp, GenerationRepository, LibraryListResult } from './repository'
import { hasBulkCleanFilter } from './bulk-clean-filter'
import type { FileAudioStore } from './audio-store'

/** Input for persisting a successful generation. */
export interface SaveInput {
  text: string
  voiceId: string
  model?: Model | null
  format?: Format
  speed?: number | null
  metadata?: Metadata
}

/**
 * A saved generation plus the transient list of tag fields/paths skipped for its
 * format (FR-021). `skippedTags` is `[]` when everything was embedded and `['*']`
 * for untaggable formats; it is surfaced to the client but never persisted.
 */
export interface SaveResult extends Generation {
  skippedTags: string[]
}

const canHoldTags = (format: Format): boolean => (formatInfo(format)?.taggable ?? 'none') !== 'none'

function mergeTags(current: Metadata, patch: MetadataPatch): Metadata {
  return Object.fromEntries(Object.entries({ ...current, ...patch }).filter(([, value]) => value !== null && value !== undefined))
}

/**
 * Composes the metadata repository and the path-based audio store into the
 * library use-cases (save / list / get / read audio / delete). Audio is
 * resolved by the stored `path`, so legacy `audio/<id>.mp3` files and new dated
 * files both work.
 */
export class LibraryService {
  constructor(
    private readonly repo: GenerationRepository,
    private readonly audio: FileAudioStore,
    private readonly clock: () => Date = () => new Date(),
    private readonly idFn: () => string = newId,
    /**
     * Optional metadata tagger. When present, audio is tagged before it is
     * written (a tagging failure fails only this item — nothing is saved). When
     * absent (e.g. plain unit tests), audio is stored untagged.
     */
    private readonly tagger?: AudioTagger,
    /**
     * Optional read-only audio-properties reader (006 · R-AUDIOPROPS). When
     * present, {@link audioPropertiesFor} decodes codec/bitrate/sampleRate/duration
     * from the stored file on demand; absent (plain tests) → empty properties.
     */
    private readonly audioProps?: AudioPropertiesReader,
    /** Optional reader of the Tags in a file, used by {@link reread}. */
    private readonly readTags?: TagReader,
  ) {}

  /** The end of the last call per Recording, running or waiting; see {@link inTurn}. */
  private readonly turns = new Map<string, Promise<void>>()

  /**
   * Runs the calls that change one Recording one after the other, in the order they came: each
   * starts from the row and the file the one before it left (pcsontos/issue-tracker#254). A failed
   * call does not stop the next, and other Recordings do not wait. `work` must not call a public
   * method that takes a turn for the same id: it would wait for itself.
   */
  private inTurn<T>(id: string, work: () => Promise<T>): Promise<T> {
    const run = (this.turns.get(id) ?? Promise.resolve()).then(work)
    const done = () => {
      if (this.turns.get(id) === turn) this.turns.delete(id)
    }
    const turn = run.then(done, done)
    this.turns.set(id, turn)
    return run
  }

  /** Paths a running save, rename or delete is using, a renamed file's old path included; see {@link withFreePath} and {@link deleteAudio}. */
  private readonly claimedPaths = new Set<string>()

  /**
   * Whether a Recording has this path: its row points to it, or a running call uses it. A missing
   * file does not free the path (pcsontos/issue-tracker#258).
   */
  private isHeld(path: string): boolean {
    return this.claimedPaths.has(path) || this.repo.hasPath(path)
  }

  /**
   * Picks a free path for `slug` in `dir` and keeps it taken until `work` is over. The file only
   * appears there during `work`, so without this another Recording could get the same path and
   * overwrite it (pcsontos/issue-tracker#256). `current` is the path of the Recording being
   * renamed: it counts as free for itself, but stays taken for others, as a failed rename moves
   * the file back.
   */
  private async withFreePath<T>(
    dir: string,
    slug: string,
    ext: string,
    work: (path: string) => Promise<T>,
    current?: string,
  ): Promise<T> {
    const join = (name: string) => (dir ? `${dir}/${name}` : name)
    const isTaken = (path: string) =>
      path !== current && (this.audio.existsAtSync(path) || this.isHeld(path))
    const path = join(allocateFilename(slug, ext, (name) => isTaken(join(name))))
    const claims = current === undefined ? [path] : [path, current]
    for (const claim of claims) this.claimedPaths.add(claim)
    try {
      return await work(path)
    } finally {
      for (const claim of claims) this.claimedPaths.delete(claim)
    }
  }

  /**
   * Deletes the file of a Recording whose row is already gone, unless another Recording has the
   * path: earlier versions could give a missing file's path to a second one. The path stays taken
   * until the file is gone, so that no new Recording gets it in the meantime.
   */
  private async deleteAudio(path: string): Promise<void> {
    if (this.isHeld(path)) return
    this.claimedPaths.add(path)
    try {
      await this.audio.deleteAt(path)
    } finally {
      this.claimedPaths.delete(path)
    }
  }

  /** Updates the row; throws when a bulk clean has removed it in the meantime. */
  private updateRow(id: string, patch: Parameters<GenerationRepository['update']>[1]): void {
    if (!this.repo.update(id, patch)) throw new NotFoundError(id)
  }

  /**
   * Memoized audio properties keyed by generation id. A recording's audio STREAM is
   * not changed by EchoRecall (retagging rewrites only metadata frames), so a decoded
   * result stays valid until a {@link reread} finds the file changed outside (AAC and PCM
   * files are not checked, so theirs lasts for the life of the process) — sparing a disk
   * read + WASM decode for every row of every list request (R-AUDIOPROPS). Only successful
   * reads are cached, so a temporarily missing/unreadable file is retried on a later request.
   */
  private readonly audioPropsCache = new Map<string, AudioProperties>()

  /**
   * 006 · R-AUDIOPROPS — read-only audio properties for a row, computed on read
   * from its stored file. Returns an empty object when no reader is configured or
   * the file is missing/unreadable (never throws — a single bad file must not break
   * listing). Nothing is persisted.
   */
  async audioPropertiesFor(generation: Generation): Promise<AudioProperties> {
    if (!this.audioProps) return {}
    const cached = this.audioPropsCache.get(generation.id)
    if (cached) return cached
    try {
      if (!(await this.audio.existsAt(generation.path))) return {}
      const props = await this.audioProps(await this.audio.readAt(generation.path))
      this.audioPropsCache.set(generation.id, props)
      return props
    } catch {
      return {}
    }
  }

  /**
   * Persist a successful generation. The (already-tagged in US2) audio is written
   * to a dated, collision-safe, title-slug path first, then the metadata row is
   * inserted referencing that `path`; if the insert fails, the orphan audio file
   * is removed so a saved entry always has a readable audio file.
   *
   * The filename is the title slug under `audio/YYYY/MM/DD/`, with a numeric
   * suffix on same-day collisions and a UUID fallback when the title yields no
   * usable slug (FR-025/029).
   *
   * When a tagger is configured the audio is tagged BEFORE it is written, so a
   * tagging failure aborts this item with nothing persisted (FR-006). The
   * returned {@link SaveResult} carries the per-format `skippedTags` notice.
   */
  async save(input: SaveInput, bytes: Buffer): Promise<SaveResult> {
    const id = this.idFn()
    const createdAt = this.clock()
    const format: Format = input.format ?? 'mp3'
    const metadata: Metadata = input.metadata ?? {}

    // Tag first: if embedding fails it throws before anything is written/inserted.
    let toWrite = bytes
    let skippedTags: string[] = []
    if (this.tagger) {
      const tagged = await tagAudio(this.tagger, format, bytes, metadata)
      toWrite = tagged.bytes
      skippedTags = tagged.skipped
    }

    const ext = formatInfo(format)?.ext ?? format
    const dir = `audio/${datedDir(createdAt)}`
    const slug = slugify(metadata.title ?? '') || id
    return this.withFreePath(dir, slug, ext, async (path) => {
      const generation: Generation = {
        id,
        text: input.text,
        voiceId: input.voiceId,
        model: input.model ?? null,
        format,
        speed: input.speed ?? null,
        createdAt: createdAt.toISOString(),
        path,
        metadata,
      }

      await this.audio.saveAt(path, toWrite)
      try {
        this.repo.insert({ ...generation, file: await this.audio.stampAt(path) })
      } catch (err) {
        // Best-effort cleanup of the orphan audio; never let a cleanup failure mask
        // the original metadata-insert error.
        try {
          await this.audio.deleteAt(path)
        } catch {
          // intentionally ignored — `err` below is the meaningful failure
        }
        throw err
      }
      return { ...generation, skippedTags }
    })
  }

  /**
   * Composable server-side library query (FR-034–036): search + filter + sort +
   * pagination, returning the requested page plus the full match `total`. An
   * empty query lists everything newest-first.
   */
  list(query: LibraryQuery = {}): LibraryListResult {
    return this.repo.list(query)
  }

  filterValues(): LibraryFilterValues {
    return this.repo.filterValues()
  }

  get(id: string): Generation {
    const generation = this.repo.get(id)
    if (!generation) throw new NotFoundError(id)
    return generation
  }

  /** Read stored audio for replay/download by its stored path; never contacts the provider. */
  async readAudio(id: string): Promise<Buffer> {
    const generation = this.repo.get(id)
    if (!generation || !(await this.audio.existsAt(generation.path))) throw new NotFoundError(id)
    return this.audio.readAt(generation.path)
  }

  /**
   * Rename a saved item's file from a new human name (FR-031), without
   * re-synthesis. The name is run through the same {@link slugify} rules as
   * generation, kept in its original dated folder, and disambiguated with a
   * numeric suffix on collision (never overwriting another file). The extension
   * is immutable (taken from the current file). An empty/un-sluggable name is
   * rejected and the original file/name are left untouched. Renaming to the same
   * effective name is a no-op. The file's stamp is not recorded: a rename changes neither
   * value, and recording them would hide an outside edit made before it.
   */
  rename(id: string, newName: string): Promise<Generation> {
    return this.inTurn(id, () => this.moveFile(id, newName))
  }

  private async moveFile(id: string, newName: string): Promise<Generation> {
    const generation = this.repo.get(id)
    if (!generation) throw new NotFoundError(id)

    const slug = slugify(newName)
    if (!slug) throw new InvalidFilenameError()

    const oldPath = generation.path
    const slash = oldPath.lastIndexOf('/')
    const dir = slash >= 0 ? oldPath.slice(0, slash) : ''
    const oldName = slash >= 0 ? oldPath.slice(slash + 1) : oldPath
    const dot = oldName.lastIndexOf('.')
    const ext = dot >= 0 ? oldName.slice(dot + 1) : (formatInfo(generation.format)?.ext ?? generation.format)

    const move = async (newPath: string): Promise<Generation> => {
      if (newPath === oldPath) return generation

      await this.audio.rename(oldPath, newPath)
      try {
        this.updateRow(id, { path: newPath })
      } catch (err) {
        // Roll the file back so the row and the file never disagree.
        try {
          await this.audio.rename(newPath, oldPath)
        } catch {
          // intentionally ignored — `err` below is the meaningful failure
        }
        throw err
      }
      return this.get(id)
    }
    return this.withFreePath(dir, slug, ext, move, oldPath)
  }

  /**
   * Replace a saved item's embedded metadata (FR-030) without re-synthesis: the
   * stored audio is re-tagged in memory and written back, then the persisted tag
   * set is replaced as a whole (clearing a field removes it). A tagging failure
   * throws before anything is written, so the original file and row are left
   * untouched. Untaggable containers (AAC/PCM) skip the rewrite but still persist
   * the editable tag set. Editing the title here never renames the file.
   *
   * A file changed outside EchoRecall is refused with {@link FileChangedError}: writing it
   * would overwrite Tags the row does not hold yet (ADR 0003). It is checked again right before
   * the write, as tagging takes time; a change between that check and the write goes unnoticed.
   */
  updateMetadata(id: string, metadata: Metadata): Promise<Generation> {
    return this.inTurn(id, () => this.retag(id, metadata))
  }

  private async retag(id: string, metadata: Metadata): Promise<Generation> {
    const generation = this.repo.get(id)
    if (!generation) throw new NotFoundError(id)

    let file: FileStamp | undefined
    if (this.tagger && canHoldTags(generation.format)) {
      await this.refuseChangedFile(generation)
      const current = await this.audio.readAt(generation.path)
      // Tag first: a failure throws here, before the write — original file intact.
      // The previous tag set goes along so fields the user cleared are removed.
      const { bytes } = await tagAudio(
        this.tagger,
        generation.format,
        current,
        metadata,
        generation.metadata,
      )
      await this.refuseChangedFile(generation)
      await this.audio.saveAt(generation.path, bytes)
      file = await this.audio.stampAt(generation.path)
    }

    this.updateRow(id, { metadata, file })
    return this.get(id)
  }

  private async refuseChangedFile(generation: Generation): Promise<void> {
    if (!(await this.checkFile(generation)).changed) return
    this.get(generation.id) // a bulk clean may have removed the row, and its stored values with it
    throw new FileChangedError(generation.id)
  }

  /**
   * Atomic combined edit (the PATCH composition): rename and/or retag in one call
   * without a partial-success window. The filename is validated up front (an
   * un-sluggable name rejects before any mutation), then metadata is retagged BEFORE
   * the rename — {@link retag} tags in memory and throws before writing, so a
   * tagging failure leaves the file, its name, and the persisted tags all untouched
   * (vs. rename-first, which would commit the rename and then fail the retag). `metadata`
   * holds only the Tags to change; they are merged into the row's current set, so a client
   * with an outdated copy never writes old values back. If the row no longer holds one of
   * the values in `base` (a Re-read or another edit has changed it since the client read it),
   * the edit is refused with {@link FileChangedError}. A bulk edit sends no `base`: it
   * overwrites on purpose. Returns the entry with its final filename + tag set.
   */
  update(id: string, patch: RecordingEdit): Promise<Generation> {
    return this.inTurn(id, () => this.applyEdit(id, patch))
  }

  private async applyEdit(id: string, patch: RecordingEdit): Promise<Generation> {
    let updated = this.get(id) // 404 if missing
    if (patch.filename !== undefined && !slugify(patch.filename)) throw new InvalidFilenameError()
    if (patch.metadata !== undefined) {
      const saved: MetadataPatch = updated.metadata
      const outdated = Object.entries(patch.base ?? {}).some(
        ([tag, value]) => !isDeepStrictEqual(saved[tag as keyof Metadata] ?? null, value ?? null),
      )
      if (outdated) throw new FileChangedError(id)
      updated = await this.retag(id, mergeTags(updated.metadata, patch.metadata))
    }
    if (patch.filename !== undefined) updated = await this.moveFile(id, patch.filename)
    return updated
  }

  /**
   * Re-read: update a Recording's Tags from its file, if the file changed outside
   * EchoRecall since it was last written or Re-read (or was never recorded). The file wins,
   * so a Tag it does not carry is cleared. What the file cannot tell stays as it is: Rating, and
   * custom fields the format cannot store, taglib-wasm does not give back, or an old version left
   * only garbled. The file itself is never written. Formats that cannot hold Tags are skipped as unchanged.
   */
  reread(id: string): Promise<RereadOutcome> {
    return this.inTurn(id, () => this.readFromFile(id))
  }

  private async readFromFile(id: string): Promise<RereadOutcome> {
    const generation = this.get(id)
    const { path, format, metadata: current } = generation
    if (!canHoldTags(format)) return 'unchanged'
    if (!this.readTags) return 'unreadable'

    let file: FileStamp
    let tags: Metadata
    try {
      // Taken before the read: a write that lands during it shows up on the next Re-read.
      const check = await this.checkFile(generation)
      if (!check.changed) return 'unchanged'
      file = check.file
      this.audioPropsCache.delete(id)
      tags = await this.readTags(format, await this.audio.readAt(path), current)
    } catch {
      return 'unreadable'
    }

    const { rating } = current
    const metadata: Metadata = rating === undefined ? tags : { ...tags, rating }
    this.updateRow(id, { metadata, file })
    return isDeepStrictEqual(metadata, current) ? 'unchanged' : 'updated'
  }

  private rereadAllRun?: Promise<RereadCounts>

  /**
   * Re-read every Recording, newest first; a file that cannot be read does not stop the rest.
   * A call during a run joins it, so two tabs loading at once read each file once and both
   * learn what changed.
   */
  rereadAll(): Promise<RereadCounts> {
    this.rereadAllRun ??= this.runRereadAll().finally(() => {
      this.rereadAllRun = undefined
    })
    return this.rereadAllRun
  }

  private async runRereadAll(): Promise<RereadCounts> {
    const counts: RereadCounts = { updated: 0, unchanged: 0, unreadable: 0 }
    for (const id of this.repo.ids()) {
      try {
        counts[await this.reread(id)]++
      } catch (err) {
        if (err instanceof NotFoundError) continue // deleted during the run
        console.error(`[library-service] Re-read failed for ${id}`, err)
        counts.unreadable++
      }
    }
    return counts
  }

  /** The file as it is now, and whether that differs from what EchoRecall last recorded. Throws when it is missing. */
  private async checkFile({ id, path }: Generation): Promise<{ file: FileStamp; changed: boolean }> {
    const file = await this.audio.stampAt(path)
    return { file, changed: !isDeepStrictEqual(file, this.repo.fileStamp(id)) }
  }

  /**
   * Permanently delete an entry and its audio; a file another Recording shares stays. Waits for a
   * running edit, which would otherwise write the file back.
   */
  delete(id: string): Promise<void> {
    return this.inTurn(id, () => this.remove(id))
  }

  private async remove(id: string): Promise<void> {
    // Resolve the path before deleting the row so we know which file to remove.
    const generation = this.repo.get(id)
    const existed = this.repo.delete(id)
    if (!existed) throw new NotFoundError(id)
    if (generation) await this.deleteAudio(generation.path)
  }

  /**
   * Bulk-clean the library by date and/or voice (FR-037): remove every matching
   * row and its stored audio, returning how many were deleted and their ids (so a
   * client can drop them from its selection and unsaved edits). At least one
   * filter is required — an empty filter is rejected so this can never wipe the
   * whole library (the UI also confirms before calling). File deletion is
   * best-effort per row: a missing/locked file never aborts cleaning the rest.
   * The rows go at once; each file goes after the edit running on it, if any. A file another
   * Recording shares stays.
   */
  async bulkClean(filter: BulkCleanFilter): Promise<{ deleted: number; ids: string[] }> {
    if (!hasBulkCleanFilter(filter)) {
      throw new DomainError(
        'EMPTY_INPUT',
        'At least one filter (date range or voice) is required to clean the library.',
      )
    }
    const removed = this.repo.bulkDelete(filter)
    for (const generation of removed) {
      try {
        await this.inTurn(generation.id, () => this.deleteAudio(generation.path))
      } catch {
        // intentionally ignored — the row is already gone; an orphan file must
        // not stop us cleaning the remaining matches.
      }
    }
    return { deleted: removed.length, ids: removed.map((g) => g.id) }
  }
}
