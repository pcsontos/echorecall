/** Stable machine-readable error codes shared across the core and adapters. */
export type ErrorCode =
  | 'EMPTY_INPUT'
  | 'INPUT_TOO_LONG'
  | 'TOO_MUCH_MARKUP'
  | 'INVALID_VOICE'
  | 'INVALID_MODEL'
  | 'INVALID_FORMAT'
  | 'INVALID_FILENAME'
  | 'INVALID_BASE_URL'
  | 'INVALID_PREVIEW_LIMIT'
  | 'NO_BASE_URL'
  | 'UPLOAD_TOO_LARGE'
  | 'NO_API_KEY'
  | 'KEY_STORAGE_DISABLED'
  | 'PROVIDER_UNAVAILABLE'
  | 'TAGGING_FAILED'
  | 'FILE_CHANGED'
  | 'NOT_FOUND'
  | 'PREVIEW_NOT_FOUND'

/** Base class for all domain errors. Carries a stable `code`. */
export class DomainError extends Error {
  constructor(
    public readonly code: ErrorCode,
    message: string,
  ) {
    super(message)
    this.name = new.target.name
  }
}

export class EmptyInputError extends DomainError {
  constructor(message = 'Text must not be empty.') {
    super('EMPTY_INPUT', message)
  }
}

export class InputTooLongError extends DomainError {
  constructor(public readonly max: number) {
    super('INPUT_TOO_LONG', `Text exceeds the maximum of ${max} characters.`)
  }
}

export class TooMuchMarkupError extends DomainError {
  constructor(public readonly max: number) {
    super('TOO_MUCH_MARKUP', `Text has more than ${max} Markup instructions, such as [pause 1s].`)
  }
}

export class InvalidVoiceError extends DomainError {
  constructor(public readonly voiceId: string) {
    super('INVALID_VOICE', `Unknown voice: "${voiceId}".`)
  }
}

export class InvalidModelError extends DomainError {
  constructor(public readonly model: string) {
    super('INVALID_MODEL', `Unknown model: "${model}".`)
  }
}

export class InvalidFormatError extends DomainError {
  constructor(
    public readonly format: string,
    message = `Unknown format: "${format}".`,
  ) {
    super('INVALID_FORMAT', message)
  }
}

export class InvalidFilenameError extends DomainError {
  constructor(message = 'Filename is empty or cannot be turned into a valid name.') {
    super('INVALID_FILENAME', message)
  }
}

export class InvalidBaseUrlError extends DomainError {
  constructor(message = 'Enter an absolute http:// or https:// URL.') {
    super('INVALID_BASE_URL', message)
  }
}

export class InvalidPreviewLimitError extends DomainError {
  constructor() {
    super('INVALID_PREVIEW_LIMIT', 'A limit must be a whole number, 0 or larger.')
  }
}

export class UploadTooLargeError extends DomainError {
  constructor(public readonly maxBytes: number) {
    super('UPLOAD_TOO_LARGE', `Uploaded file exceeds the maximum of ${maxBytes} bytes.`)
  }
}

export class NoBaseUrlError extends DomainError {
  constructor() {
    super(
      'NO_BASE_URL',
      'No speech Gateway address is set. Set one in Settings or via the NUXT_OPENAI_BASE_URL environment variable.',
    )
  }
}

export class NoApiKeyError extends DomainError {
  constructor() {
    super(
      'NO_API_KEY',
      'No OpenAI API key is configured. Set one in Settings or via the OPENAI_API_KEY environment variable.',
    )
  }
}

export class KeyStorageDisabledError extends DomainError {
  constructor() {
    super(
      'KEY_STORAGE_DISABLED',
      'In-app key storage is disabled. Set NUXT_APP_SECRET to store an OpenAI key in the app.',
    )
  }
}

export class ProviderUnavailableError extends DomainError {
  constructor(message = 'The text-to-speech provider is currently unavailable.') {
    super('PROVIDER_UNAVAILABLE', message)
  }
}

export class TaggingFailedError extends DomainError {
  constructor(message = 'Failed to write audio metadata.') {
    super('TAGGING_FAILED', message)
  }
}

/**
 * The edit is outdated: the file was changed outside EchoRecall since it was last written or
 * Re-read, or the row no longer holds the values the edit was based on.
 */
export class FileChangedError extends DomainError {
  constructor(public readonly id: string) {
    super('FILE_CHANGED', `The file changed outside EchoRecall; Re-read its Tags first: "${id}".`)
  }
}

export class NotFoundError extends DomainError {
  constructor(public readonly id: string) {
    super('NOT_FOUND', `Generation not found: "${id}".`)
  }
}

/** Never stored, deleted since, or not an id at all. */
export class PreviewNotFoundError extends DomainError {
  constructor() {
    super('PREVIEW_NOT_FOUND', 'The Preview is no longer available.')
  }
}
