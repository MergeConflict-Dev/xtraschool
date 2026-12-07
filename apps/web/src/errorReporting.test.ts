import type { BrowserOptions, ErrorEvent } from '@sentry/browser'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { reportError, scrub, startErrorReporting, stopErrorReporting } from './errorReporting'

const sdk = vi.hoisted(() => {
  const setTag = vi.fn()
  return {
    init: vi.fn<(options: BrowserOptions) => void>(),
    captureException: vi.fn(),
    setTag,
    withScope: vi.fn((fn: (scope: { setTag: typeof setTag }) => void) => fn({ setTag })),
  }
})

vi.mock('@sentry/browser', () => sdk)

const DSN = 'https://public@o1.ingest.us.sentry.io/2'

afterEach(() => {
  stopErrorReporting()
  vi.clearAllMocks()
})

describe('starting', () => {
  it('stays off, and never loads the SDK, without a DSN', async () => {
    expect(startErrorReporting({})).toBe(false)
    expect(startErrorReporting({ VITE_SENTRY_DSN: '  ' })).toBe(false)
    reportError('render', new Error('boom'))
    await Promise.resolve()
    expect(sdk.init).not.toHaveBeenCalled()
    expect(sdk.captureException).not.toHaveBeenCalled()
  })

  it('turns every kind of collected data off by name', async () => {
    expect(
      startErrorReporting({
        VITE_SENTRY_DSN: DSN,
        VITE_RELEASE: 'abc1234',
        VITE_ENVIRONMENT: 'staging',
      }),
    ).toBe(true)
    await vi.waitFor(() => expect(sdk.init).toHaveBeenCalledOnce())

    const options = sdk.init.mock.calls[0]?.[0]
    if (!options) throw new Error('init was not called')
    expect(options).toMatchObject({
      dsn: DSN,
      release: 'abc1234',
      environment: 'staging',
      maxBreadcrumbs: 0,
      dataCollection: {
        userInfo: false,
        cookies: false,
        httpHeaders: false,
        httpBodies: [],
        urlQueryParams: false,
        stackFrameVariables: false,
      },
    })
    const integrations = options.integrations
    if (typeof integrations !== 'function') throw new Error('integrations is not a filter')
    const named = (name: string) => ({ name, setupOnce: () => undefined })
    const kept = integrations([
      named('Breadcrumbs'),
      named('BrowserSession'),
      named('GlobalHandlers'),
    ])
    expect(kept.map((i) => i.name)).toEqual(['GlobalHandlers'])
  })

  it('reports an error with where it came from', async () => {
    startErrorReporting({ VITE_SENTRY_DSN: DSN })
    const error = new Error('boom')
    reportError('render', error)
    await vi.waitFor(() => expect(sdk.captureException).toHaveBeenCalledWith(error))
    expect(sdk.setTag).toHaveBeenCalledWith('where', 'render')
  })
})

describe('what is sent', () => {
  function event(): ErrorEvent {
    return {
      type: undefined,
      user: { id: 'u-1', email: 'teacher@school.in' },
      request: {
        url: 'https://portal.example/evaluations/e-1/entries?search=Asha#top',
        headers: { Referer: 'https://portal.example/?q=Asha' },
      },
      breadcrumbs: [{ message: 'Print Asha K’s label' }],
      exception: { values: [{ type: 'Error', value: 'Could not send to ravi@example.co.in' }] },
    }
  }

  it('keeps the page but not what was searched, nor who was signed in', () => {
    const sent = scrub(event())
    expect(sent?.user).toBeUndefined()
    expect(sent?.breadcrumbs).toBeUndefined()
    expect(sent?.request).toEqual({ url: 'https://portal.example/evaluations/e-1/entries' })
    expect(sent?.exception?.values?.[0]?.value).toBe('Could not send to [email]')
    expect(JSON.stringify(sent)).not.toContain('Asha')
  })

  it('drops a failed API call: the API reports its own, and a 4xx quotes names', () => {
    const refused = Object.assign(new Error('AADHIRA K was checked on Human check'), {
      name: 'ApiError',
    })
    expect(scrub(event(), { originalException: refused })).toBeNull()
  })
})
