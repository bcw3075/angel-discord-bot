# Code review of the Angel Discord bot (2026-12-11)

The owner asked for an in-depth review of every project: bugs, poorly written code, and ways to improve, written as notes the project's own chats can read and act on. This file is that review for this repo.

**How to use this file.** It is a working list. Each finding has an id (CR-1, CR-2...), a severity, where it is, what is wrong, why it matters, a suggested fix, and how it was checked. Nothing here has been fixed: the review changed no code and no other file. When a thread fixes a finding, it changes that finding's **Status** line to `done <date>, <commit>` in place, so the list stays true. Read the code again before acting on a finding: line numbers are those of the state reviewed and will move. One trap: the build tools' doc check searches the whole repo for the names in the feature docs, this file included. When a fix deletes code that a finding here names, edit the finding too, or this file will hide a stale name from the check.

**State reviewed:** `main` at `656a818` (2026-12-07), a full clone in a cloud sandbox, Node 22. The first pass ran with no packages installed. A second pass the same day, at the owner's request, installed the packages from the lockfile (`npm ci --ignore-scripts`) and ran the full tests; its results are in the "Checked" lines and in the last section. The owner's PC, her Discord and the running bot were not touched or read.

**Security notes are kept privately**, not in this public repo. This file holds the ordinary findings only.

**How each finding was checked** is on its "Checked" line:
- *run*: reproduced with a small script against the real module, with stand-ins for the outside parts.
- *read*: the cited lines were read and the fault follows from them; not reproduced.
- *reviewer*: found and reproduced by one of three independent reviewers; the cited lines were then read, but the run was not repeated.
- *unverified*: a reviewer's claim that was not rechecked. Treat it as a lead.

## The short list

| Id | Severity | What |
|---|---|---|
| CR-1 | High | Two sessions started in the same minute share one transcript folder, and the second one's tidy-up drops the first one's lines from `transcript.md` |
| CR-2 | High | The release steps are two releases behind the code: the zip is from 2026-11-22, the version still says 0.2.0, and the doc check fails on main |
| CR-3 | High | The README's network and privacy lines are no longer true for tables with a site and for direct messages |
| CR-4 | Medium | An answer that was never spoken is still written into the transcript as said |
| CR-5 | Medium | "Angel, never mind, what's flanking?" stops her and throws the question away |
| CR-6 | Medium | The hearing watch can say "I can hear again" while the transcriber is still down |
| CR-7 | Medium | A damaged `spend.json` is read as an empty one, which silently resets the day's spending |
| CR-8 | Medium | Four small holes in the spending caps: two paid calls skip the cap check, late costs can go unbooked, and midnight is handled loosely |
| CR-9 | Medium | The tests wait fixed times almost everywhere, against the repo's own rule |
| CR-10 | Medium | A third of the test suite can't even load without the Discord and Opus packages, and nothing runs the tests automatically |
| CR-11 | Medium | Lookup rounds pay again for everything already looked up: only the system prompt is cached |
| CR-12 | Medium | The README's settings list, file list and feature docs have fallen behind the code |
| CR-13 | Low | A stop followed by "It's..." or "This..." loses the first word of the question |
| CR-14 | Low | A long question held for its last piece waits out the whole timer when the transcriber fails on that piece |
| CR-15 | Low | A direct-message reply cut off at the token limit is sent as raw JSON |
| CR-16 | Low | Several async calls have no error handler |
| CR-17 | Low | The outbox overwrites a filed message of the same name, and its hourly limit is forgotten on restart |
| CR-18 | Low | Settings are read without a default or a floor in several places |
| CR-19 | Low | The Claude client: one timeout covers a whole streamed answer, an odd reply is not counted, two tallies are dead |
| CR-20 | Low | Files are written and read in many slightly different ways; the log and the session folders grow without limit |
| CR-21 | Low | `session.mjs` and `bot.mjs` are too large to review safely, and several pieces of logic exist twice |
| CR-22 | Low | Dead code, misplaced comments and leftovers |
| CR-23 | Low | Gaps and weak spots in the tests |
| CR-24 | Low | Repo housekeeping: stale branches, no lint, the time zone and the clock are fixed in code |

## Findings

### CR-1 (High): two sessions in the same minute share a transcript folder

