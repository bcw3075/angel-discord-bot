/* The Discord side with stand-ins: the /angel commands, typed questions, table chat and leaving an empty channel.
   No Discord login: the bot's handlers are called with objects shaped like discord.js's. */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { EventEmitter } from "node:events";
import { AngelBot, threadName } from "../src/bot.mjs";
import { DEFAULTS } from "../src/config.mjs";
import { sleep } from "./helpers.mjs";

const quiet = { info() {}, warn() {}, error() {}, debug() {} };

class FakeVoiceLink extends EventEmitter {
  static made = [];
  constructor(opts) { super(); this.opts = opts; this.ignored = []; this.left = false; FakeVoiceLink.made.push(this); }
  async join() { if (this.opts.channel.failJoin) throw new Error("Couldn't connect to the voice channel within 30 seconds."); }
  speak(clips, { onStart } = {}) { onStart?.(); return Promise.resolve(); }
  stopSpeaking() { this.stopped = true; }
  inEchoWindow() { return false; }
  ignore(id) { this.ignored.push(id); }
  leave() { this.left = true; }
}

function world() {
  const sent = [];
  const textChannel = { id: "tc1", send: async m => { const msg = { content: m.content ?? m, edit: async t => { msg.content = t; } }; sent.push(msg); return msg; } };
  const members = new Map([
    ["gm", { displayName: "Dana", user: { bot: false }, permissions: { has: () => true } }],
    ["p1", { displayName: "Sam", user: { bot: false }, permissions: { has: () => false } }],
    ["p2", { displayName: "Lee", user: { bot: false }, permissions: { has: () => false } }],
    ["botty", { displayName: "Music", user: { bot: true }, permissions: { has: () => false } }],
  ]);
  const voiceMembers = new Map([["gm", members.get("gm")], ["p1", members.get("p1")]]);
  const guild = { id: "g1", name: "Table", ownerId: "gm", members: { cache: members }, voiceAdapterCreator: () => ({}), channels: { cache: new Map() } };
  const vc = { id: "vc1", name: "Game Night", guild, members: { filter: f => ({ size: [...voiceMembers.values()].filter(f).length }) } };
  guild.channels.cache.set("vc1", vc);
  return { sent, textChannel, guild, vc, voiceMembers };
}

/* starting and ending a session is the GM's or the owner's (ABS-5, 0.2.3): the made-up GM does it unless a test says who */
const CONTROL_SUBS = new Set(["join", "leave"]);
function interaction(w, sub, { user = CONTROL_SUBS.has(sub) ? "gm" : "p1", strings = {}, inVoice = true } = {}) {
  const i = {
    replies: [], edits: [], deferred: false,
    isChatInputCommand: () => true, commandName: "angel",
    options: { getSubcommand: () => sub, getString: k => strings[k] },
    guildId: "g1", guild: w.guild, channel: w.textChannel, channelId: "tc1",
    user: { id: user }, member: { voice: { channel: inVoice ? w.vc : null } },
    reply: async r => { i.replies.push(r); },
    deferReply: async () => { i.deferred = true; },
    editReply: async t => { i.edits.push(typeof t === "string" ? t : t.content); if (typeof t === "object") i.lastEditOptions = t; },
  };
  return i;
}

function makeBot(extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "angel-b-"));
  const answers = [];
  const services = {
    keytermCount: 1,
    stt: async () => ({ text: "", seconds: 0 }),
    tts: async () => [],
    gate: async () => ({ toAngel: false }),
    hold: async () => ({ kind: "none" }),
    readyLine: async () => ({ text: "Ready." }),
    answer: async q => { answers.push(q); return { say: `Answer: ${q.question}`, sources: [], dollars: 0.01 }; },
  };
  const bot = new AngelBot({ cfg: { ...DEFAULTS, ackPhrase: "", ...extra }, log: quiet, services, dataDir: dir, speakersFile: path.join(dir, "speakers.json"), VoiceLinkClass: FakeVoiceLink });
  /* the bot is owned by the made-up server's owner, so its costs are posted as before (2026-11-28) */
  bot.client = { user: { id: "angel1" }, destroy() {}, application: { fetch: async () => ({ owner: { id: "gm", send: async () => ({}) } }) } };
  return { bot, answers, dir };
}

