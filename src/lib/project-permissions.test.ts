import { describe, expect, it } from 'vitest'
import { isProjectOwner } from './project-permissions'

describe('isProjectOwner', () => {
  it('returns true when the user is the project owner', () => {
    expect(isProjectOwner('user-1', 'user-1')).toBe(true)
  })

  it('returns false when the user is not the project owner', () => {
    expect(isProjectOwner('user-2', 'user-1')).toBe(false)
  })
})