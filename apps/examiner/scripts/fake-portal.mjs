/**
 * A stand-in for the examiner auth endpoints, for development only.
 *
 * PT-041 builds the real ones. This exists because EX-003 had to be built
 * and demonstrated against something, and because an executable copy of the
 * contract is harder to misread than prose: whatever src/main/api/contract.ts
 * claims, this file does, including the parts that are easy to leave out --
 * rotation, reuse detection, the one-a-minute resend and the three attempts.
 *
 *   node apps/examiner/scripts/fake-portal.mjs
 *   EXAMINER_PORTAL_URL=http://127.0.0.1:8787 pnpm --filter @extraschool/examiner dev
 *
 * 8787 is the default the app uses in development, so neither variable is
 * needed if you leave both alone.
 *
 * It keeps everything in memory and prints the code where the email would
 * have gone. Nothing here is a model of how the portal should be built: the
 * tokens are random strings rather than anything signed, and there are no
 * users -- any address works, which is the point of a stub.
 *
 * Deliberate exceptions, so the unhappy paths can be reached on purpose:
 *
 *   an address containing +disabled  -> 403 account_disabled on verify
 *   FAKE_PORTAL_ACCESS_TTL=20        -> 20-second access tokens, so the
 *                                       refresh path runs while you watch
 */

import { createServer } from 'node:http'
import { randomUUID } from 'node:crypto'

const PORT = Number(process.env.FAKE_PORTAL_PORT ?? 8787)
const ACCESS_TTL = Number(process.env.FAKE_PORTAL_ACCESS_TTL ?? 900)
const CODE_TTL_MS = 5 * 60 * 1000
const RESEND_MS = 60 * 1000
const ATTEMPTS = 3

/** email -> { code, expiresAt, attemptsLeft, sentAt } */
const codes = new Map()
/** refresh token -> { email, family, deviceId } */
const refreshTokens = new Map()
/** access token -> { email, deviceId, expiresAt } */
const accessTokens = new Map()
/** family id -> true once a token in it has been reused */
const revokedFamilies = new Set()
/** deviceId -> { id, name, platform, email, lastSeen } */
const devices = new Map()

// process.stdout, not console.log: this is a command-line tool whose output
// is the point, and the repo reserves console for warnings and errors.
const log = (message) => {
  process.stdout.write(`[fake-portal] ${message}
`)
}

function send(res, status, body, headers = {}) {
  const text = JSON.stringify(body)
  res.writeHead(status, {
    'Content-Type': status >= 400 ? 'application/problem+json' : 'application/json',
    'Content-Length': Buffer.byteLength(text),
    ...headers,
  })
  res.end(text)
}

function ok(res, data, status = 200) {
  send(res, status, { data, meta: { request_id: randomUUID() } })
}

function problem(res, status, code, detail, headers = {}) {
  send(
    res,
    status,
    {
      type: `https://errors.extraschool.app/${code}`,
      title: status === 401 ? 'Not signed in' : 'Error',
      status,
      detail,
      code,
      request_id: randomUUID(),
    },
    headers,
  )
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let body = ''
    req.on('data', (chunk) => {
      body += chunk
      if (body.length > 64 * 1024) reject(new Error('body too large'))
    })
    req.on('end', () => {
      try {
        resolve(body ? JSON.parse(body) : {})
      } catch (err) {
        reject(err)
      }
    })
    req.on('error', reject)
  })
}

function issue(email, deviceId, family = randomUUID()) {
  const accessToken = `access.${randomUUID()}`
  const refreshToken = `refresh.${randomUUID()}`
  accessTokens.set(accessToken, { email, deviceId, expiresAt: Date.now() + ACCESS_TTL * 1000 })
  refreshTokens.set(refreshToken, { email, family, deviceId })
  return { access_token: accessToken, refresh_token: refreshToken, expires_in: ACCESS_TTL }
}

function bearer(req) {
  const header = req.headers.authorization ?? ''
  if (!header.startsWith('Bearer ')) return null
  const token = header.slice('Bearer '.length)
  const record = accessTokens.get(token)
  if (!record) return null
  if (record.expiresAt < Date.now()) return null
  return record
}

// ----------------------------------------------------------------- routes

