# @extraschool/ui

Tokens and primitives from [DESIGN.md](../../docs/DESIGN.md) section 2,
"Executive Precision". Shared by the portal (`apps/web`) and the Electron
renderer (`apps/examiner`) so both look like one product. `SH-009`.

## Using it

Two imports. The stylesheet is separate because this package is consumed as
TypeScript source by two different bundlers, and one CSS file is the thing
least likely to go wrong in either.

```tsx
import '@extraschool/ui/styles.css'
import { Button, Card, Table, Toaster, toast } from '@extraschool/ui'
```

Mount `<Toaster />` once near the root. After that `toast('Saved')` works
from anywhere — a service, an event handler, a catch block — with no
provider and no hook.

### Theme

Put this in `<head>`, before the stylesheet:

```tsx
<script dangerouslySetInnerHTML={{ __html: themeBootstrapScript }} />
```

Without it every dark-mode user gets a flash of light on every load: the
page paints, then React mounts, reads storage and repaints.

`useTheme()` gives the current theme and a setter that persists it. Light is
the default, per DESIGN.md — not the operating system preference. `system`
is a third state the toggle can offer.

## What is in it

| | |
| --- | --- |
| `Button` | 5 variants, 4 sizes, loading state |
| `Input`, `Select`, `FieldShell` | label, hint and error wired by id |
| `NumericInput` | digits only, clamped on blur, never `type="number"` |
| `Pill` | the nine semantic tones |
| `Card` | Tier 1 surface: border, no shadow |
| `Table` | sticky header, sortable columns, empty state |
| `Pager` | keyset-friendly; pairs with `SH-012` |
| `StepStrip` | the eleven evaluation steps |
| `SlideOver` | 560 px and 1040 px |
| `ConfirmModal` | for every destructive action |
| `Toaster`, `toast` | bottom centre, live regions |

## Decisions worth knowing before you change something

**Token names are unprefixed** (`--page`, `--acc`, `--text`) because
DESIGN.md names them that way and both prototypes use them. Class names
carry `es-` instead. An app that defines its own `--border` will fight this
stylesheet; that is the trade.

**`NumericInput` is `type="text"`.** `type="number"` brings spinners nobody
wants beside a mark, silently edits the value when a scroll wheel passes
over a focused field, and reads back as `""` for any text that is not a
valid number — so a typo and an empty box are identical to the code. On a
marks table that difference is a child's result.

**Overlays animate with transitions, not keyframes.** A keyframe restarts
from zero when retriggered; opening a slide-over, closing it and reopening
it mid-exit would jump. Transitions retarget from wherever they are.

**A slide-over does not blur the page; a modal does.** That is DESIGN.md
2.3, and it is how the two say what they are: you keep reading the page
beside a slide-over, and a modal is interrupting you.

**`ConfirmModal` ignores backdrop clicks.** A misclick beside a dialog that
deletes 42 rows should do nothing. Escape and Cancel are unambiguous.

**Focus lands on the panel, not the first control.** The first focusable
element in a slide-over is its close button, and opening "New evaluation"
only to land on Close is a small insult. `ConfirmModal` opts into
first-focusable so a hurried Enter hits Cancel.

## Testing

```
pnpm --filter @extraschool/ui test
```

69 tests, on behaviour rather than appearance: focus order, aria wiring,
what a blur does to a value, whether a toast survives a background tab.
Asserting computed styles in jsdom only proves jsdom parsed the CSS.

**These components have not been looked at in a browser yet.** `SH-010`
adds Storybook and screenshot tests, which is where visual regressions get
caught; until then the stylesheet is verified only by the fact that it
builds and that every rule survives bundling.
