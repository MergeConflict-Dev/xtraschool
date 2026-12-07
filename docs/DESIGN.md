# ExtraSchool Talent Platform — Design Document

Version 1.1 · 3 November 2026 · Merge Conflict Studios
Covers the **Talent Portal** (web) and the **Spell Bee Examiner** (desktop). Reference prototypes: `prototype/extraschool-evaluation-demo.html`, `prototype/spellbee-examiner.html`. Design canvas: Claude Design "Evaluation Platform UI".

---

## 1. Design principles

1. **Plain words for ordinary users.** Teachers, organisers and examiners. No jargon: "Checked by a person", not "Human verification"; "Same sheet scanned twice", not "Barcode collision".
2. **Step-by-step.** Every evaluation follows the same numbered path: Overview → Setup → Students → Barcodes → Entries → Reconcile → Evaluate → Human check → Results → Merged report → Audit. The strip shows what is done, what is current and what is next.
3. **AI first, people on the slice.** The AI's mark is the default; a person sees only the top N and flagged sheets. Screens must make that visible (counts, "AI marks are final for everyone else").
4. **Colour means something.** Indigo = action and selection; green = done/confirmed; amber = needs a person; red = discrepancy; orange = brand. Neutral everywhere else.
5. **Dense but calm.** Hairlines, 8 px rhythm, tabular numerals, sentence case, no decoration.
6. **Nothing hidden from the audit.** Any change to a mark, rubric, word or user shows who, when and why.

---

## 2. Design system ("Executive Precision")

### 2.1 Colour tokens
| Token | Light | Dark | Use |
| --- | --- | --- | --- |
| `--page` | #f6f7f9 | #0f1117 | app ground |
| `--panel` | #ffffff | #171a23 | cards, header, sidebar |
| `--border` | #e5e7eb | #262b38 | 1 px edges |
| `--rule` | #f1f3f6 | #1f2430 | table row rules |
| `--text` | #111827 | #f3f4f6 | primary text |
| `--text2` | #374151 | #d1d5db | secondary text |
| `--muted` | #6b7280 | #8b93a7 | captions |
| `--acc` / `--acch` / `--accs` / `--acci` | #4f46e5 / #4338ca / #eef2ff / #3730a3 | #818cf8 / #a5b4fc / #1e2140 / #c7d2fe | primary action, hover, wash, ink |
| `--brand` | #ea580c (#f97316 gradient) | same | logo accents, top-priority items |
| success | #065f46 on #d1fae5 | #86efac on #113228 | confirmed, done, matched |
| warning | #92400e on #fef3c7 | #fcd34d on #3a2d12 | needs a person, pending |
| danger | #991b1b on #fee2e2 | #fca5a5 on #3b1d1d | duplicate, wrong passage, missing |
| rank gold / silver / bronze | #fef3c7·#92400e / #f3f4f6·#374151 / #fde8d7·#9a3412 | — | top 3 badges |
| stage (examiner) | #0f1117 → #171a23 radial, indigo glow | — | student stage |

Light mode is the default; a header toggle switches and remembers the choice.

### 2.2 Typography
Inter (400/500/600/700/800) with `font-feature-settings: "tnum" 1, "cv11" 1`. Caveat for transcribed handwriting. JetBrains Mono for codes, UIDs and mark columns in tables. Fraunces italic only for the examiner hero line.

| Style | Size / weight / tracking | Use |
| --- | --- | --- |
| display | 48–58 / 800 / −0.03em | sign-in hero |
| h1 | 28 / 700 / −0.02em | page titles |
| h2 | 17 / 700 / −0.01em | section titles |
| card title | 14–15 / 600 | widget headers |
| metric | 34 / 700 / −0.03em | KPI figures |
| body | 14 / 400 / 1.5 | default |
| body-sm | 13–13.5 / 400–500 | table cells, captions |
| label | 12–12.5 / 600 / +0.01em | field labels, column headers (sentence case) |
| eyebrow | 11 / 700 / +0.06em uppercase | KPI eyebrow only |
| micro | 11–12 / 600 | pills, kbd |