async function requestCode(req, res) {
  const { email } = await readJson(req)
  if (typeof email !== 'string' || !email.includes('@')) {
    return problem(res, 422, 'validation_failed', 'That is not an email address.')
  }

  const existing = codes.get(email)
  if (existing && Date.now() - existing.sentAt < RESEND_MS) {
    const wait = Math.ceil((RESEND_MS - (Date.now() - existing.sentAt)) / 1000)
    // The real portal rate limits per address and per IP. One a minute is
    // the rule EX-003 and PT-041 both quote.
    return problem(
      res,
      429,
      'rate_limited',
      `Wait ${wait} seconds before asking for another code.`,
      { 'Retry-After': String(wait) },
    )
  }

  const code = String(Math.floor(100000 + Math.random() * 900000))
  codes.set(email, {
    code,
    expiresAt: Date.now() + CODE_TTL_MS,
    attemptsLeft: ATTEMPTS,
    sentAt: Date.now(),
  })

  log(`code for ${email}: ${code}   (this is the email)`)

  // 202 whatever happened, including for an address with no account. Any
  // difference turns this into a way to ask who has an account here.
  ok(
    res,
    { expires_in: Math.floor(CODE_TTL_MS / 1000), resend_in: Math.floor(RESEND_MS / 1000) },
    202,
  )
}

async function verifyCode(req, res) {
  const { email, code, device } = await readJson(req)
  const pending = codes.get(email)

  if (typeof email === 'string' && email.includes('+disabled')) {
    return problem(
      res,
      403,
      'account_disabled',
      'This account has been turned off. Ask your organiser.',
    )
  }

  if (!pending) {
    return problem(res, 401, 'code_expired', 'That code is no longer valid. Send a new one.')
  }

  if (pending.expiresAt < Date.now()) {
    codes.delete(email)
    return problem(res, 401, 'code_expired', 'That code has expired. Send a new one.')
  }

  if (pending.code !== code) {
    pending.attemptsLeft -= 1
    if (pending.attemptsLeft <= 0) {
      codes.delete(email)
      return problem(res, 429, 'too_many_attempts', 'Too many wrong codes. Send a new one.')
    }
    const left = pending.attemptsLeft === 1 ? 'One attempt' : `${pending.attemptsLeft} attempts`
    return problem(res, 401, 'invalid_code', `That code is not right. ${left} left.`)
  }

  codes.delete(email)

  const deviceId = device?.id ?? randomUUID()
  devices.set(deviceId, {
    id: deviceId,
    name: device?.name ?? 'Unknown',
    platform: device?.platform ?? 'Unknown',
    email,
    lastSeen: new Date().toISOString(),
  })
  log(`signed in ${email} on ${device?.name} (${device?.platform})`)

  ok(res, {
    examiner: {
      id: `ex-${Buffer.from(email).toString('hex').slice(0, 8)}`,
      name: nameFrom(email),
      email,
    },
    ...issue(email, deviceId),
  })
}

async function refresh(req, res) {
  const body = await readJson(req)
  const token = body.refresh_token
  const record = refreshTokens.get(token)

  if (!record) {
    return problem(res, 401, 'invalid_token', 'That sign-in is no longer valid. Sign in again.')
  }

  if (revokedFamilies.has(record.family)) {
    return problem(res, 401, 'invalid_token', 'That sign-in was revoked. Sign in again.')
  }

  // Rotation. The presented token dies here; presenting it a second time is
  // how a leaked copy announces itself, and the whole family goes with it.
  refreshTokens.delete(token)
  refreshTokens.set(`used.${token}`, record)

  ok(res, issue(record.email, record.deviceId, record.family))
}

async function signOut(req, res) {
  const identity = bearer(req)
  if (!identity) {
    return problem(res, 401, 'session_expired', 'Sign in again.')
  }

  const { everywhere } = await readJson(req)
  for (const [token, record] of refreshTokens) {
    const sameDevice = record.deviceId === identity.deviceId
    if (record.email === identity.email && (everywhere || sameDevice)) {
      refreshTokens.delete(token)
      if (everywhere) revokedFamilies.add(record.family)
    }
  }
  log(`signed out ${identity.email}${everywhere ? ' everywhere' : ''}`)

  ok(res, { ok: true })
}

function me(req, res) {
  const identity = bearer(req)
  if (!identity) return problem(res, 401, 'session_expired', 'Sign in again.')
  ok(res, {
    examiner: { id: 'ex-1', name: nameFrom(identity.email), email: identity.email },
    device: devices.get(identity.deviceId) ?? null,
  })
}

function nameFrom(email) {
  const local = String(email).split('@')[0].replace(/\+.*$/, '')
  return local
    .split(/[._-]/)
    .filter(Boolean)
    .map((part) => part[0].toUpperCase() + part.slice(1))
    .join(' ')
}

// ------------------------------------------------------- sync (PT-042)
//
// An executable copy of src/main/api/sync-contract.ts, including the parts
// that are easy to leave out of a stub and therefore easy to get wrong in
// the client: paging, a version that only advances, deletions that arrive as
// ids, and a session upload that is idempotent by the id the desktop app
// generated.
//
// The word list is small and in memory. Versions come from one counter, the
// same way the real column's Postgres sequence does, so `since` behaves here
// exactly as it will there.

