# 11. A submission is many sheets, identified by its first

Date: 2026-11-18
Status: Accepted

Changes the entry model in DEVELOPMENT.md section 3.4, and with it the
acceptance of `PT-010`, `PT-012`, `PT-014` and `PT-015`.

## Context

The intake design assumed one image is one entry. A sheet carries a QR code,
`PT-012` decodes it, matches it to a student in the master, and that is the
entry. `PT-015` even speaks of "multi-page PDF split by barcode" — a stack of
pages where **every** page carries a code and each becomes its own entry.
`PT-010` prints "copies per student" for exactly that reason.

That is not how the contests run.

- A **drawing** is one sheet.
- A **handwriting** submission is several, and the number is not fixed — it
  varies by contest and has not been settled.
- Only the **front sheet carries the QR code**. The continuation sheets carry
  nothing that identifies the child.

So the question is how sheets 2..N reach the right student. Three answers
were considered.

**A code on every sheet** removes the problem outright: pages self-identify,
order never matters, a misfeed is harmless, and `PT-012` works as already
written. It was rejected because it is not how the sheets are produced — the
child is given one label, on the front page.

**Grouping by hand** keeps today's design and sends every uncoded page to the
unidentified list for a person to assign. At four hundred students and three
sheets each that is eight hundred assignments per contest, and the work grows
with every sheet.

**Grouping by scan order** is what the operator is doing anyway: the stack
goes through the feeder in order, so a page with no code belongs to the last
child whose coded page went through before it. This is the decision.

Its weakness has to be stated plainly, because it is the whole reason the
rest of this document exists. **The failure is silent and it misattributes a
child's work.** One page that fails to decode, one misfeed, one stack put in
the tray out of order, and every page after it joins the wrong submission —
and nothing about the result looks wrong. A page is a page. The marks come
out, the report ranks them, and a child is scored on another child's
handwriting.

A design that merely implements scan order would ship that. The defences
below are not polish; they are the decision.

## Decision

An **entry becomes a submission of one or more sheets.** The sheet that
carries the code is sheet 1. Later sheets have no code and are attached to
the open submission by their position in the scan.

**The client sends the position; the server never infers it.** Each upload
carries a `batch_id` and a `sequence` taken from the order the operator
chose, before any upload starts. Uploads run at concurrency 4 (DEVELOPMENT.md
section 5) and finish out of order, so arrival order is not scan order and
must never be read as it. Where the scanner names files with a counter —
`scan_0001.jpg` — that counter is the sequence, because it is the one record
of the physical order that does not depend on the browser.

**A batch opens on a code and closes on the next one.** A sheet with no code
and no open submission before it is unidentified, exactly as today. It is not
attached to anything on a guess.

**Three things make a mis-grouping loud:**

1. **An expected sheet count, per evaluation, optional.** Where a contest
   fixes the number of sheets, a submission holding a different number is
   flagged rather than accepted. It is optional because the count is not
   settled, and a required field nobody can fill is a field people put a
   wrong number in.
2. **Reconcile counts submissions, not pages.** "Rahul Kumar — 3 sheets"
   beside "Asha Venkatesh — 7 sheets" is a misfeed anybody spots in a second;
   a list of eight hundred loose pages is not.
3. **Every sheet after the first is reviewable.** Human check already shows
   the sheet; it now shows which submission it was attached to and by what —
   a decoded code or a position — so the thing the machine guessed is the
   thing a person is shown.

**Duplicate and blank detection apply per sheet, not per submission.** They
already exist in `PT-012` (phash, blank variance) and they are the other half
of catching a feeder that double-fed.

## Consequences

`PT-012` grows: a submission model, a batch, a sequence, and the rule above.
Its estimate of five days no longer holds and will be re-cut when it is
scheduled.

`PT-015`'s "multi-page PDF split by barcode" is wrong as written and becomes
"split into submissions at each code".

`PT-014` uploads a batch rather than a set of files, and must fix the order
before the first byte leaves the browser.

`PT-010` keeps "copies per student" — a school that would rather label every
sheet still can, and a sheet that carries a code is never grouped by
position. The two models coexist; per-sheet codes are simply the safer one
wherever the labels can be applied.

Scoring is unaffected in shape but not in cost: a submission of three sheets
is three images through the model, which is what makes the estimate in
`PT-022` worth having.

**If the pilot shows mis-grouping in practice**, the answer is already known
and is cheap: print the code on every sheet. That is the reason to keep
`PT-010`'s copies and the per-sheet path working rather than removing them.
