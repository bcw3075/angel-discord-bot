---
feature: livenames
files: [src/sitefeed.mjs]
functions: []
dependsOn: [transcript, tables, discord]
since: 0.2.1
---
Names said at the table sent live to the game's site, so its journal can link them while the table plays (a table with a `site` block).

## Decisions
- The owner's ask (2026-12-04): while Angel listens at a table that has a game on the owner's character-sheet site, the site shows journal links for the names said at the table, live. The site matches the names; Angel only sends what was said. Off unless the table's `table.json` has a `site` block, so other tables (and other owners) are never touched. The site's GM switch for it is off by default.
- What goes: every line the table says or types, every speaker, the GM included; never Angel's own lines; never audio. Text only, no speaker names. Opted-out members are never transcribed, so they are never sent.
- Every 3 s, only when there is something new, at most 4,000 characters a call (longer is split, whole lines kept). When the site answers `on: false` (the GM's switch is off), she keeps only the newest line and sends it once every 5 minutes, so turning the switch on is still noticed during the session; a line with "journal" in it while off brings extra checks 30 s and 2 minutes later, since the table usually says it is turning them back on (the owner, 2026-12-07); once the site answers on, every line goes every 3 s again (the owner, 2026-12-07: "Angel should not still be trying to send them", then "how would she then know if we turn it back on?"; before, she sent every line every 30 s while off). What waits while off isn't sent at the end, and `journal_heard_end` goes only if names were marked this session.
- At the end of a session (`/angel leave`, the channel emptying, a lost connection, shutting down) whatever is waiting is sent once more and `journal_heard_end` tells the site to clear the names. The summary never waits for it; shutting down waits for it until 2.5 s after it began (Windows gives about 4 s after the window is closed); the site clears them itself after 30 minutes of nothing anyway. A new session for the same game sends nothing until the last session's clear is done, so a late clear can't wipe the new names (review 15). A join that fails sends nothing and clears nothing.
- Nothing here may touch listening or the transcript. A refusal (HTTP 400, 401, 403: a wrong key or game; 404: a wrong address) is logged once and ends sending for the session. Anything else (the network, a 5xx) keeps the lines for the next round, up to 40,000 characters, oldest dropped first (logged once), with one log line (and one every 20 failures after); after five failures in a row it tries every 30 s until one goes through.
- Angel's own key for the site is a secret: one line in its own file (`secrets\angel-site-key.txt` beside the code by default, git-ignored, locked to the owner's account), never in `config.json`, `table.json`, the log or the repo. It is added to the log's blanking when read. The site stores only its SHA-256.

## How it works
- `src/tables.mjs` reads `site: { game, url, apikey, keyFile? }` from `table.json`: the site's id for the game (a UUID), the site's https address and its public (publishable) key. Any of them wrong leaves the feed off with why in the log.
- At `/angel join`, `bot.mjs` makes a `SiteFeed` (`feedFor`) when the table has a site block and the key file reads; the session's `Transcript` gets `onLine`, which hands each new line to `feed.push`. `feed.start()` runs the 3 s rounds; `bot.end()` ends the feed too.
- Calls: `POST <url>/rest/v1/rpc/journal_heard` with headers `apikey` and `Content-Type: application/json`, body `{ in_key, in_game, in_text }`; answer `{ on, changed }`. `POST <url>/rest/v1/rpc/journal_heard_end` with `{ in_key, in_game }`. Each call times out after 10 s.
- A relative `keyFile` is beside the code, not wherever she was started from. A key file that is missing, empty, too short or not one line of letters, digits, `-` and `_` is said so in the log (never the key).
- At the end the log has one line: sends, lines and names the site marked.

## Checks
- (lm-1) {unit} new lines in one call, joined by newlines, with the key, game and public key; Angel's lines and empty ones never (`test/sitefeed.test.mjs`).
- (lm-2) {unit} more than 4,000 characters split into calls, whole lines kept, a long line cut (`test/sitefeed.test.mjs`).
- (lm-3) {unit} a refusal logged once, sending ended, nothing at the end, the key never in the log (`test/sitefeed.test.mjs`).
- (lm-4) {unit} the network failing keeps the lines in order for the next round, one warning (`test/sitefeed.test.mjs`).
- (lm-5) {unit} a 500 is tried again, not a refusal (`test/sitefeed.test.mjs`).
- (lm-17) {unit} while off, a "journal" line brings checks 30 s and 2 minutes later (`test/sitefeed.test.mjs`).
- (lm-18) {unit} review 20: more "journal" lines don't push the checks back; lines said during a check that comes back on are all sent; a failure while off keeps the 5-minute pace (`test/sitefeed.test.mjs`).
- (lm-6) {unit} `on: false`: only the newest line, every 5 minutes; every line every 3 s once on; no end call unless names were marked (`test/sitefeed.test.mjs`).
- (lm-7) {unit} the end sends what waits, then `journal_heard_end` once; a failing end never throws (`test/sitefeed.test.mjs`).
- (lm-8) {unit} the 3 s timer, stopped at the end (`test/sitefeed.test.mjs`).
- (lm-9) {unit} the transcript tells the feed of each line; a throwing listener never stops a line (`test/sitefeed.test.mjs`).
- (lm-10) {unit} the key file read and trimmed, too short or missing is none, the key blanked from the log (`test/sitefeed.test.mjs`).
- (lm-12) {unit} the end while a send is under way: nothing twice, then the clear (`test/sitefeed.test.mjs`).
- (lm-13) {unit} part 2 failing after part 1 went: every line once, in order, counted; a refusal during the end sends no clear (`test/sitefeed.test.mjs`).
- (lm-14) {unit} a 404 is a refusal; five failures slow it to every 30 s; the waiting cap holds after a failure (`test/sitefeed.test.mjs`).
- (lm-15) {unit} a feed waiting for an earlier clear sends nothing until it is done; a dropped feed sends nothing (`test/sitefeed.test.mjs`).
- (lm-16) {unit} lines pushed during a send that then fails: the 40,000-character cap holds (`test/sitefeed.test.mjs`).
- (lm-11) {live} on the owner's PC at the table with the site block: `/angel join`, a few names said; the log has "names said here are sent live to its site" and no refusal; the site's live rail shows the names (with the GM's switch on); `/angel leave` and the end line in the log.
- (lm-19) {unit} the site feed's calls never follow a redirect (`redirect: "error"`), so the key and the lines can't go on to another address; a redirect is a failed send (`test/sitefeed.test.mjs`).

## Traps

## Open items
