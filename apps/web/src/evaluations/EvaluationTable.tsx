/**
 * How a contest's module and status are named and coloured, wherever a
 * contest is shown: its card in the list, its own page's heading.
 */
export const MODULE_LABEL: Record<string, string> = {
  handwriting: 'Handwriting',
  drawing: 'Drawing',
}

export const STATUS_TONE = {
  open: 'success',
  finalised: 'accent',
  archived: 'neutral',
} as const

export const STATUS_LABEL = {
  open: 'Open',
  finalised: 'Finalised',
  archived: 'Archived',
} as const
