// @vitest-environment jsdom
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import '../test-setup'
import type { ExaminerApi } from '../../shared/ipc'
import type { OverlayState } from '../../shared/overlay'
import { useOverlay } from './useOverlay'

const OPEN: OverlayState = { open: true, protected: true, displayId: 1 }

let changed: ((state: OverlayState) => void) | null = null

const examiner = {
  getOverlayState: vi.fn(() => Promise.resolve(OPEN)),
  listDisplays: vi.fn(() =>
    Promise.resolve([
      { id: 1, label: 'Screen 1', primary: true, hasStage: true },
      { id: 2, label: 'Screen 2', primary: false, hasStage: false },
    ]),
  ),
  moveOverlay: vi.fn(() => Promise.resolve({ ...OPEN, displayId: 2 })),
  onOverlayChanged: vi.fn((listener: (state: OverlayState) => void) => {
    changed = listener
    return () => {
      changed = null
    }
  }),
} as unknown as ExaminerApi

function Probe() {
  const { state, displays, moveTo } = useOverlay()
  return (
    <div>
      <p>card: {state.open ? 'open' : 'closed'}</p>
      <p>screen: {state.displayId ?? 'none'}</p>
      <p>screens: {displays.length}</p>
      <button type="button" onClick={() => moveTo(2)}>
        move
      </button>
      <input aria-label="a text box" />
    </div>
  )
}

beforeEach(() => {
  changed = null
  Object.defineProperty(window, 'examiner', { value: examiner, configurable: true })
})

describe('useOverlay', () => {
  it('reads the card state and the displays on mount', async () => {
    render(<Probe />)

    expect(await screen.findByText('card: open')).toBeInTheDocument()
    expect(screen.getByText('screens: 2')).toBeInTheDocument()
  })

  it('follows a change the other window made', async () => {
    // The card can be dragged to another screen from the card itself, and
    // main pushes the new state here -- otherwise the stage goes on naming
    // a screen the card has left.
    render(<Probe />)
    await screen.findByText('screen: 1')

    changed?.({ ...OPEN, displayId: 7 })

    expect(await screen.findByText('screen: 7')).toBeInTheDocument()
  })

  it('moves the card to another screen', async () => {
    render(<Probe />)
    await screen.findByText('card: open')

    await userEvent.click(screen.getByRole('button', { name: 'move' }))

    await waitFor(() => expect(examiner.moveOverlay).toHaveBeenCalledWith(2))
  })
})
