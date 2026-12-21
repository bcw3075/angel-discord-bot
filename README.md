# Angel: a rules helper in your Discord voice chat

Angel sits in your game's Discord voice channel, keeps a transcript of the session, and answers when someone talks to
her: "Angel, what's the ruling on this?" She looks the rule up on Archives of Nethys (Remaster first), says the answer
aloud in the voice channel and types it in your text channel with the page links. Typed questions work too.

She runs on your own Windows PC. She connects out to Discord, Claude, Deepgram and Archives of Nethys, and, only
for a table whose `table.json` names a game site, to that site; no port or tunnel is needed.

## What you need
- **Node.js 22.12 or newer** (https://nodejs.org, the LTS installer).
- **A Discord application** for the bot (free).
- **A Claude API key**, ideally in its own Console workspace with a monthly spending limit.
- **A Deepgram API key** (https://console.deepgram.com; new accounts get $200 of free credit). Deepgram does both the
  listening (speech to text) and Angel's voice.

## Install
1. Unzip this folder somewhere permanent that OneDrive doesn't sync, for example C:\AngelBot. (Not in Desktop or
   Documents if OneDrive backs them up: `config.json` will hold your keys.) To avoid Windows asking "Do you want to
   run this file?" later, first right-click the zip → Properties → tick **Unblock** → OK; if it asks anyway, choose
   Run.
2. Open a command window in that folder: in File Explorer click the address bar, type `cmd` and press Enter. Use this
   Command Prompt for every step below, not PowerShell or "Open in Terminal": PowerShell often refuses to run `npm`
   ("running scripts is disabled on this system").
3. Run `npm install`. (Or skip the typing: double-click **Install Angel.cmd**, which checks Node.js and runs steps 3, 5
   and 7 for you, telling you when to paste each key and when to open the invite link. Do step 4 when it asks for the
   Discord token, and put your table's files in first, step 6.)
4. **Discord:** https://discord.com/developers/applications → **New Application**, name it **Angel**.
   - **Bot** tab → **Reset Token** → copy the token (you'll paste it in step 5; it's a password, so keep it private).
   - Same tab, under **Privileged Gateway Intents**, switch on **Message Content Intent** and save. (It lets Angel
     see typed "Angel, ..." messages.)
5. Run `npm run setup` and paste the Discord token, the Claude key and the Deepgram key when asked (right-click
   pastes in Command Prompt). Nothing you paste shows on screen; after each paste setup shows its first few and last 4
   characters and its length, so you can see it arrived whole. If a paste looks wrong (two keys run together, a space), it isn't saved and setup asks again. Setup checks the token and prints an **invite link**:
   open it, pick your server and approve. Then run `npm run setup` once more, pressing Enter at each question to keep
   the keys: now that Angel is in your server, it saves it, so she answers only there.
6. Put your table's files beside `package.json` (examples are in `examples/`). Check the names: with file extensions
   hidden, a renamed text file is easily `house-rules.md.txt` (`npm run check` tells you if so):
   - `house-rules.md`: your house rules, in plain words. Angel reads them with every question. Players hear
     everything she says, so keep GM secrets out of it.
   - `keyterms.txt`: your campaign's names, one per line, so the transcriber spells them right.

   **More than one table** (another game, another server, or a table where she only listens): give each table its own
   folder in `tables\` instead, with a `table.json` saying which server and channels it serves, whether she answers
   there, and its own `house-rules.md`, `keyterms.txt` and `speakers.json`. `examples/tables/README.md` says how.
   Once `tables\` has a table, the files beside `package.json` move into the table that answers by themselves, and
   `guildId` isn't used.
7. Run `npm run check`. Every line should say OK (a NOTE is only for your information); a FAIL says what to do on
   the line under it. It also saves a sample of Angel's voice as data\check\angel-voice.wav.
8. Optional: double-click **Test Angel.cmd** to put about ninety test questions through her with your own keys (no Discord
   needed, five or six minutes, about a dollar and a half); the result is saved in the data\selftest folder.
9. Optional: double-click **Choose Voice.cmd**. It saves a sample of every one of Angel's 23 voices in the data\voices
   folder, opens it, and asks which you want (type its name, such as iris). Restart Angel to hear it.
10. Optional: `npm run ask -- "can I grapple with a shield in my hand?"` asks one question without Discord, so you can
   judge her answers and see what each costs.
11. Start Angel: double-click **Start Angel.cmd** (it restarts her if she ever crashes). To stop her, close the window,
    or press Ctrl+C once: she ends the session, posts the summary and the window closes (answer Y if Windows asks
    "Terminate batch job?"). To start her when you log in:
    Task Scheduler → Create Basic Task → "Angel" → **When I log on** → Start a program →
    "C:\AngelBot\Start Angel.cmd" (with the quotes), start in C:\AngelBot.

## At the table
- Join your voice channel, then type `/angel join` in the text channel where answers should go. Angel joins, starts a
  thread for the session (everything she posts goes there), tells everyone she's transcribing, and starts listening.
  With tables, the channel you type it in picks the table; where no table is set up she says so and doesn't join.
  `/angel join table:<name>` picks a table by its name instead, for a game that isn't this channel's usual one.
- At a table set to only listen (`"answers": false`) she says once in writing that she's listening and transcribing,
  and never speaks or answers; a question typed to her gets one line saying so.
- Ask her by name: **"Angel, ..."**. Or type `@Angel ...`, `Angel, ...` (with the comma) or `/angel ask`.
- She answers in voice and in the text channel. **"Angel, stop"** or `/angel stop` cuts her off.
- `/angel iam` sets the character name the transcript uses for you. `/angel optout` stops her transcribing your
  voice (run it again to undo). `/angel status` shows what this session has cost so far.
- Only the GM (the table's `speakers.json`, or whoever may manage the server) or the bot's owner can start and end a session, or ask a typed question when no session is running. During a session everyone at the table can ask and say "Angel, stop".
- `/angel rejoin` (a test, only for whoever typed `/angel join`, the GM or the owner) makes her leave and rejoin the voice channel, to
  see that her rejoin works. She says so in the session's thread; a few seconds of talk may be missing.
- `/angel leave` ends the session. She also leaves on her own a minute after the voice channel empties, and posts a
  short summary with the cost.

## Where things are kept
- `config.json`: your keys and settings (written by setup). Never share it. If other people have their own accounts on
  this PC, keep the folder inside your user folder (for example C:\Users\<you>\AngelBot) so they can't read it.
- data\sessions\<date>\transcript.md (with tables, data\sessions\<table>\<date>\transcript.md): each session's
  transcript, text only. No audio is ever saved.
- data\angel.log: what Angel did, with the keys blanked out.
- data\spend.json: what today has cost so far, so the daily cap holds across restarts and crashes.
- `speakers.json` (with tables, one in each table's folder): character names from `/angel iam`, and who is the GM.
  You can edit it by hand. Without an entry, whoever can manage the Discord server counts as the GM.
- `secrets\`: keys read from files of their own, such as a game site's key. Keep it with `config.json`; never share it.
- data\optout.json: who used `/angel optout`. data\aon-cache.json: the Archives of Nethys pages she has looked up,
  kept a week to save time. data\selftest and data\voices: the reports of Test Angel.cmd and the samples of Choose Voice.cmd.
- data\outbox\ (with sending\, sent\ and failed\), data\contacts.json, data\contact-ids.json, data\notes\ and
  data\conversations\: messages you approved for her to send, who she may write to, and her direct-message
  conversations (see "Messages" in docs/features/messages.md). data\places.json lists where she can post.
- Nothing here is ever deleted by Angel: transcripts, conversations and angel.log are kept until you delete them.
  To remove one person's lines, delete or edit them in the session's transcript.md and transcript.jsonl.

## Settings in config.json
Change them with Notepad, then restart Angel. `true`, `false` and amounts go without quote marks, but `guildId`
keeps its quote marks (it's too long a number for JSON without them). `npm run check` tells you if a setting can't
be read. The most useful:
- `ttsVoice`: Angel's voice (`npm run voices` to hear them).
- `speak`: `false` makes her type only.
- `ackPhrase`: what she says at once while looking something up (`""` for nothing).
- `maxSessionDollars`: she stops listening and answering for the rest of a session past this (default 5).
- `maxDailyDollars`: the same for the whole day, everything included (default 10).
- `guildId`: the server she answers in, saved by setup when she's in exactly one (step 5). Empty means every server
  she's in. Not used once there are tables (each `table.json` names its server).
- `answerModel`: `claude-sonnet-5-6` by default; `claude-opus-5-6` is slower and costs about twice as much. This one
  isn't in the file until you add it: a new line such as `"answerModel": "claude-opus-5-6",` after the first `{`.
- `speakAsWritten`: she starts speaking as soon as her first sentence is written, while she finishes the rest
  (default true; false makes her wait for the whole answer, as before 0.1.2).
- `replyWindowMs`: how long after she stops talking the person she answered can reply without saying her name (default 60000, a minute).
- `sessionThread`: `false` makes her post in the channel itself instead of one thread per session.
- `memoryMinutes`: how much of the conversation she's given with a question (default 15).
- `answerCacheTtl`: how long Claude keeps her instructions and your house rules ready between questions: `"1h"`
  (default, cheapest when questions come more than 5 minutes apart) or `"5m"`.
- `saveTranscript`: `false` stops her writing the transcript file (she still remembers the conversation while the
  session runs). Handy if another bot, such as Archivist, already keeps your session record.
- `outbox`: `false` stops her sending the messages put in data\outbox (see Where things are kept).
- `directReplies`: `false` stops her answering direct messages from the contacts in data\contacts.json.
- `newerModels`: `false` stops her telling the owner by direct message, once, when a newer Claude model is out than the
  ones she uses. She never switches by herself.
- `hearingCheckMs`: how often she checks she can still hear the table (default 15000); `sharedHoldMs`: how long "This
  is <name>" on a shared account names that voice (default 20000).

When a session ends, `transcript.md` is tidied for reading: short "yeah"s and "mhmm"s are left out and one person's
sentence cut into pieces is joined back up. `transcript.jsonl` beside it keeps every piece as heard.
`npm run tidy -- data\sessions\<table>\<session folder>` tidies an older session's `transcript.md` the same way.

## Updating
Unzip the new version over the folder, keeping `config.json`, `secrets\`, `data\`, `tables\`, `house-rules.md`,
`keyterms.txt` and `speakers.json` (the zip holds none of them, so nothing of yours is overwritten). Run `npm install`, then restart
Angel. The models and prices come with each version, unless you've put your own in `config.json`.

## Costs
About $2 for a four-hour session: listening is about 35 cents an hour of talk, each answer about 2 to 3 cents on
Sonnet, and her spoken answers a cent or two each. `/angel status` shows the running total.

## Privacy
Angel tells the table when she starts transcribing. Tell your players before the first session, and anyone can opt
out with `/angel optout`. Audio goes to Deepgram to be turned into text and is not kept by Angel; questions and
the recent conversation go to Claude. Transcripts are kept on this PC. Two things leave it besides:
- At a table whose `table.json` names a game site, the text of each line said at the table (never Angel's own, never
  an opted-out voice) is sent to that site as it is heard, so the site can pick up names; the end of the session is
  sent too. Typed table chat in the session's channel is part of the transcript and is sent as well.
- Direct messages with her (from the contacts you list) go to Claude to be answered, like questions do.
`/angel optout` stops her transcribing your voice; what you type in the session's channel is still kept.