### 2.3 Spacing, radius, elevation
- Spacing scale 4 / 8 / 12 / 16 / 20 / 24 / 32. Page padding 28 px vertical, 32 px horizontal. Grid gaps 16 px.
- Radius: pills 999; inputs and buttons 8; cards and tables 10; modals and drawers 16; kbd and thumbnails 4; avatars and stage orb 50%.
- Elevation: Tier 1 panels — 1 px border, no shadow. Tier 2 popovers — `0 12px 32px rgba(16,24,40,.14)`. Tier 3 slide-over — `-12px 0 32px -20px rgba(17,24,39,.25)`, backdrop `rgba(17,24,39,.35)` no blur. Tier 4 modal — `0 24px 60px rgba(0,0,0,.30)`, backdrop `rgba(17,24,39,.45)` + 2 px blur.

### 2.4 Components
- **Buttons**: 36 px (40 px in forms, 52 px on the examiner stage), 8–10 px radius, weight 500–600. Primary indigo; secondary white with border; destructive white with red text and red hairline; soft indigo-wash for secondary actions in context. Labels name the outcome and count: "Evaluate 11 pending", "Accept all AI marks · 7".
- **Inputs**: 36 px, grey at rest (`--page`), white + indigo border + 3 px wash halo on focus. Numeric fields are text boxes with `inputmode=numeric|decimal`, digits only, no spinners, clamped on blur. Marks allow one decimal point (3 dp).
- **Pills**: 22 px, 12 px/600, full radius, semantic colours above.
- **Tables**: in a bordered card, sticky header on `--page`, labels sentence case, rows 44 px with `--rule` lines, row hover `--page`, numeric columns right-aligned mono, wide tables scroll inside the card. Clicking a row opens the detail slide-over.
- **KPI card**: eyebrow, title, icon tile top-right, 34 px figure with unit, chip row.
- **Step strip**: the eleven steps as numbered chips grouped under four phases (Prepare, Collect, Mark, Publish) in one card; done = green with ✓, current = the whole chip filled, not-yet-built = dashed outline; a phase wraps whole on narrower screens and the card scrolls sideways on a phone with the current step in view; counts (pending human check) as an amber pill.
- **Sidebar**: evaluation switcher card (never a list of all evaluations), States & classes tree with chevrons and counts (collapsible), Admin card at the bottom.
- **Header**: logo, breadcrumb (Modules › Evaluation › name · status pill), ⌘K search, theme toggle, bell, name/role/avatar.
- **Slide-over (560 px)**: New evaluation; **wide slide-over (1040 px)**: sheet detail.
- **Confirm modal**: used for every destructive or irreversible action; never the browser `confirm()`.
- **Toasts**: one line, bottom centre, 2 s; errors say what went wrong and what to do.
- **Pager**: ‹ 1 2 … n ›, current page filled indigo; "showing 1–24 of 44" line; filters reset to page 1.

### 2.5 Accessibility
WCAG 2.1 AA contrast; focus ring 2 px indigo offset 2 px; every control keyboard-reachable; `aria-label` on icon buttons; tables with `<th scope>`; motion reduced under `prefers-reduced-motion`; minimum touch target 44 px on touch devices; live regions for toasts.

---

## 3. Portal — screens

### 3.1 Sign in
Split layout. Left (white): logo, "Handwriting & Drawing Evaluation Platform" tag, title "Sign in to your portal", email and password with icons, "Remember this trusted workstation", primary *Sign in*. Right (dark grid): italic "ExtraSchool — Identifying Wizards", headline "Handwriting and drawing evaluation, at state scale.", three stat tiles (20,000 sheets in one night · Top 20 checked by a person · 100% audited). No SSO.

