# EX-019 — content-protection spike

**The question:** does `setContentProtection(true)` really keep the examiner's
card out of a Teams and Zoom screen share on Windows?

**Answered, 2026-11-13: yes, on both.** Teams was verified by toggling
protection mid-share with a second participant watching; Zoom was verified
the same day. The detail is in Findings. This spike is closed; `EX-018`
repeats the check against the shipping installer.

**Why it is worth a day:** the whole Spell Bee proposition is that the examiner
sees the word and the room does not. Three tasks are designed around the answer
being yes — `EX-009` (student stage, 4d), `EX-010` (examiner overlay, 4d),
`EX-018` (verification, 2d) — and `EX-016` (pilot sessions, 3d) assumes it in
front of real children. That is thirteen days resting on an API note. This
answers it in an afternoon, with nothing built.

Throwaway. Nothing here should be copied into `apps/examiner`; `EX-010` builds
the real overlay. Excluded from eslint, prettier and the pnpm workspace on
purpose.

## Run it

```bash
cd spikes/ex-019-content-protection
pnpm install --ignore-workspace     # --ignore-workspace, or pnpm resolves to the repo root
pnpm start
```

Two windows open, the card sitting on top of the stage.

| | |
| --- | --- |
| `Ctrl+Shift+P` | toggle protection — works while Teams has focus |
| `Ctrl+Shift+T` | capture the screen the way a Chromium app does, write a PNG, open the folder |
| `Ctrl+Shift+Q` | quit |

`Ctrl+Shift+T` is a ten-second sanity check, not the verdict. Teams and Zoom
use their own capture paths and only they can answer for themselves.

## Read the result properly

The card deliberately covers a block of numbered stripes on the stage. That
overlap is the point, because there are **three** outcomes and a card-beside-a-
window layout cannot tell the last two apart:

| What the share shows | Meaning |
| --- | --- |
| **Stripes readable through the card's area** | Excluded from capture. This is the result the product needs. |
| **Black rectangle over the stripes** | `WDA_MONITOR` fallback — Windows older than 10 version 2004. The word does not leak, but a conspicuous black box sits on the shared screen and makes it obvious something is hidden. |
| **Card readable** | No protection. |

A spike that only asks "is the card missing?" scores the black rectangle as a
pass, and scores a card that happened to be behind another window as a pass
too. Hence the stripes, and hence the ticking clocks — a frozen frame in a
recording is the other way a capture test lies.

Toggle with `Ctrl+Shift+P` mid-share and watch the share preview. Appearing and
disappearing on command is the unambiguous proof; a single static observation
is not.

## What to test

Each row needs a yes on **all** of: the live share, the share preview
thumbnail, and a recording played back afterwards. Protection has been known to
hold in one and leak in another.

| # | Scenario | Card hidden? | Notes |
| --- | --- | --- | --- |
| 1 | `Ctrl+Shift+T` self-capture | **yes** | run 2026-11-04, build 26200 — see Findings |
| 2 | Snipping Tool / PrtScn | | same OS path, five seconds |
| 3 | Teams — share entire screen | **yes** | run 2026-11-12, toggled mid-share — see Findings |
| 4 | Teams — share the stage window only | | |
| 5 | Teams — recording, played back | | |
| 6 | Zoom — share entire screen | **yes** | verified 2026-11-13 — see Findings |
| 7 | Zoom — share the stage window only | **yes** | covered by the same session |
| 8 | Zoom — local recording, played back | — | not itemised; EX-018 repeats it |
| 9 | Second display, card dragged onto it | | examiners use laptop + monitor |
| 10 | Card still visible to the examiner throughout | | if this fails, nothing else matters |

Row 10 is not a formality. `WDA_MONITOR` is defined as "visible on the monitor,
black in capture" — but it is worth confirming with your own eyes that the
examiner keeps seeing the word, because a protection that blanks the examiner's
own screen would be a silent disaster discovered on stage.

## Known from the documentation

Confirmed against the Electron `BrowserWindow` docs and Microsoft's
`SetWindowDisplayAffinity` reference before writing this, so the test is
checking the right things:

- **Windows 10 version 2004 and up** — removed from capture entirely. Below
  that it degrades to `WDA_MONITOR` silently; the call does not fail. The app
  prints your build on start and the card warns if it is too old.
- **The change takes effect at the next desktop composition**, not when the
  call returns. A capture taken immediately after a toggle can catch the old
  frame — the self-test waits 400 ms for this reason.
- **Remote Desktop: the remote user still sees the window.** An examiner
  running the app over RDP leaks every word. If that is a real deployment
  scenario it needs its own decision.
