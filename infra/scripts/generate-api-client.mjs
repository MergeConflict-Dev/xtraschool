#!/usr/bin/env node
/**
 * Regenerate packages/api-client from the API's OpenAPI document.
 *
 *   pnpm run generate:api-client
 *
 * Two steps: dump the schema from the FastAPI app, then run the TypeScript
 * generator over it. CI runs the same command and fails if the result differs
 * from what is committed, so this is the only way the client should ever
 * change — nothing under packages/api-client/src is written by hand.
 *
 * Everything is spawned without a shell, so paths with spaces survive and
 * Windows needs no .cmd shims.
 */

import { spawnSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

// process.stdout, not console.log: this is a command-line tool whose output
// is the point, and the repo reserves console for warnings and errors.
const say = (message) => process.stdout.write(`${message}\n`)

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const PACKAGE_DIR = join(REPO_ROOT, 'packages', 'api-client')
const SCHEMA = join(PACKAGE_DIR, 'openapi.json')
const OUTPUT = join(PACKAGE_DIR, 'src')
const GENERATOR = join(REPO_ROOT, 'node_modules', 'openapi-typescript-codegen', 'bin', 'index.js')

function run(command, args, label) {
  const result = spawnSync(command, args, { cwd: REPO_ROOT, stdio: 'inherit' })
  if (result.error?.code === 'ENOENT') {
    console.error(`\n${label} needs \`${command}\` on PATH, and it is not there.`)
    process.exit(1)
  }
  if (result.status !== 0) {
    console.error(`\n${label} failed.`)
    process.exit(result.status ?? 1)
  }
}

// 1. The schema. uv rather than a bare python: the API is a uv workspace
//    member, and only `uv run` has it importable without an activated venv.
run('uv', ['run', 'python', 'infra/scripts/dump_openapi.py'], 'Dumping the OpenAPI schema')

if (!existsSync(SCHEMA)) {
  console.error(`\nNo schema at ${SCHEMA} — the dump step reported success but wrote nothing.`)
  process.exit(1)
}

// 2. Delete the previous output first. Overwriting leaves the files of a
//    deleted endpoint behind, and they keep compiling: the drift check then
//    passes while the client offers a method the API no longer serves.
rmSync(OUTPUT, { recursive: true, force: true })

run(
  process.execPath,
  [
    GENERATOR,
    '--input',
    SCHEMA,
    '--output',
    OUTPUT,
    // fetch: the portal is a browser app and Node 22 has fetch natively, so
    // one client covers the portal, the Electron renderer and the main process.
    '--client',
    'fetch',
    // An options object instead of positional arguments. Endpoints here take
    // up to nine query parameters (list_words), and nobody reads the ninth
    // argument of a call correctly.
    '--useOptions',
    // Union types instead of TypeScript enums: an enum is a runtime object,
    // and this package is consumed by bundlers set to `verbatimModuleSyntax`
    // where a type-only import of one is a build error waiting to happen.
    '--useUnionTypes',
    '--name',
    'ApiClient',
    '--indent',
    '2',
  ],
  'Generating the TypeScript client',
)

// 3. Normalise line endings and the final newline.
//
//    The generator writes CRLF on Windows and omits the trailing newline
//    everywhere, and the repo is LF with a final newline (.editorconfig, and
//    the end-of-file-fixer and mixed-line-ending pre-commit hooks). Without
//    this the committed files are whatever the hooks rewrote them to, which
//    is not what the generator produces — so CI regenerates, gets different
//    bytes, and reports drift on a client nobody touched.
function normalise(directory) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name)
    if (entry.isDirectory()) {
      normalise(path)
      continue
    }
    const original = readFileSync(path, 'utf8')
    const fixed = original.replace(/\r\n/g, '\n').replace(/\s*$/, '') + '\n'
    if (fixed !== original) writeFileSync(path, fixed, 'utf8')
  }
}

// 4. A note for whoever opens the directory wondering why it is not in the
//    style of the rest of the repo. eslint and prettier already skip it.
writeFileSync(
  join(OUTPUT, 'README.md'),
  [
    '# Generated code',
    '',
    'Everything in this directory is written by `pnpm run generate:api-client`',
    'from `packages/api-client/openapi.json`, which is itself dumped from the',
    'FastAPI app. Edits here are overwritten without warning, and CI fails when',
    'the committed output does not match a fresh generation.',
    '',
    'To change the client, change the API.',
    '',
  ].join('\n'),
  'utf8',
)

normalise(OUTPUT)

say('\npackages/api-client/src regenerated.')
