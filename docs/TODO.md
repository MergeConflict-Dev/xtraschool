# Next up

Decisions already taken and work already scoped, so nobody has to rediscover
them. `TASKS.xlsx` remains the plan of record; this is the detail that does not
fit a spreadsheet cell.

---

## Word audio — Piper on the examiner's laptop, generated as it is needed

**Supersedes the PT-039 design in DEVELOPMENT.md section 3.7**, which has
now been rewritten to say so. Recorded as **ADR 0010**; this section is the
working detail behind it and the benchmarks it was decided on.

### The decision

Bundle [Piper](https://github.com/rhasspy/piper) in the desktop app and
synthesise on the laptop, on demand:

1. A session starts — generate the first word at once. It is drawn before the
   stage renders, and `COUNTDOWN_FROM = 3` gives three more seconds of cover.
2. While the student spells word N — generate word N+1 in the background.
   That is seconds of idle time for a job of a few hundred milliseconds.
3. Save everything generated into the existing `audio` table and folder, so a
   replay, a repeated word, or the same word next week is instant and free.

**The word only, never the meaning.** Level 1 plays the word and shows
nothing; Level 2 plays the word and *shows* the meaning — `INSTRUCTION[2]` is
"Listen, read the meaning, then spell the word", and `stage__meaning` renders
it. Synthesising the meaning would produce audio nothing plays, and a meaning
is a sentence where a word is a second of speech. So the thing hashed and
cached is the word, which also keeps the clips short enough for the prefetch
budget to hold.

The portal is unchanged: the admin screen keeps browser `speechSynthesis`, and
the two will sound different. That is correct — the portal's play button is a
preview for whoever is typing the list, the laptop is what a child hears.

### Why not the three alternatives

**Not generated in the portal and synced (the old PT-039).** It needs a
storage port and signed URLs — SH-017, and the bulk of the work — plus the
bandwidth to push audio down a school's wifi, and the laptop has to cache it
all anyway because the exam must run offline (section 6 of DEVELOPMENT.md).

**Not generated during sync.** An examiner who does not press Sync never gets
audio, and nothing forces them to. Generation has to sit on the path a session
already takes, not on a button somebody may never find.

**Not a TTS API.** A key in a desktop app is a credential on fifty laptops,
extractable from an unsigned installer. Keeping the key server-side means the
portal must answer at the moment a word is drawn — which is a school hall,
mid-contest, possibly with no network. Piper does not care.

### What is needed

- The Piper binary for Windows (`rhasspy/piper` 2023.11.14-2, 37 MB) and
  `en_GB-alan-medium.onnx` plus its `.json` (63 MB). Windows-only app, so one
  build. Pinned for the reason below.
- `extraResources` in `electron-builder.yml` — a native exe cannot live inside
  the asar; it has to be unpacked and spawned.
- **One long-lived Piper process**, fed on stdin. Loading the model costs more
  than speaking a word, so spawning per word turns 150 ms into a second.
- Prefetch wired to the exam engine, where the next word is already known.
- No MP3 encoder. The files never cross a network, so WAV on disk is fine
  (~45 KB a word) and ffmpeg is not needed.

### Measured, 2026-11-13

Benchmarked on this machine with the nine real words, `en_GB-northern_english_male-medium`:

| | |
| --- | --- |
| Cold spawn, one process per word | **321 ms** mean, 291 ms median |
| Warm process, model load | **~287 ms**, once |
| Warm process, per word after that | **~30 ms** |
| 50 words through one process | 1.8 s |
| Output | 22,050 Hz 16-bit mono WAV, 0.6–1.0 s, ~36 KB a word |
| 2,000 words on disk | ~70 MB |
| Piper unpacked + one medium model | 37 MB + 60 MB |

**Every timing estimate in the earlier plan was pessimistic by five to ten
times.** The consequences are worth restating, because they simplify the
build:

- **30 ms is imperceptible**, so prefetch is an optimisation, not a
  requirement. Generating the word as it is drawn is fine.
- **Even a cold spawn at 321 ms fits inside the 3-second countdown**, so the
  long-lived process is about tidiness rather than feasibility. Still worth
  having — it is one pipe — but nothing collapses without it.
- **Bulk generation is about a minute for 2,000 words**, not the five I
  guessed. If a first-run pass is ever wanted, it is cheap.

### Settled: one voice, `en_GB-alan-medium`, male

One voice, not two. A spelling bee needs the word said clearly; a choice of
narrator is not a feature, and every extra voice is another 63 MB in an
installer that is already unsigned.

**Pin the binary to `rhasspy/piper` 2023.11.14-2** (37 MB unpacked). This is
not laziness about updating — it is the last release that ships a standalone
executable at all.

**The constraint this creates, which will bite whoever changes the voice.**
That binary cannot load the newer voice models:

```
[piper] [error] "aɪ" is not a single codepoint (ids=161,)
```

`cori`, `jenny_dioco` and `alba` were trained with a later Piper whose
phoneme map has multi-codepoint entries, and they all fail this way. Tested
on 2026-11-13: `alan`, `aru` and `northern_english_male` load; those three do
not. So the usable voices are the ones published before that change, and
**picking a newer voice means changing the integration, not the filename.**

The successor project, `OHF-Voice/piper1-gpl`, ships only Python wheels — no
executable. Using it would mean bundling a Python runtime inside Electron
rather than one exe, and it is GPL, which matters more if installers ever
reach a public GitHub Release. Not worth it for a voice.

**Licence.** Checked and recorded, then set aside: this is an internal tool
for a few dozen examiners, not something sold. `alan`'s dataset says
"Copyright 2022 Mycroft AI / All Rights Reserved", which would rule it out of
a commercial product. If this ever ships externally — and note the README
already points installers at GitHub Releases — the voice has to change to one
of the CC BY 4.0 sets (`aru`, `alba`, `vctk`) or public-domain `cori`.

### Still open

- **Where the attribution goes**, if the voice ever changes to a CC BY one.
  Not needed for `alan` under internal use.
- **Some words are mispronounced.** Reported from use on 2026-11-14.
  Diagnosed on 2026-11-17: it is two faults, not one. Option B is chosen, and
  scoped below.

### Mispronunciation: two faults, two different fixes

This section used to say that every mispronunciation happens at the rules
stage, so a better voice could not help. Half of that is right, and the half
it got wrong is the half that was actually being reported. Measured on
2026-11-17 against `en_GB-alan-medium`.

**Fault 1 — the model under-articulates.** A bare word has no sentence
around it, so Piper clips the phonemes at each end. This is an acoustic
fault, not a reading one, and no change of phonemiser touches it. It is what
the reported words actually were: GEYSER heard as "geez", ELEPHANT as
"elepan". Compression was tried first and did nothing, because there was
nothing there to amplify.

| measurement | before | after |
| --- | --- | --- |
| ELEPHANT, final phoneme | 0.502 s | 0.653 s (a full stop) |
| lead-in silence, median | 46 ms | 200 ms (padding) |
| lead-in, worst case (CACOPHONY) | 9 ms | 200 ms |
| loudness spread across words | 5.2 dB | 0.4 dB (RMS 0.23) |

The full stop is already shipped — `forSynthesis` in
`apps/examiner/src/main/tts/piper.ts`, and migration 4 exists only because
adding it changed every cache key. The other two are not; they are in the
plan below.

**Fault 2 — espeak-ng reads the word wrong.** This is the rules-stage
fault the old entry described. It is real, and it is a different fault.
Comparing espeak's phonemes against a curated lexicon across 2,304 words:
**601 disagree (26.1 %)**, 98 of them loudly — the stress moves, or a
BATH vowel comes out American (BRANCH, CHANT, ADVANCE, CONTRAST). A larger
acoustic model fed the same wrong phonemes says the same wrong thing more
smoothly. Only an override fixes these.

**Diagnose by measuring, not by ear.** A restored syllable makes the word
*longer*, which no amount of gain can fake; a wrong vowel does not change the
duration at all. One measurement tells the two faults apart.

### Option A — Google Cloud TTS, generated in the portal, synced before the session

Revives `PT-039`, which ADR 0010 rejected. Two of its three objections no
longer hold: the API key stays server-side, and the audio is downloaded and
cached *before* anyone is in the hall, so a session still runs with no
network. The third — an examiner who never syncs never gets audio — is
weaker now that Sync sits permanently in the top bar and pre-flight runs
before every session, but it is the objection to answer.

**Most of the laptop side already exists and is dormant.** `audio_url` and
`audio_sha256` on the word, `wordsNeedingAudio`, and `sync/audio.ts` with its
hash-verified download and cache are all still in the app; nothing sets the
URL. The work is server-side generation and storage, not the client.

Cost is not the obstacle: about 5,000 words is roughly 40,000 characters,
under a dollar once at Neural2's $16 per million characters, and cached
forever after. The obstacles are `SH-017`-shaped storage work and reversing
a recorded decision.

### Option B — keep Piper, override the words it gets wrong (chosen)

The word on screen and the text handed to Piper do not have to be the same.
Feed Piper a respelling (`YACHT` -> `yot`) and it says the word correctly,
while the list, the card and the upload keep the real spelling.

This is what human pronouncers already do: a real bee runs from a
pronunciation guide. It fixes a named word permanently and costs nothing to
run.

Worth building **even if A is ever chosen**: no engine, Google included, gets
every proper noun and loanword right, and an override is the only way to fix
the last few without waiting on a vendor.

**A respelling, not phonemes.** The obvious shortcut — hand Piper the
IPA and skip espeak entirely — does not work with the binary that ships,
and this was measured rather than assumed. There is no `--phoneme_input`
flag; `[[gi:z@]]` is read out literally (1.78 s against 0.93 s for the plain
word, 2.55 s escaped); and a `phonemes` key in the JSON input is accepted and
**silently ignored** (0.943 s against 0.931 s plain, which is the same audio).

So an override is ordinary English spelling that espeak happens to read
correctly. That sounds like guesswork and need not be: generate candidates,
phonemise each with espeak, score against the lexicon's phonemes, keep the
best. A first pass produced 11, seven of them an exact phoneme match —
`brahnch`, `crahft`, `chahnt`, `advahnce`, `broadcahst`, `contrahst`,
`accumplish`.

### Option C — replace Piper with a better local model

A newer local neural model (Kokoro and similar) is both more natural and
better at letter-to-sound than espeak-ng, and stays fully offline with no
API and no key. Against it: a fresh integration, a larger install than the
98 MB already fetched, and it still is not the voice that was asked for.

Most work, least certain gain. Listed for completeness rather than
recommended.

### Recommendation

**B, and B is now the decision** — Piper with `alan`, plus per-word
overrides and the two audio fixes set out below. Cheap, reversible, stays
offline, and fixes a named word the day it lands.

A is shelved rather than rejected. If the override list ever grows faster
than anyone will approve it, a curated vendor lexicon is what buys accuracy
in bulk.

C is closed. `alan` was compared against Kokoro's `bm_george`, `cori` and
`semaine` on the same ten Class 12 words plus five each from Classes 1 and 2,
and `alan` is the one chosen, so a fresh integration buys nothing here.

### The plan — `say_as` on the word, edited in the portal

~~Agreed 2026-11-17.~~ **Dropped 2026-11-18, before any of it was built.**

What shipped instead, the same day, is the pair of acoustic fixes below —
fault 1 only. Fault 2, espeak reading 601 of 2,304 words differently from a
curated lexicon, is **not fixed and is not being fixed by this**. The words
it gets wrong stay wrong until something else addresses them, and the list
of candidates from the scan (`brahnch`, `crahft`, `chahnt`, `advahnce`,
`broadcahst`, `contrahst`, `accumplish`) is kept below only as a record of
what a respelling would have looked like.

Everything from the sentence after this one to the end of the section
describes work that was **not** carried out. It is left in place because it
records why a compiled espeak dictionary is the wrong mechanism and what
the cache-key trap is — both of which were true, and the second of which
`PIPELINE` now handles.

The two fixes that did ship, and were the reason this section existed:

- **200 ms lead-in silence** on every generated word. Piper left 46 ms at
  the median and 9 ms at worst (CACOPHONY), and the start of playback ate
  it.
- **Loudness to RMS 0.23**, with a tanh soft knee above 0.85 and a 0.97
  ceiling. Peak normalisation was not an option: every Piper file already
  peaks at exactly 1.000, so only the average differs. Spread across words:
  5.2 dB before, 0.4 dB after.

Both live in `apps/examiner/src/main/tts/wav.ts`. The cache invalidation
they needed is `PIPELINE`, a number folded into the cache key, plus a
startup check that clears the cache whenever the app version changes, plus
a **Reset audio** button in the bar for the machine that goes wrong on its
own.

**Why not a compiled espeak dictionary.** espeak-ng accepts a custom
dictionary (`espeak-ng-data/en_dict`), which would fix all 601 at source, in
one place, rather than one word at a time. But it is compiled into the
installer and frozen there: a word added in the portal on Tuesday stays
mispronounced until the next release ships and every examiner updates. A
column on the word syncs down that evening, exactly as a meaning does.
Folding accumulated corrections into a dictionary at a later release stays
available as an optimisation; it is not the mechanism.

**The pieces.**

1. A nullable `say_as` column on `words`, carried through the sync contract
   the way `meaning` already is.
2. A field in the portal beside the meaning, with a "hear it" button, so the
   organiser confirms a respelling instead of guessing at one.
3. **Suggestions, so nobody has to invent them.** The 601-word scan is a
   script, not a one-off: where espeak disagrees with the lexicon, offer the
   best-scoring candidate for the organiser to accept or edit. Hand-writing
   601 respellings will not happen. Approving 601 suggestions might.
4. One line in the examiner to prefer `say_as` over the word.

**The trap, written down so it is not rediscovered.** The audio cache is
keyed on what is spoken — `keyFor` hashes `forSynthesis(text)`. Change
`say_as` and that key has to change with it, or the old recording plays for
ever and nothing on screen explains why. This is precisely what made
migration 4 necessary when the full stop was added. Either fold `say_as`
into `keyFor`, or call `Piper.forget` for the old text whenever a word's
`say_as` changes. The first is the one that cannot be forgotten.

**Two fixes for fault 1 ride along with this work.** Both live in
`apps/examiner/src/main/tts/piper.ts`, and both are post-processing on the
generated wav:

- **Lead-in padding.** 200 ms of silence in front, so a word whose first
  phoneme starts 9 ms in is not swallowed by the start of playback.
- **Loudness normalisation.** To RMS 0.23, *not* to peak: every Piper file
  already peaks at exactly 1.000, so peak normalisation would do nothing at
  all. A soft knee above 0.85 and a ceiling of 0.97 keep headroom without
  clipping. Spread across words falls from 5.2 dB to 0.4 dB.

Both change the audio, so both change the cache key, so both want the same
migration `say_as` wants. Do the three in one release.

### What stays, and what goes

The playback path, the `audio` table and `pruneAudio` are unchanged — the app
already prefers a cached file over the OS voice. `wordsNeedingAudio` and the
sync `audio` phase are no longer needed on the sync path. `words.audio_key`
and `audio_hash` stay null; the sync contract keeps `audio_url` and
`audio_hash` because an installed app already speaks that shape.

~~Keep the Windows-voice fallback.~~ **Not what was built.** The code removed
the system voice entirely — `useSpeech` is no longer reachable — so a failed
generation is silence, not a wrong accent. ADR 0010 records the trade and
why EX-017's pre-flight is what makes it safe.

---

## Honey restyle — what is left

The tokens, both apps' Spell Bee screens, the illustrations and the examiner's
screens are done (`docs/honey-style-guide.md`).

- **Dark mode.** `packages/ui/src/styles/tokens.css` still has the old indigo
  in its `:root[data-theme='dark']` block, so the Dark toggle contradicts
  everything else. Section 8 of the guide has the mapping.
- **Shared components.** `HeroCard`, `StatCard`, `Tag`, `TopBar` exist as
  styles on three screens rather than as components. The next screen to need
  one will copy CSS unless they are extracted.
- **Table treatment.** Space Grotesk uppercase words, `"No meaning added"` in
  italics instead of an em dash, honey play buttons.
- **The examiner overlay card** is deliberately *not* restyled. It sits over a
  shared screen and needs to be unmistakably not-the-portal; it keeps its own
  dark palette in `overlay.css`.

---

## Smaller things found along the way

- **`EXAMINER_SELF_SIGNUP=true` means the word list is readable by anyone who
  can receive email** (ADR 0009). Accepted knowingly. A per-event join code is
  the smallest change that would restore the gate.
- **Accounts accumulate** for addresses that asked for one code and never
  signed in. Nothing prunes them.
- **The session records which words were asked, not which class was chosen.**
  Adding it means changing `SessionUpload`, a contract an installed desktop app
  already speaks.
- **`"Sync to fetch the recording"`** on the stage is advice that cannot
  succeed and, under the Piper plan, never will: nothing is fetched. Reword it
  when the audio work lands.
- **CI: `Examiner — end to end` fails on PR #1.** The other five checks pass
  and `make check` is green locally on the same commit, so this is the
  Playwright-Electron suite in a headless runner rather than the branch. It is
  the first time this repo's CI has ever run. Not yet investigated.
