import type { BatchOut } from '@extraschool/api-client'

const N = new Intl.NumberFormat('en-IN')

/**
 * What the uploaded bundles need said, in a line above the entries: how far
 * the reading has got, and which files could not be read. A failed file
 * drops off once the same name has been sent again and read.
 */
export function BundleNotice({ batches }: { batches: readonly BatchOut[] }) {
  const reading = batches.filter((b) => b.status === 'queued' || b.status === 'reading')
  // Newest first, as the API lists them: a file sent again after failing
  // comes before its failure.
  const sentAgain = new Set<string>()
  const failed: BatchOut[] = []
  for (const batch of batches) {
    if (batch.status === 'failed') {
      if (!sentAgain.has(batch.filename)) failed.push(batch)
    } else {
      sentAgain.add(batch.filename)
    }
  }
  if (reading.length === 0 && failed.length === 0) return null

  const pages = reading.reduce((n, b) => n + (b.pages ?? 0), 0)
  const read = reading.reduce((n, b) => n + b.pages_read, 0)
  return (
    <div className="es-bundleNote">
      {reading.length > 0 && (
        <p className="es-bundleNote__line" role="status">
          <span className="es-bundleNote__dot" aria-hidden="true" />
          Reading {reading.length === 1 ? '1 bundle' : `${N.format(reading.length)} bundles`}
          {pages > 0 ? ` · ${N.format(read)} of ${N.format(pages)} pages read` : '…'}
        </p>
      )}
      {failed.length > 0 && (
        <div className="es-bundleNote__line es-bundleNote__line--bad" role="alert">
          <p>
            {failed.length === 1
              ? '1 file could not be read. Fix it and send it again:'
              : `${N.format(failed.length)} files could not be read. Fix them and send them again:`}
          </p>
          <ul>
            {failed.slice(0, 5).map((b) => (
              <li key={b.id}>
                <span className="es-mono">{b.filename}</span>
                {b.error ? ` — ${b.error}` : ''}
              </li>
            ))}
            {failed.length > 5 && <li>and {N.format(failed.length - 5)} more</li>}
          </ul>
        </div>
      )}
    </div>
  )
}