let nextVersion = 0
/** id -> word row, with its own version and deleted flag. */
const words = new Map()

function seedWords() {
  // Every word carries a class, because the real portal's do and because a
  // session is set up for one class: the setup screen counts per class, and
  // the pool query is `class_number = ?`. Seeded without one, every word
  // landed with a null class, matched no value in SQL, and left every scope
  // reading zero words -- which disables the chips and makes a session
  // impossible to start. Class 2 is here so the filter is doing something
  // rather than passing everything through.
  const rows = [
    ['accommodate', 'To provide lodging or sufficient space for.', 2, 'both', 1],
    ['bicycle', 'A vehicle with two wheels, pedals and a seat.', 1, 'state', 1],
    ['courageous', 'Not deterred by danger or pain; brave.', 2, 'both', 1],
    ['definitely', 'Without doubt; certainly.', 1, 'national', 1],
    ['embarrass', 'To cause someone to feel awkward or ashamed.', 2, 'national', 1],
    ['forty', 'The number equivalent to four times ten.', 1, 'both', 1],
    ['government', 'The group of people with authority to govern a country.', 2, 'state', 1],
    ['harass', 'To subject someone to aggressive pressure.', 2, 'national', 2],
    ['immediately', 'At once; without delay.', 1, 'both', 1],
    ['jewellery', 'Personal ornaments such as rings and necklaces.', 1, 'state', 1],
  ]
  for (const [word, meaning, level, scope, class_number] of rows) {
    const id = randomUUID()
    nextVersion += 1
    words.set(id, {
      id,
      word,
      meaning,
      level,
      scope,
      class_number,
      version: nextVersion,
      // Null, as it is on the real portal until PT-039 has generated any
      // audio. The client must cope with a word that has none.
      audio_url: null,
      audio_hash: null,
      deleted: false,
      updated_at: new Date().toISOString(),
    })
  }
}
seedWords()

function changesSince(since) {
  return [...words.values()].filter((w) => w.version > since).sort((a, b) => a.version - b.version)
}

function syncDelta(req, res) {
  const identity = bearer(req)
  if (!identity) return problem(res, 401, 'session_expired', 'Sign in again.')

  const url = new URL(req.url, `http://${req.headers.host ?? 'localhost'}`)
  const since = Number(url.searchParams.get('since') ?? 0)
  const limit = Math.min(Number(url.searchParams.get('limit') ?? 500), 500)

  // FAKE_PORTAL_SYNC_RESET=1 makes the first delta demand a full resync, so
  // the client's reset path can be exercised on purpose rather than hoped
  // about.
  if (process.env.FAKE_PORTAL_SYNC_RESET === '1' && since > 0) {
    return problem(res, 409, 'sync_reset', 'Start again from version 0.')
  }

  const pending = changesSince(since)
  const page = pending.slice(0, limit)
  const hasMore = pending.length > page.length

  ok(res, {
    words: page.filter((w) => !w.deleted).map(toWire),
    deleted: page.filter((w) => w.deleted).map((w) => w.id),
    // The highest version in THIS page, not the global maximum: a client
    // that stored the global one would skip every page after the first.
    server_version: page.length > 0 ? page[page.length - 1].version : since,
    has_more: hasMore,
  })
}

function toWire(w) {
  return {
    id: w.id,
    word: w.word,
    meaning: w.meaning,
    level: w.level,
    class_number: w.class_number ?? null,
    scope: w.scope,
    version: w.version,
    audio_url: w.audio_url,
    audio_hash: w.audio_hash,
    updated_at: w.updated_at,
  }
}

function syncStatus(req, res) {
  const identity = bearer(req)
  if (!identity) return problem(res, 401, 'session_expired', 'Sign in again.')

  const url = new URL(req.url, `http://${req.headers.host ?? 'localhost'}`)
  const since = Number(url.searchParams.get('since') ?? 0)
  const pending = changesSince(since)

  ok(res, {
    has_updates: pending.length > 0,
    pending: pending.length,
    server_version: nextVersion,
  })
}

/** client session id -> the upload we already accepted. */
const sessions = new Map()

async function uploadSession(req, res) {
  const identity = bearer(req)
  if (!identity) return problem(res, 401, 'session_expired', 'Sign in again.')

  const body = await readJson(req)
  if (!body || typeof body.id !== 'string' || !Array.isArray(body.words)) {
    return problem(res, 422, 'session_rejected', 'That session is not the shape expected.')
  }

  // Idempotent by the id the desktop app generated, which is the point: a
  // retry after a timeout must update the row rather than record the child
  // twice.
  const seen = sessions.has(body.id)
  sessions.set(body.id, body)
  log(`session ${body.id}: ${body.words.length} words ${seen ? '(again)' : ''}`)
  ok(res, { id: body.id, created: !seen })
}