### 3.2 Modules
Two large cards: Evaluation (count of evaluations, active) and Spell Bee (word count, levels, scope). Breadcrumb "Modules" everywhere after.

### 3.3 Handwriting or drawing, then the evaluations list
**Choose a module (built).** The Evaluation card on Modules opens `/evaluations`: "Evaluation · Choose handwriting or drawing." and two cards in the Evaluation mint, each with its own icon (nib, pencil) large and faint behind it, the eyebrow "Evaluation", the module's name, its contest count for this reader, and two facts (a submission is one or more sheets / one sheet; marked on the class paper, and for drawing the theme). Each card opens that module's list, `/evaluations/handwriting` or `/evaluations/drawing`. An old `/evaluations?module=drawing&…` link goes on to the drawing list with its other filters.

**The list** is one module's. Title is the module's name with its icon, "Drawing contests · Switch to handwriting", *New contest* primary (creates that module's contest; the slide-over has no Module field). Filter card: search, year, status, state, sort -- no module filter, since the module is the page. Pinned and recent show this module's only. Table: evaluation (name, created, theme), states, students, uploaded, confirmed, status pill, last activity, Open -- no module column. Pager. Note on archiving.

### 3.4 New evaluation (slide-over)
1 Details (name, year, module; Theme appears only for Drawing, optional; code preview). 2 Student master (drop zone, column chips, template, validation line). 3 Rubric (standard / copy from past). 4 Access. Footer explains that Create builds folders and codes.

### 3.5 Evaluation shell
Header breadcrumb with status; sidebar switcher + folder tree; page header with folder breadcrumb, title, cohort/module tags, one-line description on Overview only; step strip; *Export Excel* and *Evaluate n pending* at top right.

### 3.6 Overview
Built (PT-037). One header card: the module's tile (pencil for drawing, nib for handwriting) in brand orange, the name with its status pill, "Drawing · 2026 · theme · added …", Archive / Finalise (or Reopen) on the right, and Students · States · Schools · Classes joined underneath. The step strip (below). **Needs attention**: a card per thing to act on, shown only when its count is above nought -- students with no sheet, students with two, pages with an unknown label, pages with no label, sheets whose class has no paper, sheets marked on an old paper, sheets waiting for a person, sheets a checker flagged -- each with its count, one line on why, and a link to the step that fixes it; "Nothing needs attention" in green when there is none. **Progress**: sheets received (of students), marked by the AI (of received), checked by a person (of marked), each with a bar, then a row per class in class order with the three as count + bar. Beside it, **Human check**: the rule in a sentence, how many are in the check and left, *Open human check*; and **Recent activity**: the last eight audit lines, for admins only, with *See all in Audit*. **Students by school**: a table of states (schools, students, share as a bar and %), the first open, a total row, search and a state filter; a state opens onto school cards (first five, "+ n more schools"); a school onto class tiles, sections in the tooltip.

### 3.7 Setup
Question papers: a list on the left (name, classes, total, "n to re-mark"), one open on the right. Each paper is a draft (name; class chips, a class on another paper greyed out; criteria with marks and an optional "what to look for" note; total; Cancel / Save paper; confirm before saving when sheets are marked on this version, since that makes the next version; version, students and stale count shown). A warning above the list names classes in the master that sit no paper. A new drawing contest offers *Load the Doodles Derby criteria* (seven papers) or a blank paper. Passages (handwriting only): evaluation default + per-class sets via a class dropdown (classes shared across states), upload, notes, remove. No reference drawings: dropped on 29 Nov 2026 with PT-028's references, because a drawing is marked by its paper's criteria alone. Human-check rule. Finalise / Reopen.

### 3.8 Students, Barcodes, Entries, Reconcile, Evaluate
- Students: master table with code and sheet status; re-upload. Each row has **Upload** (secondary while the sheet is missing, ghost once one arrived): a slide-over for that student takes a PDF or a photo, reads the QR, and saves it when the label is theirs. When it is not -- someone else's label, a REG NO nobody has, a foreign code, no label -- nothing is kept; a red notice says what was read ("The label on page 1 is ADD1001 ALDRIN DANIEL A.J, not ADD1002 SAJAN T."), each page gets a pill, a photo is shown beside it, and the footer offers *Choose another file* or *Assign to NAME anyway*. A student who already has a sheet is told the new one will be a duplicate for Reconcile.
- Barcodes: copies per student (aligned with the button), Download PDF, print runs. Below the selection, **Students and their codes**: the students the PDF would hold, in its order, 24 a page with search (name, REG NO, school) and a pager; each row shows the QR thumbnail, REG NO, name, class, school · state, coordinator, *View* (a slide-over with the code large and the label's details) and *Print label* (that one student's label as a PDF, logged as a print run).
- Entries: drop zone; segment filters with counts (All, Matched, Flagged, Duplicate, Unknown code, No barcode), status select, search, sort, 24 tiles per page; tile tags; click opens detail or Reconcile.
- Reconcile: four counts, by school and by state, missing list, duplicates (keep one), unknown (assign).
- Evaluate: a stand-in note while the made-up scorer marks; the run in hand (who, when, progress bar, "34 of 120 marked · 2 could not be", Stop; why the failed ones failed, and the stop reason); a banner when sheets were marked on an earlier paper version, with *Re-evaluate n*; four figures (Submissions, Marked, Waiting, Can't be marked yet) and what to put right first (classes on no paper → Setup, two submissions → Entries); the quote beside a *Batch size* select (100 / 250 / 500 / 1,000) and *Evaluate next n* (or *Evaluate n pending* when it all fits in one): the next batch's submissions, sheets and cost, and for a big contest all of it -- n batches, the cost in all -- and the spend cap; the button confirms with the batch's quote before starting; "Check a student" (search, state tabs, paper, state, marks out of the paper's total, flags; View opens the sheet, Evaluate now / Re-mark now); earlier runs with what each batch was quoted and what it spent. *Bulk confirm* moves to Human check, where confirming is decided.

### 3.9 Human check
Built (PT-025). "Who gets checked" card: the rule in one sentence ("A person checks the top 10 in each class, everything the AI flagged and a 5% sample of the rest"), *Change* for an organiser (top N, in each class / state / the whole contest, sample %, everything the AI flagged) -- it lives here rather than in Setup, where its effect can be seen. Progress: completion ring, In the check · To check · Checked · For the organiser, what is outside the check with *Confirm AI marks · n* (confirm modal), and how many are not marked yet. Three columns, stacking on narrower screens: queue (search, To check / For the organiser / Checked / All with counts, Why and Sort selects, *Accept all AI marks · n* for the unflagged, cards with name, REG NO, class, school, final / out of, status, "AI gave x" when changed, why chips: "#2 in Class I", "AI: Incomplete", "Sample"; pager) · stage (Prev / Next submission, sheet n of m, Fit / 150% / 200%, swipe on a phone) · marks (name, status, AI rank, the AI's note with confidence, model, paper and version; table Criterion (with the AI's reason) · AI · Final · Max, total, "+x vs AI"; *Why your marks differ*, required when they do; *Accept AI marks* / *Save my marks*; *Flag for the organiser* with a note; history, a bulk press shown as "in one go"). Keys A (only on a sheet still open), N, P, F. The next sheet is prefetched. "What the student wrote" arrives with handwriting scoring (PT-021).
Compare (built, PT-029; replaces the judge screen, the judge role having been dropped): a tab above the queue, *One at a time* | *Compare two*. Compare opens with the open submission as A and the one after it as B, side by side: letter badge, name, REG NO, class, school, status, AI rank, the total with its share, the sheet (page arrows, a click opens it full size), the AI's note, *Pick another for A* / *Picking B*, *Open to decide*. The chosen side has the brand outline; a card picked from the queue fills it, and one already on the other side swaps over; queue cards carry their A / B badge. Below, the marks criterion by criterion with the higher mark in green, the totals, and "NAME is ahead by 0.5" or "Level on 7"; on different papers, the two shares instead. Read-only, so open to anyone who can see the check: decisions stay in the usual view, and the keys are off while comparing. Panes stack on a phone.
### 3.10 Results and Merged report
Results (built, PT-027): *Export Excel* in the header (a sheet per paper); paper tabs with how many are marked; what is not in the results yet (not marked → Evaluate, flagged for the organiser → Human check); a table per paper with *Rank within* (each class / each state / the paper) and search: rank circles (gold, silver, bronze for 1–3), student, class, a column per criterion (name wrapping, /max), total, AI, status (Changed, Checked, Confirmed, For the organiser, AI only); 50 a page. A row opens the 1040 px slide-over: the sheet (page arrows), the AI's note, the marks table AI · Final · Max, the reason, the history, and *Open in human check*.
Merged report (built, PT-032): six KPI tiles (students marked, average, spread in points, highest, top 5% starts at, checked by a person with its share); filters in a card (state, class, school, status, flags, Top N numeric box with *Within* per class / state / school / overall, search, Reset), kept in the URL so a view can be sent; "Showing n students" with removable chips for each filter and how many are not marked yet; a tie note when a Top N group runs over at the cut-off; leaderboard with rank circles, initials avatar, REG NO tag in mono, class, school · state, paper, a highlighted Final column (percentage over marks / out of), AI, Change (+green / −red), flags, checked by, status; a row opens the same slide-over as Results. *Export Excel* carries the filters. Not built: tags, saved views, PDF (PT-033). *Download PDF* (built, PT-033) beside *Export Excel*: the same view on A4 landscape -- a brand rule, the contest, "Drawing · 2026 · generated 29 Nov 2026, 18:55 IST by NAME", *Showing:* the filters in words and the count, the six figures in a band, one paragraph of notes (compared by percentage; the AI column shows a change in brackets; ties that ran over; how many are not marked), then the leaderboard (rank, REG NO, name, class, school, state, paper, final / out of, %, AI with the change in green or red, checked by, status), striped, the column headings on every page, a brand-tinted heading per class / state / school when Top N is on, and "Page x of y" in the footer. Fetched, not linked, so a refusal is a toast with the server's sentence.

