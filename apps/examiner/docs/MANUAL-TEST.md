# Examiner app — manual test checklist

**EX-015.** What the automated suite cannot answer: whether a person can run
a Spell Bee with this app, on a real machine, in front of real children.

Run the whole thing in order. Record the build, the machine and the date at
the top of a copy, and write what actually happened next to anything that
fails — "didn't work" a week later is not a bug report anybody can act on.

```
Build:      examiner-v________        Date: __________
Machine:    Windows build ______      Tester: ________
Portal:     [ ] fake-portal  [ ] staging  [ ] production
```

> **Windows build matters.** `winver` tells you. Below **19041** the app is
> *supposed* to refuse to start a session — that is section 7, and it is a
> pass, not a failure.

---

## 1. Install

| # | Step | Expected | ✓ |
| --- | --- | --- | --- |
| 1.1 | Download the installer from the GitHub release | An `.exe`, roughly 80–120 MB | |
| 1.2 | Run it | SmartScreen warns: **More info → Run anyway** | |
| 1.3 | Finish the install | Choosable install directory, no admin prompt | |
| 1.4 | Launch from the Start menu | Window opens within ~5 s, sign-in screen | |
| 1.5 | Check the taskbar icon | *Known gap: it is Electron's default icon until `build/icon.ico` exists* | |

**1.2 is not a defect.** The installer is unsigned by decision. Every examiner
will see this dialog, and `SH-022`'s training covers it.

---

## 2. Signing in

| # | Step | Expected | ✓ |
| --- | --- | --- | --- |
| 2.1 | Enter an email that has no account | A refusal that does not reveal whether the address exists | |
| 2.2 | Enter a real examiner email | "Check your email", a six-digit code arrives | |
| 2.3 | Type the code wrong, twice | Two refusals, attempts remaining shown | |
| 2.4 | Type it wrong a third time | The code is dead; a new one must be requested | |
| 2.5 | Request a new code immediately | Refused for ~60 s, with the wait shown | |
| 2.6 | Paste a six-digit code | All six boxes fill from one paste | |
| 2.7 | Sign in correctly | Lands on the word list | |
| 2.8 | Close and reopen the app | Still signed in — no code needed | |
| 2.9 | Wait past the code's 5-minute life, then use it | Refused | |

---

## 3. Words and sync

| # | Step | Expected | ✓ |
| --- | --- | --- | --- |
| 3.1 | First sync after signing in | Progress shown, counts land, "last synced" updates | |
| 3.2 | Add a word in the portal, press Sync | It appears; the new-word badge clears | |
| 3.3 | Withdraw a word in the portal, sync | It disappears from the list | |
| 3.4 | Un-withdraw it, sync | It comes back | |
| 3.5 | Search for part of a word | Filters as you type, ~300 ms behind | |
| 3.6 | Filter by level, then by scope | Counts agree with the table | |
| 3.7 | Choose scope "national" | Words marked **both** are included | |
| 3.8 | Look at the audio column | Three states are distinguishable: not recorded / not downloaded / ready | |
| 3.9 | Find a Level 2 word with no meaning | Called out as unusable | |
| 3.10 | **Pull the network cable, press Sync** | Says it cannot reach the portal; the word list still works | |

---

## 4. Running a session

| # | Step | Expected | ✓ |
| --- | --- | --- | --- |
| 4.1 | Set up a session: scope, then level | Per-level counts shown; an empty combination cannot be chosen | |
| 4.1a | Read the Round 1 line | Says **ten** questions, and there is no +/- beside it | |
| 4.2 | Change scope after choosing a level | Start is disabled and says what to do | |
| 4.3 | Start | The pre-flight card appears before the stage | |
| 4.4 | Work through the pre-flight | Test sound ticks only when sound actually plays | |
| 4.5 | Enter the stage | Dark, level/scope/counts visible, no word shown | |
| 4.6 | Watch the countdown | 3 · 2 · 1 in about a second and a half, then the word plays | |
| 4.7 | Press the orb | Replays; the play count goes up | |
| 4.8 | Press **Space** | Same as the orb, once per press | |
| 4.9 | Press **N** | Next word, new countdown | |
| 4.10 | On a Level 2 word, after the first play | The meaning appears | |
| 4.11 | End Level 1 → Level 2 | Words already played are not drawn again | |
| 4.12 | Keep pressing N to the end of a level | Says the pool is spent; offers to switch or end | |
| 4.13 | End the session | Summary: per-level counts, words with play counts | |
| 4.14 | **Next student**, same settings | A fresh session; the previous student's words can recur | |
| 4.15 | Copy results | CSV on the clipboard, opens correctly in Excel | |

---

## 4A. What the portal allows (PT-0xx)

Which contests an examiner may run is a setting in the portal, asked for
over the network **before the setup screen and before every next student** —
not read off the sync poll. These rows need the portal open beside the app,
signed in as an Administrator.

| # | Step | Expected | ✓ |
| --- | --- | --- | --- |
| 4A.1 | Portal → Spell Bee → **Configure** | A side panel with State and National as checkboxes | |
| 4A.2 | Untick one, then try to untick the other | The last one is disabled and says why | |
| 4A.3 | Leave only State on, Save; open setup in the app | Only **State** is offered, with no way to pick National | |
| 4A.4 | Turn both on, Save; open setup again | Both are back | |
| 4A.5 | Start a session, then turn its contest off mid-session | The session in progress is untouched — nothing changes on the stage | |
| 4A.6 | End it and press **Next student** | Back to setup, with a message that the contest is no longer running | |
| 4A.7 | Disconnect the network, then open setup | The last known answer is offered, with a line saying it could not be refreshed | |
| 4A.8 | Sign in to the portal as an Organiser | There is no **Configure** button | |

