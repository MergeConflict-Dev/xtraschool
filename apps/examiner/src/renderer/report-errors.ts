/**
 * Renderer errors, reported to the main process (EX-014).
 *
 * windows.ts already forwards `console.warn` and `console.error` from here,
 * which covers the things this app chooses to say. It does not cover the
 * things it never got to say: a component that throws during render, a
 * promise nobody caught, a failed dynamic import. Those reach `window.onerror`
 * and nothing else, and on an examiner's laptop with no devtools open the
 * only symptom is a screen that stopped working.
 *
 * Reporting is fire-and-forget on purpose. The renderer is in a bad state by
 * definition at this point, and awaiting an IPC round trip inside an error
 * handler is a good way to turn one broken screen into a hung one.
 */

function send(message: string, stack: string | null): void {
  // The preload may not have run -- this file is imported before React, and
  // the whole point is to work when things are wrong.
  void window.examiner?.reportRendererError(message, stack)?.catch(() => {
    // Main is gone or the channel is not registered yet. There is nowhere
    // left to report a failure to report.
  })
}

export function installErrorReporting(): void {
  window.addEventListener('error', (event) => {
    const err: unknown = event.error
    send(
      err instanceof Error ? err.message : event.message,
      err instanceof Error ? (err.stack ?? null) : null,
    )
  })

  window.addEventListener('unhandledrejection', (event) => {
    const reason: unknown = event.reason
    send(
      reason instanceof Error ? reason.message : `unhandled rejection: ${String(reason)}`,
      reason instanceof Error ? (reason.stack ?? null) : null,
    )
  })
}

/**
 * React's own hooks, which catch what `window.onerror` does not: an error
 * thrown during render is handled by React and never reaches the window.
 * Passed to createRoot.
 */
export const reactErrorHandlers = {
  onUncaughtError: (error: unknown) => {
    send(
      error instanceof Error ? `render: ${error.message}` : `render: ${String(error)}`,
      error instanceof Error ? (error.stack ?? null) : null,
    )
  },
  onCaughtError: (error: unknown) => {
    send(
      error instanceof Error ? `caught: ${error.message}` : `caught: ${String(error)}`,
      error instanceof Error ? (error.stack ?? null) : null,
    )
  },
}
