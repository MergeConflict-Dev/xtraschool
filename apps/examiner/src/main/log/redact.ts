/**
 * Scrubbing a line before anything else can read it.
 *
 * Everything written to the log file, bundled into an export, or handed to
 * Sentry goes through here first. One function rather than three, because
 * three would eventually disagree and the one that forgot would be the one
 * that left the building.
 *
 * This is written before it is strictly needed. Today `sessions` has no
 * student column and nothing in this app logs a name, so there is nothing
 * here to protect yet. EX-007 adds the student to session setup and EX-012
 * uploads it, and on that day the log starts carrying children's names on
 * examiners' laptops. Redaction added afterwards protects the logs written
 * after it; the ones already on disk, and already emailed to support, are the
 * ones that mattered.
 *
 * What is deliberately *not* redacted: session ids and word ids. A support
 * conversation starts with "which session?", and a log that has scrubbed the
 * only handle on the answer is a log nobody can act on. They identify a
 * session, not a person.
 */

/** Keeps the first character and the domain: `asvinth@corestrat.ai` ->
 *  `a***@corestrat.ai`. Enough to confirm which examiner without
 *  transmitting the address, which is itself a child's teacher's identity. */
const EMAIL = /\b([A-Za-z0-9._%+-])[A-Za-z0-9._%+-]*(@[A-Za-z0-9.-]+\.[A-Za-z]{2,})/g

/**
 * `C:\Users\asvin\...` -> `C:\Users\<user>\...`
 *
 * Every absolute path this app logs runs through the Windows profile
 * directory, which is normally a real person's name. An examiner who sends a
 * log bundle to support should not be sending their own name with it.
 */
const WINDOWS_USER = /([A-Za-z]:\\Users\\)([^\\\s"']+)/g

/** Bearer tokens, if one ever reaches an error message. */
const BEARER = /\b(Bearer\s+)[A-Za-z0-9._~+/-]{8,}={0,2}/gi

/**
 * Anything that names itself a secret. The app never logs a token on
 * purpose, but `console.error('[auth] unexpected failure', err)` will happily
 * serialise a response body, and a portal that returns the tokens it just
 * issued alongside a 500 would put them in the file.
 */
/*
 * The value pattern swallows an optional `Bearer ` prefix deliberately.
 * Without it, `Authorization: Bearer eyJ...` matches with the *scheme* as
 * the value: the word "Bearer" is replaced, the token is left sitting in the
 * file, and the line reads as though it had been cleaned. A redaction that
 * looks like it worked is worse than none, because nobody looks twice.
 */
const SECRET_FIELD =
  /("?\b(?:access_?token|refresh_?token|id_?token|token|password|passwd|secret|api_?key|authorization)\b"?\s*[:=]\s*"?)((?:Bearer\s+)?[^\s",}&]{3,})/gi

/** The six-digit OTP, where it is labelled as one. */
const OTP_FIELD = /("?\bcode"?\s*[:=]\s*"?)(\d{4,8})/gi

export const REDACTED = '[redacted]'

/**
 * Returns the text with anything identifying removed.
 *
 * Order matters: the secret fields run before the email rule, so a token that
 * happens to contain an `@` is replaced whole rather than half-masked.
 */
export function redact(text: string): string {
  return text
    .replace(SECRET_FIELD, `$1${REDACTED}`)
    .replace(OTP_FIELD, `$1${REDACTED}`)
    .replace(BEARER, `$1${REDACTED}`)
    .replace(WINDOWS_USER, '$1<user>')
    .replace(EMAIL, `$1***$2`)
}

/**
 * The same treatment for an arbitrary value on its way into a log line.
 *
 * Errors are unwrapped rather than stringified: `String(err)` on an Error
 * gives "Error: message" and throws the stack away, which is the only part
 * worth having when something crashed.
 */
export function format(value: unknown): string {
  if (value instanceof Error) {
    return redact(value.stack ?? `${value.name}: ${value.message}`)
  }
  if (typeof value === 'string') return redact(value)
  try {
    return redact(JSON.stringify(value) ?? String(value))
  } catch {
    // Circular, or a getter that throws. The type is more use than nothing.
    return `[unserialisable ${typeof value}]`
  }
}