### 3.11 Spell Bee (portal)
Title with counts; *Upload Excel*, *Template*, *Load sample*, *Export Excel*. Add-a-word form (word, meaning, level optional, scope). Filters (search, level, scope, sort), Voice select, "Also read the meaning". Table with play button per row, word (15 px bold), meaning, level and scope pills, date, Edit / Remove; 20 per page.

### 3.12 Users and privileges, Audit
Users table (name, login, role select, scope select, status, Disable/Enable, Remove) + Add user. Audit (built, PT-036, step 11 of a contest, admins only): lines newest first -- when, who, what as a toned pill ("Mark changed"), about (a student and REG NO, a paper, a file), details as short "key value" pieces with a change shown as "a → b"; search, who, what (families such as "Mark decisions" then each action), from and to dates, all in the URL; 50 a page; *Download CSV* carries the filters. Others see a line saying only an admin reads the log.

---

## 4. Examiner app — screens

### 4.1 Sign in
Split: email address → six-box OTP (auto-advance, paste, resend with countdown, change email); right panel with hero and three pills (Level 1 audio only · Level 2 audio + meaning · No repeats, random sets). The code arrives by email, valid five minutes. Note that accounts come from the portal and the word list is kept locally.

### 4.2 Top bar (after sign-in)
"ExtraSchool · Spell Bee · Examiner", page pill, **Sync words** button (indigo with blinking orange dot and "n new words — sync" when the portal has changes), word count and last sync time, examiner name and email, Sign out.

