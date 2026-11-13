/**
 * Fetch the Piper binary and its voice model into `resources/piper/`.
 *
 * These are 85 MB together and they never change, so they are downloaded
 * rather than committed: a repository carrying them would make every clone
 * pay for them forever, and git keeps them even after a version bump.
 * `resources/` is gitignored for the same reason.
 *
 * **The binary is pinned and it matters.** `rhasspy/piper` 2023.11.14-2 is
 * the last release that ships a standalone executable at all; the successor
 * project is Python wheels only, which in an Electron app would mean
 * bundling an interpreter. The cost of that pin is that newer voice models
 * do not load:
 *
 *     [piper] [error] "aɪ" is not a single codepoint (ids=161,)
 *
 * `cori`, `jenny_dioco` and `alba` all fail that way. Changing the voice to
 * one of those is a change of integration, not of filename. See
 * docs/TODO.md.
 *
 * Idempotent: a file already present with the right digest is left alone, so
 * this is safe to run on every install.
 */

import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const DEST = join(HERE, '..', 'resources', 'piper')

const PIPER = 'https://github.com/rhasspy/piper/releases/download/2023.11.14-2'
const VOICES = 'https://huggingface.co/rhasspy/piper-voices/resolve/main/en/en_GB/alan/medium'

/**
 * Digests, so a truncated download or a changed upstream is a failure here
 * rather than a crash in front of a room. Taken from the files measured on
 * 2026-11-13; see docs/TODO.md for the benchmark they came from.
 */
const FILES = [
  {
    url: `${PIPER}/piper_windows_amd64.zip`,
    name: 'piper_windows_amd64.zip',
    sha256: 'f3c58906402b24f3a96d92145f58acba6d86c9b5db896d207f78dc80811efcea',
    bytes: 22_477_236,
    unzip: true,
  },
  {
    url: `${VOICES}/en_GB-alan-medium.onnx`,
    name: 'en_GB-alan-medium.onnx',
    sha256: '0a309668932205e762801f1efc2736cd4b0120329622adf62be09e56339d3330',
    bytes: 63_201_294,
  },
  {
    url: `${VOICES}/en_GB-alan-medium.onnx.json`,
    name: 'en_GB-alan-medium.onnx.json',
    sha256: 'c0f0d124e5895c00e7c03b35dcc8287f319a6998a365b182deb5c8e752ee8c1e',
    bytes: 4_888,
  },
]

// process.stdout, not console.log: this is a command-line tool whose output
// is its interface, the same convention fake-portal.mjs follows.
function say(line) {
  process.stdout.write(`${line}
`)
}

function digest(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

async function alreadyThere(path, sha256) {
  if (!existsSync(path)) return false
  return digest(await readFile(path)) === sha256
}

async function download(file) {
  const target = join(DEST, file.name)

  if (await alreadyThere(target, file.sha256)) {
    say(`  ${file.name} — already present`)
    return target
  }

  process.stdout.write(`  ${file.name} — fetching ${(file.bytes / 1e6).toFixed(0)} MB… `)
  const response = await fetch(file.url)
  if (!response.ok) throw new Error(`${file.url} answered ${response.status}`)

  const bytes = Buffer.from(await response.arrayBuffer())
  const got = digest(bytes)
  if (got !== file.sha256) {
    // Not written: a wrong file on disk that passes `existsSync` next run is
    // worse than no file, because nothing would try again.
    throw new Error(`${file.name} digest mismatch\n  expected ${file.sha256}\n  got      ${got}`)
  }

  // Write beside and rename, so an interrupted run cannot leave a partial
  // file that the next run trusts.
  const temp = `${target}.partial`
  await writeFile(temp, bytes)
  await rename(temp, target)
  say('ok')
  return target
}

async function main() {
  await mkdir(DEST, { recursive: true })
  say('Piper (apps/examiner/resources/piper)')

  for (const file of FILES) {
    // The archive is deleted once unpacked, so its digest can never match on
    // a later run. Ask whether the thing it produces is there instead, or
    // every run re-downloads 22 MB to unpack what already exists.
    if (file.unzip && existsSync(join(DEST, 'piper', 'piper.exe'))) {
      say(`  ${file.name} — already unpacked`)
      continue
    }

    const path = await download(file)

    if (file.unzip) {
      const exe = join(DEST, 'piper', 'piper.exe')
      if (!existsSync(exe)) {
        // Node has no unzip. The archive is only needed on Windows, where
        // Expand-Archive is always present, and this app is Windows-only.
        const { execFileSync } = await import('node:child_process')
        process.stdout.write('  unpacking… ')
        execFileSync(
          'powershell',
          [
            '-NoProfile',
            '-Command',
            `Expand-Archive -LiteralPath '${path}' -DestinationPath '${DEST}' -Force`,
          ],
          { stdio: 'inherit' },
        )
        say('ok')
      }
      // The zip is 22 MB and is not needed once unpacked.
      await rm(path, { force: true })
    }
  }

  say('Done.')
}

main().catch((error) => {
  console.error(`\nfetch-piper failed: ${error.message}`)
  process.exitCode = 1
})
