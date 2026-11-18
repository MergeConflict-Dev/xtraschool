import { describe, expect, it } from 'vitest'

import { crumbsFor } from './Shell'
import { initials } from './AppHeader'

describe('crumbsFor', () => {
  it('starts at Modules and stops there on the modules page', () => {
    expect(crumbsFor('/modules')).toEqual([{ label: 'Modules', to: '/modules' }])
  })

  it('does not repeat Modules', () => {
    const labels = crumbsFor('/modules').map((crumb) => crumb.label)
    expect(labels.filter((label) => label === 'Modules')).toHaveLength(1)
  })

  it('names a known segment the way the design document does', () => {
    expect(crumbsFor('/spell-bee')).toEqual([
      { label: 'Modules', to: '/modules' },
      { label: 'Spell Bee', to: '/spell-bee' },
    ])
  })

  it('builds a cumulative path, not a flat list', () => {
    expect(crumbsFor('/admin/users').map((crumb) => crumb.to)).toEqual([
      '/modules',
      '/admin',
      '/admin/users',
    ])
  })

  it('falls back to a readable label for a segment it does not know', () => {
    const last = crumbsFor('/evaluations/new-thing')
    expect(last[last.length - 1]?.label).toBe('New thing')
  })

  it('does not print an id as a crumb', () => {
    // The URL carries the contest's id, not its name. A crumb reading
    // "6bd5aa1c B68b 443d…" is worse than one that says what the thing is.
    const crumbs = crumbsFor('/evaluations/6bd5aa1c-b68b-443d-9913-7a318ce481b9')
    expect(crumbs.map((crumb) => crumb.label)).toEqual(['Modules', 'Evaluation', 'Contest'])
  })

  it('survives the root path', () => {
    expect(crumbsFor('/')).toEqual([{ label: 'Modules', to: '/modules' }])
  })
})

describe('initials', () => {
  it('takes the first and last word, not the first two letters', () => {
    expect(initials('Asha Venkatesh')).toBe('AV')
  })

  it('ignores the middle of a long name', () => {
    expect(initials('Rohan Kumar Reddy')).toBe('RR')
  })

  it('gives one letter for one word rather than inventing a second', () => {
    expect(initials('Prakash')).toBe('P')
  })

  it('copes with extra spaces', () => {
    expect(initials('  Asha   Venkatesh  ')).toBe('AV')
  })

  it('does not throw on an empty name', () => {
    expect(initials('')).toBe('?')
    expect(initials('   ')).toBe('?')
  })
})
