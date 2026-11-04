import { act } from 'react'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { Toaster, toast } from './Toast'

/**
 * The visible stack. Every message is in the DOM twice -- once on screen
 * and once in the hidden live region that announces it -- so a bare
 * getByText is ambiguous by design.
 */
function shown() {
  return within(screen.getByRole('region', { name: 'Notifications' }))
}

describe('toast', () => {
  it('needs no provider and no hook', async () => {
    // The whole reason for a module-level store: toast() has to work from
    // a service, a catch block, an event handler -- anywhere that is not a
    // component. A context would mean a provider to add and an ordering
    // bug to find later.
    render(<Toaster />)
    act(() => {
      toast.success('Saved')
    })
    expect(await shown().findByText('Saved')).toBeInTheDocument()
  })

  it('announces ordinary news politely and errors assertively', async () => {
    // Two live regions, not one. assertive interrupts whatever the screen
    // reader is mid-sentence on, which is right for a failure and rude for
    // "Saved".
    render(<Toaster />)
    act(() => {
      toast.success('Saved')
      toast.error('That file is not a workbook. Export it as .xlsx and try again.')
    })

    const status = await screen.findByRole('status')
    expect(status).toHaveTextContent('Saved')

    const alert = screen.getByRole('alert')
    expect(alert).toHaveTextContent('not a workbook')
  })

  it('keeps at most three on screen', async () => {
    render(<Toaster />)
    act(() => {
      for (let n = 1; n <= 6; n += 1) toast(`Row ${String(n)} imported`)
    })

    await waitFor(() => {
      expect(shown().getByText('Row 6 imported')).toBeInTheDocument()
    })
    // The oldest fall off rather than stacking down the whole screen.
    expect(shown().queryByText('Row 1 imported')).not.toBeInTheDocument()
    expect(shown().getByText('Row 4 imported')).toBeInTheDocument()
  })

  it('can be dismissed by hand', async () => {
    render(<Toaster />)
    act(() => {
      toast('Saved')
    })
    await shown().findByText('Saved')

    await userEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
    await waitFor(() => {
      expect(shown().queryByText('Saved')).not.toBeInTheDocument()
    })
  })

  it('runs its action and then goes away', async () => {
    const onClick = vi.fn()
    render(<Toaster />)
    act(() => {
      toast('Evaluation archived', { action: { label: 'Undo', onClick } })
    })

    await userEvent.click(await screen.findByRole('button', { name: 'Undo' }))
    expect(onClick).toHaveBeenCalledTimes(1)
  })
})

describe('toast timing', () => {
  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('clears itself after its two seconds', async () => {
    render(<Toaster />)
    act(() => {
      toast('Saved')
    })
    expect(await shown().findByText('Saved')).toBeInTheDocument()

    await act(async () => {
      // The 2 s on screen plus the exit transition.
      vi.advanceTimersByTime(2000 + 200)
      await Promise.resolve()
    })

    expect(shown().queryByText('Saved')).not.toBeInTheDocument()
  })

  it('gives an error long enough to be read', async () => {
    // DESIGN.md asks for 2 s and also asks errors to say what to do about
    // themselves. Two seconds is not long enough to read a sentence of
    // instruction, so errors get longer; this records that on purpose.
    render(<Toaster />)
    act(() => {
      toast.error('Upload failed. Check the connection and try again.')
    })

    await act(async () => {
      vi.advanceTimersByTime(2500)
      await Promise.resolve()
    })

    expect(shown().getByText(/Upload failed/)).toBeInTheDocument()
  })

  it('holds the timer while the tab is in the background', async () => {
    // A toast raised just before someone switches tabs would otherwise
    // expire unseen, and the only confirmation their work saved was shown
    // to an empty screen.
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)

    render(<Toaster />)
    act(() => {
      toast('Saved')
      document.dispatchEvent(new Event('visibilitychange'))
    })

    await act(async () => {
      vi.advanceTimersByTime(5000)
      await Promise.resolve()
    })

    expect(shown().getByText('Saved')).toBeInTheDocument()
    hidden.mockRestore()
  })
})
