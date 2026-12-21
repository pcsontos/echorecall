import { loadSpeechCatalog } from '#core'
import { resolveActiveApiKey, resolveActiveBaseUrl } from '../../utils/container'
import { respondError } from '../../utils/errors'

// GET /api/tts/catalog — merged built-in ∪ gateway Generate catalog. Discovery
// failure is a 200 with builtin entries + catalogError; it never 401s Generate.
// Without an address (#238) nothing is asked and catalogError is NO_BASE_URL.
export default defineEventHandler(async (event) => {
  try {
    return await loadSpeechCatalog({ apiKey: resolveActiveApiKey(), baseURL: resolveActiveBaseUrl() })
  } catch (err) {
    return respondError(event, err)
  }
})
