import { loadSpeechCatalog } from '#core'
import { resolveActiveApiKey, resolveActiveBaseUrl } from '../../utils/container'
import { respondError } from '../../utils/errors'

// GET /api/tts/catalog — built-in voices ∪ the Gateway's voices, and only the Gateway's speech
// models (#240). Discovery failure is a 200 with no model + catalogError; it never 401s Generate.
// Without an address (#238) or key nothing is asked: catalogError is NO_BASE_URL or NO_KEY.
export default defineEventHandler(async (event) => {
  try {
    return await loadSpeechCatalog({ apiKey: resolveActiveApiKey(), baseURL: resolveActiveBaseUrl() })
  } catch (err) {
    return respondError(event, err)
  }
})
