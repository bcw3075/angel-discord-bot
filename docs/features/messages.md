---
feature: messages
files: [src/outbox.mjs, src/dm.mjs]
functions: []
dependsOn: [discord, setup]
since: 0.2.0
---
Messages outside a session: approved messages a Claude chat leaves in her outbox are sent once (a direct message or a channel post), and direct messages from a named contact are answered from that contact's notes file, with requests, bugs and unanswered questions saved for the owner.

## Decisions
- **She sends what the owner approved, nothing of her own** (the owner, 2026-11-23: "have you send people messages and updates for me"). A Claude chat linked to the owner's PC writes one small JSON file per message into `data/outbox/`; Angel only delivers it. Full automation is the goal, but the first messages to anyone are drafted with the owner and sent on her yes; the chat that writes the file is the one that asks.
- **Never sent twice** (Angel's choice): a file is moved into `sending/` before it is sent, so a second look can't take it; one still there at the start (she stopped mid-send) is filed as failed with a note to check Discord, never retried. Results go to `sent/` (where, when, the message id) or `failed/` (why). A file written in the last two seconds waits for the next look, as it may still be arriving.
- **Nobody is pinged** (`allowedMentions: { parse: [] }`): a mention in the text shows as a name only.
- **20 messages an hour at most** (Angel's choice): the rest wait in the outbox for the next hour, so a runaway chat can't flood anyone.
- **Contacts by name** (Angel's choice): `data/contacts.json` on the owner's PC maps a name to a user id, a Discord username or a channel id, so a chat in another project can write `{ "contact": "<name>" }` without knowing (or keeping) anyone's id. A username is looked up on the servers she shares with them by exact username (`members.search`, which needs no members intent). A username can change hands, so the first user id that writes with a contact's username is kept in `data/contact-ids.json`, and anyone else with that username later is not answered (review 10).
- **Answers only from the notes** (the owner, 2026-11-23: a contact can reply "with questions and have you answer him"): only a contact with a `notes` file in `data/notes/` is answered; anyone else gets nothing and costs nothing. She says so when the notes don't cover something and saves the question for the owner rather than guessing. A notes path outside `data/notes/` is refused.
- **Requests and bugs** (the owner, 2026-11-23): a request is thanked at once, told it is logged and that the owner will look it over, and told it will hear when it is accepted, being built and live; she may push back kindly, or show a way that already exists first. A reported bug is told it will be checked and fixed: bugs don't wait for the owner's approval (her rule). Both are saved in `data/inbox/` and sent to the owner by direct message.
- **The notes can be long** (the owner, 2026-11-23: "She needs to be able to answer any question" about what the notes describe; "index ... so ... she knows exactly what info to pull"): notes with the marker `<!-- angel: sections below -->` are split into a summary and one section per heading (levels 2 to 4). She gets the summary and an index of the sections in her cached instructions, and two tools, `search_notes` and `read_sections`, five rounds of lookups and 120,000 characters read in all for one reply; after that she is told to answer from what she has. Notes without the marker are given whole.
- **She knows what she has already told someone** (the owner, 2026-11-29, after Angel twice told a contact her notes "don't say outright that it's live" about a feature her own update to him had called live): every message the outbox sent to that contact (`data/outbox/sent/`, by its `contact` name in any capitals, or by the contact's user id) is given to her with each reply, newest first with its date and who it went to. Never by username alone (a username can change hands), and never one sent to the owner or a channel (review 13). The newest, up to 40,000 characters, are a second cached block after the notes, so a new message doesn't spoil the notes' cache; all of them are searchable with `search_notes`, at most four of them in one search so the docs aren't pushed out, and they are not in the index, for the same reason. She is told a message saying a thing is live wins over any line that says it isn't, unless the notes plainly say it was taken off or changed since, and that a doc's "not run live" or "not verified live" is about testing, not about whether it is on the site. Only that contact's own messages: one person's never reach another, except contacts named in `"alsoTold"` in contacts.json (for the owner's own test contact; never give a player a GM's names). Those are marked as sent to someone else, so she speaks of them as updates, not "I told you".
- **Cached for an hour** (`answerCacheTtl`, the owner's ask to use the cache): the notes and instructions are one cached block, so the first message of a conversation pays for them and the rest read them cheaply.
- **Short paragraphs and bullets** (the owner's request, made to her by direct message during a test): no run-on sentences, a bullet for any list.
- **Spending is capped**: each call's own cost is counted against the daily dollar cap (`maxDailyDollars`), also when a later call of the same reply fails (the Claude client is shared with the table's answers, so a difference of its total would count theirs too: review 10); 40 replies a day at most, one exchange at a time per person. Past the limit the owner is told once a day per contact.
- **A failed send says to look first** (review 10): an error that comes after Discord took the message looks the same as one before, so a file in `failed/` says to check Discord before sending it again. A message sent but not filed in `sent/` stays in `sending/` and is filed as failed, never resent, at the next start. Ids must be written as text: a JSON number past 2^53 has already lost digits and could name someone else.

## How it works
- A message file: `{ "to": "owner" | { "user": "<id>" } | { "channel": "<id>" } | { "contact": "<name>" }, "text": "..." }`, 2,000 characters at most. "owner" is whoever owns the bot in the Developer Portal (a team's owner too). A channel must be a text channel on a server she is in.
- `Outbox` (src/outbox.mjs) looks every 5 s; `send` is the bot's `sendOut`, passed in so tests stand in for Discord. `readMessage` checks a file; `resolveContact` turns a contact into a user, username or channel. At start the bot writes `data/places.json`: each server and the text channels she can post in, with ids.
- `DirectReplies` (src/dm.mjs): the bot hands it every direct message (`onMessage` without a guild; the DirectMessages intent and the Channel partial). `contactOf` finds the contact by id or username; the reply is one JSON object `{ reply, kind, forOwner }` (kind is answer, request, bug, unknown or chat), read by `readReply` (the last valid object, so a reply written twice or with words around it sends only the reply). Both sides go to `data/conversations/<name>.md` and `.json`; the last 8 exchanges are given with the next message.
- `toldMessages` and `toldBlock`: the messages already sent to a contact, and the block and sections made from them.
- `splitNotes`, `indexText`, `searchNotes` (every word, any capitals), `readSections` (90,000 characters at most), `NOTE_TOOLS`. After the last lookup the call is made with `tool_choice: { type: "none" }`; a tool choice is never forced.
- Settings: `outbox` and `directReplies` (both on by default; `false` turns each off), `answerCacheTtl`.

## Checks
- (ms-1) {unit} a message file names the owner, a user id, a channel id or a contact; anything else is refused (`test/outbox.test.mjs`).
- (ms-2) {unit} an approved message is sent once and filed in sent/ with where it went.
- (ms-3) {unit} a bad file or a refused send goes to failed/ with why and is not tried again.
- (ms-4) {unit} a file still arriving waits; other files are left alone.
- (ms-5) {unit} a file left in sending/ by a crash is filed as failed, never sent.
- (ms-6) {unit} past the hourly limit the rest wait.
- (ms-7) {unit} places lists each server's text channels she can post in.
- (ms-8) {unit} sendOut: the owner, a user, a text channel, with no pings; a voice channel is refused.
- (ms-9) {unit} a contact's name or username is resolved; an unknown one fails and is not sent.
- (ms-10) {unit} readReply takes the JSON asked for, a fenced or wrapped one, and the last of two (seen live) (`test/dm.test.mjs`).
- (ms-11) {unit} a contact's question is answered from the notes, counted, both sides kept, the conversation carried on.
- (ms-12) {unit} a request or a bug is thanked, saved in the inbox and sent to the owner.
- (ms-13) {unit} someone not a contact, or without notes, gets no answer and costs nothing; a notes path outside data/notes, a failed call or the limit gives a holding reply saved for the owner.
- (ms-14) {unit} two messages at once are answered in order.
- (ms-15) {unit} long notes split at the marker, searched and read by section; past the lookup limit no more tools.
- (ms-17) {unit} each call's own cost is counted, even when a later lookup fails; several reads in one round share one limit (review 10).
- (ms-18) {unit} a username contact is pinned to the first id; past the limit the owner hears once.
- (ms-19) {unit} ids as numbers are refused; a message sent but not filed is never resent; a failed send says to look in Discord.
- (ms-20) {unit} each exchange in `data/conversations/<contact>.json` keeps its own cost as `dollars` (the owner's log of these messages reads it; Rhea, 2026-11-24); one held after a failed call keeps what that call cost.
- (ms-21) {unit} the messages sent to a contact (by contact name in any capitals, or by user id) reach her instructions newest first, in their own cached block, with the "live" wording; another contact's, the owner's (even with the same username) and one sent by id to someone who once had the username never do; `alsoTold` adds the named contact's, marked as theirs.
- (ms-22) {unit} with nothing sent she has one block as before; a new sent message changes only the second block (the notes block and tools stay the same); every sent message is searchable and readable, the newest given whole up to the limit, at most four in one search.
- (ms-23) {live} her PC: the owner's test contact asks about a feature a sent update called live and Angel says it is live, citing the update.
- (ms-16) {live} her PC, 2026-11-23: the owner's direct message, a username lookup, an outbox message to a contact, and a contact's questions answered from indexed notes (search_notes then read_sections in the log).
- (ms-24) {unit} a direct reply cut off before the end of its JSON sends the words of its reply with a note that it was cut, or a short apology, never the raw JSON (code review CR-15, `test/dm.test.mjs`).
- (ms-25) {unit} an outbox message to a contact named by username goes to the person first pinned for it in `contact-ids.json` (pinned at the first send), never to a later holder of the username; a damaged pin file sends nothing (`readPins`, `pinContact`; `test/outbox.test.mjs`).
- (ms-26) {unit} a message filed in `sent` or `failed` never replaces an earlier one of the same name (the time is added), and the hourly limit counts the files sent in the last hour before a restart (code review CR-17, `test/outbox.test.mjs`).
- (ms-27) {unit} a damaged `contact-ids.json` answers no one by username and is left as it is for the owner (`test/dm.test.mjs`).

## Traps
- The device link can't delete or move files on the owner's PC, so dealt-with inbox files are listed in a file beside them instead of being moved (whoever deals with them keeps that list; the bot never reads it).
- A model asked for JSON may write prose around it, or the object twice with a correction between: `readReply` takes the last valid object (seen live, 2026-11-23).