// --------------------------------------------------------------- settings

/**
 * Which contests examiners may run, as the portal's Configure panel sets it.
 *
 * The desktop app asks for this before every setup screen and before every
 * next student, so the stub has to answer it or the app falls back to
 * "both, and we could not check" on every screen -- which hides exactly the
 * behaviour a developer is here to see.
 */
let allowedScopes = ['state', 'national']

function spellBeeSettings(req, res) {
  if (!bearer(req)) return problem(res, 401, 'session_expired', 'Sign in again.')
  ok(res, { scopes: allowedScopes })
}

// Dev conveniences, so a developer can watch sync do something without
// editing this file. None of these exists on the real portal.

/** POST /dev/scopes with {"scopes":["state"]}, or with nothing to get both back. */
async function devSetScopes(req, res) {
  const body = await readJson(req)
  const asked = Array.isArray(body?.scopes) ? body.scopes : ['state', 'national']
  const kept = ['state', 'national'].filter((scope) => asked.includes(scope))
  if (kept.length === 0) {
    // The same rule the real portal enforces: none is not a setting.
    return problem(res, 422, 'unprocessable', 'At least one scope has to stay on.')
  }
  allowedScopes = kept
  log(`examiners may now run: ${kept.join(', ')}`)
  ok(res, { scopes: kept })
}

function devAddWord(req, res) {
  const id = randomUUID()
  nextVersion += 1
  words.set(id, {
    id,
    word: `newword${nextVersion}`,
    meaning: 'Added by the stub so sync has something to deliver.',
    level: 1,
    scope: 'both',
    version: nextVersion,
    audio_url: null,
    audio_hash: null,
    deleted: false,
    updated_at: new Date().toISOString(),
  })
  log(`added a word at version ${nextVersion}`)
  ok(res, { id, version: nextVersion })
}

function devWithdrawWord(req, res) {
  const first = [...words.values()].find((w) => !w.deleted)
  if (!first) return problem(res, 404, 'not_found', 'Nothing left to withdraw.')
  nextVersion += 1
  first.deleted = true
  first.version = nextVersion
  first.updated_at = new Date().toISOString()
  log(`withdrew ${first.word} at version ${nextVersion}`)
  ok(res, { id: first.id, version: nextVersion })
}

// ------------------------------------------------------------------ server

const ROUTES = {
  'POST /auth/examiner/otp/request': requestCode,
  'POST /auth/examiner/otp/verify': verifyCode,
  'POST /auth/examiner/refresh': refresh,
  'POST /auth/examiner/signout': signOut,
  'GET /auth/examiner/me': me,

  // Under /examiner, like everything else a laptop calls: the real API
  // gates /settings/spellbee on the portal's session cookie, which this
  // app does not have.
  'GET /examiner/settings': spellBeeSettings,

  'GET /examiner/sync': syncDelta,
  'GET /examiner/sync/status': syncStatus,
  'POST /examiner/sessions': uploadSession,

  // Not on the real portal. They exist so a developer can make sync have
  // something to do without restarting the stub.
  'POST /dev/add-word': devAddWord,
  'POST /dev/withdraw-word': devWithdrawWord,
  'POST /dev/scopes': devSetScopes,
}

const server = createServer((req, res) => {
  const path = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`).pathname
  const handler = ROUTES[`${req.method} ${path}`]

  if (!handler) {
    return problem(res, 404, 'not_found', `No route for ${req.method} ${path}.`)
  }

  Promise.resolve(handler(req, res)).catch((err) => {
    console.error('[fake-portal] handler failed', err)
    if (!res.headersSent) problem(res, 500, 'internal_error', 'The stub fell over.')
  })
})

// 127.0.0.1, not 0.0.0.0. This has no authentication worth the name and no
// business being reachable from the network the laptop is on.
server.listen(PORT, '127.0.0.1', () => {
  // The bound port, not the requested one: FAKE_PORTAL_PORT=0 asks the OS
  // for a free one, which is how the contract test avoids caring what else
  // is running on this machine.
  const { port } = /** @type {import('node:net').AddressInfo} */ (server.address())
  log(`listening on http://127.0.0.1:${port}`)
  log(`access tokens last ${ACCESS_TTL}s; codes last ${CODE_TTL_MS / 1000}s`)
  log('sign in with any email address; the code is printed here')
  log(`${words.size} words seeded; POST /dev/add-word to make sync do something`)
  log(`examiners may run: ${allowedScopes.join(', ')}; POST /dev/scopes to narrow it`)
})
