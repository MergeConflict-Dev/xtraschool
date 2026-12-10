/// <reference types="vite/client" />

/** Set by the deploy (deploy.yml); absent in development and tests. */
interface ImportMetaEnv {
  /** Sentry for the portal (SH-005). Empty or absent is off. */
  readonly VITE_SENTRY_DSN?: string
  /** The commit the build came from. */
  readonly VITE_RELEASE?: string
  /** staging or production. */
  readonly VITE_ENVIRONMENT?: string
}
