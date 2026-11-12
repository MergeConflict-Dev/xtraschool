# Next up

Decisions already taken and work already scoped, so nobody has to rediscover
them. `TASKS.xlsx` remains the plan of record; this is the detail that does not
fit a spreadsheet cell.

---

## Word audio — Piper on the examiner's laptop, generated as it is needed

**Supersedes the PT-039 design in DEVELOPMENT.md section 3.7.** That section
still describes Cloud TTS writing MP3s to GCS and sync delivering signed URLs.
None of that is being built. Write the ADR before the code.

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

- The Piper binary for Windows, and an `en_GB` voice model. Windows-only app,
  so one build.
- `extraResources` in `electron-builder.yml` — a native exe cannot live inside
  the asar; it has to be unpacked and spawned.
- **One long-lived Piper process**, fed on stdin. Loading the model costs more
  than speaking a word, so spawning per word turns 150 ms into a second.
- Prefetch wired to the exam engine, where the next word is already known.
- **Check the voice model's licence.** Piper is MIT; the models are trained on
  separate datasets and several `en_GB` voices are CC BY-SA or non-commercial.
  This one ships inside a paid product, so it cannot be engineered around.
  Check it before anything else.
- No MP3 encoder. The files never cross a network, so WAV on disk is fine
  (~45 KB a word) and ffmpeg is not needed.

### Still open

- **Which voice.** `en_GB-alan-medium` is male and matches the `TTS_VOICE`
  decision already taken; `-low` is a third the size and faster but rougher.
- **Benchmark first.** Ten minutes: the binary, a model, twenty real words,
  timed cold-spawn against warm-process. Every number above is an estimate
  from Piper's general behaviour, not a measurement on this hardware, and the
  whole design rests on the warm process being fast enough.

### What stays, and what goes

The playback path, the `audio` table and `pruneAudio` are unchanged — the app
already prefers a cached file over the OS voice. `wordsNeedingAudio` and the
sync `audio` phase are no longer needed on the sync path. `words.audio_key`
and `audio_hash` stay null; the sync contract keeps `audio_url` and
`audio_hash` because an installed app already speaks that shape.

Keep the Windows-voice fallback. A slow or failed generation should speak in
the wrong accent rather than stall in front of a room.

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
