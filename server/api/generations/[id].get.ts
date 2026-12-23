import { getLibraryService } from '../../utils/container'
import { respondError } from '../../utils/errors'
import { toGenerationDto } from '../../utils/serialize'

// Return a single recording's REST shape (incl. its full embedded metadata): the bulk
// tagging preview reads a selected Recording that is not on the loaded page, and the
// inspector shows a Recording again after its Re-read. Read-only; the
// authoritative `path` stays server-side (surfaced as `filename` + `audioUrl`), and the
// audio bytes are still served by GET /api/generations/[id]/audio.
export default defineEventHandler(async (event) => {
  try {
    const id = getRouterParam(event, 'id') ?? ''
    const service = await getLibraryService()
    const generation = service.get(id) // throws NotFoundError → 404 via respondError
    return toGenerationDto(generation, undefined, await service.audioPropertiesFor(generation))
  } catch (err) {
    return respondError(event, err)
  }
})
