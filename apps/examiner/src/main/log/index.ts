import { app } from 'electron'

import { LogFile } from './file'
import { format, redact } from './redact'
import { flushSentry, initSentry, report, sentryStarted } from './sentry'

/**
 * Logging and crash capture for the whole app (EX-014).
 *
 * The design decision worth knowing: this does not introduce a logger API.
 * There are already two dozen `console.warn('[auth] ...')` calls across main,
 * plus the renderer's own warnings forwarded by windows.ts, and every one of
 * them is in the right place. A parallel `log.warn()` would mean touching all
 * of them, and then remembering to use it forever after -- and the call
 * somebody forgets is in the error path nobody exercises, which is exactly
 * the line that would have explained the crash.
 *
 * So instead `console.warn` and `console.error` are teed: they still print to
 * the terminal exactly as before, and they also land in a file. Anything
 * written from today onwards is captured without its author knowing this
 * file exists, which is the only way this stays true.
 *
 * What the terminal was in development, this file is in production. There is
 * no other log: an examiner's laptop has no terminal attached, and until now
 * a warning from a school hall at 9am went nowhere at all.
 */

export type Level = 'INFO' | 'WARN' | 'ERROR' | 'FATAL'

export interface Logging {
  /** The folder, for "open logs folder". */
  readonly dir: string
  /** The current file. */
  readonly path: string
  /** Whether crash reports are being transmitted. */
  readonly reporting: boolean
  /** Writes a line without printing it. Used for the startup header. */
  write(level: Level, message: string): void
  /** Everything on disk plus a header, scrubbed, ready to be saved or sent. */
  bundle(facts?: Record<string, string | number | boolean>): string
  /** Restores the console. Tests use this; the app never does. */
  dispose(): void
}

export interface LoggingOptions {
  readonly dir: string
  /** Defaults to the running app's version. */
  readonly version?: string
  /** Test seam. Defaults to the real console. */
  readonly console?: Pick<Console, 'warn' | 'error'>
}

function stamp(level: Level, message: string): string {
  return `${new Date().toISOString()} ${level.padEnd(5)} ${message}`
}

/** `console.warn('[auth] failed', err)` -> one scrubbed string. */
function join(args: unknown[]): string {
  return args.map(format).join(' ')
}

export function installLogging({
  dir,
  version = app.getVersion(),
  console: target = console,
}: LoggingOptions): Logging {
  const file = new LogFile({ dir })
  const original = { warn: target.warn.bind(target), error: target.error.bind(target) }

  const write = (level: Level, message: string): void => {
    file.append(stamp(level, message))
  }

  target.warn = (...args: unknown[]): void => {
    original.warn(...args)
    write('WARN', join(args))
  }

  target.error = (...args: unknown[]): void => {
    original.error(...args)
    write('ERROR', join(args))
  }

  // Every run starts a block that names itself. A log file read six weeks
  // later is a stack of runs, and the first question is always which one.
  //
  // Written before Sentry starts, not after: initSentry warns about its own
  // state, and that line belongs under this run's header rather than above
  // it, orphaned at the end of the previous run.
  write('INFO', '='.repeat(68))
  write(
    'INFO',
    `started examiner@${version} electron=${process.versions.electron} ` +
      `chrome=${process.versions.chrome} node=${process.versions.node} ` +
      `platform=${process.platform} packaged=${String(app.isPackaged)}`,
  )

  const reporting = initSentry(version)

  /**
   * An uncaught exception does not end the app.
   *
   * Installing this handler suppresses Electron's default, which is to show
   * a dialog and die. That is the right trade here and it is not a close
   * call: the examiner is standing in front of a room of children, the
   * session is written through to SQLite as it happens, and a main process
   * that limps is worth more than one that vanishes mid-word. The crash is
   * recorded and reported either way, and the examiner can restart between
   * students rather than in front of them.
   */
  process.on('uncaughtException', (err) => {
    write('FATAL', `uncaught exception: ${format(err)}`)
    original.error('[main] uncaught exception', err)
    report('main', err)
  })

  process.on('unhandledRejection', (reason) => {
    write('FATAL', `unhandled rejection: ${format(reason)}`)
    original.error('[main] unhandled rejection', reason)
    report('main', reason)
  })

  // The renderer dying is the crash an examiner actually sees: the window
  // goes white or disappears. Nothing in the main process notices otherwise.
  app.on('render-process-gone', (_event, _contents, details) => {
    const message = `renderer gone: reason=${details.reason} exitCode=${details.exitCode}`
    write('FATAL', message)
    original.error(`[main] ${message}`)
    report('renderer', new Error(message))
  })

  app.on('child-process-gone', (_event, details) => {
    const message =
      `child process gone: type=${details.type} reason=${details.reason} ` +
      `exitCode=${details.exitCode}${details.name ? ` name=${details.name}` : ''}`
    write('FATAL', message)
    original.error(`[main] ${message}`)
  })

  // The last line of a run says the run ended. A file whose final line is a
  // warning, with no 'quit', is a file from a session that did not get to
  // finish -- which is a thing worth being able to see at a glance.
  app.on('will-quit', () => {
    write('INFO', 'quit')
    void flushSentry()
  })

  return {
    dir: file.dir,
    path: file.path,
    reporting,
    write,
    bundle: (facts = {}) => makeBundle(file, version, reporting, facts),
    dispose: () => {
      target.warn = original.warn
      target.error = original.error
    },
  }
}

/**
 * What an examiner sends to support.
 *
 * The header is the half that saves the first three emails: version, Windows
 * build, whether content protection is available, how many sessions are
 * sitting unuploaded. Without it the first reply is always a list of
 * questions, asked of somebody who is between sessions and has a room to get
 * back to.
 */
function makeBundle(
  file: LogFile,
  version: string,
  reporting: boolean,
  facts: Record<string, string | number | boolean>,
): string {
  const header = [
    'ExtraSchool Spell Bee Examiner — diagnostics',
    `generated       ${new Date().toISOString()}`,
    `version         ${version}`,
    `electron        ${process.versions.electron}`,
    `chrome          ${process.versions.chrome}`,
    `node            ${process.versions.node}`,
    `platform        ${process.platform} ${process.arch}`,
    `packaged        ${String(app.isPackaged)}`,
    `crash reporting ${reporting ? 'on' : 'off'}`,
    ...Object.entries(facts).map(([key, value]) => `${key.padEnd(15)} ${String(value)}`),
    '',
    'Addresses, Windows user names and anything that named itself a secret',
    'have been removed. Session ids are kept: they are how a session is',
    'found, and they identify a session rather than a person.',
    '',
  ].join('\n')

  // The header is built from values this app controls, but the facts come
  // from callers and the files come from disk. Both go through the same
  // scrub as everything else rather than being trusted for being nearby.
  return `${redact(header)}\n${redact(file.read())}`
}

export { report, sentryStarted, flushSentry }
