---
feature: quick
files: [src/quick.mjs, tools/quicktime.mjs, tools/quicktry.mjs, tools/feedtry.mjs]
functions: []
dependsOn: [livefeed, voice, session, transcript, wake]
since: 0.2.4
---
Somebody says her name and two or three seconds later her answer is on the page: one short reply by the API, with the owner's Claude chat behind it for everything that needs looking up or doing.

## Decisions
- The owner's goal (2027-01-01): a real conversation, 2 to 3 seconds from the last word to her first. The chat alone took 8 to 10.
- Two halves. The quick half talks (banter, thanks, a good roll). Rules, the fight, the campaign and anything to be done get one sentence that she is on it, and the mark `[on it]` wakes the chat. It never gives a rule from its head.
- It starts at a short pause (`quickLullMs`, 300 ms) instead of the long one that ends a piece (900 ms), but says nothing until the piece has ended unchanged. So a speaker who only took a breath is never answered halfway, and no wait is added: the answer takes longer than the 600 ms between the two.
- Opus 5.6 at low effort. Timed on the owner's PC, six questions each, first sentence middle and slowest: Haiku 5.5 433 and 483 ms, Sonnet 5.6 892 and 1,049, Opus 5.6 981 and 1,107. Haiku mixed up who did what. The whole reply comes within 50 ms of its first sentence, so it isn't streamed.
- Off unless `data/livefeed.json` has `"quick": true` beside `"on": true`. While it is on, her spoken question path (check, lookup, spoken answer) doesn't run at that table, so nobody is answered twice; typed questions are answered as before.
- Everything she says is read by players, so the quick half is given only the table's own words: no house rules, notes or names of hidden things.
- Its own limit (`quickMaxDollars`, $3 a session), and a dollar kept free under the session's cap, since past that cap she stops listening too. Past either, lines go to the chat unmarked.

## How it works
- `gather` calls back at each pause; `VoiceLink` emits "lull"; `Session.onLull` decodes the piece so far with a decoder of its own, transcribes it, and if it is for her (`Quick.wants`: her name, or the one she answered in the last 20 s) begins the answer. At most 4 such hearings a piece, three at once, none past 15 s, none for an account people share; decoded one after another with a short gap, so people pausing together don't hold up the others' sound.
- When the piece ends with the same number of packets, `hearOnly` takes those words and that answer: nothing is heard or paid twice. Otherwise both are thrown away and the whole piece gets its own. A side hearing that takes over 4 s gets a second one beside it: the first to bring words is used and only that one may begin an answer; nothing is bought then for a session that ended, somebody who opted out, or past a cap.
- One speaker's lines are written in the order said: each waits for the one before, a piece that came to nothing included. "Angel, stop" doesn't wait. At the session's end, lines already heard are written whatever they wait for.
- A speech cut at 30 s whose cut part called the chat is the chat's to its end (`cutTalk`).
- Her reply is posted in the session's thread in Discord, and the bridge can also write it on the owner's live journal (its `tableShow`).
- The line goes to the bridge marked `quick`; her reply goes with `re` (the line's number) and `handed` when the chat must act. `[not me]` sends `skip`. When nothing comes back the bridge wakes the chat for the line after 5 s by itself, so a failure here is never silence.
- The log says how long each took from the last word, and a line of totals at the end.

## Checks
- (qk-1) {unit} her names as said and transcribed (`test/quick.test.mjs`).
- (qk-2) {unit} marks read, never shown (`test/quick.test.mjs`).
- (qk-3) {unit} one call a pause, none after the end (`test/quick.test.mjs`).
- (qk-4) {unit} begun early, said once, paid once; the old path doesn't run (`test/quick.test.mjs`).
- (qk-5) {unit} a speaker who goes on (`test/quick.test.mjs`).
- (qk-6) {unit} a piece that ends before its side hearing is back (`test/quick.test.mjs`).
- (qk-7) {unit} talk not for her; a piece with no pause heard (`test/quick.test.mjs`).
- (qk-8) {unit} going on without her name (`test/quick.test.mjs`).
- (qk-9) {unit} failures lose no line (`test/quick.test.mjs`).
- (qk-10) {unit} both limits (`test/quick.test.mjs`).
- (qk-11) {unit} the limits on side hearings (`test/quick.test.mjs`).
- (qk-12) {unit} the marks on the wire (`test/quick.test.mjs`).
- (qk-13) {unit} one try, cached prompt, a refused or cut-off reply isn't said (`test/quick.test.mjs`).
- (qk-14) {unit} "Angel, stop" cuts her off and gets no quick answer (`test/quick.test.mjs`).
- (qk-15) {unit} a call still out at the end is waited for and counted (`test/quick.test.mjs`).
- (qk-16) {unit} one line the bridge refuses doesn't hold up the last ones (`test/quick.test.mjs`).
- (qk-17) {unit} a speech cut at 30 s is never answered in the middle (`test/quick.test.mjs`).
- (qk-18) {unit} one speaker's lines stay in order, others aren't held up (`test/quick.test.mjs`).
- (qk-19) {unit} quiet pieces count as tries; three side hearings at once (`test/quick.test.mjs`).
- (qk-20) {unit} opting out in the middle starts no answer (`test/quick.test.mjs`).
- (qk-21) {unit} calls at once stay inside the limit (`test/quick.test.mjs`).
- (qk-22) {unit} a hanging side hearing: nothing heard is lost, one answer (`test/quick.test.mjs`).
- (qk-23) {unit} nothing bought after leave, opt-out or the cap (`test/quick.test.mjs`).
- (qk-24) {unit} a failed or short piece keeps the order (`test/quick.test.mjs`).
- (qk-25) {unit} heard lines kept at the end (`test/quick.test.mjs`).
- (qk-26) {unit} a stop behind a slow piece (`test/quick.test.mjs`).
- (qk-27) {unit} going on without her name counts from when they spoke (`test/quick.test.mjs`).
- (qk-28) {unit} a long speech has one answerer (`test/quick.test.mjs`).
- (qk-29) {unit} decoding leaves room for the others' sound (`test/quick.test.mjs`).
- (qk-30) {unit} late costs booked at a shutdown (`test/bot.test.mjs`).
- (qk-32) {unit} the losing hearing changes nothing, its cost counts (`test/quick.test.mjs`).
- (qk-33) {unit} a shared account's stop; no follow-up to an answer not yet given; opt-out while waiting (`test/quick.test.mjs`).
- (qk-34) {unit} a long speech with pauses (`test/quick.test.mjs`).
- (qk-31) {live} a practice at a real table: the time from the last word to the page, whether pauses are caught with real microphones, and whether she hands over what she should.

## Traps
- A table told she won't answer (`answers: false`) never gets quick answers, whatever data/livefeed.json says.
- People fishing for secrets got a playful "nice try" in the first real check; she now keeps a straight face there, since a tease can read as a hint. `tools/quicktry.mjs` reads what she says to such lines.

## Open items
- A reply Discord refuses to post is only logged; the bridge still counts the line as answered (the owner's live journal shows it all the same).
- Words still being transcribed when the session ends, or said in its last second, are lost, as before quick answers.
- The first half of a speech over 30 s calls the chat before the speaker is done; the chat should wait for the rest.
- An open microphone that never pauses gives no lull: the answer then begins at the piece's end, about a second later.
- With nobody listening in the chat, a handed-over question gets only "on it".
