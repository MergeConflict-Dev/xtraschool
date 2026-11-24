import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import type { Configuration } from 'electron-builder'

import { channelFor, identityFor } from './src/shared/release'

/**
 * Packaging (EX-013). Built by .github/workflows/release.yml on a
 * windows-latest runner, triggered by an `examiner-v*` tag.
 *
 * TypeScript rather than YAML because two of these fields are not constants.
 * `appId` and `productName` are what Windows uses to decide whether two
 * installs are the same app, and a staging build must not be the same app as
 * the production one -- it points at a different backend, and while it shared
 * an identity it installed over production and inherited its database.
 *
 * electron-builder looks for `electron-builder.{yml,yaml,json,json5,toml,js,
 * cjs,ts}` in the project directory, in that order, and calls the default
 * export with the request if it is a function (app-builder-lib
 * out/util/config/load.js). So this file is found by the same convention the
 * YAML was, with no flag to pass and no way to build without it.
 *
 * Nothing here decides anything on its own: every per-build value comes from
 * src/shared/release.ts, which the running app reads too.
 */
export default function config({ projectDir }: { projectDir: string }): Configuration {
  // The version, not an environment variable. The release workflow stamps it
  // into package.json from the tag before this runs, and it is the same
  // string the installed app later reads back with `app.getVersion()` -- so
  // the installer and the app inside it cannot disagree about which app they
  // are. A variable read here and again in the main bundle could be set on
  // one step and forgotten on the other, and that failure is a staging app
  // sitting in its own directory writing to production's data.
  //
  // projectDir rather than cwd: electron-builder passes it, and it is right
  // whichever directory the command was run from.
  const { version } = JSON.parse(readFileSync(join(projectDir, 'package.json'), 'utf8')) as {
    version: string
  }
  const { appId, productName } = identityFor(version)

  return {
    appId,
    productName,
    copyright: 'Copyright © ExtraSchool',

    directories: {
      output: 'release',
      buildResources: 'build',
    },

    // build/icon.ico is generated from assets/icon.png by `make:icon`, using
    // Electron's own nativeImage -- see build/README.md. electron-builder
    // finds it by convention from directories.buildResources above.

    files: ['out/**', 'package.json'],

    // No native rebuild. better-sqlite3 is the only native dependency and it
    // ships N-API prebuilds (prebuilds/win32-x64.node), which are ABI-stable
    // across Node and Electron — the e2e launch test proves the app opens its
    // database in a real Electron process using exactly this binary.
    //
    // With the default (true), electron-builder runs @electron/rebuild, which
    // shells out to node-gyp, which needs Visual Studio Build Tools. That made
    // an installer impossible to build on a machine with only Node, for no
    // benefit.
    //
    // DANGER: this is safe only while every native dependency is N-API. Adding
    // one that is not would silently package a binary built for Node's ABI,
    // and the app would die on require() at launch on the examiner's machine.
    // The e2e launch test is what catches that, so do not delete it.
    npmRebuild: false,

    // Piper and its voice, fetched by scripts/fetch-piper.mjs into resources/.
    // extraResources, not files: these are a native executable and a 63 MB
    // model, and anything inside the asar has to be unpacked before it can be
    // spawned. They land in process.resourcesPath/piper, which
    // main/tts/piper.ts resolves.
    //
    // The build fails loudly if they are missing rather than shipping an
    // installer whose every word falls back to the system voice -- a defect an
    // examiner would only find in front of a room.
    extraResources: [{ from: 'resources/piper', to: 'piper', filter: ['**/*'] }],

    win: {
      target: [{ target: 'nsis', arch: ['x64'] }],
      // There is no code-signing certificate, by decision: one costs more per
      // year than this project's entire cloud bill, for an app a few dozen
      // examiners install once. Windows SmartScreen warns on first run and
      // they click "More info" then "Run anyway" — EX-013 writes that into the
      // install notes.
      //
      // The consequence for updates: electron-updater normally checks that a
      // downloaded installer is signed by the same publisher as the running
      // app, and with nothing signed that check can only fail. Turning it off
      // is not optional here, it is the other half of the same decision.
      verifyUpdateCodeSignature: false,
    },

    nsis: {
      oneClick: false,
      perMachine: false,
      allowToChangeInstallationDirectory: true,
      // Uninstalling takes the word list, the recordings, the sessions and
      // the sign-in with it. Leaving them behind made "uninstall and
      // reinstall" -- the first thing anyone tries -- do nothing at all:
      // the new install found the old database and carried on, so a
      // machine in a bad state stayed in it.
      //
      // This does NOT fire on an update, which is the dangerous reading.
      // electron-builder guards it (templates/nsis/uninstaller.nsh):
      //
      //     !ifdef DELETE_APP_DATA_ON_UNINSTALL
      //       ${ifNot} ${isUpdated}
      //
      // and the installer always passes `--updated` when it runs the old
      // uninstaller during an update (templates/nsis/include/installUtil.nsh).
      // So an examiner updating mid-season keeps everything; only an
      // uninstall from Add/Remove Programs clears it.
      //
      // The cost, accepted deliberately: an examiner who uninstalls to fix
      // something loses any session that has not reached the portal, and
      // re-syncs twelve thousand recordings afterwards. Contests run over
      // a video call with the examiner online throughout, so that re-sync
      // is a few minutes rather than an evening -- which is the condition
      // this decision rests on. If sessions ever run offline, weigh it
      // again.
      deleteAppDataOnUninstall: true,
    },

    // electron-updater reads releases from this repository directly. No
    // separate update server, no bucket, nothing to pay for or keep alive out
    // of season.
    publish: {
      provider: 'github',
      owner: 'MergeConflict-Dev',
      repo: 'xtraschool',

      // Which feed this build publishes to, from the same function the app
      // calls to decide which feed to read. The two were computed separately
      // -- here from the tag in shell, there from the version in TypeScript
      // -- and they had already drifted: a `-staging` build published to
      // `staging` while the app inside it asked for `beta`, so a staging
      // laptop would have taken a client's beta build as an update.
      channel: channelFor(version),

      // Draft, so that building a release and *becoming* the update feed for
      // every installed copy are two separate decisions. The repo's
      // deployment rule is the same one: production goes out on a tag, behind
      // an approval.
      releaseType: 'draft',

      // No `v`. This is not cosmetic -- it keeps a desktop release from
      // deploying the backend.
      //
      // electron-builder names the GitHub release itself, `githubTagPrefix(
      // info) + version`, defaulting to `v`. That tag is unrelated to the
      // `examiner-v*` tag that starts the workflow, and it does not exist
      // until somebody publishes the draft, at which point GitHub creates it.
      // A release tagged `v0.1.0` would therefore create a `v0.1.0` git tag,
      // and .github/workflows/deploy.yml triggers production on `v*` -- so
      // publishing an examiner build would deploy the API and the portal.
      // That is exactly the collision release.yml's own comment set out to
      // avoid, reintroduced from the other side by the publisher.
      //
      // This said `tagNamePrefix: ''` and had done since beta.4, and it had
      // never once worked. The helper tests the prefix for truth, not for
      // presence, so the empty string falls past it to the `v` default
      // (builder-util-runtime/out/publishOptions.js):
      //
      //     if (options.tagNamePrefix) return options.tagNamePrefix
      //     if (options.vPrefixedTagName ?? true) return "v"
      //     return ""
      //
      // Every draft on the repository is tagged `v<version>` as a result.
      // None has ever been published, so nothing has deployed off one yet,
      // and `vPrefixedTagName: false` is the one way to reach that last line.
      //
      // The prefix cannot be `examiner-v` instead. electron-updater skips any
      // release whose tag is not valid semver (GitHubProvider.js: `if
      // (!semver.valid(hrefTag)) continue`), and `examiner-v0.1.0` is not --
      // auto-update would silently find nothing. A bare version is valid
      // semver and does not match `v*`, which is the only thing that
      // satisfies both.
      vPrefixedTagName: false,
    },

    // One name per version, so a downloads folder with three of these in it
    // says which is which. Not ${productName}: the version already carries
    // `-staging`, and a filename with a space in it is one more thing to go
    // wrong between a browser and an examiner.
    artifactName: 'ExtraSchool-Examiner-${version}-setup.${ext}',
  }
}
