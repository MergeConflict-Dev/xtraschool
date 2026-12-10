import { themeBootstrapScript } from '@extraschool/ui'
import { describe, expect, it } from 'vitest'

// ?raw rather than a JSON import: firebase.json sits beside the app, outside
// `rootDir`, and importing it as a module would fail `tsc --build`. Same
// trick index.test.ts uses to read index.html.
import firebaseJson from '../firebase.json?raw'

interface HostingHeader {
  key: string
  value: string
}

interface HostingSite {
  site: string
  headers: { source: string; headers: HostingHeader[] }[]
}

const sites = (JSON.parse(firebaseJson) as { hosting: HostingSite[] }).hosting

function securityHeaders(site: HostingSite): Map<string, string> {
  const block = site.headers.find((entry) => entry.source === '**')
  expect(block, `${site.site} has no '**' header block`).toBeDefined()
  return new Map(block!.headers.map((header) => [header.key, header.value]))
}

/**
 * What a browser would accept for the inline script, given its exact bytes.
 *
 * Web Crypto rather than node:crypto, so this file needs no Node types in a
 * project that is otherwise browser-only -- the same reason index.test.ts
 * reads index.html through `?raw` instead of node:fs.
 */
async function cspHash(script: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(script))
  return `sha256-${btoa(String.fromCharCode(...new Uint8Array(digest)))}`
}

/**
 * SH-007. The portal's content security policy is served by Firebase Hosting,
 * so nothing in the app's own code can be made to depend on it -- and nothing
 * in the test suite runs under it either, because jsdom does not enforce CSP.
 *
 * That leaves two ways for it to rot silently, and these are the two guards.
 * The policy itself was checked the only way it can be: by serving the built
 * dist under exactly these headers in a real Chromium and watching for
 * violations.
 */
describe('the content security policy', () => {
  it('allows the exact inline bootstrap index.html carries', async () => {
    const expected = await cspHash(themeBootstrapScript)

    for (const site of sites) {
      const csp = securityHeaders(site).get('Content-Security-Policy') ?? ''
      // If this fails, the bootstrap script changed and the policy did not.
      // The hash to paste into firebase.json is in the message.
      expect(csp, `${site.site} must allow '${expected}'`).toContain(expected)
    }
  })

  it('denies everything it does not name', () => {
    for (const site of sites) {
      const csp = securityHeaders(site).get('Content-Security-Policy') ?? ''
      expect(csp).toContain("default-src 'none'")
      expect(csp).toContain("object-src 'none'")
      expect(csp).toContain("base-uri 'none'")
      // Clickjacking. There is no X-Frame-Options alongside it: every browser
      // that can run this app honours frame-ancestors, and two headers saying
      // the same thing is two headers that can disagree.
      expect(csp).toContain("frame-ancestors 'none'")
      // No 'unsafe-inline' and no 'unsafe-eval', ever. Either one gives most
      // of the policy back to whoever gets a string onto the page.
      expect(csp).not.toContain('unsafe-')
    }
  })

  /**
   * Scanned PDFs go from the browser straight to Google Cloud Storage on a
   * signed URL (PT-012), so the page may connect to exactly one host besides
   * its own. A wildcard here, or a second host, is a place a script injected
   * into the page could send what it reads.
   *
   * The one exception is error reporting (SH-005), when it is on: the single
   * ingest host of this project's Sentry DSN, by its full name. Never
   * `*.sentry.io`, which would let a script report to its own Sentry project.
   */
  it('connects to its own origin and to cloud storage, nowhere else', () => {
    for (const site of sites) {
      const csp = securityHeaders(site).get('Content-Security-Policy') ?? ''
      const connect = csp
        .split(';')
        .map((part) => part.trim())
        .find((part) => part.startsWith('connect-src'))
      expect(connect).toMatch(
        /^connect-src 'self' https:\/\/storage\.googleapis\.com( https:\/\/o\d+\.ingest\.(?:(?:us|de)\.)?sentry\.io)?$/,
      )
    }
  })

  /**
   * Word recordings play from the words bucket, as `<audio src>` rather than
   * a fetch -- so `connect-src` above does not cover them and `media-src`
   * falls through to `default-src 'none'` without this line. The portal is
   * silent on every recorded word if it goes.
   *
   * Plain `src`, never crossOrigin: the bucket sends no CORS headers, and an
   * element that asks for them is an element the browser refuses to play.
   */
  it('plays audio from its own origin and cloud storage, nowhere else', () => {
    for (const site of sites) {
      const csp = securityHeaders(site).get('Content-Security-Policy') ?? ''
      const media = csp
        .split(';')
        .map((part) => part.trim())
        .find((part) => part.startsWith('media-src'))
      expect(media).toBe("media-src 'self' https://storage.googleapis.com")
    }
  })

  /**
   * PT-014's tiles and pages are presigned GET URLs on the bucket -- never
   * bytes through the API (DEVELOPMENT.md) -- so images may come from there
   * too, and from nowhere else.
   */
  it('shows images from its own origin and cloud storage, nowhere else', () => {
    for (const site of sites) {
      const csp = securityHeaders(site).get('Content-Security-Policy') ?? ''
      const img = csp
        .split(';')
        .map((part) => part.trim())
        .find((part) => part.startsWith('img-src'))
      expect(img).toBe("img-src 'self' data: https://storage.googleapis.com")
    }
  })

  /**
   * Staging and production are two objects in one file, with no way to share
   * a value between them. A header added to the first and forgotten on the
   * second would mean the environment nobody tests is the hardened one.
   */
  it('is the same on staging as on production', () => {
    const [staging, production] = sites
    expect(sites).toHaveLength(2)
    expect([...securityHeaders(production!)]).toEqual([...securityHeaders(staging!)])
  })

  it('tells browsers to keep using https, and to trust nothing about a type', () => {
    for (const site of sites) {
      const headers = securityHeaders(site)
      expect(headers.get('Strict-Transport-Security')).toMatch(/max-age=31536000/)
      expect(headers.get('X-Content-Type-Options')).toBe('nosniff')
    }
  })
})

