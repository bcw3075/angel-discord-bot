---
feature: newer-models
files: [src/newer.mjs]
functions: []
dependsOn: [discord, setup]
since: 0.2.4
---
A few times a day Angel looks whether a newer Claude model is out than the ones she uses, and tells her owner once by direct message. She never switches by herself.

## Decisions
- **Tell, don't switch** (the owner, 2026-12-21, answering "Should the bridge and Angel bot tell you when a newer model is out?": "Yes, tell me and I'll decide"). The model list has no prices, and a new model can answer differently or refuse an old setting, so a switch is a release: price checked, `config.mjs` changed, self-test run.
- **Same line only** (Angel's choice): the list's own `line` (sonnet, haiku, opus, fable) decides, never the id's wording, and the newest active model of that line with a later release date is named. One the list calls deprecated is never named.
- **Once per model** (Angel's choice): `data/models-told.json` keeps what was told, written only after the message was sent. A failed message or an unreadable list is tried again ten minutes later and logged once.
- **Not during a session** (Angel's choice): it waits until no one is joined, so a game is never interrupted.
- **Said when it can't tell**: a model the list doesn't place (gone, no line, no date) is logged, not counted as up to date.

## Contract
- `listModels` reads `GET /v1/models` (free) with `anthropic-version: 2026-10-21`; its errors never hold the key. `newerModels(list, ids)` gives `{ newer, unknown }`. `ModelWatch` runs them on a minute timer (six hours between looks).
- `newerModels: false` in `config.json` turns it off. `node src/check.mjs --models` prints what is newer now, and with ids after it (`--models claude-sonnet-5-5`) what would be newer than those; it tells nobody.
- The same file is in `foundry-claude-bridge`: change both.

## Checks
- (nm-1) {unit} the newest active model of the same line is named; another line, an older one and a retiring one are not.
- (nm-2) {unit} an id without its date is found; one the list doesn't place is unknown.
- (nm-3) {unit} told once, also after a restart, and again only for the next model.
- (nm-4) {unit} a telling that fails isn't counted as told and is tried again.
- (nm-5) {unit} nothing is looked up or told while a session runs.
- (nm-6) {unit} a refused or unreachable list is logged once, without the key.
- (nm-7) {unit} a file that can't be written doesn't repeat the message in the same run.
- (nm-8) {unit} the words name each model, what is in use and who switches.
- (nm-9) {unit} at login she starts looking and tells her owner by direct message; off with `newerModels: false`.
- (nm-10) {live} her PC: `--models` says nothing newer is out, and `--models claude-sonnet-5-5` names Sonnet 5.6.

## Traps
- The list's `created_at` can be 1970 when a release date is unknown: treated as unknown, not as old.
