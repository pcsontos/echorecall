import { describe, expect, it } from 'vitest'
import { splitFilename } from '../../app/utils/splitFilename'

// A stored Recording filename split into its editable base and its fixed extension.
describe('splitFilename', () => {
  it('splits at the last dot, keeping the dot with the extension', () => {
    expect(splitFilename('harmadik-lecke.mp3')).toEqual({ base: 'harmadik-lecke', ext: '.mp3' })
    expect(splitFilename('v1.2.final.wav')).toEqual({ base: 'v1.2.final', ext: '.wav' })
  })

  it('treats a name without an extension, or a leading-dot name, as all base', () => {
    expect(splitFilename('README')).toEqual({ base: 'README', ext: '' })
    expect(splitFilename('.hidden')).toEqual({ base: '.hidden', ext: '' })
    expect(splitFilename('')).toEqual({ base: '', ext: '' })
  })
})