test("/angel join from a voice channel starts a session and tells the table she's transcribing", async () => {
  const w = world(), { bot, dir } = makeBot();
  const i = interaction(w, "join");
  await bot.onInteraction(i);
  assert.equal(i.deferred, true);
  assert.match(i.edits[0], /I'm in \*\*Game Night\*\*, listening and transcribing/);
  assert.match(i.edits[0], /\/angel optout/);
  assert.ok(bot.sessions.has("g1"));
  const v = FakeVoiceLink.made.at(-1);
  assert.equal(v.opts.shouldListen("p1"), true);
  assert.equal(v.opts.shouldListen("botty"), false, "other bots are not transcribed");
  /* (dc-12) who counts for a busy table: people, not other bots */
  assert.equal(v.opts.isPerson("p1"), true);
  assert.equal(v.opts.isPerson("botty"), false, "another bot talking isn't the table being busy");
  assert.equal(bot.sessions.get("g1").session.hold, bot.services.hold, "the session gets the check while she waits");
  assert.equal(bot.sessions.get("g1").session.readyLine, bot.services.readyLine, "and her 'I'm ready' writer");
  assert.ok(fs.existsSync(path.join(dir, "sessions")), "the session's transcript folder is made");
  const again = interaction(w, "join");
  await bot.onInteraction(again);
  assert.match(again.replies[0].content, /already listening/);
});

test("a session gets its own thread: the notice, typed answers and the summary go there, not in the channel (Rhea, 2026-11-14)", async () => {
  const w = world(), { bot } = makeBot();
  const inThread = [];
  w.textChannel.threads = { create: async o => ({ id: "th1", name: o.name, toString: () => "<#th1>", send: async m => { const msg = { content: m.content ?? m, edit: async t => { msg.content = t; } }; inThread.push(msg); return msg; } }) };
  const i = interaction(w, "join");
  await bot.onInteraction(i);
  assert.match(i.edits[0], /Everything for this session is in <#th1>/);
  assert.match(threadName(Date.UTC(2026, 10, 14, 18)), /^Angel · Sat, Nov 14$/);
  assert.match(inThread[0].content, /listening and transcribing/, "the notice is in the thread");
  assert.equal(bot.sessions.get("g1").thread.name, threadName(Date.now()));
  // typed in the channel: answered in the thread, nothing replied in the channel
  const replies = [];
  const reacted = [];
  await bot.onMessage({ author: { id: "p1", bot: false }, guild: w.guild, channelId: "tc1", content: "Angel, flanking?", react: async e => { reacted.push(e); }, reply: async r => { replies.push(r); return { edit: async () => {} }; } });
  await bot.sessions.get("g1").session.answering;
  assert.equal(replies.length, 0, "no reply in the channel");
  assert.deepEqual(reacted, ["🧵"], "a thread mark on the question instead");
  assert.ok(inThread.some(m => /flanking/.test(m.content)), "the answer is in the thread");
  await bot.end("g1", "test");
  assert.match(inThread.at(-1).content, /\$/, "the summary is in the thread");
  assert.equal(w.sent.length, 0, "nothing at all in the channel");
});

test("a thread she can't post in, or that takes too long, falls back to the channel; a failure after joining leaves voice", async () => {
  let w = world(), { bot } = makeBot();
  w.textChannel.threads = { create: async () => ({ id: "th1", send: async () => { throw new Error("Missing Permissions"); } }) };
  let i = interaction(w, "join");
  await bot.onInteraction(i);
  assert.match(i.edits[0], /listening and transcribing/, "the notice in the reply, not a pointer to an empty thread");
  assert.equal(bot.sessions.get("g1").thread, null);
  await bot.end("g1", "test");
  assert.match(w.sent.at(-1).content, /\$/, "the summary in the channel");
  ({ bot } = makeBot()); w = world();
  w.textChannel.permissionsFor = () => ({ has: () => false });
  w.guild.members.me = {};
  w.textChannel.guild = w.guild;
  let created = 0;
  w.textChannel.threads = { create: async () => { created++; return {}; } };
  i = interaction(w, "join");
  await bot.onInteraction(i);
  assert.equal(created, 0, "no thread without the permissions to use it");
  await bot.end("g1", "test");
  ({ bot } = makeBot()); w = world();
  bot.knowOwner = async () => { throw new Error("boom"); };
  i = interaction(w, "join");
  await bot.onInteraction(i);
  assert.match(i.edits.at(-1), /couldn't start the session\. The reason is in my log/);
  assert.equal(bot.sessions.has("g1"), false);
  assert.equal(FakeVoiceLink.made.at(-1).left, true, "voice is left");
});

test("with no thread permission she posts in the channel as before", async () => {
  const w = world(), { bot } = makeBot();
  w.textChannel.threads = { create: async () => { throw new Error("Missing Permissions"); } };
  const i = interaction(w, "join");
  await bot.onInteraction(i);
  assert.match(i.edits[0], /listening and transcribing/, "the full notice in the reply");
  assert.equal(bot.sessions.get("g1").thread, null);
  await bot.end("g1", "test");
});

test("with saveTranscript off, no transcript folder is written (the conversation is still kept in memory)", async () => {
  const w = world(), { bot, dir } = makeBot({ saveTranscript: false });
  await bot.onInteraction(interaction(w, "join"));
  assert.ok(bot.sessions.has("g1"));
  assert.equal(fs.existsSync(path.join(dir, "sessions")), false);
  bot.sessions.get("g1").session.transcript.add({ speaker: "Mira", text: "still remembered" });
  assert.equal(bot.sessions.get("g1").session.transcript.lines.length, 1);
});

test("/angel join without being in voice, or when the voice join fails, says why", async () => {
  const w = world(), { bot } = makeBot();
  const i = interaction(w, "join", { inVoice: false });
  await bot.onInteraction(i);
  assert.match(i.replies[0].content, /Join a voice channel first/);
  w.vc.failJoin = true;
  const j = interaction(w, "join");
  await bot.onInteraction(j);
  assert.match(j.edits[0], /Couldn't connect/);
  assert.equal(bot.sessions.has("g1"), false);
});

test("/angel ask is answered in the reply, with or without a session; the GM is labelled", async () => {
  const w = world(), { bot, answers } = makeBot();
  const i = interaction(w, "ask", { user: "gm", strings: { question: "what's flanking?" } });
  await bot.onInteraction(i);
  assert.equal(answers[0].question, "what's flanking?");
  assert.equal(answers[0].gmName, "Dana", "the server owner is the GM when speakers.json names none");
  assert.match(i.edits.at(-1), /^\*\*Dana asked:\*\* what's flanking\?\nAnswer: what's flanking\?/);
  assert.deepEqual(i.lastEditOptions.allowedMentions, { parse: [], repliedUser: false }, "an echoed question can't ping anyone");
  await bot.onInteraction(interaction(w, "join"));
  const j = interaction(w, "ask", { strings: { question: "and off-guard?" } });
  await bot.onInteraction(j);
  await bot.sessions.get("g1").session.answering;
  assert.match(j.edits.at(-1), /Sam asked:\*\* and off-guard\?/);
  assert.equal(bot.sessions.get("g1").session.transcript.lines[0].role, "player");
});

test("/angel iam names a player's character; /angel optout stops and restarts their transcription", async () => {
  const w = world(), { bot } = makeBot();
  await bot.onInteraction(interaction(w, "join"));
  const iam = interaction(w, "iam", { strings: { name: "Mira" } });
  await bot.onInteraction(iam);
  assert.match(iam.replies[0].content, /I'll call you Mira/);
  assert.deepEqual(bot.speakerOf(w.guild, "p1"), { name: "Mira", role: "player" });
  const out = interaction(w, "optout");
  await bot.onInteraction(out);
  assert.match(out.replies[0].content, /won't transcribe your voice/);
  assert.deepEqual(FakeVoiceLink.made.at(-1).ignored, ["p1"]);
  assert.equal(FakeVoiceLink.made.at(-1).opts.shouldListen("p1"), false);
  assert.equal(FakeVoiceLink.made.at(-1).opts.isPerson("p1"), true, "(dc-12) a player who opted out still counts as talking");
  const back = interaction(w, "optout");
  await bot.onInteraction(back);
  assert.match(back.replies[0].content, /transcribe your voice again/);
  assert.equal(FakeVoiceLink.made.at(-1).opts.shouldListen("p1"), true);
});

test("/angel status, stop and leave", async () => {
  const w = world(), { bot } = makeBot();
  const none = interaction(w, "status");
  await bot.onInteraction(none);
  assert.match(none.replies[0].content, /not listening anywhere/);
  await bot.onInteraction(interaction(w, "join"));
  const st = interaction(w, "status");
  await bot.onInteraction(st);
  assert.match(st.replies[0].content, /Listening in <#vc1> for 0 min/);
  const stop = interaction(w, "stop");
  await bot.onInteraction(stop);
  assert.equal(FakeVoiceLink.made.at(-1).stopped, true);
  const leave = interaction(w, "leave");
  await bot.onInteraction(leave);
  assert.equal(bot.sessions.has("g1"), false);
  assert.equal(FakeVoiceLink.made.at(-1).left, true);
  assert.match(w.sent.at(-1).content, /Session over:/);
});

test('typed "Angel, ..." is answered; ordinary chat in the session channel joins the transcript', async () => {
  const w = world(), { bot, answers } = makeBot();
  const replies = [];
  const msg = (content, channelId = "tc1", author = "p1") => ({ author: { id: author, bot: false }, guild: w.guild, channelId, content, reply: async r => { const m = { content: r.content, edit: async t => { m.content = t; } }; replies.push(m); return m; } });
  /* with no session, only the GM or the owner is answered (ABS-5, 0.2.3) */
  await bot.onMessage(msg("Angel, can I Step twice?", "tc1", "gm"));
  assert.equal(answers[0].question, "can I Step twice?");
  assert.match(replies[0].content, /Answer: can I Step twice\?/);
  await bot.onInteraction(interaction(w, "join"));
  await bot.onMessage(msg("brb getting snacks"));
  await bot.onMessage(msg("not the session channel", "other"));
  await bot.onMessage({ ...msg("<@angel1> hi"), author: { id: "bot2", bot: true } });
  const lines = bot.sessions.get("g1").session.transcript.lines;
  assert.deepEqual(lines.map(l => [l.text, l.kind]), [["brb getting snacks", "text"]]);
});

test("she leaves on her own when the voice channel empties, and comes back to nothing if removed", async () => {
  const w = world(), { bot } = makeBot({ leaveWhenEmptySeconds: 0.02 });
  await bot.onInteraction(interaction(w, "join"));
  w.voiceMembers.clear();
  bot.onVoiceState({}, { guild: w.guild, id: "p1", channelId: null });
  await sleep(60);
  assert.equal(bot.sessions.has("g1"), false);
  await bot.onInteraction(interaction(w, "join"));
  bot.onVoiceState({}, { guild: w.guild, id: "angel1", channelId: null });
  await sleep(5);
  assert.equal(bot.sessions.has("g1"), false, "Angel disconnected by someone ends the session");
});

test('a typed "Angel, stop" stops her and is not answered', async () => {
  const w = world(), { bot, answers } = makeBot();
  await bot.onInteraction(interaction(w, "join"));
  const replies = [];
  await bot.onMessage({ author: { id: "p1", bot: false }, guild: w.guild, channelId: "tc1", content: "Angel, stop", reply: async r => replies.push(r) });
  assert.equal(FakeVoiceLink.made.at(-1).stopped, true);
  assert.equal(answers.length, 0);
  assert.equal(replies.length, 0);
});

test("with guildId set, other servers get nothing (every answer costs money)", async () => {
  const w = world(), { bot, answers } = makeBot({ guildId: "home" });
  const i = interaction(w, "ask", { strings: { question: "q" } });
  await bot.onInteraction(i);
  assert.match(i.replies[0].content, /No table is set up for this server/);
  await bot.onMessage({ author: { id: "p1", bot: false }, guild: w.guild, channelId: "tc1", content: "Angel, flanking?", reply: async () => {} });
  assert.equal(answers.length, 0);
});

test("two /angel join at once make one session", async () => {
  const w = world(), { bot } = makeBot();
  const a = interaction(w, "join"), b = interaction(w, "join");
  const before = FakeVoiceLink.made.length;
  await Promise.all([bot.onInteraction(a), bot.onInteraction(b)]);
  assert.equal(FakeVoiceLink.made.length - before, 1);
  assert.match(b.replies[0].content, /already on my way in/);
});

test("up-18: with an update just written and the restart a moment away, no session starts", async () => {
  const w = world(), { bot } = makeBot(); bot.updating = true;
  const i = interaction(w, "join"); await bot.onInteraction(i);
  assert.match(i.replies[0].content, /putting in an update/); assert.equal(bot.joining.size + bot.sessions.size, 0);
});

test("a broken speakers.json is never written over by /angel iam", async () => {
  const w = world(), { bot } = makeBot();
  fs.writeFileSync(bot.speakersFile, '{ "gm": { "name": "Dana", "role": "GM" }, typo');
  const i = interaction(w, "iam", { strings: { name: "Mira" } });
  await bot.onInteraction(i);
  assert.match(i.replies[0].content, /has a mistake in it/);
  assert.match(fs.readFileSync(bot.speakersFile, "utf8"), /typo/, "left as it was");
  const named = interaction(w, "iam", { user: "p1", strings: { name: "Mira (GM)" } });
  fs.unlinkSync(bot.speakersFile);
  await bot.onInteraction(named);
  assert.equal(bot.speakerOf(w.guild, "p1").name, "Mira GM", "brackets are dropped, so nobody can label themselves GM");
});

test("the daily cap: typed questions outside a session are refused past it, and what they cost is kept for the day", async () => {
  const w = world(), { bot, answers } = makeBot({ maxDailyDollars: 0.015 });
  const ask = q => { const i = interaction(w, "ask", { user: "gm", strings: { question: q } }); return bot.onInteraction(i).then(() => i); };
  await ask("one");
  const second = await ask("two");
  assert.equal(answers.length, 2, "the first two fit (0.01 each, the cap is checked before)");
  const third = await ask("three");
  assert.equal(answers.length, 2);
  assert.match(third.edits.at(-1), /today's spending cap/);
  assert.ok(Math.abs(bot.spentToday() - 0.02) < 1e-9);
  assert.equal(JSON.parse(fs.readFileSync(bot.spendFile, "utf8")).dollars.toFixed(2), "0.02", "kept across restarts");
  const join = interaction(w, "join");
  await bot.onInteraction(join);
  assert.match(join.replies[0].content, /today's spending cap/);
  void second;
});

test("Discord's refusal of the Message Content intent is recognised by its real error", async () => {
  const { isIntentRefusal } = await import("../src/bot.mjs");
  /* client.login rejects with the error @discordjs/ws emits for close code 4014 (read in @discordjs/ws 2.x) */
  assert.equal(isIntentRefusal(new Error("Used disallowed intents")), true);
  const { DiscordjsError, DiscordjsErrorCodes } = await import("discord.js");
  assert.equal(isIntentRefusal(new DiscordjsError(DiscordjsErrorCodes.DisallowedIntents)), true, "discord.js's own code, should a version use it");
  assert.equal(isIntentRefusal(new Error("An invalid token was provided.")), false);
  assert.equal(isIntentRefusal(new Error("Used invalid intents")), false, "a bad intents number is a real fault");
});

test('"@Angel stop" stops her like "Angel, stop", and is not answered', async () => {
  const w = world(), { bot, answers } = makeBot();
  await bot.onInteraction(interaction(w, "join"));
  await bot.onMessage({ author: { id: "p1", bot: false }, guild: w.guild, channelId: "tc1", content: "<@angel1> stop", reply: async () => {} });
  assert.equal(FakeVoiceLink.made.at(-1).stopped, true);
  assert.equal(answers.length, 0);
});

test("a session's running cost is written every minute and still counts for the day after a crash", async () => {
  const w = world(), { bot, dir } = makeBot();
  await bot.onInteraction(interaction(w, "join"));
  const session = bot.sessions.get("g1").session;
  session.costs.claude += 0.03;
  bot.bookLive();
  assert.ok(Math.abs(JSON.parse(fs.readFileSync(bot.spendFile, "utf8")).live.g1 - session.spent()) < 1e-9);
  clearInterval(bot.bookTimer);
  /* the window closes here; the next start reads the same folder */
  const next = new AngelBot({ cfg: { ...DEFAULTS, ackPhrase: "" }, log: quiet, services: bot.services, dataDir: dir, speakersFile: bot.speakersFile, VoiceLinkClass: FakeVoiceLink });
  clearInterval(next.bookTimer);
  assert.ok(Math.abs(next.spentToday() - session.spent()) < 1e-9);
  assert.equal(JSON.parse(fs.readFileSync(next.spendFile, "utf8")).live, undefined, "booked once, not again at the next start");
});

test("what an answer still running at the end costs is booked when it finishes", async () => {
  const w = world(), { bot } = makeBot();
  await bot.onInteraction(interaction(w, "join"));
  const session = bot.sessions.get("g1").session;
  let release;
  session.answering = new Promise(r => { release = r; });
  await bot.end("g1", "test");
  const booked = bot.spentToday();
  session.costs.claude += 0.04;
  release(); await sleep(5);
  assert.ok(Math.abs(bot.spentToday() - booked - 0.04) < 1e-9);
});

test("guildId matches written as text or as a number, and one that matches no server is warned about", async () => {
  const { bot } = makeBot({ guildId: 123 });
  assert.equal(bot.serves("123"), true);
  assert.equal(bot.serves("1234"), false);
  const warnings = [], registered = [];
  bot.log = { ...quiet, warn: m => warnings.push(m) };
  const g = (id, name) => [id, { id, name, commands: { set: async () => registered.push(name) } }];
  await bot.onReady({ user: { tag: "Angel#0001" }, guilds: { cache: new Map([g("999", "Elsewhere")]) } });
  assert.equal(registered.length, 0);
  assert.ok(warnings.some(m => /none of the servers/.test(m)));
  await bot.onReady({ user: { tag: "Angel#0001" }, guilds: { cache: new Map([g("123", "Home"), g("999", "Elsewhere")]) } });
  assert.deepEqual(registered, ["Home"]);
});

test("a Discord nickname can't label a player as the GM either", () => {
  const w = world(), { bot } = makeBot();
  w.guild.members.cache.get("p1").displayName = "Sam (GM)";
  assert.deepEqual(bot.speakerOf(w.guild, "p1"), { name: "Sam GM", role: "player" });
});

test("when she can't post in the channel, she doesn't join voice at all", async () => {
  const w = world(), { bot } = makeBot();
  const i = interaction(w, "join");
  i.channel = null;
  i.client = { channels: { fetch: async () => null } };
  const before = FakeVoiceLink.made.length;
  await bot.onInteraction(i);
  assert.equal(FakeVoiceLink.made.length, before, "no voice connection was opened");
  assert.match(i.edits[0], /can't post in this channel/);
  assert.equal(bot.joining.has("g1"), false);
});

test("a spend file that can't be written never stops her: the total stays in memory and is tried again", async () => {
  const { bot } = makeBot();
  const warned = [];
  bot.log = { ...quiet, warn: m => warned.push(m) };
  /* a folder where the file should be: every write fails, as with a file that is locked */
  fs.rmSync(bot.spendFile, { force: true });
  fs.mkdirSync(bot.spendFile, { recursive: true });
  bot.addSpend(0.02);
  bot.bookLive();
  bot.addSpend(0.03);
  assert.equal(bot.spentToday().toFixed(2), "0.05", "counted all the same");
  assert.equal(warned.length, 1, "said once");
  assert.match(warned[0], /couldn't write today's spending/);
  fs.rmdirSync(bot.spendFile);
  bot.addSpend(0.01);
  assert.equal(bot.warnedLedger, false, "a later failure would be said again");
  /* only the swap is refused (Windows, a file held open): written straight instead */
  fs.mkdirSync(bot.spendFile + ".tmp");
  bot.addSpend(0.00);
  bot.saveLedger();
  assert.equal(warned.length, 1, "no new warning: the straight write worked");
  fs.rmSync(bot.spendFile + ".tmp", { recursive: true, force: true });
  assert.equal(JSON.parse(fs.readFileSync(bot.spendFile, "utf8")).dollars.toFixed(2), "0.06", "written whole once it can be");
  assert.equal(fs.existsSync(bot.spendFile + ".tmp"), false, "swapped in, no half file left beside it");
  /* a total that isn't a number counts as over the cap */
  bot.ledger.dollars = NaN; bot.ledgerToday = () => bot.ledger;
  assert.equal(bot.dailyOver(), true);
  clearInterval(bot.bookTimer);
});

test("typed questions outside a session are answered one at a time, each checked against the cap after the last was counted", async () => {
  const { bot, answers } = makeBot({ maxDailyDollars: 0.015 });
  let running = 0, most = 0;
  bot.services.answer = async q => { answers.push(q); running++; most = Math.max(most, running); await new Promise(r => setTimeout(r, 10)); running--; return { say: "Yes.", sources: [], dollars: 0.01 }; };
  bot.knowOwner = async () => {};
  const sent = [];
  const reply = { send: async t => { sent.push(t); return { edit: async e => sent.push(e) }; } };
  await Promise.all([1, 2, 3].map(n => bot.answerAlone({ question: `q${n}`, asker: "Mira", reply, guild: null })));
  assert.equal(most, 1, "one at a time");
  assert.equal(answers.length, 2, "the third met the cap the first two reached");
  assert.ok(sent.some(t => /spending cap/.test(t)));
  clearInterval(bot.bookTimer);
});

test("a second join on the same day goes on in that day's thread instead of making another (Rhea, 2026-11-14)", async () => {
  const w = world(), { bot } = makeBot();
  const sentIn = { old: [], hers: [], older: [], shut: [], someone: [] };
  const th = (key, extra) => ({ id: key, name: threadName(Date.now()), ownerId: "angel1", archived: false, locked: false, createdTimestamp: 1, toString: () => `<#${key}>`, send: async m => { sentIn[key].push(m.content ?? m); return { edit: async () => {} }; }, ...extra });
  const active = new Map([
    ["older", th("older", { createdTimestamp: 5 })],
    ["hers", th("hers", { createdTimestamp: 9 })],
    ["shut", th("shut", { createdTimestamp: 20, archived: true })],
    ["someone", th("someone", { createdTimestamp: 30, ownerId: "p1" })],
    ["old", th("old", { createdTimestamp: 40, name: "Angel · Fri, Nov 13" })],
  ]);
  let created = 0;
  w.textChannel.threads = { fetchActive: async () => ({ threads: active }), create: async () => { created++; return th("hers"); } };
  const i = interaction(w, "join");
  await bot.onInteraction(i);
  assert.equal(created, 0, "no new thread");
  assert.match(i.edits[0], /Everything for this session is in <#hers>/, "her newest open thread of today: not an archived one, another day's, or someone else's of the same name");
  assert.match(sentIn.hers[0], /listening and transcribing/);
  await bot.end("g1", "test");
  /* none open today, or the look fails: a new one is made */
  for (const fetchActive of [async () => ({ threads: new Map([["old", active.get("old")]]) }), async () => { throw new Error("Missing Access"); }]) {
    const w2 = world(), b2 = makeBot().bot;
    let made = 0;
    w2.textChannel.threads = { fetchActive, create: async o => { made++; return th("hers", { name: o.name }); } };
    await b2.onInteraction(interaction(w2, "join"));
    assert.equal(made, 1);
    await b2.end("g1", "test");
    clearInterval(b2.bookTimer);
  }
  clearInterval(bot.bookTimer);
});

test("leaving and joining again the same day goes on in today's thread, opened again (review 7)", async () => {
  const w = world(), { bot } = makeBot();
  const threads = new Map();
  let created = 0;
  const mk = name => { const t = { id: `t${++created}`, name, ownerId: "angel1", archived: false, locked: false, createdTimestamp: created, toString() { return `<#${this.id}>`; }, send: async () => ({ edit: async () => {} }), setArchived: async a => { t.archived = a; }, delete: async () => { threads.delete(t.id); } }; threads.set(t.id, t); return t; };
  /* as Discord: the active list holds only threads that aren't archived; closed ones come from fetchArchived */
  w.textChannel.threads = {
    fetchActive: async () => ({ threads: new Map([...threads].filter(([, t]) => !t.archived)) }),
    fetchArchived: async () => ({ threads: new Map([...threads].filter(([, t]) => t.archived)) }),
    create: async o => mk(o.name),
  };
  await bot.onInteraction(interaction(w, "join"));
  await bot.end("g1", "leave");
  assert.equal(threads.get("t1").archived, true, "closed when the session ends");
  await bot.onInteraction(interaction(w, "join"));
  assert.equal(created, 1, "no second thread");
  assert.equal(threads.get("t1").archived, false, "today's thread opened again");
  assert.equal(bot.sessions.get("g1").thread.id, "t1");
  await bot.end("g1", "leave");
  clearInterval(bot.bookTimer);
});

test("a join that fails after reusing today's thread leaves that thread alone (review 7)", async () => {
  const w = world(), { bot } = makeBot();
  let deleted = 0;
  const t = { id: "hers", name: threadName(Date.now()), ownerId: "angel1", archived: false, locked: false, createdTimestamp: 1, send: async () => ({ edit: async () => {} }), delete: async () => { deleted++; } };
  w.textChannel.threads = { fetchActive: async () => ({ threads: new Map([["hers", t]]) }), create: async () => { throw new Error("no"); } };
  const real = bot.sessions;
  bot.sessions = { has: k => real.has(k), get: k => real.get(k), delete: k => real.delete(k), keys: () => real.keys(), values: () => real.values(), set: () => { throw new Error("later step failed"); } };
  const i = interaction(w, "join");
  await bot.onInteraction(i);
  assert.equal(deleted, 0, "the reused thread holds today's earlier answers");
  assert.match(String(i.edits.at(-1)), /couldn't start the session/);
  clearInterval(bot.bookTimer);
});

test("going deaf: a rejoin tells the table; giving up ends the session with its own note (field test 2026-11-21)", async () => {
  const w = world(), { bot } = makeBot();
  await bot.onInteraction(interaction(w, "join"));
  const v = FakeVoiceLink.made.at(-1);
  const session = bot.sessions.get("g1").session;
  let told = 0;
  session.rejoined = async () => { told++; };
  v.emit("rejoined", { count: 1 });
  assert.equal(told, 1, "the session is told she rejoined");
  v.emit("lost", "deaf");
  for (let i = 0; i < 50 && bot.sessions.has("g1"); i++) await new Promise(r => setTimeout(r, 2));
  assert.equal(bot.sessions.has("g1"), false, "the session ends");
  assert.ok(w.sent.some(m => /kept losing the sound/.test(m.content)), "with the note for it");
});

/* (dc-13) when she stops hearing, whoever started the session is told directly (Rhea, 2026-11-22) */
function ownedJoin(w, { dmFails = false } = {}) {
  const dms = [];
  const i = interaction(w, "join");
  /* the starter may run the server here, so the GM's rule lets them start it (ABS-5, 0.2.3) */
  w.guild.members.cache.get("p1").permissions = { has: () => true };
  i.user = { id: "p1", username: "sam", send: async m => { if (dmFails) throw new Error("Cannot send messages to this user"); dms.push(m.content); } };
  return { i, dms };
}

test("(dc-13) the one who starts a session gets no direct message at the join (Rhea, 2026-11-25)", async () => {
  const w = world(), { bot } = makeBot();
  const { i, dms } = ownedJoin(w);
  await bot.onInteraction(i);
  assert.ok(bot.sessions.has("g1"), "the session starts");
  assert.equal(dms.length, 0, "no direct message");
  assert.ok(!w.sent.some(m => /direct message/.test(m.content ?? m)));
});

test("(dc-13) a warning goes to the starter as a direct message and into the session's channel, with the channel named and nobody pinged", async () => {
  const w = world(), { bot } = makeBot();
  const { i, dms } = ownedJoin(w);
  const raw = [];
  const send = w.textChannel.send; w.textChannel.send = async m => { raw.push(m); return send(m); };
  await bot.onInteraction(i);
  const { session } = bot.sessions.get("g1");
  await session.alert("⚠️ I've stopped hearing the table in {where}.");
  assert.equal(dms.at(-1), "⚠️ I've stopped hearing the table in **Game Night** (Table).");
  assert.equal(raw.at(-1).content, "⚠️ I've stopped hearing the table in **Game Night** (Table).");
  assert.deepEqual(raw.at(-1).allowedMentions, { parse: [], repliedUser: false });
});

test("(dc-13) a starter who can't be messaged directly is pinged in the channel by a warning instead", async () => {
  const w = world(), { bot } = makeBot();
  const { i } = ownedJoin(w, { dmFails: true });
  const raw = [];
  const send = w.textChannel.send; w.textChannel.send = async m => { raw.push(m); return send(m); };
  await bot.onInteraction(i);
  assert.ok(bot.sessions.has("g1"), "the session still starts");
  assert.ok(!raw.some(m => /direct message/.test(m.content ?? m)), "nothing is said about it at the join");
  await bot.sessions.get("g1").session.alert("⚠️ I've stopped hearing the table in {where}.");
  assert.equal(raw.at(-1).content, "<@p1> ⚠️ I've stopped hearing the table in **Game Night** (Table).");
  assert.deepEqual(raw.at(-1).allowedMentions, { parse: [], users: ["p1"], repliedUser: false });
});

test("(dc-13) a voice connection that is lost for good is told to the starter directly, and the session ends", async () => {
  const w = world(), { bot } = makeBot();
  const { i, dms } = ownedJoin(w);
  await bot.onInteraction(i);
  const order = [];
  const send = w.textChannel.send; w.textChannel.send = async m => { order.push(/kept losing/.test(m.content ?? m) ? "note" : /^Session over/.test(m.content ?? m) ? "summary" : "other"); return send(m); };
  const dm = i.user.send; i.user.send = async m => { await sleep(30); return dm(m); }; /* a direct message takes a moment, as live */
  FakeVoiceLink.made.at(-1).emit("lost", "deaf");
  await sleep(120);
  assert.deepEqual(order, ["note", "summary"], "the note is in the channel before the summary (after it, it would open the closed thread again)");
  assert.match(dms.at(-1), /I kept losing the sound in \*\*Game Night\*\* \(Table\) even after rejoining, so I've left the voice channel and stopped transcribing/);
  assert.ok(!bot.sessions.has("g1"));
});

test("(dc-13) her own leave during a rejoin doesn't end the session; being removed at any other time still does", async () => {
  const w = world(), { bot } = makeBot();
  await bot.onInteraction(interaction(w, "join"));
  const v = FakeVoiceLink.made.at(-1);
  v.rejoining = true;
  bot.onVoiceState({}, { guild: w.guild, id: "angel1", channelId: null }); /* Discord's report of her leaving, mid-rejoin */
  assert.ok(bot.sessions.has("g1"), "the session goes on");
  assert.equal(v.left, false);
  v.rejoining = false;
  bot.onVoiceState({}, { guild: w.guild, id: "angel1", channelId: "vc1" }); /* and of her coming back */
  assert.ok(bot.sessions.has("g1"));
  bot.onVoiceState({}, { guild: w.guild, id: "angel1", channelId: null });
  await sleep(20);
  assert.ok(!bot.sessions.has("g1"), "removed by someone: the session ends");
});

test("(dc-13) a lost connection is told once, and an old session's voice link can't end the session that came after it", async () => {
  const w = world(), { bot } = makeBot();
  const { i, dms } = ownedJoin(w);
  await bot.onInteraction(i);
  const old = FakeVoiceLink.made.at(-1);
  old.emit("lost"); old.emit("lost", "deaf");
  await sleep(20);
  assert.equal(dms.filter(d => /lost the voice connection|kept losing/.test(d)).length, 1);
  assert.equal(w.sent.filter(m => /lost the voice connection|kept losing/.test(m.content)).length, 1);
  await bot.onInteraction(interaction(w, "join"));
  assert.ok(bot.sessions.has("g1"));
  old.emit("lost");
  await sleep(20);
  assert.ok(bot.sessions.has("g1"), "the new session is untouched");
});

/* /angel rejoin: a way to see the rejoin path live (hr-19), for whoever started the session only */
function rejoiningLink(bot, w, v) {
  v.asks = [];
  v.rejoin = async (o = {}) => {
    v.asks.push(o);
    v.rejoining = true;
    bot.onVoiceState({}, { guild: w.guild, id: "angel1", channelId: null }); /* Discord reports her leave */
    await sleep(5);
    bot.onVoiceState({}, { guild: w.guild, id: "angel1", channelId: "vc1" });
    v.rejoining = false;
    v.emit("rejoined", { count: 0, asked: !!o.asked });
  };
}

test("(dc-14) /angel rejoin from whoever started the session: she leaves and rejoins, the session goes on, the thread is told; anyone else is refused", async () => {
  const w = world(), { bot } = makeBot();
  const { i, dms } = ownedJoin(w);
  await bot.onInteraction(i);
  const v = FakeVoiceLink.made.at(-1);
  rejoiningLink(bot, w, v);
  /* someone else */
  const other = interaction(w, "rejoin", { user: "p2" });
  await bot.onInteraction(other);
  assert.match(other.replies[0].content, /Only whoever started this session/);
  assert.ok(other.replies[0].flags, "only they see it");
  assert.equal(v.asks.length, 0);
  /* the starter */
  const mine = interaction(w, "rejoin");
  await bot.onInteraction(mine);
  assert.match(mine.replies[0].content, /leaving and rejoining the voice channel now/);
  for (let n = 0; n < 50 && !w.sent.some(m => /as asked with `\/angel rejoin`/.test(m.content)); n++) await sleep(2);
  assert.deepEqual(v.asks, [{ asked: true }]);
  assert.ok(bot.sessions.has("g1"), "her own leave didn't end the session");
  assert.ok(w.sent.some(m => /as asked with `\/angel rejoin`/.test(m.content)), "the thread is told");
  assert.equal(dms.length, 0, "no direct message: an asked rejoin is no warning (and the join sends none)");
  assert.ok(!w.sent.some(m => /dropped out/.test(m.content)));
  clearInterval(bot.bookTimer);
});

test("(dc-14) /angel rejoin with no session, or while she is already rejoining, says so", async () => {
  const w = world(), { bot } = makeBot();
  const none = interaction(w, "rejoin");
  await bot.onInteraction(none);
  assert.match(none.replies[0].content, /not in a voice channel/);
  const { i } = ownedJoin(w);
  await bot.onInteraction(i);
  const v = FakeVoiceLink.made.at(-1);
  rejoiningLink(bot, w, v);
  v.rejoining = true;
  const busy = interaction(w, "rejoin");
  await bot.onInteraction(busy);
  assert.match(busy.replies[0].content, /already rejoining/);
  assert.equal(v.asks.length, 0);
  clearInterval(bot.bookTimer);
});

test("(dc-15) end to end: the sound stops making sense, and the starter gets the warning by direct message with the channel named, she rejoins, and the thread says so; one warning, not one a piece", async () => {
  const w = world(), { bot } = makeBot();
  const { i, dms } = ownedJoin(w);
  await bot.onInteraction(i);
  const v = FakeVoiceLink.made.at(-1);
  rejoiningLink(bot, w, v);
  const junk = Array.from({ length: 50 }, () => Buffer.from([0xff, 0xff, 0xff, 0xff, 0xff]));
  for (let k = 0; k < 6; k++) {
    v.emit("speech", { userId: k % 2 ? "gm" : "p1", packets: junk, startedAt: Date.now(), final: true });
    await sleep(15);
  }
  for (let n = 0; n < 50 && !w.sent.some(m => /rejoined the voice channel/.test(m.content)); n++) await sleep(5);
  const warnings = dms.filter(d => /stopped hearing/.test(d));
  assert.equal(warnings.length, 1, "one warning");
  assert.match(warnings[0], /^⚠️ I've stopped hearing the table in \*\*Game Night\*\* \(Table\): .*rejoining the voice channel/);
  assert.ok(w.sent.some(m => /stopped hearing the table in \*\*Game Night\*\*/.test(m.content)), "the same words in the thread");
  assert.deepEqual(v.asks, [{}], "she rejoined to mend it, as trouble, not as asked");
  assert.ok(bot.sessions.has("g1"), "and the session goes on");
  assert.ok(w.sent.some(m => /rejoined the voice channel/.test(m.content)));
  assert.ok(!dms.some(d => /dropped out/.test(d)), "her own mending rejoin isn't a second message");
  clearInterval(bot.bookTimer);
});

test("dc-16: a damaged spend.json counts the day as at its cap, is kept aside and said; a byte-order mark still reads (code review CR-7)", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "angel-b-"));
  const day = new Date(); const pad = n => String(n).padStart(2, "0");
  const today = `${day.getFullYear()}-${pad(day.getMonth() + 1)}-${pad(day.getDate())}`;
  const make = log => { const b = new AngelBot({ cfg: { ...DEFAULTS, maxDailyDollars: 10 }, log, services: {}, dataDir: dir, speakersFile: path.join(dir, "speakers.json"), VoiceLinkClass: FakeVoiceLink }); clearInterval(b.bookTimer); return b; };
  /* a whole file saved by Notepad with a byte-order mark */
  fs.writeFileSync(path.join(dir, "spend.json"), "﻿" + JSON.stringify({ day: today, dollars: 4.9 }));
  let bot = make(quiet);
  assert.ok(Math.abs(bot.spentToday() - 4.9) < 1e-9, "a BOM is not damage");
  /* the same file cut short */
  fs.writeFileSync(path.join(dir, "spend.json"), `{"day": "${today}", "dollars": 4.`);
  const errors = [];
  bot = make({ ...quiet, error: m => errors.push(String(m)) });
  assert.equal(bot.dailyOver(), true, "fail closed: the day counts as spent");
  assert.equal(errors.length, 1);
  assert.match(errors[0], /spend\.json can't be read/);
  assert.ok(fs.existsSync(path.join(dir, "spend.json.bad")), "kept aside");
  assert.equal(bot.fileProblems.length, 1, "the owner is told once she is logged in");
  /* written back whole: the next start reads the same, with no new warning */
  errors.length = 0;
  bot = make({ ...quiet, error: m => errors.push(String(m)) });
  assert.equal(bot.dailyOver(), true);
  assert.equal(errors.length, 0);
});

test("dc-17: /angel optout that can't be saved says so instead of 'Done' alone, and is tried again (security note ABS-4)", async () => {
  const w = world(), { bot } = makeBot();
  const errors = [];
  bot.log = { ...quiet, error: m => errors.push(String(m)) };
  bot.sendOut = async () => ({});
  fs.mkdirSync(bot.optoutFile, { recursive: true }); /* a folder where the file should be: every write fails */
  const out = interaction(w, "optout");
  await bot.onInteraction(out);
  assert.match(out.replies[0].content, /won't transcribe your voice/);
  assert.match(out.replies[0].content, /couldn't save this/);
  assert.equal(errors.length, 1);
  assert.equal(bot.optoutUnsaved, true);
  fs.rmdirSync(bot.optoutFile);
  assert.equal(bot.saveOptout(), true);
  assert.deepEqual(JSON.parse(fs.readFileSync(bot.optoutFile, "utf8")), ["p1"]);
});

test("dc-18: a transcription still running at the end is booked when it finishes, not only the answer (code review CR-8)", async () => {
  const w = world(), { bot } = makeBot();
  await bot.onInteraction(interaction(w, "join"));
  const session = bot.sessions.get("g1").session;
  let release;
  const done = new Promise(r => { release = r; });
  session.transcribing.add({ at: Date.now(), done });
  await bot.end("g1", "test");
  const booked = bot.spentToday();
  session.costs.stt += 0.03;
  session.transcribing.clear();
  release(); await sleep(5);
  assert.ok(Math.abs(bot.spentToday() - booked - 0.03) < 1e-9);
});

test("(qk-30) closing the bot books a late cost that is known, though another call is still out", async () => {
  const w = world(), { bot } = makeBot(); await bot.onInteraction(interaction(w, "join")); const session = bot.sessions.get("g1").session; session.transcribing.add({ at: Date.now(), done: new Promise(() => {}) });
  await bot.end("g1", "test"); const booked = bot.spentToday(); session.costs.claude += 0.01; const t = Date.now(), awake = setInterval(() => {}, 1000); await bot.stop(); clearInterval(awake); assert.ok(Math.abs(bot.spentToday() - booked - 0.01) < 1e-9); assert.ok(Date.now() - t < 3200);
});

test("dc-19: the client's default stops pings, so an edit given a plain string carries no-ping too (security note ABS-8)", async () => {
  const { Client, MessagePayload } = await import("discord.js");
  const { clientOptions } = await import("../src/bot.mjs");
  const client = new Client(clientOptions([]));
  try {
    const body = MessagePayload.create({ client }, "**Sam asked:** <@123> what is @everyone flanking?").resolveBody().body;
    assert.deepEqual(body.allowed_mentions, { parse: [], replied_user: false });
  } finally { await client.destroy(); }
});

test("dc-16: a damaged optout.json fails closed: no session starts, and the file is never written over (review of 0.2.2)", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "angel-b-"));
  fs.writeFileSync(path.join(dir, "optout.json"), '["p1",');
  const bot = new AngelBot({ cfg: { ...DEFAULTS, ackPhrase: "" }, log: quiet, services: {}, dataDir: dir, speakersFile: path.join(dir, "speakers.json"), VoiceLinkClass: FakeVoiceLink });
  clearInterval(bot.bookTimer);
  const w = world();
  const i = interaction(w, "join");
  await bot.onInteraction(i);
  assert.equal(bot.sessions.has("g1"), false);
  assert.match(i.replies[0].content, /optout\.json\) is damaged/);
  await bot.onInteraction(interaction(w, "optout"));
  assert.equal(fs.readFileSync(path.join(dir, "optout.json"), "utf8"), '["p1",', "left for the owner");
});

test("(dc-20) only the GM or the bot's owner starts or ends a session, or asks with none running; during one anyone asks and anyone can stop her (ABS-5, Rhea 2026-12-14)", async () => {
  const w = world(), { bot, answers } = makeBot();
  const { CONTROL_ONLY } = await import("../src/bot.mjs");
  /* a player: no join, no question outside a session */
  const join = interaction(w, "join", { user: "p1" });
  await bot.onInteraction(join);
  assert.equal(join.replies[0].content, CONTROL_ONLY.join);
  assert.ok(join.replies[0].flags, "only they see it");
  assert.equal(bot.sessions.has("g1"), false);
  const ask = interaction(w, "ask", { user: "p1", strings: { question: "one" } });
  await bot.onInteraction(ask);
  assert.equal(ask.edits.at(-1), CONTROL_ONLY.ask);
  const replies = [];
  await bot.onMessage({ author: { id: "p1", bot: false }, guild: w.guild, channelId: "tc1", content: "Angel, can I Step twice?", reply: async r => { replies.push(r.content); return {}; } });
  assert.deepEqual(replies, [CONTROL_ONLY.ask]);
  assert.equal(answers.length, 0, "nothing paid for");
  /* the bot's owner who isn't the GM here: the world's server owner is "gm", so the bot is owned by p2 for this */
  bot.ownerCache = { id: "p2", user: null };
  const own = interaction(w, "join", { user: "p2" });
  await bot.onInteraction(own);
  assert.ok(bot.sessions.has("g1"), "the owner starts it");
  /* in the session a player asks, and can stop her, but can't end it */
  const q = interaction(w, "ask", { user: "p1", strings: { question: "two" } });
  await bot.onInteraction(q);
  assert.equal(answers.at(-1)?.question, "two");
  const stop = interaction(w, "stop", { user: "p1" });
  await bot.onInteraction(stop);
  assert.equal(stop.replies[0].content, "Okay, hush.");
  const leave = interaction(w, "leave", { user: "p1" });
  await bot.onInteraction(leave);
  assert.equal(leave.replies[0].content, CONTROL_ONLY.leave);
  assert.ok(bot.sessions.has("g1"), "still running");
  /* the GM (speakers.json would say so; here the one who may manage the server) ends it */
  const gmLeave = interaction(w, "leave", { user: "gm" });
  await bot.onInteraction(gmLeave);
  assert.equal(bot.sessions.has("g1"), false);
  clearInterval(bot.bookTimer);
});

test("(dc-21) a public bot is told to the owner at login; a private one says nothing (ABS-3, Rhea 2026-12-14)", async () => {
  for (const botPublic of [true, false]) {
    const { bot } = makeBot();
    const dms = [];
    bot.client.application.fetch = async () => ({ botPublic, owner: { id: "gm", send: async m => { dms.push(m.content); return {}; } } });
    bot.client.users = { fetch: async () => null };
    const warned = [];
    bot.log = { ...bot.log, info() {}, warn: m => warned.push(m), error() {} };
    await bot.onReady({ user: { tag: "Angel#0001" }, guilds: { cache: new Map() } });
    for (let n = 0; n < 50 && botPublic && !dms.length; n++) await sleep(2);
    if (botPublic) {
      assert.match(dms[0] ?? "", /Public Bot/);
      assert.ok(warned.some(m => /Public Bot/.test(m)));
    } else {
      await sleep(10);
      assert.equal(dms.length, 0);
      assert.ok(!warned.some(m => /Public Bot/.test(m)));
    }
    bot.outbox?.stop?.();
  }
});

test("(nm-9) at login she starts looking for newer models and tells her owner by direct message; off when newerModels is false", async () => {
  for (const on of [true, false]) {
    const { bot } = makeBot();
    const dms = [];
    bot.cfg = { ...bot.cfg, newerModels: on, anthropicApiKey: "k", answerModel: "claude-sonnet-5-6", gateModel: "claude-haiku-5-5" };
    const m = (id, line, created_at) => ({ id, display_name: id, line, created_at, lifecycle: "active" });
    bot.fetchImpl = async () => ({ ok: true, status: 200, json: async () => ({ data: [m("claude-sonnet-9", "sonnet", "2028-01-01T00:00:00Z"), m("claude-sonnet-5-6", "sonnet", "2026-12-20T00:00:00Z"), m("claude-haiku-5-5", "haiku", "2026-10-01T00:00:00Z")] }) });
    bot.client.application.fetch = async () => ({ botPublic: false, owner: { id: "gm", send: async x => { dms.push(x.content); return {}; } } });
    await bot.onReady({ user: { tag: "Angel#0001" }, guilds: { cache: new Map() } });
    assert.equal(!!bot.modelWatch?.timer, on);
    if (on) {
      bot.sessions.set("g1", {});
      await bot.modelWatch.tick();
      assert.equal(dms.length, 0, "not during a session");
      bot.sessions.clear();
      const joining = bot.joining;
      bot.joining = new Map([["g1", {}]]);
      await bot.modelWatch.tick();
      assert.equal(dms.length, 0, "nor while joining");
      bot.joining = joining;
      await bot.modelWatch.tick();
      assert.match(dms[0] ?? "", /claude-sonnet-9 is out/);
      assert.equal(bot.cfg.answerModel, "claude-sonnet-5-6", "nothing switched");
    }
    bot.outbox?.stop?.(); bot.modelWatch?.stop(); clearInterval(bot.bookTimer);
  }
});

test("(dc-20) when speakers.json names a GM, a server admin not in it can't start a session; the named GM can (review of 0.2.3)", async () => {
  const w = world(), { bot } = makeBot();
  const { CONTROL_ONLY } = await import("../src/bot.mjs");
  fs.writeFileSync(bot.speakersFile, JSON.stringify({ p1: { name: "Sam", role: "GM" } }));
  bot.ownerCache = { id: "nobody", user: null };
  const admin = interaction(w, "join", { user: "gm" });
  await bot.onInteraction(admin);
  assert.equal(admin.replies[0]?.content, CONTROL_ONLY.join, "Manage Server alone isn't the GM when one is named");
  const named = interaction(w, "join", { user: "p1" });
  await bot.onInteraction(named);
  assert.ok(bot.sessions.has("g1"));
  clearInterval(bot.bookTimer);
});

test("lf-8: a session's lines go to the live hearing feed, its end is told, and a feed that fails never stops a line or the join", async () => {
  const w = world(), { bot } = makeBot(), got = []; let ended = 0;
  bot.liveFeedFor = (table, { session }) => { assert.match(session, /^\d{4}-\d\d-\d\d_\d{4}$/); return { push: l => { got.push(l.text); throw new Error("broken"); }, end: async () => { ended++; throw new Error("broken"); }, drop() {} }; };
  await bot.onInteraction(interaction(w, "join"));
  const live = bot.sessions.get("g1"); live.session.transcript.add({ speaker: "Dana", role: "GM", text: "hello" });
  assert.deepEqual(got, ["hello"]); assert.equal(live.session.transcript.lines.at(-1).text, "hello");
  await bot.end("g1", "test"); await sleep(5); assert.equal(ended, 1); assert.equal(bot.feedEnds.size, 0);
});