- **Status:** done 2026-12-11, 1f4d976 on branch claude/project-thread-syikjt (PR #13).
- **Where:** `src/transcript.mjs:11` (`folderName`), `:24`, `:62-68` (`close`); the caller at `src/bot.mjs:525`.
- **What is wrong:** the session folder's name is the start time to the minute. A leave and a join inside the same minute (a quick restart at the table, `/angel rejoin` gone wrong, a crash and restart) give the second session the first one's folder. `transcript.md` is appended to while both run, but when the second session ends, `close()` rewrites `transcript.md` from its own lines only. The first session's lines are gone from the readable file. `transcript.jsonl` still holds both.
- **Why it matters:** the transcript is the session record. Losing lines without any message is the worst kind of fault for a record keeper, and it happens exactly when something already went wrong.
- **Suggested fix:** add seconds to `folderName`, or have `Transcript` pick a new folder (`..._2`) when the folder already holds a `transcript.jsonl`. Add a test that starts two transcripts 30 seconds apart and checks both sets of lines survive.
- **Checked:** run. Two `Transcript` objects 30 seconds apart got the same folder; after both closed, `transcript.md` held only the second one's line and `transcript.jsonl` held two.

### CR-2 (High): the release steps are two releases behind the code

- **Status:** in progress 2026-12-11, 1f4d976 (PR #13) (in part: the doc check passes and the feature index is regenerated; the gate, the version and the zip wait for the 0.2.2 release).
- **Where:** `dist/angel-discord-bot.zip`; `package.json:3`; `docs/DEVELOPING.md:77-82` and `:89-106`; `README.md:114-117`; `docs/changes/0.2.1.md` (its opening lines say 0.2.0's release gate is still owed).
- **What is wrong:**
  - The zip was last built at `6bdc7f3` on 2026-11-22. It lacks five modules that main now needs (`dm.mjs`, `hearing.mjs`, `outbox.mjs`, `sitefeed.mjs`, `tidy.mjs`), and 14 of the 23 source files it does hold differ from main.
  - `package.json` still says 0.2.0 although `docs/changes/0.2.1.md` exists and its work is merged. The self-test report stamps that version (`src/check.mjs:196`), so reports from different code carry the same number.
  - The doc check fails on main with two problems: the feature index in `docs/DEVELOPING.md` is stale (it says livenames 16, session 17, tables 28, wake 11 checks; the feature docs now hold 18, 23, 41 and 13), and `docs/features/tables.md` names a call on the Discord client's application object that is nowhere in the code (the doc check prints the name; it is not repeated here, because the check searches this file too and would then find it).
  - The privacy scan does not pass on main either; the reason is in the private security notes.
- **Why it matters:** the README and DEVELOPING.md both say the owner installs by unzipping the zip. Anyone who does that today gets a bot from three weeks ago that is missing whole features. The gate is also the only place the privacy scan, the doc check and the tests are forced to run together, and main has had a great deal of merged work since it last ran.
- **Suggested fix:** finish the owed gate before any new feature: run the gate, let it rebuild the zip and the feature index, fix the one doc name, set the version. Then consider making the gate (or at least the doc check and the tests) a required check on pull requests, so main can't get ahead of it again (see CR-10).
- **Checked:** run. The zip's files were compared with `src/` by hash; `git log` gives the zip's last commit; the doc check and the privacy scan from the build tools were run on main.

### CR-3 (High): the README's network and privacy lines are out of date

- **Status:** done 2026-12-11, 1f4d976 on branch claude/project-thread-syikjt (PR #13).
- **Where:** `README.md:7-8` ("She only connects out to Discord, Claude, Deepgram and Archives of Nethys") and `README.md:123-126` ("Transcripts stay on this PC").
- **What is wrong:** since 0.2.1 a table with a `site` sends the text of each line said at the table to that site as it is heard (`src/sitefeed.mjs:123-137`), and since the messages feature she sends and answers direct messages (`src/dm.mjs`, `src/outbox.mjs`). Both are described in `docs/features/livenames.md` and `docs/features/messages.md`, but the README, which is what a player or another owner reads, still says neither happens.
- **Why it matters:** the privacy section is the promise made to the table. The README also tells the owner to tell her players before the first session; what she would tell them from this text is no longer the whole story.
- **Suggested fix:** rewrite both passages: name the table's site as a place she connects to when a table sets one, say what is sent there and when, and say that direct messages with her go to Claude like questions do. Add the README to what the doc check compares for these two features if that is practical.
- **Checked:** read.

### CR-4 (Medium): an answer never spoken is written down as said

- **Status:** done 2026-12-11, 1f4d976 on branch claude/project-thread-syikjt (PR #13).
- **Where:** `src/session.mjs:1047-1053`.
- **What is wrong:** after an answer is ready, the transcript line for Angel and `lastSaid` are skipped only when the floor result is a refusal (`floor !== null && floor !== "go"`). When no clip ever reached the floor (she was stopped during the lookup, the voice call failed, `speak` is false, or the session ended meanwhile) `floor` is still `null`, so the answer is recorded as spoken. It can also be appended after `close()` has already rewritten the file.
- **Why it matters:** the transcript says she said something nobody heard; `lastSaid` feeds the echo guard and the reply window, so the next few lines can be judged against words that were never spoken; a recap built from the transcript repeats the error.
- **Suggested fix:** record what was actually played. Keep a flag set when the first clip starts, and write the line as spoken only then; otherwise write it with a kind that says it was typed only (or not at all when stopped). Don't add lines once the session has ended.
- **Checked:** run (second pass: with the voice call failing, the transcript held Angel's answer with no clip spoken and `lastSaid` set; and a line was appended to `transcript.md` after the session had ended). First found and reproduced by a reviewer.

### CR-5 (Medium): a stop followed by a short question drops the question

- **Status:** done 2026-12-11, 1f4d976 on branch claude/project-thread-syikjt (PR #13).
- **Where:** `src/wake.mjs:39-46` (`isStopRequest`); used at `src/session.mjs:532` and `:569`, and for typed lines at `src/bot.mjs:647`.
- **What is wrong:** a line that starts with her name and a stop word counts as a pure stop when at most three words follow. "Angel, never mind, what's flanking?" and "Angel, stop. Grapple?" are both taken as a stop and nothing else: she stops, and the line returns before the question is looked at. With four words or more ("Angel, stop. What does stunned do?") the line goes on to the model check and the question is answered, as the comment at `:48-49` intends.
- **Why it matters:** "never mind, ..." followed by the real question is a natural way to correct yourself, and short questions are the common ones at a table. The person gets silence and has to ask again.
- **Suggested fix:** in `isStopRequest`, don't count the line as a pure stop when the tail holds a question mark or a question word; let those go to the model check, which already handles "stop, then answer". Add both lines above to the wake tests and to the self-test cases.
- **Checked:** run (`isStopRequest` returned true for both lines; the three call sites were read).

### CR-6 (Medium): "I can hear again" while the transcriber is still down

- **Status:** done 2026-12-11, 1f4d976 on branch claude/project-thread-syikjt (PR #13).
- **Where:** `src/hearing.mjs:54-67` (`bad`), `:36-40` (`decoded`), `:113-120` (`back`).
- **What is wrong:** the watch holds one trouble at a time. When a second kind starts on top of the first, the first one's kind is overwritten (`:63-66`). When the second kind then clears, `back()` clears everything, resets both failure counts and reports that hearing is back, although the first trouble is still going on. It takes three more failures before the first trouble is told again.
- **Why it matters:** the whole point of the watch is that nobody plays for an hour thinking she is listening. A false "I can hear again" is the one message that must not be wrong.
- **Suggested fix:** track the two kinds separately (a small map of kind to trouble) and report "back" only when none is left; or, more simply, when one kind clears while the other's run count is still at the limit, switch the trouble back to that kind instead of calling `back()`.
- **Checked:** run. Three transcriber failures, three decode failures, one good decode: the events were trouble (transcriber), trouble (decode), back (decode), and the watch held no trouble afterwards.

### CR-7 (Medium): a damaged `spend.json` silently resets the day's spending

- **Status:** done 2026-12-11, 1f4d976 on branch claude/project-thread-syikjt (PR #13).
- **Where:** `src/bot.mjs:52`, `readJson` at `:755-757`.
- **What is wrong:** `readJson` gives the fallback for any failure, including a file that exists but can't be parsed. For the spending ledger the fallback is an empty object, so a damaged file reads as "nothing spent today". The write side was made safe against half-written files (the comment at `:758-760` says exactly why), but the read side still treats damage as empty, and nothing is logged.
- **Why it matters:** `maxDailyDollars` is the owner's protection against a runaway day. A damaged ledger turns it off for the rest of the day without a word.
- **Suggested fix:** tell "no file" from "can't read the file". When the ledger exists but can't be parsed: log an error, keep the bad file aside (`spend.json.bad`), and count the day as at its cap until the owner looks (fail closed), or at least alert her. Add a test for it; none exists (CR-23).
- **Checked:** run (second pass: a ledger with $4.90 for today read back as $4.90; the same file cut short read back as an empty ledger with nothing logged; so did a whole file saved with a byte-order mark, which Notepad can add).

### CR-8 (Medium): four small holes in the spending caps

- **Status:** done 2026-12-11, 1f4d976 on branch claude/project-thread-syikjt (PR #13) (items 1 and 2; items 3 and 4 left: both err on the safe side).
- **Where and what:**
  1. `src/session.mjs:1265-1274` (`makeReady`, her "I'm ready" line at a busy table) and `:255-274` (`probeQuiet`) make paid calls without asking `overCap()` first.
  2. `src/bot.mjs:603-608`: costs that arrive after a session ends are booked only through `answering.finally`. A transcription or a check still running that is not part of `answering` adds to the session's total after it was booked (`src/session.mjs:436` adds the transcriber's cost before it looks at `ended`), and that part never reaches `spend.json`.
  3. `src/session.mjs:189-196`: `capped` is sticky. A session that hits the daily cap at 11:50 PM stays capped after midnight although the new day's ledger is empty.
  4. `src/bot.mjs:67` and `:278`: a live session's whole running total is counted into today, so a session that began before midnight carries yesterday's spending into the new day until it ends.
- **Why it matters:** each is cents, not dollars, and items 3 and 4 err on the safe side. But the project's own rule is that every paid call counts and both caps keep working, and these are the places where that is not quite true.
- **Suggested fix:** call `overCap()` at the top of `makeReady` and `probeQuiet`; book late costs from one place that every paid call reports to (a small `spend(dollars)` on the session that the bot subscribes to, instead of reading totals at set moments); record the day a session's costs fall on when they are added.
- **Checked:** read for 1, 3 and 4; item 2 read, with the size of the gap not measured.

### CR-9 (Medium): the tests wait fixed times, against the repo's own rule

- **Status:** open.
- **Where:** `test/aon.test.mjs:159-170` (failed once under load, below), `test/session.test.mjs:44` (`settle`: twenty 5 ms sleeps, called 157 times), `test/hearing-session.test.mjs:47` (the same with twelve), `test/busy.test.mjs` (89 sleeps and waits), and the five copies of the `FAST` timings in `test/busy.test.mjs:32`, `test/watch.test.mjs:27`, `test/watch-stops.test.mjs:16`, `test/watch-declined.test.mjs:16`, `test/game-2026-12-05.test.mjs:36`.
- **What is wrong:** `docs/DEVELOPING.md:38-41` says a test waits for what it checks, not for a fixed time, and tells the story of a test that failed 37 times in 60 parallel runs until it did. Most of the session tests still wait a fixed 60 to 100 ms and then assert. The worst are the tests that assert something did *not* happen after a sleep: on a slow machine they pass for the wrong reason. Such asserts are at `test/busy.test.mjs:770-771`, `:1118-1119`, `:1299-1301` and `:1359-1361` (read in the second pass; `:644-646` and `test/bot.test.mjs:571-573` are fixed sleeps but not "did not happen" asserts). Measured in the second pass: the full suite run 18 times, six at once on four cores, passed 17 times; once `test/aon.test.mjs:159` failed ("the cache file is written a few seconds after the last lookup"). It sleeps 40 ms twice and then asserts the file is not there yet against a 60 ms save delay, so 20 ms of lag on the machine fails it. No session or busy-table test failed in those runs.
- **Why it matters:** these are the tests that guard the busy-table logic, the most delicate code in the repo. Flaky tests get rerun until green and then stop being believed.
- **Suggested fix:** give the session test harness one `until(predicate)` helper that polls for the condition with a generous limit, and a fake clock for the code's own timers, and move the tests to them file by file, starting with the "did not happen" asserts (for those: wait for the event that proves the code had its chance, then assert). Put the harness and `FAST` in `test/helpers.mjs` once.
- **Checked:** run (second pass: 18 full runs under load, one failure, as above) and read (the helper definitions and counts). Eighteen runs on one machine is a small sample: it shows one test that can fail, not that the others can't.

### CR-10 (Medium): most of the suite can't load without the packages, and nothing runs it automatically

- **Status:** open.
- **Where:** `test/helpers.mjs:3` (a top-level `import OpusScript from "opusscript"`), `src/commands.mjs:2` (top-level `discord.js`); no `.github/` folder; `docs/DEVELOPING.md:16` says the tests need "no packages".
- **What is wrong:** with no `node_modules`, `node --test "test/*.test.mjs"` gives 61 entries, 41 passing and 20 failing, every failure being a module that can't be found. Only the hearing, services, sitefeed and transcript tests load. Fourteen test files fail only because the shared helper imports the Opus encoder at the top, although most of them never make a packet; five fail for `discord.js`, one for the voice library. There is no CI, no lint step, and the pre-push hook only runs when a clone has set `core.hooksPath`.
- **Why it matters:** a cloud chat that hasn't run `npm install` sees a wall of red that says nothing about the code, and is tempted to skip the tests. And with no automatic run, CR-2 shows what happens: main moves on for weeks without the gate.
- **Suggested fix:** load the Opus encoder inside the helper functions that need it. Measured in the second pass on a scratch copy with only that change and no packages: the aon, answer, capture, floor and speech tests then pass in full (nine files instead of four), and the wake tests pass but for one that imports `src/commands.mjs`. The audio, session, busy-table, watch and game tests still fail, because they make real Opus packets, and the bot, tables, dm, outbox, setup and voice tests still need the Discord packages. So this helps a first look, but it is no substitute for `npm ci`. Add a small GitHub Actions workflow: `npm ci`, `npm test`, `node --check` on every file, on each pull request. Correct the "no packages" line.
- **Checked:** run (the 41 and 20, the reason for each failure, and the scratch copy with the lazy load). With the packages installed all 501 tests pass, in about 75 seconds.

### CR-11 (Medium): lookup rounds pay again for everything already looked up

- **Status:** open.
- **Where:** `src/answer.mjs:190-196` (the request body), `src/dm.mjs:330-361`.
- **What is wrong:** only the system block carries `cache_control`. An answer that takes three lookup rounds sends the first round's page text again, uncached, in rounds two and three. Page texts are the bulk of the input.
- **Why it matters:** answers with lookups are the main cost per question after listening. A cache mark on the last tool result of each round would let later rounds read the earlier pages at the cached price.
- **Suggested fix:** in rounds after the first, put `cache_control` on the last content block of the newest `tool_result` message (up to the API's limit of marks per request). Measure with `npm run ask` on a question that takes three lookups, before and after, and record the saving in the change record.
- **Checked:** read; the saving was not measured (no keys here, by design).

### CR-12 (Medium): the README and feature docs have fallen behind the code

- **Status:** done 2026-12-11, 1f4d976 on branch claude/project-thread-syikjt (PR #13) (the README, DEVELOPING layout and the two feature-doc counts; the reviewer's unverified wording in setup.md, wake.md and examples/tables/README.md not yet gone through).
- **Where and what:**
  - `README.md:87-108` (settings): no mention of the outbox, direct replies, the hearing check or the shared-account hold; `hearingCheckMs` and `sharedHoldMs` are read (`src/session.mjs:110`, `:503`) but are in no default list and no doc of settings.
  - `README.md:77-85` (where things are kept): omits `secrets\`, `data\outbox\`, the places and contacts files, notes and conversations, `optout.json`, the lookup cache, `data\selftest\` and `data\voices\`.
  - `README.md:114-117` (updating): the list of things to keep omits `secrets\`.
  - `README.md:62-65`: `/angel join`'s `table` choice is not described.
  - `README.md:52` and `:54`: two steps are both numbered 9.
  - `docs/DEVELOPING.md:7-20` (layout): omits `dm.mjs`, `outbox.mjs`, `tidy.mjs`, `capture.mjs`, `audio.mjs`, `speech.mjs`, `log.mjs`, `config.mjs`, `selftest.mjs`.
  - `docs/features/discord.md:48`: "seven subcommands"; `src/commands.mjs` registers eight.
  - `docs/features/deepgram.md:14`: "the eight voices"; the README and the code offer 24.
  - A reviewer also listed stale wording in `docs/features/setup.md` (the number of self-test cases, its cost, and "keys live only in `config.json`" now that `secrets\` exists), `docs/features/wake.md` (the stop wording) and `examples/tables/README.md` (no `shared` or `quietTest`); unverified.
- **Why it matters:** the docs are what the next chat reads first. Each stale line costs a wrong assumption.
- **Suggested fix:** one docs pass with the code open, ideally as part of finishing the owed gate (CR-2). Consider generating the README's settings list from the defaults in `src/config.mjs` so it can't drift.
- **Checked:** read, except where marked unverified.

### CR-13 (Low): a stop followed by "It's..." or "This..." loses the first word

- **Status:** done 2026-12-11, 1f4d976 on branch claude/project-thread-syikjt (PR #13).
- **Where:** `src/wake.mjs:61-62` (`afterStop`).
- **What is wrong:** the words stripped after a stop include "it", "this" and "that". The test for a word boundary only checks that the next character is not a letter, so "It's a level 3 spell, what does it do?" becomes "'s a level 3 spell, what does it do?" and "This spell, how far does it reach?" becomes "spell, how far does it reach?".
- **Suggested fix:** strip "that", "this" and "it" only when followed by a sentence end (they belong to "stop it", "stop that"), and treat an apostrophe as part of the word.
- **Checked:** run.

### CR-14 (Low): a held long question waits out the timer when the transcriber fails on its last piece

- **Status:** done 2026-12-11, 1f4d976 on branch claude/project-thread-syikjt (PR #13).
- **Where:** `src/session.mjs:434-437`.
- **What is wrong:** `releaseHold` runs only when the transcription of the last piece resolves. When it fails, the held question is released by the long timer instead (about 42 seconds by a reviewer's reading), so the person waits most of a minute for an answer to a question she already has all but the tail of.
- **Suggested fix:** release the hold in a `finally`, with what was heard so far.
- **Checked:** read; the 42 seconds is a reviewer's figure, unverified.

### CR-15 (Low): a direct-message reply cut off at the token limit is sent as raw JSON

- **Status:** done 2026-12-11, 1f4d976 on branch claude/project-thread-syikjt (PR #13).
- **Where:** `src/dm.mjs:74-75` (`readReply`).
- **What is wrong:** when the model's JSON can't be parsed, the text is used as the reply as it stands. A reply cut off at `max_tokens` is JSON without its end, so the contact is sent `{"reply": "...` as a message.
- **Suggested fix:** when the text starts with `{` and doesn't parse, pull the `reply` string out of the partial JSON (the answer path already reads `say` out of unfinished JSON), or send a short "that got cut off, ask me again" line; check `stop_reason`.
- **Checked:** run (second pass: `readReply` given a reply cut off inside its `reply` string returned the raw cut JSON as the reply, with kind "unknown" and a note for the owner that the reply wasn't in the expected form). So the owner is told, but the contact still gets the raw text.

### CR-16 (Low): async calls with no error handler

- **Status:** done 2026-12-11, 1f4d976 on branch claude/project-thread-syikjt (PR #13).
- **Where:** `src/bot.mjs:545`, `:709`, `:715` (`this.end(...)` called from an event handler or a timer, not awaited, no `.catch`); `src/bot.mjs:608` (`answering.finally(...)` with no `.catch` after it).
- **What is wrong:** if `end` throws (a Discord call fails while posting the summary), the rejection is unhandled. `src/main.mjs:41` logs it as "unhandled:" and carries on, so the bot doesn't crash, but the session can be left half ended with only a log line to show for it.
- **Suggested fix:** give every not-awaited call a `.catch(e => this.log.error(...))`; a one-line helper (`this.bg(promise, "what")`) keeps it tidy. A lint rule for floating promises would find the rest (CR-24).
- **Checked:** read.

### CR-17 (Low): the outbox overwrites same-named files, and its hourly limit is forgotten on restart

- **Status:** done 2026-12-11, 1f4d976 on branch claude/project-thread-syikjt (PR #13).
- **Where:** `src/outbox.mjs:82-91` (filing into `sent` and `failed`), `:61` (the hourly count).
- **What is wrong:** a message file moved to `sent\` or `failed\` replaces an earlier one of the same name, so the record of the earlier message is lost. The count of messages sent this hour lives in memory only, so `Start Angel.cmd`'s restart-on-crash gives a fresh allowance each time.
- **Suggested fix:** add the time to the filed name when it exists already; count the hour from the files in `sent\` (their times) instead of from memory.
- **Checked:** read.

### CR-18 (Low): settings read without a default or a floor

- **Status:** in progress 2026-12-11, 1f4d976 (PR #13) (in part: `hearingCheckMs` and `sharedHoldMs` have defaults; the floors, `answerCacheTtl` and `maxAnswerTokens` left).
- **Where and what:**
  - `src/session.mjs:110` (`hearingCheckMs ?? 15000`) and `:503` (`sharedHoldMs ?? 20000`): defaults live at the point of use, not in `src/config.mjs`.
  - `src/config.mjs:153`: the list of floors has none for `leaveWhenEmptySeconds`, `cutInHearMs`, `minUtteranceMs`, `echoGuardMs` or `minLevelDb`; a typo such as `0` or a string makes a zero-length timer or a `NaN` compare.
  - `answerCacheTtl` is not validated, and the two readers fall back opposite ways: `src/answer.mjs:136` takes anything but `"1h"` as five minutes, `src/dm.mjs:318` takes anything but `"5m"` as an hour.
  - `src/services.mjs:49` uses `Math.max(cfg.maxAnswerTokens, 3000)`, so the floor of 300 in `src/config.mjs` can never matter and a lower setting is silently ignored.
- **Suggested fix:** one table in `src/config.mjs` of every setting with its default, type and bounds, checked at load and reported by `npm run check`; no `??` defaults elsewhere.
- **Checked:** read.

### CR-19 (Low): the Claude client

- **Status:** open.
- **Where and what:**
  - `src/claude.mjs:71-80`: the streamed call's 45-second timeout is one `AbortSignal.timeout` on the fetch, so it covers the whole stream, not the wait for the first piece. A long answer on a slow day is cut off mid-sentence after she has begun speaking it.
  - `src/claude.mjs:49-53`: a 200 reply that isn't JSON throws a bare `SyntaxError` from `JSON.parse`, with no cost counted and no useful message.
  - `src/claude.mjs:12-13`, `:51-52`, `:164-170`: `spent` and `calls` are added to and never read (the session keeps its own totals).
  - `create` and `stream` hold two copies of the same retry logic (`:32-65`, `:71-97`).
- **Suggested fix:** time the first piece and each gap between pieces separately; wrap the parse; delete the dead tallies; share one retry helper.
- **Checked:** read. Whether real answers come near 45 seconds was not measured.

### CR-20 (Low): file handling

- **Status:** open.
- **Where and what:**
  - JSON files are read in about eight places with small differences in how a byte-order mark or a UTF-16 file from Notepad is handled (a reviewer's count; `src/config.mjs` has the careful reader, `src/bot.mjs:755` and others the plain one). Contacts are parsed in three places.
  - `src/config.mjs:221` (`writeSpeakers`) and the DM record and pinned-id writes go straight to the file; only the spending ledger is written to a side file and swapped in.
  - `src/log.mjs:31-36`: `angel.log` is appended to for ever; session folders are never pruned.
  - `src/transcript.mjs:40-41`: two synchronous appends for every line said (whether this matters on her disk is unverified).
  - `src/tables.mjs:247-249`: the files of before 0.2.0 are left beside the code as `.old` and `.old2`, and `.gitignore` doesn't cover those names.
- **Suggested fix:** one small `files.mjs` with `readJsonFile` (BOM and UTF-16 aware, telling "missing" from "damaged") and `writeJsonFile` (side file and swap), used everywhere; rotate `angel.log` by size at start; add `*.old*` to `.gitignore`.
- **Checked:** read, except where marked.

### CR-21 (Low): the two big files

- **Status:** open.
- **Where:** `src/session.mjs` (1,578 lines; a reviewer measured `runAskInner` at about 255 lines, `takeFloor` at about 185 and `onLine` at about 175), `src/bot.mjs` (769 lines).
- **What is wrong:** the busy-table logic has had nineteen review rounds, and the change records show most of them found interactions between `onLine`, the watch, the hold and the floor. Functions this long, sharing a dozen fields, are why. Several pieces exist twice: the "is this a reply" test (`:581` and `:1446`), keeping a long question (`:633-639` and `:754-760`), the name lookup (`:282-284` and `:294-296`).
- **Suggested fix:** not a rewrite. Pull out one piece at a time behind the existing tests: the hold and watch into their own module with their state in one object; the spoken-answer path (`takeFloor` and the clips) into another; in the bot, the commands, the spending ledger and the typed-message handler. Do it only after CR-9, so the tests can be trusted to catch a slip.
- **Checked:** read (the file sizes and the duplicated pieces); the function lengths are a reviewer's.

### CR-22 (Low): dead code, misplaced comments and leftovers

- **Status:** open.
- **Where and what:**
  - `src/floor.mjs:35` (`forget`) and `:55-57` (`talkers`) are never called, in code or tests. The comment on `forget` says it is for someone leaving the channel; nothing does that, so a person who leaves mid-word keeps an open stretch of talk until the next signal (effect unverified).
  - `src/session.mjs:14-15`: the comment for `echoOf` sits above `ACKS`; a reviewer listed more misplaced comments at `:558`, `:571-577`, `:1115-1124` and `src/floor.mjs:34` (unverified).
  - `src/voice.mjs:128-134`: `heard` is pruned only when the check gets past its early returns.
  - `counts.letGo` is raised and lowered again to cancel itself in one path (a reviewer's note, unverified).
  - `src/config.mjs:87`: the user agent still says version 0.1.
  - Unused counters in `test/hearing-session.test.mjs:85` and `:254` (the only two lint warnings a reviewer's ESLint run found).
- **Suggested fix:** delete or call `forget`; delete `talkers`; move the comments; take the user agent's version from `package.json`.
- **Checked:** read for the first, third and fifth items; the rest as marked.

### CR-23 (Low): gaps and weak spots in the tests

- **Status:** open.
- **Where and what:**
  - Nothing tests `src/main.mjs` (shutdown on Ctrl+C), `buildServices` beyond one case, `log.write`, or a damaged `spend.json` (CR-7).
  - 46 of the 149 check ids marked `{unit}` in the feature docs are named in no test file (counted in the second pass): an-7, 9, 11 to 14; dg-3; dc-6, 9, 11; fl-1; ms-1, 3 to 15, 17 to 20; se-3, 5 to 10, 17, 22; st-5, 9, 11; tr-2, 9; vo-5, 7; wk-15. Some of these may be tested under a title that doesn't carry the id; the count is of ids, not of behaviour. `test/watch.test.mjs`, `test/watch-stops.test.mjs` and `test/watch-declined.test.mjs` are cited by no feature doc.
  - Coverage, measured in the second pass with Node's built-in coverage: 97% of the lines in `src/` are run by the tests. The gaps: `src/main.mjs` and `src/check.mjs` are loaded by no test at all (265 lines); `src/setup.mjs` 47% (lines 56-117, the setup conversation itself); `src/tidy.mjs` 79%; `src/log.mjs` 81% (the write to the file, `:27-36`); in `src/bot.mjs` the start and sign-in (`:74-100`) and five short stretches (`:541-542`, `:690-693`, `:717-718`, `:734-739`, `:747`); `src/services.mjs:36-38`. High line coverage here does not contradict CR-9: the lines run, but many of the asserts behind them depend on timing.
  - Tests that depend on the machine: `test/bot.test.mjs:102` (time zone), `test/setup.test.mjs:281` (current folder), and anything crossing `today()` in `src/bot.mjs:30`, which reads the real clock.
  - `test/setup.test.mjs:16-19` checks the list of commands against itself, and its title says seven where there are eight.
  - Wall-clock budgets in `test/wake.test.mjs:95` and `:258` can fail on a loaded machine.
  - `test/busy.test.mjs` (1,495 lines), `test/session.test.mjs` (1,312) and `test/tables.test.mjs` (842) are too long to find anything in; the stand-in voice link is written out twice (`test/bot.test.mjs:15`, `test/tables.test.mjs:192`).
- **Suggested fix:** pass a clock into the bot as the session already takes one; a small script that lists `{unit}` ids with no matching test title, run by the gate; split the long files by feature when CR-9's helper lands.
- **Checked:** run for the id count and the coverage (second pass); read for the sizes and the helper; the other line cites are a reviewer's unless they appear elsewhere in this file. Under load (CR-9) the wall-clock budgets in `test/wake.test.mjs` did not fail in 18 runs.

### CR-24 (Low): repo housekeeping

- **Status:** open.
- **Where and what:**
  - Twelve remote branches besides `main`, all from finished threads (a reviewer checked that the newest one's commits are already on main; the others unverified). The owner's standing rule is one cleanup at the end of a project, so this is a note for that cleanup, not a request.
  - No lint. `node --check` passes on every file, and a reviewer's ESLint run with the basic rules found no errors, so the code is clean today; a checked-in config with `no-undef`, `no-unused-vars` and a floating-promise rule would keep it so (the repo's own history records an undefined name that no test reached).
  - `src/dm.mjs:183` and `:259` fix the time zone in code; it should come from the PC or a setting.
  - Many exports are used only inside their own file (a reviewer's list; unverified).
- **Checked:** read for the branch count, the missing lint config and the time zone.

## What was checked, and what was not

**Checked**
- Every file under `src/` at `656a818`. Ten were read in full by the main reviewer (`session`, `bot`, `dm`, `config`, `log`, `outbox`, `sitefeed`, `tables`, `main`, `services`); the rest were read in full by three independent reviewers (one on the session and voice logic, one on the Discord layer, one on tests, docs and tooling) and then at every line this file cites.
- `README.md`, `docs/DEVELOPING.md`, the thirteen feature docs, the change records and `docs/unverified.md`, against the code.
- The tests, first pass: `node --test "test/*.test.mjs"` without packages gave 41 passing and 20 that could not load (CR-10). The four files that load (hearing, services, sitefeed, transcript) pass.
- The tests, second pass, with the packages installed from the lockfile (`npm ci --ignore-scripts`, Node 22): `npm test` gave 501 tests, 501 passing, in about 75 seconds. Run 18 more times under load, 17 runs passed and one test failed once (CR-9). Coverage was measured (CR-23).
- `npm audit` on the installed packages: 0 known vulnerabilities on 2026-12-11.
- Run again in the second pass with small scripts against the real modules: CR-4, CR-7 and CR-15 (each now marked *run*).
- `node --check` on every source and test file (a reviewer's run): all pass.
- The build tools' doc check and privacy scan on main: both fail today (CR-2). This file itself adds no hit to the privacy scan.
- The release zip against `src/`, file by file.
- Things looked at and found sound: the wake patterns' timing on hostile input, the sentence cutter, stream error handling in capture, timers cleared at a session's end, and the size limits on the session's maps (all a reviewer's checks).

**Not checked**
- Anything live: the owner's PC, her Discord, the running bot, real calls to Claude, Deepgram or Archives of Nethys. No costs or timings were measured.
- The packages' install scripts were not run (`--ignore-scripts`). No real voice connection was made: the tests pass stand-ins for Discord and the voice library, so the voice library's own code and its native encryption package were installed but not exercised.
- `npm run test:aon` (the live lookups) and `Test Angel.cmd` (the paid self-test with the owner's keys): both make real outside calls.
- CR-8, CR-11, CR-14 and CR-16 to CR-20 are still *read* only: not reproduced by a run.
- How the Discord and voice libraries behave where the code relies on them; the repo's own `docs/unverified.md` already lists the open ones.
- The `.cmd` files were read, not run (no Windows here).
- Whether a finding is already known to the owner or planned: the design and plan live outside this repo, and only CR-2's "gate still owed" was cross-checked against the 0.2.1 change record.
