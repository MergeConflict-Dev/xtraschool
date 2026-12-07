import { Button } from '@extraschool/ui'
import { Component, type ErrorInfo, type ReactNode } from 'react'

import { reportError } from '../errorReporting'

interface Props {
  children: ReactNode
}

interface State {
  error: Error | null
}

/**
 * The last line before a white screen.
 *
 * A class component because React has no hook for this: `componentDidCatch`
 * and `getDerivedStateFromError` exist only on classes, and that has not
 * changed in 19.
 *
 * It offers reload rather than "try again". A render that threw will throw
 * again on the same state, so a retry button that re-renders the same tree
 * is a button that appears to do nothing.
 */
export class ErrorBoundary extends Component<Props, State> {
  override state: State = { error: null }

  static getDerivedStateFromError(error: Error): State {
    return { error }
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    // React catches a render error before the browser's global handler
    // can, so it is reported here or not at all (SH-005).
    console.error('Unhandled error in the portal', error, info.componentStack)
    reportError('render', error)
  }

  override render(): ReactNode {
    const { error } = this.state
    if (!error) return this.props.children

    return (
      <main className="es-narrow">
        <div className="es-narrow__card">
          <h1 className="es-narrow__title">Something broke</h1>
          <p className="es-narrow__lede">
            The page could not be shown. Nothing you were doing has been lost — reloading usually
            clears it.
          </p>
          <p className="es-errorDetail">{error.message}</p>
          <div className="es-narrow__actions">
            <Button variant="primary" size="lg" onClick={() => window.location.reload()}>
              Reload the page
            </Button>
            <Button variant="ghost" onClick={() => (window.location.href = '/modules')}>
              Back to Modules
            </Button>
          </div>
        </div>
      </main>
    )
  }
}
