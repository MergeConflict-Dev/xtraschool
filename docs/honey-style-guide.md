# ExtraSchool "Honey" UI style guide

Use this style across the whole app (Spell Bee, Evaluation, Examiner and admin
screens). The look is warm and bold: off-white pages, solid honey-yellow hero
cards, dark near-black buttons, chunky Space Grotesk numbers and headings, soft
pill tags, and colourful cartoon illustrations. Keep it playful but clean.

The tokens in section 1 live in `packages/ui/src/styles/tokens.css`, so both the
portal and the Electron renderer are made of the same material.

**Fonts are bundled, not fetched.** The guide's `<link>` to Google Fonts cannot
be used by the desktop app: `apps/examiner/src/shared/csp.ts` sets
`font-src 'self'`, and loosening it to reach a CDN would punch a hole in the
policy for a typeface. `@fontsource-variable/*` ships the woff2 files into the
bundle instead, which satisfies the policy and works offline in a school hall.
