# 2. Spell Bee ships before Evaluation

Date: 2026-11-03
Status: Accepted

## Context

The original plan built the Evaluation module first and left Spell Bee to phases
4 and 5, with a single release at week 22. Evaluation is by far the larger and
riskier system: barcoded intake, AI scoring, human-check slicing, merged reports.
Nothing would reach a real user until month five.

Spell Bee is small, self-contained, and has a genuinely novel risk in it — the
content-protected overlay has to be invisible in a Teams or Zoom screen share on
two operating systems, and no amount of planning proves that. Only a real session does.

## Decision

Build in this order: foundation, the **Spell Bee module** of the portal, the
Spell Bee examiner app, then a
production release of Spell Bee v1 at week 14. Evaluation work starts after that.

## Consequences

- The overlay risk is discovered in week 11, not week 18.
- Real examiners use the product from week 14 and their feedback shapes the rest.
- The schedule grows from 22 to 28 weeks: a real release gate costs roughly two
  weeks, and the Evaluation team cannot start early.
- Phases 1 to 3 are frontend-heavy, so the backend has slack from about week 8.
  Pulling PT-003, PT-008 and PT-006 forward is available if the schedule needs
  compressing, but only where it does not delay the Spell Bee release.
