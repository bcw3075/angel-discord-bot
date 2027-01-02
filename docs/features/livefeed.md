---
feature: livefeed
files: [src/livefeed.mjs]
functions: []
dependsOn: [transcript, tables, discord]
since: 0.2.4
---
What is said at the table sent at once to the owner's Foundry bridge, so the Claude chat that follows her game hears it in about a second.

## Decisions
- The owner's yes (2027-01-01): a Claude chat already followed her game by reading the transcript file, which took 10 to 30 seconds from the words to the chat. Now the bot hands each line over as it is heard. Hearing first; a voice for that chat comes later, as its own build.
- One way only. Nothing the bridge answers can make Angel speak, write, stop or join; the answer's body isn't even read.
- Its settings have their own file, `data/livefeed.json`, and not `config.json`: it holds no secret, it can be switched without opening the file with the keys, and deleting it takes the feature away. Off unless it says `"on": true` and names the table.
- Signed with this PC's own Ed25519 key instead of a shared password: the bridge holds only the public half, so nothing that could be stolen there can send.
- What goes: who spoke (the name Angel uses), their role, the time and the words, Angel's own lines included and marked as hers. No Discord ids, no audio. Opted-out members are never transcribed, so never sent.
- Nothing here may touch listening, the transcript, joining or leaving: a line is only queued, a failure is logged once and tried again, and the end isn't waited for (except 2.5 s at a shutdown, with the site's).

## How it works
- `node src/livefeed.mjs --init <bridge address> <table> [<table> ...]` makes `secrets/livefeed.pem` if there is none, writes `data/livefeed.json` with `on: false` and prints the public half, which goes into the bridge's `tableKey`. `--on` and `--off` switch it from the next join; `--quick-on` and `--quick-off` switch her quick answers (docs/features/quick.md); `--test` sends one made-up line and says how long it took.
- At `/angel join` `bot.mjs` asks `liveFeedFor(table)`; the session's `Transcript` hands each line to `push`. A line goes at once; what comes during a send goes with the next. `POST <url>/table/lines`, signed with the headers x-draft-time, -nonce, -hash and -sig over method, path, time, nonce and the body's SHA-256 (the bridge's draft painter uses the same). 6 s timeout, redirects refused, https only.
- A failure waits 1, 3, 10, then 30 s between tries, at most 300 lines waiting, oldest dropped. A 400 halves the batch down to the one line at fault, which is left out.
- Each session's name on the wire is the transcript folder's name and 8 random characters: lines count from 1 in every session, and the bridge skips numbers it has seen under that name.
- On an account several people share every voice carries the account's role, so a guest on the GM's account counts as the GM.

## Checks
- (lf-1) {unit} a line at once, signed, with name, role and number; no Discord id (`test/livefeed.test.mjs`).
- (lf-2) {unit} a refusal or a dead bridge keeps the order, one warning, never the words (`test/livefeed.test.mjs`).
- (lf-3) {unit} at most 300 waiting (`test/livefeed.test.mjs`).
- (lf-4) {unit} a redirect is never followed (`test/livefeed.test.mjs`).
- (lf-5) {unit} off, another table, plain http, broken or keyless never starts it and never throws (`test/livefeed.test.mjs`).
- (lf-6) {unit} `--init` once, off; `--on`, `--off`; the private key never shown (`test/livefeed.test.mjs`).
- (lf-7) {unit} a hanging bridge never holds up the transcript (`test/livefeed.test.mjs`).
- (lf-8) {unit} a session's lines reach the feed; a feed that throws stops neither the line nor the leave (`test/bot.test.mjs`).
- (lf-9) {unit} the end sends everything that waits, in order, and tries again (`test/livefeed.test.mjs`).
- (lf-10) {unit} a line the bridge can't take is left out and the rest goes (`test/livefeed.test.mjs`).
- (lf-11) {unit} a line that comes as a send finishes isn't left waiting (`test/livefeed.test.mjs`).
- (lf-12) {live} at a real table on the owner's PC: how long from the words to the chat, and that Angel answers as before.