**4A.5 is the point.** An examiner with a child in front of them must never
have the screen change under their hands. The check happens between
students, never during one.

---

## 5. The examiner's card (EX-010) — **the one that matters**

This is the feature the product rests on. If any row here fails, stop and
report it before running a real session.

| # | Step | Expected | ✓ |
| --- | --- | --- | --- |
| 5.1 | Start a session | The card appears, bottom-right | |
| 5.2 | Read it | Word, letter-by-letter spelling, meaning, counts | |
| 5.3 | Press **N** on the stage | The card follows within a moment | |
| 5.4 | Drag the card by its top bar | It moves; it does not resize or vanish | |
| 5.4a | Drag the card by its **edges**, all four | Nothing happens — edges do not resize | |
| 5.4b | Drag each of the four **corners** | It resizes from that corner; the opposite corner stays put | |
| 5.4c | Pull a corner far past the limits | It stops at min 360×220 and max 900×720 without sliding | |
| 5.5 | Press **H** on the stage | Card hides; the stage says so | |
| 5.6 | Press **H** again | Card returns | |
| 5.7 | Press **H** with the *card* focused | Also hides it | |
| 5.8 | Click the card | The stage keeps focus — Space still replays | |
| 5.9 | With two screens: **Move to other screen** | The card moves to the screen the stage is not on | |
| 5.10 | End the session | The card disappears | |
| 5.11 | Check the stage's top right | **Nothing there** when the card is hidden. A red "Card is NOT hidden — do not share" means stop | |

### 5a. Share it — this is `EX-018`

Needs a second person on the call, or a second machine, to watch.

| # | Scenario | Card hidden? | Notes |
| --- | --- | --- | --- |
| 5a.1 | Teams — share **entire screen** | | |
| 5a.2 | Teams — share the **stage window** | | |
| 5a.3 | Teams — the **share preview** thumbnail | | |
| 5a.4 | Teams — a **recording**, played back | | |
| 5a.5 | Zoom — share **entire screen** | | **test this first** |
| 5a.6 | Zoom — share the **stage window** | | |
| 5a.7 | Zoom — a **local recording**, played back | | |
| 5a.8 | Card dragged to a second display, either app | | |
| 5a.9 | Snipping Tool / PrtScn | | |
| 5a.10 | The examiner can still see the card throughout | | if this fails, nothing else matters |

**Three outcomes, not two.** "The card is missing" is not enough:

- **The stage is readable where the card is** → excluded from capture. The
  result the product needs.
- **A black rectangle where the card is** → the `WDA_MONITOR` fallback. The
  word has not leaked, but a black box sits in front of the room and the app
  looks broken. Record the Windows build.
- **The card is readable** → it leaked. Stop; do not run a real session.

Toggle with **H** mid-share and watch the preview. Appearing and disappearing
on command is the unambiguous proof; one static look is not.

---

## 6. Offline — a full run with no network

Venues lose connectivity, and this is the run that proves the product works
when they do.

| # | Step | Expected | ✓ |
| --- | --- | --- | --- |
| 6.1 | Sync fully, then **disconnect the network** | | |
| 6.2 | Run a complete session, start to summary | Audio plays from cache; nothing waits on the network | |
| 6.3 | End the session | Summary appears immediately | |
| 6.4 | Check the upload state | Says it is waiting to send, not that it failed | |
| 6.5 | **Reconnect** | The session uploads on its own | |
| 6.6 | Check the portal | The session is there, exactly once | |
| 6.7 | Run a session offline and **force-quit the app mid-session** | | |
| 6.8 | Reopen | The session is not lost | |

---

## 7. Refusals — the app should say no

| # | Step | Expected | ✓ |
| --- | --- | --- | --- |
| 7.1 | On Windows older than build 19041, start a session | **Refused**, with DESIGN.md 4.4a's wording and no way past | |
| 7.2 | Start a second copy of the app | It exits; the first window comes to the front | |
| 7.3 | Sync while a session is running | Refused, or deferred — never mid-round disk churn | |
| 7.4 | Sign out everywhere from the portal, then act in the app | Told the session ended; returned to sign-in | |

---

## 8. Diagnostics

| # | Step | Expected | ✓ |
| --- | --- | --- | --- |
| 8.1 | Open diagnostics | App version, Windows build, storage status | |
| 8.2 | **Send logs** | Saves a bundle via a save dialog | |
| 8.3 | Open the bundle | No passwords, no tokens, no child's name in clear | |
| 8.4 | Check the version against the release | They match | |

**8.2 saves a file; nothing uploads it.** There is no endpoint, by decision —
the examiner emails it.

---

## Known gaps before you report them

These are recorded, not news:

- **No installer icon** — Electron's default until `build/icon.ico` exists.
- **No audio recordings yet** — every word falls back to the computer's own
  voice until `PT-039` generates them. The voice will differ by machine.
- **No output-device picker** in the pre-flight — use the Windows taskbar
  volume control. `enumerateDevices` only labels devices after microphone
  permission, which the app refuses on purpose.
- **"Send logs" does not send** — see 8.2.
- **The update path is unproven** — no release has ever updated an installed
  copy.
- **Against `fake-portal.mjs`, not a real portal**, until `PT-041` and
  `PT-042` land. Anything in sections 2, 3 or 6 that touches the server is
  only as real as the stub.
