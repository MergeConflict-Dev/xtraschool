# Next up

Decisions already taken and work already scoped, so nobody has to rediscover
them. `TASKS.xlsx` remains the plan of record; this is the detail that does not
fit a spreadsheet cell.

---

## PT-039 — generate a word's audio when it is added

**The pipeline already exists end to end except one link.** Worth knowing
before estimating it:

| Piece | State |
| --- | --- |
| `words.audio_key`, `audio_hash`, `audio_generated_at` | Exists (PT-038) |
| Background jobs — `TaskQueue`, inline locally, Cloud Tasks deployed | Exists (SH-016); `services/mail_queue.py` is the pattern to copy |
| Sync delivers `audio_url` + `audio_hash` to the laptop | Exists (PT-042); returns `null` today |
| Examiner downloads, SHA-256 verifies and caches | Exists — `apps/examiner/src/main/sync/audio.ts` |
| Config: `GCS_BUCKET`, `TTS_VOICE`, signed-URL TTLs | Exists in `.env` |

Missing:

1. `generate_word_audio` — call Cloud TTS, upload the MP3, write
   `audio_key` / `audio_hash` / `audio_generated_at`.
2. **A storage port.** Nothing in the API talks to Cloud Storage yet, and
   signed URLs are SH-017. Until that lands `audio_url` stays null and the
   examiner has nothing to fetch. This is most of the work, not the TTS call.
3. `gcloud auth application-default login` on the dev machine.

### Four decisions, settled

**Enqueue it; never generate in the request.** A word create that waits on
Cloud TTS hangs the admin screen on Google's latency, and a TTS outage starts
failing word *creation*. Nothing in a request handler sends mail either — same
rule, same reason.

**Regenerate when the text changes, not on every save.** The `words_version`
trigger fires on any UPDATE, so editing a word's class or scope would
otherwise re-synthesise audio that did not change: paying for clips nobody
asked for and churning what every laptop has already cached.

**Fold the voice and rate into the hash.** The key is `words/{id}/{hash}.mp3`
over the *text only*. Change `TTS_VOICE` afterwards and nothing regenerates,
so the list ends up half male and half female with nothing on screen
explaining why. Cheap now; found during a contest otherwise.

**Excel import is the sharp edge.** Importing two thousand words enqueues two
thousand TTS jobs at once. Needs batching or a rate limit, or quota is reached
and half the list arrives silent — and silent reads as "no recording yet",
which is a state the app already renders without complaint.

### Still open

- **Word only, or word and meaning?** Changes what is hashed and stored.
  Level 2 shows the meaning on screen; whether it should also be *read* is a
  product decision, not a technical one.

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
  succeed until PT-039 ships, because no word has audio to fetch.
