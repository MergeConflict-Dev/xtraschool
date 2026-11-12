import { describe, expect, it } from 'vitest'

import { TAG_PREFIX, channelFor, isPrerelease, versionFromTag } from './release'

describe('versionFromTag', () => {
  it('reads a release version', () => {
    expect(versionFromTag('examiner-v1.4.0')).toBe('1.4.0')
  })

  it('reads a prerelease version', () => {
    expect(versionFromTag('examiner-v1.4.0-beta.2')).toBe('1.4.0-beta.2')
  })

  it('refuses a tag meant for something else', () => {
    // `v1.2.3` will belong to the API and the portal (SH-023). A shared tag
    // would deploy a backend because somebody shipped a desktop fix.
    expect(versionFromTag('v1.4.0')).toBeNull()
    expect(versionFromTag('api-v1.4.0')).toBeNull()
  })

  it('refuses a version electron-updater cannot compare', () => {
    // The consequence of accepting one is not a crash: the app simply never
    // offers the update, and nothing anywhere says why.
    expect(versionFromTag('examiner-v1.4')).toBeNull()
    expect(versionFromTag('examiner-vfinal')).toBeNull()
    expect(versionFromTag('examiner-v1.4.0.1')).toBeNull()
    expect(versionFromTag('examiner-v')).toBeNull()
  })

  it('uses the prefix it publishes', () => {
    expect(versionFromTag(`${TAG_PREFIX}2.0.0`)).toBe('2.0.0')
  })
})

describe('channelFor', () => {
  it('puts a plain version on latest', () => {
    // Named `latest` rather than `stable` because that is what
    // electron-builder writes by default; renaming it would strand every
    // already-installed app looking for a feed that no longer exists.
    expect(channelFor('1.4.0')).toBe('latest')
  })

  it('puts a beta on beta', () => {
    expect(channelFor('1.4.0-beta.2')).toBe('beta')
  })

  it('puts an alpha on alpha', () => {
    expect(channelFor('2.0.0-alpha.1')).toBe('alpha')
  })

  it('treats any other prerelease as a beta rather than as stable', () => {
    // The safe direction. An unrecognised prerelease landing on `latest`
    // would push a test build to every installed examiner.
    expect(channelFor('1.4.0-rc.1')).toBe('beta')
    expect(channelFor('1.4.0-pilot')).toBe('beta')
  })

  it('does not mistake a patch number for a prerelease', () => {
    expect(channelFor('1.0.10')).toBe('latest')
  })
})

describe('isPrerelease', () => {
  it('agrees with the channel, so the two cannot drift', () => {
    // A beta release not marked prerelease is the newest release on the
    // repository's front page, which is where somebody goes to fetch the
    // installer for an examiner.
    expect(isPrerelease('1.4.0')).toBe(false)
    expect(isPrerelease('1.4.0-beta.1')).toBe(true)
    expect(isPrerelease('1.4.0-alpha.1')).toBe(true)
  })
})
