// @vitest-environment jsdom
import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'

import '../test-setup'

import type { SyncProgress } from '../../shared/sync'
import { SyncProgressPanel } from './SyncProgress'

/**
 * The loader exists for one failure: an examiner who cannot tell a sync that
 * is working from one that has hung, and who force-quits a full list halfway
 * through. So what is tested here is whether the panel keeps saying
 * something true while that list comes down -- and, just as much, whether it
 * refuses to claim progress it cannot know.
 */
function progress(overrides: Partial<SyncProgress> = {}): SyncProgress {
  return { phase: 'words', words: 0, wordsTotal: 0, audio: 0, audioTotal: 0, ...overrides }
}

describe('the sync progress panel', () => {
  it('shows both counts against their totals', () => {
    render(
      <SyncProgressPanel
        progress={progress({
          phase: 'audio',
          words: 3450,
          wordsTotal: 12485,
          audio: 1200,
          audioTotal: 1250,
        })}
      />,
    )

    // Grouped, because "12485" and "1248" are the same shape at a glance and
    // the number is the entire point of the readout.
    expect(screen.getByText('3,450 of 12,485')).toBeInTheDocument()
    expect(screen.getByText('1,200 of 1,250 so far')).toBeInTheDocument()
  })

  it('reports a real percentage once the total is known', () => {
    render(<SyncProgressPanel progress={progress({ words: 50, wordsTotal: 200 })} />)

    expect(screen.getByRole('progressbar', { name: 'Words' })).toHaveAttribute(
      'aria-valuenow',
      '25',
    )
  })

  it('claims no percentage at all before the portal has given a total', () => {
    // The lie this guards against: a bar that fills to some fraction of a
    // total nobody knows, stops, and teaches the examiner it has frozen.
    render(<SyncProgressPanel progress={progress({ words: 80 })} />)

    const bar = screen.getByRole('progressbar', { name: 'Words' })
    expect(bar).not.toHaveAttribute('aria-valuenow')
    expect(screen.getByText('80')).toBeInTheDocument()
  })

  it('says which step is running', () => {
    const { rerender } = render(<SyncProgressPanel progress={progress({ phase: 'words' })} />)
    expect(screen.getByText(/Fetching words/)).toBeInTheDocument()

    rerender(<SyncProgressPanel progress={progress({ phase: 'audio' })} />)
    expect(screen.getByText(/Downloading recordings/)).toBeInTheDocument()
  })

  it('disappears once the sync is over', () => {
    // The finished and failed states are the toast's business. A panel that
    // lingered saying "Syncing" after it had stopped would be the same
    // untruth from the other end.
    const { container, rerender } = render(
      <SyncProgressPanel progress={progress({ phase: 'done' })} />,
    )
    expect(container).toBeEmptyDOMElement()

    rerender(<SyncProgressPanel progress={progress({ phase: 'failed' })} />)
    expect(container).toBeEmptyDOMElement()
  })
})
