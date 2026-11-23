import { describe, expect, it } from 'vitest'

import {
  APP_ID,
  PRODUCT_NAME,
  TAG_PREFIX,
  channelFor,
  identityFor,
  isPrerelease,
  versionFromTag,
} from './release'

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

  it('puts a staging build on its own channel', () => {
    // Not beta, which is what it got while this function knew only three
    // channels. The release workflow publishes a `-staging` build to the
    // `staging` feed, so an app asking for `beta` would offer a laptop
    // pointed at staging the installer meant for a client.
    expect(channelFor('0.1.0-staging.1')).toBe('staging')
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

describe('identityFor', () => {
  it('keeps the name and id every installed copy already has', () => {
    // Pinned, not derived. These two strings are the install directory and
    // the uninstall key of every production examiner in the field: change
    // one and the next update installs beside the old app instead of over
    // it, and the one that launches opens an empty database.
    expect(identityFor('1.4.0')).toEqual({
      appId: 'in.mergeconflict.extraschool.examiner',
      productName: 'ExtraSchool Spell Bee Examiner',
    })
  })

  it('makes a staging build a different app from the production one', () => {
    const staging = identityFor('0.1.0-staging.1')
    const production = identityFor('0.1.0')

    // Both have to differ. The appId is the uninstall key NSIS looks up to
    // decide what to replace; the productName is the install directory and
    // the userData folder. Sharing either one is what put a staging build
    // on top of production and handed it production's database.
    expect(staging.appId).not.toBe(production.appId)
    expect(staging.productName).not.toBe(production.productName)
  })

  it('says which is which where a person will read it', () => {
    // The product name is the Start menu entry, the window title and the
    // folder in Program Files. On a laptop with both installed, it is the
    // only thing that tells them apart.
    expect(identityFor('0.1.0-staging.1').productName).toContain('Staging')
  })

  it('leaves a prerelease of production alone', () => {
    // A beta is the production app on its way to `latest`: same portal, and
    // it has to update in place. Giving it its own identity would strand the
    // install instead of updating it.
    for (const version of ['1.4.0-beta.2', '2.0.0-alpha.1', '1.4.0-rc.1']) {
      expect(identityFor(version)).toEqual({ appId: APP_ID, productName: PRODUCT_NAME })
    }
  })
})
