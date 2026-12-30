import { expect, it } from 'vitest'
import { newId } from '../../src/core/shared/ids'
import { isUuid } from '../../src/core/shared/uuid'

it('takes the ids made here, and nothing else', () => {
  expect(isUuid(newId())).toBe(true)
  for (const value of ['', 'x', '../audio/a', `${newId()}/..`, `${newId()}\n`, ` ${newId()}`, 5, null, undefined, [newId()], {}]) {
    expect(isUuid(value)).toBe(false)
  }
})
