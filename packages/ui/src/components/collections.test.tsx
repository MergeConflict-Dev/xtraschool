import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'

import { Pager, pageSlots } from './Pager'
import { EVALUATION_PHASES, StepStrip, evaluationSteps } from './StepStrip'
import { Table, type Column } from './Table'

interface Row {
  id: string
  name: string
  mark: number
}

const ROWS: Row[] = [
  { id: 'a', name: 'Aarav', mark: 17 },
  { id: 'b', name: 'Diya', mark: 9 },
]

const COLUMNS: Column<Row>[] = [
  { key: 'name', header: 'Student', render: (row) => row.name, sortable: true },
  { key: 'mark', header: 'Mark', render: (row) => row.mark, numeric: true },
]

describe('Table', () => {
  it('names itself for a screen reader', () => {
    render(<Table caption="Students" columns={COLUMNS} rows={ROWS} rowKey={(r) => r.id} />)
    expect(screen.getByRole('table', { name: 'Students' })).toBeInTheDocument()
  })

  it('scopes its column headers', () => {
    // scope="col" is what lets a screen reader say "Mark, 17" rather than
    // reading a bare number out of context.
    render(<Table caption="Students" columns={COLUMNS} rows={ROWS} rowKey={(r) => r.id} />)
    for (const header of screen.getAllByRole('columnheader')) {
      expect(header).toHaveAttribute('scope', 'col')
    }
  })

  it('reports the sorted column and direction', () => {
    render(
      <Table
        caption="Students"
        columns={COLUMNS}
        rows={ROWS}
        rowKey={(r) => r.id}
        sort={{ key: 'name', direction: 'desc' }}
        onSortChange={vi.fn()}
      />,
    )
    expect(screen.getByRole('columnheader', { name: /Student/ })).toHaveAttribute(
      'aria-sort',
      'descending',
    )
  })

  it('makes a sortable header a button, not clickable text', async () => {
    const onSortChange = vi.fn()
    render(
      <Table
        caption="Students"
        columns={COLUMNS}
        rows={ROWS}
        rowKey={(r) => r.id}
        onSortChange={onSortChange}
      />,
    )
    await userEvent.click(screen.getByRole('button', { name: /Student/ }))
    expect(onSortChange).toHaveBeenCalledWith('name')
  })

  it('says so when there is nothing to show', () => {
    render(
      <Table
        caption="Students"
        columns={COLUMNS}
        rows={[]}
        rowKey={(r) => r.id}
        empty="No students match these filters."
      />,
    )
    expect(screen.getByText('No students match these filters.')).toBeInTheDocument()
  })

  it('opens a row from the keyboard as well as the mouse', async () => {
    const onRowClick = vi.fn()
    render(
      <Table
        caption="Students"
        columns={COLUMNS}
        rows={ROWS}
        rowKey={(r) => r.id}
        onRowClick={onRowClick}
      />,
    )

    const row = screen.getByRole('row', { name: /Aarav/ })
    row.focus()
    await userEvent.keyboard('{Enter}')
    expect(onRowClick).toHaveBeenCalledWith(ROWS[0])
  })
})

describe('pageSlots', () => {
  it('shows every page while they fit', () => {
    expect(pageSlots(1, 5)).toEqual([1, 2, 3, 4, 5])
  })

  it('always keeps the first and last reachable', () => {
    const slots = pageSlots(10, 20)
    expect(slots[0]).toBe(1)
    expect(slots[slots.length - 1]).toBe(20)
  })

  it('keeps a neighbour either side of the current page', () => {
    expect(pageSlots(10, 20)).toEqual([1, 'gap', 9, 10, 11, 'gap', 20])
  })

  it('does not print a gap that hides a single page', () => {
    // A "..." standing in for one page is worse than the page: it costs a
    // click to find out it was page 2 all along.
    expect(pageSlots(2, 8)).toEqual([1, 2, 3, 'gap', 8])
  })

  it('keeps the control a steady width near the ends', () => {
    expect(pageSlots(1, 20)).toHaveLength(pageSlots(20, 20).length)
  })
})