### 4.3 Word list
Sync card (status, last synced, up to date / new words), four counts, full table of words with search, level and scope filters, 15 per page, pager; *Set up a session →*.

### 4.4 Session setup
Scope chips (National / State / Both) with available counts per level; "Start with" Level 1 / Level 2 option cards; "How it works" list; *Start the session*.

### 4.4a Before you share your screen
A pre-flight card standing between setup and the stage, because the app is not the call — the examiner is already on Teams or Zoom and about to share. Three checks, each with a tick when satisfied:
1. **Sound** — output device select and *Play a test word*; the student hears nothing unless this device is the one being shared.
2. **Share system audio** — one line per platform telling the examiner to share the whole screen with "include system audio" (Zoom) or "include computer sound" (Teams) turned on.
3. **Hidden card** — *Show me* flashes a border around the examiner card and states that it will not appear in the share; the examiner confirms against their own share preview.

Primary *Everything checks out — start* stays secondary-styled until all three are ticked, but is never blocked: an examiner who knows their setup can go straight through. These three are advice, and the examiner is the better judge of their own machine.

**One check is not advice.** Before the card is even drawn, the app reads the Windows build number. Below **10.0.19041** (Windows 10 version 2004) `setContentProtection` degrades silently: instead of disappearing from the share, the examiner card becomes a **black rectangle** sitting over the stage, which the examiner cannot see and the students can. There is no safe way to run a session on that machine, so the app says so plainly and offers no way past:

