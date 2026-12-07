// @vitest-environment jsdom
import { act, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import '../test-setup'

import type { ExaminerApi } from '../../shared/ipc'
import type { OverlayCard } from '../../shared/overlay'
import { Card } from './Card'

/**
 * The examiner's card (EX-010).
 *
 * Two things are tested here, and the first is the reason this component
 * was split out of the window's entry file at all: **the whole card moves
 * the window, not just its bar.**
 */

const examiner = {
  onOverlayCard: vi.fn(),
  beginOverlayDrag: vi.fn(),
  dragOverlay: vi.fn(),
  endOverlayDrag: vi.fn(),
  beginOverlayResize: vi.fn(),
  resizeOverlay: vi.fn(),
  endOverlayResize: vi.fn(),
} as unknown as ExaminerApi

let push: ((card: OverlayCard) => void) | null = null

function aCard(over: Partial<OverlayCard> = {}): OverlayCard {
  return {
    level: 1,
    seq: 3,
    remaining: 7,
    asked: { 1: 3, 2: 0 },
    fellBack: false,
    current: { seq: 3, wordId: 'w3', word: 'atlas', meaning: 'a book of maps', plays: 1 },
    ...over,
  } as OverlayCard
}

beforeEach(() => {
  push = null
  vi.mocked(examiner.onOverlayCard).mockImplementation((listener) => {
    push = listener
    return () => {
      push = null
    }
  })
  Object.defineProperty(window, 'examiner', { value: examiner, configurable: true })
  // jsdom implements neither, and the drag asks for both.
  Element.prototype.setPointerCapture = vi.fn()
  Element.prototype.releasePointerCapture = vi.fn()
})

/**
 * A left-button pointer press, which is the only one that starts a drag.
 *
 * screenX and screenY go in the constructor: they are read-only on the
 * event, and the drag reads them to work out how far the card moved.
 * pointerId is defined after, because jsdom MouseEvent has no such field.
 */
function press(element: Element, button = 0) {
  const event = new MouseEvent('pointerdown', {
    bubbles: true,
    button,
    screenX: 100,
    screenY: 100,
  })
  Object.defineProperty(event, 'pointerId', { value: 1 })
  act(() => {
    element.dispatchEvent(event)
  })
}

describe('moving the card', () => {
  it('drags from the word, not only from the bar', () => {
    // The bar is nine pixels of padding and a line of text. An examiner
    // reaching for it mid-session with a child waiting misses more often
    // than they hit, which is what made the card feel stuck.
    render(<Card />)
    act(() => push?.(aCard()))

    press(screen.getByText('atlas'))

    expect(examiner.beginOverlayDrag).toHaveBeenCalled()
  })

  it('drags from the bar too', () => {
    render(<Card />)
    act(() => push?.(aCard()))

    press(screen.getByText('Only you can see this'))

    expect(examiner.beginOverlayDrag).toHaveBeenCalled()
  })

  it('drags before a session has started, which is when it is in the way', () => {
    render(<Card />)

    press(screen.getByText(/Waiting for the session/))

    expect(examiner.beginOverlayDrag).toHaveBeenCalled()
  })

  it('ignores a right-click, which is not a drag', () => {
    render(<Card />)
    act(() => push?.(aCard()))

    press(screen.getByText('atlas'), 2)

    expect(examiner.beginOverlayDrag).not.toHaveBeenCalled()
  })
})

describe('resizing the card', () => {
  /** The grips carry no text, so they are found by class. */
  function grip(corner: string): Element {
    const found = document.querySelector(`.card__grip--${corner}`)
    if (!found) throw new Error(`no ${corner} grip`)
    return found
  }

  it('offers all four corners and no edges', () => {
    // Corners only. The OS sizing border is off in main/overlay.ts because
    // an edge is what an examiner catches when reaching to move the card.
    render(<Card />)
    act(() => push?.(aCard()))

    for (const corner of ['nw', 'ne', 'se', 'sw']) expect(grip(corner)).toBeInTheDocument()
    expect(document.querySelectorAll('.card__grip')).toHaveLength(4)
  })

  it('names the corner it was grabbed by', () => {
    render(<Card />)
    act(() => push?.(aCard()))

    press(grip('sw'))

    expect(examiner.beginOverlayResize).toHaveBeenCalledWith('sw')
  })

  it('does not also start a drag', () => {
    // The whole card is the drag handle, so without stopPropagation a
    // corner pull would move the card while it grew.
    render(<Card />)
    act(() => push?.(aCard()))

    press(grip('se'))

    expect(examiner.beginOverlayResize).toHaveBeenCalled()
    expect(examiner.beginOverlayDrag).not.toHaveBeenCalled()
  })

  it('is there before a session starts as well', () => {
    render(<Card />)
    expect(document.querySelectorAll('.card__grip')).toHaveLength(4)
  })

  it('ignores a right-click', () => {
    render(<Card />)
    act(() => push?.(aCard()))

    press(grip('nw'), 2)

    expect(examiner.beginOverlayResize).not.toHaveBeenCalled()
  })
})

describe('what the card says', () => {
  it('spells the word out for the examiner to read back', () => {
    render(<Card />)
    act(() => push?.(aCard()))

    expect(screen.getByText('atlas')).toBeInTheDocument()
    expect(screen.getByText('a book of maps')).toBeInTheDocument()
  })

  it('names the round rather than the level', () => {
    render(<Card />)
    act(() => push?.(aCard({ level: 2 })))

    expect(screen.getByText(/Round 2/)).toBeInTheDocument()
  })

  it('offers no way to hide itself', () => {
    // There is nothing to hide it from: the window is excluded from screen
    // capture, so the room never sees it however long it sits there. The
    // old H shortcut only ever took the word away from the one person who
    // needs it, on a keystroke easy to hit by accident.
    render(<Card />)
    act(() => push?.(aCard()))

    expect(screen.queryByText(/to hide/i)).not.toBeInTheDocument()
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
  })

  it('says a word fell back to the other voice, where the examiner will be asked', () => {
    render(<Card />)
    act(() => push?.(aCard({ fellBack: true })))

    expect(screen.getByText(/read in British/)).toBeInTheDocument()
  })
})
