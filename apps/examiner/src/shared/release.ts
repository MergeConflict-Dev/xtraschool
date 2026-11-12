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
 */
export type Channel = 'latest' | 'beta' | 'alpha'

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
  return 'beta'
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
