// @vitest-environment jsdom
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import '../test-setup'
import type { ExaminerApi } from '../../shared/ipc'
import type { OverlayState } from '../../shared/overlay'
import { useOverlay } from './useOverlay'

const VISIBLE: OverlayState = { open: true, visible: true, protected: true, displayId: 1 }

let changed: ((state: OverlayState) => void) | null = null

const examiner = {
  getOverlayState: vi.fn(() => Promise.resolve(VISIBLE)),
  toggleOverlay: vi.fn(() => Promise.resolve({ ...VISIBLE, visible: false })),
  listDisplays: vi.fn(() =>
    Promise.resolve([
      { id: 1, label: 'Screen 1', primary: true, hasStage: true },
      { id: 2, label: 'Screen 2', primary: false, hasStage: false },
    ]),
  ),
  moveOverlay: vi.fn(() => Promise.resolve({ ...VISIBLE, displayId: 2 })),
  onOverlayChanged: vi.fn((listener: (state: OverlayState) => void) => {
    changed = listener
    return () => {
      changed = null
    }
  }),
} as unknown as ExaminerApi

function Probe() {
  const { state, displays, toggle, moveTo } = useOverlay()
  return (
    <div>
      <p>card: {state.visible ? 'visible' : 'hidden'}</p>
      <p>screens: {displays.length}</p>
      <button type="button" onClick={() => toggle()}>
        toggle
      </button>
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

    expect(await screen.findByText('card: visible')).toBeInTheDocument()
    expect(screen.getByText('screens: 2')).toBeInTheDocument()
  })

  it('hides the card on H', async () => {
    render(<Probe />)
    await screen.findByText('card: visible')

    await userEvent.keyboard('h')

    await waitFor(() => expect(examiner.toggleOverlay).toHaveBeenCalled())
    expect(await screen.findByText('card: hidden')).toBeInTheDocument()
  })

  it('answers a capital H as well, so Caps Lock is not a trap', async () => {
    render(<Probe />)
    await screen.findByText('card: visible')

    await userEvent.keyboard('H')

    await waitFor(() => expect(examiner.toggleOverlay).toHaveBeenCalled())
  })

  it('leaves H alone while a text box has focus', async () => {
    // Otherwise typing "the" anywhere in the app hides the examiner's card
    // mid-word, and nothing on screen says why.
    render(<Probe />)
    await screen.findByText('card: visible')

    await userEvent.click(screen.getByLabelText('a text box'))
    await userEvent.keyboard('h')

    expect(examiner.toggleOverlay).not.toHaveBeenCalled()
  })

  it('follows a change the other window made', async () => {
    // The card's own H press goes through main, which pushes the new state
    // here -- otherwise the stage goes on claiming the card is visible.
    render(<Probe />)
    await screen.findByText('card: visible')

    changed?.({ ...VISIBLE, visible: false })

    expect(await screen.findByText('card: hidden')).toBeInTheDocument()
  })

  it('moves the card to another screen', async () => {
    render(<Probe />)
    await screen.findByText('card: visible')

    await userEvent.click(screen.getByRole('button', { name: 'move' }))

    await waitFor(() => expect(examiner.moveOverlay).toHaveBeenCalledWith(2))
  })
})
