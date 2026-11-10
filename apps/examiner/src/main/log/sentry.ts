import { app } from 'electron'

import * as Sentry from '@sentry/electron/main'

import { redact } from './redact'

/**
 * Crash reporting, off unless somebody turns it on.
 *
 * `EXAMINER_SENTRY_DSN` is the whole switch. With no DSN this function does
 * nothing and says so once; nothing anywhere else has to ask whether
 * reporting is on, because `captureException` on an uninitialised SDK is a
 * no-op by design.
 *
 * Opt-in rather than opt-out, and with no DSN baked into the source, because
 * of where this app runs. The users are examiners in Indian schools, the
 * students are children, and every other byte this product stores is in
 * asia-south1 on purpose. Turning on a pipe that ships stack traces to a
 * third-party processor abroad is a decision for whoever owns that data, not
 * a default a developer slipped in. EX-013 decides whether the shipped
 * installer carries a DSN; until it does, this is a tool for a developer
 * reproducing a crash on their own machine.
 *
 * What it sends is narrowed on the way out as well:
 *
 *   - every `dataCollection` category off by name. Sentry 11 defaults these
 *     to on, including the local variables held in each stack frame -- the
 *     single most useful thing for debugging and the single most likely to
 *     carry a student's name out of the building.
 *   - no screenshots. The stage has the word on it, and after EX-007 it will
 *     have a child's name on it.
 *   - every string scrubbed by the same `redact` the log file uses.
 *   - no renderer session hooks. Sentry would otherwise inject its own
 *     preload script into our sandboxed renderer to collect errors there;
 *     the renderer instead reports through one named IPC function, the same
 *     rule every other capability in this app follows.
 */

/** Integrations that read more than this app is willing to transmit. */
const EXCLUDED = ['LocalVariables', 'Fs']

let started = false

export function initSentry(version: string): boolean {
  const dsn = process.env.EXAMINER_SENTRY_DSN?.trim()
  if (!dsn) {
    console.warn('[sentry] no EXAMINER_SENTRY_DSN; crash reporting is off, logs are local only')
    return false
  }

  Sentry.init({
    dsn,
    release: `examiner@${version}`,
    environment: app.isPackaged ? 'production' : 'development',

    /*
     * Every category of collected data, turned off by name.
     *
     * This is not belt-and-braces, it is the actual switch. Sentry 11
     * replaced the old `sendDefaultPii: false` with `dataCollection`, and
     * the new defaults are the opposite way round: `userInfo`,
     * `stackFrameVariables`, `databaseQueryData`, headers, cookies and query
     * params are all **true** unless you say otherwise. Left alone, this SDK
     * would transmit the local variables held in every stack frame at the
     * moment of a crash -- which in this app is where a word, and after
     * EX-007 a child's name, is sitting.
     *
     * Written out in full rather than trimmed to the dangerous ones, so that
     * a Sentry upgrade adding a new category cannot quietly enable it here.
     */
    dataCollection: {
      userInfo: false,
      cookies: false,
      httpHeaders: false,
      httpBodies: [],
      urlQueryParams: false,
      databaseQueryData: false,
      queues: false,
      stackFrameVariables: false,
    },

    // The stage has the word on it, and will have a student's name on it.
    attachScreenshot: false,
    // Nothing here is a web server. Tracing would be cost and noise.
    tracesSampleRate: 0,

    // Sentry attaches to Electron sessions to inject a preload for the
    // renderer SDK. We do not use the renderer SDK; see the note above.
    getSessions: () => [],

    integrations: (defaults) => defaults.filter((i) => !EXCLUDED.includes(i.name)),

    beforeSend: (event) => scrub(event),
    beforeBreadcrumb: (crumb) => {
      if (crumb.message) crumb.message = redact(crumb.message)
      return crumb
    },
  })

  started = true
  console.warn(`[sentry] crash reporting on, reporting as examiner@${version}`)
  return true
}

export function sentryStarted(): boolean {
  return started
}

/**
 * Reports an error, if reporting is on.
 *
 * `where` becomes a tag rather than part of the message, so the same fault
 * from the renderer and from main group as one issue with two tags instead
 * of two issues that need a human to notice they are the same.
 */
export function report(where: string, err: unknown): void {
  if (!started) return
  Sentry.withScope((scope) => {
    scope.setTag('where', where)
    Sentry.captureException(err)
  })
}

/** Last chance to get a pending report out before the process goes. */
export async function flushSentry(ms = 2000): Promise<void> {
  if (!started) return
  try {
    await Sentry.flush(ms)
  } catch {
    // Offline, or already shutting down. Nothing useful left to do.
  }
}

/**
 * The same scrubbing the log file gets, applied to every string Sentry is
 * about to transmit.
 *
 * Mutates in place and returns the event, which is the shape `beforeSend`
 * wants. Returning null here would drop the event entirely; that is reserved
 * for events we cannot clean, and there are none -- `redact` always returns
 * a string.
 */
function scrub(event: Sentry.ErrorEvent): Sentry.ErrorEvent {
  // Set by sendDefaultPii anyway; removed again in case an integration
  // populated it directly.
  delete event.user

  if (event.message) event.message = redact(event.message)

  for (const value of event.exception?.values ?? []) {
    if (value.value) value.value = redact(value.value)
  }

  for (const crumb of event.breadcrumbs ?? []) {
    if (crumb.message) crumb.message = redact(crumb.message)
  }

  if (event.extra) {
    for (const [key, value] of Object.entries(event.extra)) {
      if (typeof value === 'string') event.extra[key] = redact(value)
    }
  }

  return event
}
