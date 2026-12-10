import type * as SentrySdk from '@sentry/browser'
import type { ErrorEvent, EventHint } from '@sentry/browser'

/**
 * Error reporting to Sentry (SH-005), off unless the build carries a DSN.
 *
 * `VITE_SENTRY_DSN` is the whole switch, set by the deploy from the
 * environment's PORTAL_SENTRY_DSN variable. Without it the SDK is never even
 * downloaded: it is a separate chunk, fetched only once reporting is on, so
 * nobody's browser pays for it while it is off.
 *
 * What is sent is narrowed the way the examiner app and the API narrow it,
 * because the people using this are teachers and the data is about children:
 *
 *   - every `dataCollection` category off by name, so an SDK upgrade cannot
 *     turn a new one on here.
 *   - no breadcrumbs. A click breadcrumb records the element clicked, and
 *     the portal's buttons are labelled "Print <student>'s label".
 *   - the page address without its query string, which holds what was
 *     searched for -- often a name.
 *   - no failed API calls. The API reports its own server errors, with the
 *     request id; a 4xx is an answer, not a fault, and its message quotes
 *     the thing refused -- often a student by name.
 */

type Sentry = typeof SentrySdk

interface ReportingEnv {
  VITE_SENTRY_DSN?: string | undefined
  VITE_RELEASE?: string | undefined
  VITE_ENVIRONMENT?: string | undefined
}

/** Integrations that collect more than this portal is willing to send. */
const EXCLUDED = ['Breadcrumbs', 'BrowserSession']

const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g
const MAX_TEXT = 500

let sentry: Promise<Sentry> | null = null

export function startErrorReporting(env: ReportingEnv = import.meta.env): boolean {
  if (sentry) return true
  const dsn = env.VITE_SENTRY_DSN?.trim()
  if (!dsn) return false

  sentry = import('@sentry/browser').then((Sentry) => {
    Sentry.init({
      dsn,
      release: env.VITE_RELEASE || undefined,
      environment: env.VITE_ENVIRONMENT || 'unknown',
      dataCollection: {
        userInfo: false,
        cookies: false,
        httpHeaders: false,
        httpBodies: [],
        urlQueryParams: false,
        graphQL: { document: false, variables: false },
        genAI: { inputs: false, outputs: false },
        databaseQueryData: false,
        queues: false,
        stackFrameVariables: false,
      },
      maxBreadcrumbs: 0,
      sendClientReports: false,
      integrations: (defaults) => defaults.filter((i) => !EXCLUDED.includes(i.name)),
      beforeSend: scrub,
    })
    return Sentry
  })
  return true
}

/** Reports an error, if reporting is on. `where` becomes a tag. */
export function reportError(where: string, error: unknown): void {
  void sentry?.then((Sentry) =>
    Sentry.withScope((scope) => {
      scope.setTag('where', where)
      Sentry.captureException(error)
    }),
  )
}

/** For tests: forget a started reporter. */
export function stopErrorReporting(): void {
  sentry = null
}

export function scrub(event: ErrorEvent, hint?: EventHint): ErrorEvent | null {
  const original = hint?.originalException
  if (original instanceof Error && original.name === 'ApiError') return null

  delete event.user
  delete event.breadcrumbs
  if (event.request) {
    event.request = event.request.url ? { url: withoutQuery(event.request.url) } : {}
  }
  if (event.message) event.message = clean(event.message)
  for (const value of event.exception?.values ?? []) {
    if (value.value) value.value = clean(value.value)
  }
  return event
}

export function clean(text: string): string {
  return text.replace(EMAIL, '[email]').slice(0, MAX_TEXT)
}

function withoutQuery(url: string): string {
  return url.split(/[?#]/, 1)[0] ?? url
}
