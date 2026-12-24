import type { LibraryFilterValues } from '#core'
import { getLibraryService } from '../../utils/container'
import { respondError } from '../../utils/errors'

// GET /api/library/filter-values — the distinct genres and languages of the whole Library,
// whatever page or filter the client shows (pcsontos/issue-tracker#205).
export default defineEventHandler(async (event) => {
  try {
    const values: LibraryFilterValues = (await getLibraryService()).filterValues()
    return values
  } catch (err) {
    return respondError(event, err)
  }
})
