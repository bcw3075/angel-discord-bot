---
feature: updates
files: [src/main.mjs, src/selfupdate.mjs, src/zip.mjs]
functions: []
dependsOn: [discord, livefeed, setup]
since: 0.2.4
---
Angel puts in her own updates: a Claude chat leaves one small file in her folder, and she fetches the release, checks it, puts it in and starts again. A release that won't start is taken out by itself.

## Decisions
- The owner's yes (2027-01-02): an update already agreed shouldn't need the owner to type a line for the session on the PC. What needs the owner's yes still does; this only ends the typing.
- **A file, not a door.** Nothing on the network can ask. Whoever can write in her folder could already change her files; the only new thing is the restart.
- **Only her own releases:** `dist/angel-discord-bot.zip` on `main` of this repo, and only the zip with the exact sha256 in the ask.
- **A short list of what may be written** (`MAY`): `src/` but not the launcher, `package.json`, `package-lock.json`, `README.md`, `examples/`. Everything else in the zip is left out: `config.json`, `secrets/`, `data/`, `tables/`, the table files and the `.cmd` files stay the owner's. Of `data/` only the two switches in `data/livefeed.json`, and only once it is set up.
- **Never in a game:** not while she is in a voice channel or joining one, and an ask is good for 30 minutes, so a forgotten one can't go off later.
- **The launcher is never updated**, so a bad release can't break the way back. A release with another launcher says `launcherDiffers` in the answer: that file is then put in by hand.

## How it works
- The ask, `updates/ask.json`: `{ "id": "2027-01-02-a", "at": "2027-01-02T21:00:00Z", "sha256": "...", "hearing": true, "quick": false }`, with at least one of the last three and a new id each time. She looks every 15 seconds and takes the file away once it is answered.
- The answer, `updates/answer.json`: `state` is `waiting` (in a voice channel), `working`, `restarting`, `done`, `refused`, `expired`, `failed` or `rolled back`, with `text` in plain words. The log has the same. `done` for a release comes only from the new code, once it has been logged in to Discord for a minute.
- Switches alone need no restart: they count from the next `/angel join`.
- A release: download (no redirect), hash, read the zip, back up what it replaces to `updates/backup/<time>-<version>/` (the newest five are kept), write the record `updates/last.json`, write the files, read them back. No other part of the bot runs between the last look at the voice channels and the restart. Then exit code 4, and `Start Angel.cmd` starts her again after ten seconds.
- `src/main.mjs`, the launcher, runs first: it counts starts until the record is `confirmed`. New packages (when the lock file asks for others) are installed there, before anything has loaded the old ones, without their install scripts. It puts the old files, packages and switches back when the files were only half written, when the packages can't be installed, or when three starts didn't stay logged in for a minute (a start that waits for ever is ended after three minutes). What it couldn't put back stays on its list (`failed` in the record): each start goes on with it, the old program never calls that update good, and no other update is taken until it is done. While a release is on trial, exit code 2 is turned into 1, since 2 ends `Start Angel.cmd`'s loop.
- It needs that loop: started with `npm start`, an update ends the program and nothing starts it again.

## Checks
- (up-1) {unit} a release goes in, everything of the owner's stays word for word, one backup, one restart, `done` from the new program (`test/selfupdate.test.mjs`).
- (up-2) {unit} another hash, another program, an older release, a failed or too large download change nothing (`test/selfupdate.test.mjs`).
- (up-3) {unit} zip tricks: paths out of the folder, names Windows changes, a name twice, damage (`test/selfupdate.test.mjs`).
- (up-4) {unit} an old, future, unclear or wider ask is refused; half a file is waited for (`test/selfupdate.test.mjs`).
- (up-5) {unit} it waits while in a voice channel, and runs out (`test/selfupdate.test.mjs`).
- (up-6) {unit} a game that starts during the download stops it (`test/selfupdate.test.mjs`).
- (up-7) {unit} the switches alone (`test/selfupdate.test.mjs`).
- (up-8) {unit} one ask is done once (`test/selfupdate.test.mjs`).
- (up-9) {unit} stopped in the middle: said, not repeated (`test/selfupdate.test.mjs`).
- (up-10) {unit} a file that can't be written: all put back (`test/selfupdate.test.mjs`).
- (up-11) {unit} the same release, a file a release drops, packages only when they changed (`test/selfupdate.test.mjs`).
- (up-12) {unit} the launcher really started: five kinds of broken release are put back (`test/selfupdate.test.mjs`).
- (up-13) {unit} a good one is left alone (`test/selfupdate.test.mjs`).
- (up-14) {unit} packages before the program; a failed install goes back at once (`test/selfupdate.test.mjs`).
- (up-15) {unit} cut off while writing (`test/selfupdate.test.mjs`).
- (up-16) {unit} what can't be put back is said and tried again (`test/selfupdate.test.mjs`).
- (up-17) {unit} no record or a broken one: she just starts (`test/selfupdate.test.mjs`).
- (up-18) {unit} no `/angel join` between the files and the restart (`test/bot.test.mjs`).
- (up-20) {unit} after a way back that isn't finished the old program doesn't call the update good, and no other goes in, not even a switch; the next try leaves alone what is back already (`test/selfupdate.test.mjs`).
- (up-21) {unit} a program that falls over right after its login is put back (`test/selfupdate.test.mjs`).
- (up-22) {unit} a file that can't be read, and a damaged backup, stop it instead of being taken as new or good (`test/selfupdate.test.mjs`).
- (up-19) {live} the owner's PC, nobody in voice: one real update, one release that can't start put back by itself, one switch.

## Traps
- What the way back doesn't cover: a fault that shows only after the first minute (in `/angel join`, say), a program that spins without a pause at its start, and `updates/last.json` itself damaged or not writable. Then the files go back by hand from `updates/backup/`, and `updates/last.json` is deleted with them: while it says `failed`, each start tries again what is on its `left` list and no other ask is taken, a switch included.
- An npm install that takes over ten minutes is given up, but on Windows it may run on beside the next one.
- raw.githubusercontent.com can show the old zip for about five minutes after a push: the ask then fails on its hash; ask again with a new id.
- Cutting the internet for three starts in a row right after an update also puts the old files back. That is the safe side.
