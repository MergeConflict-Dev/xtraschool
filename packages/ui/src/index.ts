/**
 * Shared design system for the portal and the Electron renderer (SH-009).
 *
 * Built from docs/DESIGN.md section 2, "Executive Precision". The document
 * is the source of truth for every value in here; where this package
 * departs from it, the file says so and why.
 *
 * Consumers need one stylesheet import as well as these exports:
 *
 *   import '@extraschool/ui/styles.css'
 *   import { Button, Table, toast } from '@extraschool/ui'
 *
 * SH-010 adds Storybook and visual regression over the top.
 */

export { Button, type ButtonProps, type ButtonSize, type ButtonVariant } from './components/Button'
export {
  FieldShell,
  Input,
  Select,
  type FieldShellProps,
  type InputProps,
  type SelectProps,
} from './components/Field'
export {
  SearchSelect,
  type SearchSelectOption,
  type SearchSelectProps,
} from './components/SearchSelect'
export { NumericInput, type NumericInputProps } from './components/NumericInput'
export { Pill, type PillProps, type PillTone } from './components/Pill'
export { Card, type CardProps } from './components/Card'
export { Table, type Column, type SortDirection, type TableProps } from './components/Table'
export { nextSort, SortHeader, type SortHeaderProps, type SortState } from './components/SortHeader'
export { Pager, pageSlots, type PagerProps } from './components/Pager'
export {
  EVALUATION_PHASES,
  EVALUATION_STEPS,
  StepStrip,
  evaluationSteps,
  type EvaluationStep,
  type Step,
  type StepPhase,
  type StepState,
  type StepStripProps,
} from './components/StepStrip'
export { SlideOver, type SlideOverProps } from './components/SlideOver'
export { ConfirmModal, type ConfirmModalProps } from './components/ConfirmModal'
export {
  Toaster,
  dismissAllToasts,
  dismissToast,
  toast,
  type ToastOptions,
  type ToastRecord,
  type ToastTone,
} from './components/Toast'
export {
  THEMES,
  applyTheme,
  readStoredTheme,
  storeTheme,
  themeBootstrapScript,
  useTheme,
  type Theme,
} from './theme'
export { cx } from './internal/cx'
// The dialog plumbing ConfirmModal and SlideOver share, for a dialog of a
// different shape -- the portal's search palette (PT-035).
export { Dismissable } from './internal/Dismissable'
export { usePresence } from './internal/usePresence'
export { BeeIllustration, EvaluationIllustration } from './components/Illustrations'
export type { IllustrationProps } from './components/Illustrations'
export { initials } from './initials'