describe('Pager', () => {
  it('says what is on screen out of what there is', () => {
    // On a filtered list this line is the only place the total appears.
    render(<Pager page={2} pageSize={25} total={44} onPageChange={vi.fn()} itemLabel="students" />)
    expect(screen.getByText('Showing 26–44 of 44 students')).toBeInTheDocument()
  })

  it('handles an empty result without saying "showing 1-0 of 0"', () => {
    render(<Pager page={1} pageSize={25} total={0} onPageChange={vi.fn()} itemLabel="students" />)
    expect(screen.getByText('No students')).toBeInTheDocument()
  })

  it('marks the current page for assistive technology', () => {
    render(<Pager page={3} pageSize={10} total={100} onPageChange={vi.fn()} />)
    expect(screen.getByRole('button', { name: 'Page 3' })).toHaveAttribute('aria-current', 'page')
  })

  it('disables the arrows at the ends', () => {
    const { unmount } = render(<Pager page={1} pageSize={10} total={30} onPageChange={vi.fn()} />)
    expect(screen.getByRole('button', { name: 'Previous page' })).toBeDisabled()
    unmount()

    render(<Pager page={3} pageSize={10} total={30} onPageChange={vi.fn()} />)
    expect(screen.getByRole('button', { name: 'Next page' })).toBeDisabled()
  })

  it('keeps the gap marker out of the tab order', () => {
    render(<Pager page={10} pageSize={10} total={200} onPageChange={vi.fn()} />)
    const nav = screen.getByRole('navigation', { name: 'Pagination' })
    for (const button of within(nav).getAllByRole('button')) {
      expect(button).not.toHaveTextContent('…')
    }
  })
})

describe('Pager rows per page', () => {
  it('offers the sizes and reports the one chosen', async () => {
    const onPageSizeChange = vi.fn()
    render(
      <Pager
        page={1}
        pageSize={50}
        total={300}
        onPageChange={vi.fn()}
        pageSizes={[25, 50, 100]}
        onPageSizeChange={onPageSizeChange}
      />,
    )
    await userEvent.setup().selectOptions(screen.getByLabelText('Rows per page'), '100')
    expect(onPageSizeChange).toHaveBeenCalledWith(100)
  })

  it('has no size choice unless asked for one', () => {
    render(<Pager page={1} pageSize={50} total={300} onPageChange={vi.fn()} />)
    expect(screen.queryByLabelText('Rows per page')).toBeNull()
  })
})

describe('StepStrip', () => {
  it('derives the states from where you are', () => {
    // Built from the current step rather than handed a list, so the
    // impossible states -- two currents, a done step after an upcoming one
    // -- cannot be expressed.
    const steps = evaluationSteps('Entries')
    expect(steps.filter((step) => step.state === 'current')).toHaveLength(1)
    expect(steps[0]?.state).toBe('done')
    expect(steps[steps.length - 1]?.state).toBe('upcoming')
  })

  it('carries the pending count onto the step it belongs to', () => {
    render(
      <StepStrip
        label="Evaluation steps"
        steps={evaluationSteps('Evaluate', { 'Human check': 11 })}
      />,
    )
    // Scoped to the step, because "11" is also the number of the eleventh
    // circle in the strip.
    expect(screen.getByRole('button', { name: /Human check/ })).toHaveTextContent('11')
  })

  it('tells a screen reader which step is current', () => {
    render(<StepStrip label="Evaluation steps" steps={evaluationSteps('Reconcile')} />)
    expect(screen.getByRole('button', { name: /Reconcile/ })).toHaveAttribute(
      'aria-current',
      'step',
    )
  })

  it('is an ordered list, so the order is announced', () => {
    render(<StepStrip label="Evaluation steps" steps={evaluationSteps('Setup')} />)
    expect(screen.getByRole('list')).toBeInTheDocument()
    expect(screen.getAllByRole('listitem')).toHaveLength(11)
  })

  it('groups the steps under their phase, numbered straight through', () => {
    render(
      <StepStrip
        label="Evaluation steps"
        phases={EVALUATION_PHASES}
        steps={evaluationSteps('Reconcile')}
      />,
    )
    const collect = screen.getByRole('list', { name: 'Collect' })
    const steps = within(collect).getAllByRole('button')
    expect(steps.map((step) => step.textContent)).toEqual(['✓Entries', '6Reconcile'])
    expect(within(collect).getByRole('button', { name: /Reconcile/ })).toHaveAttribute(
      'aria-current',
      'step',
    )
    expect(screen.getAllByRole('button')).toHaveLength(11)
  })

  it('does not let you skip ahead to a step that is not ready', () => {
    const onStepClick = vi.fn()
    render(
      <StepStrip
        label="Evaluation steps"
        steps={evaluationSteps('Setup')}
        onStepClick={onStepClick}
      />,
    )
    expect(screen.getByRole('button', { name: /Analytical report/ })).toBeDisabled()
  })
})