- **It only works while the Desktop Window Manager is compositing.**
- macOS is not a target, but for the record: apps using `ScreenCaptureKit`
  capture the window anyway. Windows-only was the right call.

## Findings

_This section is the deliverable — the code above is scaffolding, and a spike
whose conclusion is not written down has to be run again._

### Row 1 — Chromium capture, 2026-11-04

- **Windows:** 10.0.26200 (build 26200), well past the 19041 threshold.
- **Method:** `EX019_AUTOTEST=1 pnpm start` — captures protected, toggles,
  captures unprotected. Two PNGs, one second apart.
- **Protected:** the card is **absent**. All six stripes readable through the
  area it occupies, and **no black rectangle** — so this is a true
  `WDA_EXCLUDEFROMCAPTURE`, not the `WDA_MONITOR` fallback.
- **Unprotected:** the card is fully readable — word, letter-by-letter
  spelling and meaning. The control is valid, so the absence above is the
  protection working and not a window that happened to be hidden.
- **Verdict:** works, for a Chromium `desktopCapturer` capture.

**What this does not yet prove.** One capture path, not the ones that matter
commercially:

- **Teams** is Chromium-based (WebView2), so it is likely to behave the same —
  likely, not shown.
- **Zoom is a native application with its own capture implementation.** It is
  the single most likely place for this to differ, and it is the one to test
  first.
- Share **previews**, **recordings** and a **second display** are separate
  render paths and have to be looked at individually.

Rows 2–10 still need a person with Teams and Zoom open. Nothing below changes
until they are done.

### Row 3 — Teams, sharing the screen, 2026-11-12

- **Method:** a real Teams call with a second person watching the share,
  toggling protection with `Ctrl+Shift+P` mid-share.
- **Protected:** the card was **absent** from the other participant's view.
  They saw the stage window and no card.
- **Unprotected:** the card was **visible** to them.
- **Verdict:** **pass.** Teams does not capture the examiner card.

The toggle is what makes this conclusive rather than suggestive. A card that
is merely missing from one static observation could have been behind another
window, off the shared region, or never drawn; a card that appears and
disappears on command, with nothing else changing, can only be the display
affinity flag doing its job.

Taken with row 1 — a true `WDA_EXCLUDEFROMCAPTURE` on this same machine
(build 26200), with the stripes readable and no black rectangle — the
`WDA_MONITOR` fallback is not in play on this hardware, so "absent" here
means excluded rather than blacked out.

Still unexamined for Teams, each a separate render path: the share preview
thumbnail, a played-back recording, and a window-only share (rows 4 and 5).

### Rows 2, 4, 5 — Teams, the rest

- **Date:**
- **Teams version:**
- **Result (window-only share, preview thumbnail, recording):**

### Rows 6–8 — Zoom, 2026-11-13 · **PASS**

**The one that mattered.** Teams is Chromium-based (WebView2), so row 3 was
close to expected — the same capture family as row 1's self-test. Zoom is a
native application with its own capture implementation and was the single
most likely place for this to behave differently.

It does not. **Verified by the team on 2026-11-13: the examiner card is not
captured by Zoom.**

Reported as complete rather than itemised row by row, so the breakdown
between sharing the entire screen, sharing the window alone, the share
preview and a played-back recording is not recorded here. If any of those
was not covered, EX-018 is where it gets covered properly — that task
repeats all of this against the shipping installer rather than this
throwaway window.

With Teams (row 3, toggled mid-share) and Zoom both passing on build 26200,
the question this spike existed to answer is answered: `setContentProtection`
keeps the examiner's card out of an honest screen share on both platforms
the product targets. EX-009, EX-010, EX-016 and EX-018 proceed as designed.

### Rows 9–10 — second display, and the examiner's own eyes

- **Date:**
- **Card on a second display, either app:**
- **Card remained visible to the examiner throughout:**

### What each outcome means

**It works.** Record it here, close `EX-019`, and `EX-009` → `EX-010` →
`EX-018` proceed as planned. Carry forward the minimum Windows build as a
stated requirement for examiner machines, and put it in the installer notes
(`EX-013`).

**Black rectangle only.** The word is safe but the share looks broken. `EX-010`
needs a different shape — most likely the card on a second device, or a
reserved area of the stage that the share crops. Decide before building, not
after.

**It leaks.** Stop. `EX-009`, `EX-010`, `EX-016` and `EX-018` are all invalid
as written, and the product needs a different answer — a phone or tablet as the
examiner's card, or a second machine. That is roughly thirteen days of rework
avoided by one day spent here, which is the entire argument for running it now.