/**
 * Firebase matches a header rule against the REQUEST path, not the file it
 * resolves to. The rule here used to be `/index.html`, which is the one URL
 * nobody visits: `/` and every client-routed path fell through to Hosting's
 * own one-hour default, so a returning browser could keep running the
 * previous deploy for an hour -- and since the assets are hashed and
 * immutable, the stale shell loaded stale assets that still existed and
 * nothing looked wrong.
 *
 * Measured on staging before the change: /index.html no-cache, / and
 * /spell-bee max-age=3600.
 */
describe('caching', () => {
  function headerFor(site: HostingSite, source: string, key: string): string | undefined {
    const block = site.headers.find((entry) => entry.source === source)
    return block?.headers.find((header) => header.key === key)?.value
  }

  it('never caches the app shell, at any path', () => {
    for (const site of sites) {
      // On `**`, so it covers /spell-bee and /admin/users as well as /.
      expect(headerFor(site, '**', 'Cache-Control')).toBe('no-cache')
    }
  })

  it('still caches the hashed assets for a year', () => {
    for (const site of sites) {
      expect(headerFor(site, '/assets/**', 'Cache-Control')).toContain('immutable')
    }
  })

  /**
   * Both rules match a request for /assets/index-abc.js. Verified against the
   * deployed site rather than assumed, because Firebase does not document it:
   * the asset came back carrying the security headers from `**` AND
   * `immutable` from `/assets/**`. Rules stack, and the later one wins a key.
   */
  it('orders the general rule before the specific one', () => {
    for (const site of sites) {
      const sources = site.headers.map((entry) => entry.source)
      expect(sources.indexOf('**')).toBeLessThan(sources.indexOf('/assets/**'))
    }
  })
})

/**
 * Zod 4 probes for `new Function` support when a schema is built, which the
 * policy blocks. Zod catches it and carries on, so the only symptom is a
 * violation report on every page load -- which is exactly the kind of noise
 * that teaches people to ignore the report. src/zod.ts turns the JIT off
 * before any schema exists; this keeps every screen going through it.
 */
describe('zod', () => {
  const sources = import.meta.glob<string>('./**/*.{ts,tsx}', {
    query: '?raw',
    import: 'default',
    eager: true,
  })

  it('is imported through src/zod.ts and nowhere else', () => {
    // A glob that stops matching would make this test pass for ever while
    // checking nothing, so prove it reached the files first.
    expect(Object.keys(sources)).toContain('./zod.ts')

    // Test files are left out: they ship to nobody, and this file would
    // otherwise match itself on the string it is looking for.
    const direct = Object.entries(sources)
      .filter(([path]) => path !== './zod.ts' && !path.includes('.test.'))
      .filter(([, source]) => /from ['"]zod['"]/.test(source))
      .map(([path]) => path)

    expect(direct, 'import { z } from "../zod" instead').toEqual([])
  })
})
