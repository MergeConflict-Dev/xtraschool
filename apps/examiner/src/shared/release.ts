/**
 * Release versions and update channels (EX-013).
 *
 * Shared because two places have to agree about them and they are a long way
 * apart: the GitHub workflow that builds an installer, and the running app
 * deciding which feed to ask for updates. If they disagree, a beta build
 * silently follows the stable channel and updates itself out of the beta —
 * which looks like the update system working, and is the bug.
 *
 * Imports nothing, like the rest of src/shared.
 */

/**
 * Channels, as electron-updater names them.
 *
 * `latest` is what electron-builder writes by default, so stable keeps that
 * name rather than something tidier like `stable`: renaming it would mean
 * every already-installed app stops finding its feed.
 *
 * `staging` is the one channel that is not a stage on the way to `latest`.
 * It points at a different backend, so a staging build is a different app
 * that happens to share a source tree -- see `identityFor`.
 */
export type Channel = 'latest' | 'beta' | 'alpha' | 'staging'

/** `examiner-v1.4.0`, `examiner-v1.4.0-beta.2`. */
export const TAG_PREFIX = 'examiner-v'

/**
 * Semver, loosely: three numbers and an optional prerelease.
 *
 * Deliberately not permissive. A tag is the only thing that decides what a
 * release calls itself, and `examiner-v1.4` or `examiner-vfinal` produces an
 * installer whose version electron-updater cannot compare — so it never
 * offers the update, and nothing anywhere says why.
 */
const VERSION = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/

export function versionFromTag(tag: string): string | null {
  if (!tag.startsWith(TAG_PREFIX)) return null
  const version = tag.slice(TAG_PREFIX.length)
  return VERSION.test(version) ? version : null
}

/**
 * Which feed a build of this version should follow.
 *
 * Derived from the version rather than configured per environment, because
 * the version is what ships inside the installer. A build flag could be set
 * wrong once and then every later update of that install is wrong too — the
 * app would have no way of knowing it was on the wrong channel.
 */
export function channelFor(version: string): Channel {
  const match = VERSION.exec(version)
  const prerelease = match?.[4]
  if (!prerelease) return 'latest'
  if (prerelease.startsWith('alpha')) return 'alpha'
  if (prerelease.startsWith('staging')) return 'staging'
  return 'beta'
}

/**
 * What this build calls itself to Windows.
 *
 * Two installs of this app can be on one machine, and one of them is pointed
 * at a different backend. Windows decides whether they are two apps or one
 * from these two strings and nothing else:
 *
 *   appId        the GUID NSIS derives its uninstall key from. The installer
 *                looks that key up and removes whatever it finds there
 *                first, so a shared one means the second installer silently
 *                replaces the first.
 *   productName  the install directory, the shortcut, and -- through
 *                `app.setName` in main/index.ts -- `userData`, which is
 *                where the database, the device identity and the logs live.
 *
 * Both were constants, so a staging build installed over the production one
 * and inherited its database. `adoptPortal` then did what it is supposed to
 * and emptied the word list, because the portal had changed under it.
 *
 * Derived from the version for the same reason `channelFor` is: the version
 * is stamped from the tag and travels inside the installer, so there is no
 * build flag to set wrong, and the installer and the app it installs cannot
 * disagree about which app they are.
 *
 * Only staging separates. A beta or an alpha is a prerelease of production,
 * pointed at the production portal and meant to update into `latest` in
 * place -- giving those their own identity would strand them instead.
 */
export const APP_ID = 'in.mergeconflict.extraschool.examiner'
export const PRODUCT_NAME = 'ExtraSchool Spell Bee Examiner'

export interface Identity {
  /** Reverse-DNS, and the NSIS uninstall key. */
  appId: string
  /** Install directory, shortcut, window title, and `userData`. */
  productName: string
}

export function identityFor(version: string): Identity {
  if (channelFor(version) !== 'staging') {
    // Exactly the strings every installed copy already carries. Changing one
    // is not a rename: the app would look for its database in a folder that
    // does not exist and open a new empty one, mid-season, silently.
    return { appId: APP_ID, productName: PRODUCT_NAME }
  }
  return { appId: `${APP_ID}.staging`, productName: `${PRODUCT_NAME} (Staging)` }
}

/**
 * Whether GitHub should mark the release as a prerelease.
 *
 * Kept beside `channelFor` so the two cannot drift: a release on the beta
 * channel that is not marked prerelease shows up as the newest release on
 * the repository's front page, which is where people look for the installer
 * to hand to an examiner.
 */
export function isPrerelease(version: string): boolean {
  return channelFor(version) !== 'latest'
}
