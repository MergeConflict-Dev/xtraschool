import { useState } from 'react'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'

import { Button } from './Button'
import { ConfirmModal } from './ConfirmModal'
import { SlideOver } from './SlideOver'

const CONFIRM = {
  title: 'Remove 42 students?',
  message: 'This removes 42 students and the sheets already uploaded for them.',
  confirmLabel: 'Remove 42 students',
}

function SlideOverHarness() {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button
        type="button"
        onClick={() => {
          setOpen(true)
        }}
      >
        New evaluation
      </button>
      <SlideOver
        open={open}
        onClose={() => {
          setOpen(false)
        }}
        title="New evaluation"
        description="Set it up once; the folders follow."
        footer={<Button variant="primary">Create</Button>}
      >
        <label>
          Name
          <input />
        </label>
      </SlideOver>
    </>
  )
}

describe('SlideOver', () => {
  it('is a labelled dialog', async () => {
    render(<SlideOverHarness />)
    await userEvent.click(screen.getByRole('button', { name: 'New evaluation' }))

    const dialog = await screen.findByRole('dialog', { name: 'New evaluation' })
    expect(dialog).toHaveAccessibleDescription('Set it up once; the folders follow.')
  })

  it('moves focus to the panel, not to its close button', async () => {
    // Focus has to leave the page behind, or the first Tab walks into
    // content the dialog is meant to be covering. It lands on the panel
    // rather than the first focusable element, because the first focusable
    // element is Close -- and opening "New evaluation" to land on Close is
    // a small insult. The screen reader reads the title, and Tab then goes
    // through the content in order.
    render(<SlideOverHarness />)
    await userEvent.click(screen.getByRole('button', { name: 'New evaluation' }))

    const dialog = await screen.findByRole('dialog')
    await waitFor(() => {
      expect(dialog).toHaveFocus()
    })
  })

  it('closes on Escape', async () => {
    render(<SlideOverHarness />)
    await userEvent.click(screen.getByRole('button', { name: 'New evaluation' }))
    await screen.findByRole('dialog')

    await userEvent.keyboard('{Escape}')
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    })
  })

  it('hands focus back to whatever opened it', async () => {
    // Without this, closing drops focus on <body> and the next Tab starts
    // again from the top of the page -- a keyboard user loses their place
    // every single time they cancel.
    render(<SlideOverHarness />)
    const trigger = screen.getByRole('button', { name: 'New evaluation' })
    await userEvent.click(trigger)
    await screen.findByRole('dialog')

    await userEvent.keyboard('{Escape}')
    await waitFor(() => {
      expect(trigger).toHaveFocus()
    })
  })

  it('keeps Tab inside the dialog', async () => {
    render(<SlideOverHarness />)
    await userEvent.click(screen.getByRole('button', { name: 'New evaluation' }))
    await screen.findByRole('dialog')

    // Close, text box, Create -- and then round again, never out to the
    // page behind.
    const inside = [
      screen.getByRole('button', { name: 'Close' }),
      screen.getByRole('textbox'),
      screen.getByRole('button', { name: 'Create' }),
    ]

    for (let step = 0; step < inside.length + 2; step += 1) {
      await userEvent.tab()
      expect(inside).toContain(document.activeElement)
    }
  })

  it('focuses the first control when asked to', async () => {
    // ConfirmModal relies on this: Cancel is first in its DOM, so the
    // first-focusable rule is what keeps a hurried Enter on the safe
    // option. Asserted here because it is the shared code that does it.
    render(<ConfirmModal open onCancel={vi.fn()} onConfirm={vi.fn()} {...CONFIRM} />)
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Cancel' })).toHaveFocus()
    })
  })

  it('closes when the backdrop is pressed', async () => {
    render(<SlideOverHarness />)
    await userEvent.click(screen.getByRole('button', { name: 'New evaluation' }))
    const dialog = await screen.findByRole('dialog')
    const backdrop = dialog.parentElement
    expect(backdrop).not.toBeNull()

    await userEvent.click(backdrop as HTMLElement)
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    })
  })

  it('does not close when a press starts inside and ends on the backdrop', async () => {
    // Selecting text in the form and dragging past the edge would
    // otherwise close the dialog and lose everything typed into it.
    render(<SlideOverHarness />)
    await userEvent.click(screen.getByRole('button', { name: 'New evaluation' }))
    const dialog = await screen.findByRole('dialog')
    const backdrop = dialog.parentElement as HTMLElement

    await userEvent.pointer([
      { keys: '[MouseLeft>]', target: screen.getByRole('textbox') },
      { keys: '[/MouseLeft]', target: backdrop },
    ])

    expect(screen.getByRole('dialog')).toBeInTheDocument()
  })
})

describe('ConfirmModal', () => {
  const base = CONFIRM

  it('is an alertdialog, described by what will happen', async () => {
    render(<ConfirmModal open onCancel={vi.fn()} onConfirm={vi.fn()} {...base} />)
    const dialog = await screen.findByRole('alertdialog', { name: 'Remove 42 students?' })
    expect(dialog).toHaveAccessibleDescription(/removes 42 students/)
  })

  it('names the outcome on the confirm button, not "OK"', () => {
    render(<ConfirmModal open onCancel={vi.fn()} onConfirm={vi.fn()} {...base} />)
    expect(screen.getByRole('button', { name: 'Remove 42 students' })).toBeInTheDocument()
  })

  it('puts focus on Cancel, so a hurried Enter is the safe one', async () => {
    render(<ConfirmModal open onCancel={vi.fn()} onConfirm={vi.fn()} {...base} destructive />)
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Cancel' })).toHaveFocus()
    })
  })

  it('ignores a click on the backdrop', async () => {
    // A misclick beside a dialog that deletes 42 rows should do nothing.
    // Escape and Cancel are unambiguous; a stray click is not.
    const onCancel = vi.fn()
    render(<ConfirmModal open onCancel={onCancel} onConfirm={vi.fn()} {...base} />)
    const dialog = await screen.findByRole('alertdialog')

    await userEvent.click(dialog.parentElement as HTMLElement)
    expect(onCancel).not.toHaveBeenCalled()
  })

  it('still closes on Escape', async () => {
    const onCancel = vi.fn()
    render(<ConfirmModal open onCancel={onCancel} onConfirm={vi.fn()} {...base} />)
    await screen.findByRole('alertdialog')

    await userEvent.keyboard('{Escape}')
    expect(onCancel).toHaveBeenCalledTimes(1)
  })

  it('blocks a second confirm while the first is in flight', async () => {
    const onConfirm = vi.fn()
    render(<ConfirmModal open onCancel={vi.fn()} onConfirm={onConfirm} {...base} loading />)
    await userEvent.click(screen.getByRole('button', { name: /Remove 42 students/ }))
    expect(onConfirm).not.toHaveBeenCalled()
  })
})