> **This computer can't hide the examiner card.**
> Windows needs the May 2020 update or later. On this version the card would show as a black box to everyone watching.
> Ask your organiser for a different computer, or update Windows and reopen the app.

Named plainly, with the fix the examiner can act on, and no jargon about display affinity. A session that starts wrong cannot be un-shown to the children watching, which is why this one refuses rather than warns.

### 4.5 Live exam
Full-screen stage, light honey since the Honey restyle (docs/honey-style-guide.md) — it was dark through EX-009: level pill, scope, "Word n", asked counts (L1 · L2), progress dots, instruction line, countdown "Word will be played in 3 · 2 · 1" above a dimmed orb, pulsing orb with equaliser bars (tap to replay; replay count), Level 2 meaning appears after the first play; bottom controls *Next word →* (N), *End Level 1 · start Level 2* / *Back to Level 1*, *End session*; footer with words so far and the Voice select.
**Examiner card** (floating top-right, draggable, H to hide, Pop out): word 40 px bold, meaning 17 px, level · word number, asked counts. In the desktop build this window is content-protected and never appears in a shared screen — examiners are sharing their whole screen on an external Teams or Zoom call, so this is the feature everything else depends on.

### 4.6 Summary
"Session complete", scope and duration, four counts (asked in Level 1, asked in Level 2, words in total, replays), one card per level with the words, meanings and play counts, *Next student (same settings)*, *Change settings*, *Copy results (CSV)*; note that results upload to the portal.

---

## 5. Content and microcopy rules
Sentence case; verbs first; buttons say the outcome and the count; empty states say what to do next; errors say what happened and how to fix it; no apologies; no exclamation marks except the completion screens; the words of the trade: sheet, mark, organiser, evaluator, judge, examiner, human check, reconcile, finalise, level, scope, **session**.

We say **session**, never *call*. The examiner's call runs in Teams or Zoom and has nothing to do with us; using "call" in our buttons would suggest the app places one. Where the call must be referred to — the pre-flight card, the training guide — name it plainly as "your Teams or Zoom call".

---

## 6. Assets
- Logo: `assets/logo.png` (ExtraSchool wordmark with "Identifying Wizards"); header height 30 px, sign-in 56 px; never recoloured; minimum clear space = height of the "E".
- Favicons: 🧙 (portal), 🐝 (examiner) in prototypes; production uses the logo mark.
- Fonts: Google Fonts Inter, Caveat, Fraunces; JetBrains Mono self-hosted in the desktop app for offline use.
