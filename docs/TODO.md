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
- **Some words are mispronounced.** Reported from use on 2026-11-14. The
  options are below; nothing is chosen yet.

### Mispronunciation: why a nicer voice would not fix it

Piper does not read letters. It converts spelling to phonemes with
**espeak-ng**, a rules engine, and the neural model then speaks those
phonemes. So a word that comes out wrong came out wrong at the *rules*
stage, and a larger or more natural acoustic model fed the same phonemes
says the same wrong thing more smoothly.

This is the trap in "get a better voice": it buys naturalness, not accuracy.
Google's UK English is more accurate because it carries a large curated
pronunciation lexicon, not because it sounds better — and English
spelling-to-sound is precisely where a rules engine fails. A spelling bee
word list is made of the hard cases.

**Diagnose before building.** For each reported word, decide whether it is
espeak-ng choosing wrong phonemes (option B fixes it for nothing) or genuine
audio quality (needs A or C). The two have different fixes and the cheap one
is often the right one.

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

### Option B — keep Piper, override the words it gets wrong

The word on screen and the text handed to Piper do not have to be the same.
Feed Piper a respelling (`YACHT` -> `yot`) and it says the word correctly,
while the list, the card and the upload keep the real spelling.

This is what human pronouncers already do: a real bee runs from a
pronunciation guide. It needs a nullable `say_as` column, a field in the
portal beside the meaning, and one line in `speak.ts` to prefer it. It fixes
a named word permanently and costs nothing to run.

Worth building **even if A is chosen**: no engine, Google included, gets
every proper noun and loanword right, and an override is the only way to fix
the last few without waiting on a vendor.

### Option C — replace Piper with a better local model

A newer local neural model (Kokoro and similar) is both more natural and
better at letter-to-sound than espeak-ng, and stays fully offline with no
API and no key. Against it: a fresh integration, a larger install than the
98 MB already fetched, and it still is not the voice that was asked for.

Most work, least certain gain. Listed for completeness rather than
recommended.

### Recommendation

**A for the accuracy, with B built alongside it**, and B first because it is
cheap, reversible, and fixes named words the day it lands. Skip C unless
staying offline-only turns out to matter more than matching Google.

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
