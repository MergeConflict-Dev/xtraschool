import { describe, expect, it } from 'vitest'

import { roleOf } from './roles'

describe('roleOf', () => {
  it('reads the role the API granted', () => {
    expect(roleOf({ roles: ['organiser'] })).toBe('organiser')
  })

  it('resolves several grants to the most capable', () => {
    // The API will let them do whatever the more capable grant allows, so
    // rendering for the lesser one would hide pages that work.
    expect(roleOf({ roles: ['viewer', 'admin'] })).toBe('admin')
    expect(roleOf({ roles: ['viewer', 'evaluator'] })).toBe('evaluator')
  })

  it('gives a user with no grant the least capable role', () => {
    // A brand new account should find the portal empty, not open. The old
    // placeholder resolved everyone to admin, which was the other way round.
    expect(roleOf({ roles: [] })).toBe('viewer')
    expect(roleOf({})).toBe('viewer')
  })

  it('ignores a role it does not know', () => {
    // An API that grows a seventh role should not make this throw, or crash
    // the whole portal on a value it has never heard of.
    expect(roleOf({ roles: ['superuser', 'evaluator'] })).toBe('evaluator')
    // Judge was dropped; a stale grant must not break the portal either.
    expect(roleOf({ roles: ['judge'] })).toBe('viewer')
    expect(roleOf({ roles: ['superuser'] })).toBe('viewer')
  })
})
