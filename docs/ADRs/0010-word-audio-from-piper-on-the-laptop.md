# 10. Word audio comes from Piper on the examiner's laptop

Date: 2026-11-13
Status: Accepted

Supersedes the Text-to-speech design in DEVELOPMENT.md section 3.7, and with
it the task `PT-039`.

## Context

The original plan generated every word's audio in the portal: on word
create or update, `generate_word_audio` called Google Cloud TTS, wrote
`words/{id}/{hash}.mp3` into Cloud Storage, and examiner sync delivered
signed URLs that the desktop app downloaded and cached. That design is
`PT-039`, and it depends on `SH-017` — the presigned upload and download
service — which is most of the work.

Three things made it the wrong shape:

- **The exam must run with no network** (DEVELOPMENT.md section 6). The
  laptop has to hold every clip it could need before the session starts, so
  the cloud round trip buys nothing a local generator does not.
- **Generation would sit off the path a session takes.** An examiner who
  never presses Sync never gets audio, and nothing forces them to.
- **A TTS API key in a desktop app is a credential on fifty laptops**,
  extractable from an unsigned installer. Keeping the key server-side means
  the portal has to answer at the moment a word is drawn — in a school hall,
  mid-contest, possibly with no signal.

Measurement settled it. Benchmarked on 2026-11-13: a warm Piper process
speaks a word in **~30 ms** after a one-off **~287 ms** model load, and even
a cold spawn is **321 ms** — comfortably inside the stage's three-second
countdown. Two thousand words is about a minute of generation and ~70 MB on
disk.

## Decision

Bundle [Piper](https://github.com/rhasspy/piper) in the desktop app and
synthesise on the laptop, as a session needs each word. Clips are written
into the `audio` table and folder the sync engine already owns, so a replay,
a repeated word, or the same word next week is instant.

- **The word only, never the meaning.** Level 1 plays the word and shows
  nothing; Level 2 plays the word and *shows* the meaning on screen.
  Synthesising a meaning would produce audio nothing plays.
- **One long-lived process**, fed on stdin, because loading the model costs
  ten times what speaking a word does.
- **One voice, `en_GB-alan-medium`.** A choice of narrator is not a feature,
  and every extra voice is another 63 MB in an unsigned installer.
- **The binary is pinned to `rhasspy/piper` 2023.11.14-2** — the last release
  that ships a standalone executable at all.
- The portal keeps browser `speechSynthesis` on its admin screen. The two
  will sound different, and that is correct: the portal's play button is a
  preview for whoever is typing the list, and the laptop is what a child
  hears.

## Consequences

- **`PT-039` is not being built**, and `SH-017` is no longer on the desktop
  app's critical path. That is what let `PT-042` land early.
- **98 MB is fetched on first run**, not committed — a repository carrying
  them would make every clone pay forever. `dev` and `build` fetch them, so
  there is nothing to remember.
- **There is no fallback voice**, and this ADR records that as a deliberate
  departure from the plan in `docs/TODO.md`, which said to keep the Windows
  voice for a slow or failed generation. The code removed it instead:
  `useSpeech` is no longer reachable from the app. The argument for removing
  it is that one voice for every child is the point of the feature, and a
  silent failure is louder than a wrong accent. The argument against is that
  a room of children is a bad moment to discover it. **EX-017's pre-flight is
  what makes that trade safe**, and it has to keep working — it was broken
  for a day because the check asked for a word id that could not exist.
- **Changing the voice means changing the integration, not the filename.**
  The pinned binary cannot load models trained with a later Piper: `cori`,
  `jenny_dioco` and `alba` fail with `"aɪ" is not a single codepoint`.
  `alan`, `aru` and `northern_english_male` load.
- **The licence is fine for internal use and not for sale.** `alan`'s dataset
  is "Copyright 2022 Mycroft AI / All Rights Reserved". If installers ever
  reach a public GitHub Release as a product, the voice has to move to a
  CC BY 4.0 set (`aru`, `alba`, `vctk`) or public-domain `cori`.
- `words.audio_key` and `audio_hash` stay null, and the sync contract keeps
  `audio_url` and `audio_hash` because an installed app already speaks that
  shape.
- The stage's `"Sync to fetch the recording"` is now advice that cannot
  succeed, because nothing is fetched. It needs rewording.
