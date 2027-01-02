/* Tables (0.2.0): one folder per table, picked by where /angel join is typed; listen-only tables; the files of
   before 0.2.0 moved into their table. Made-up servers, channels and names only (this repo is public). */
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { EventEmitter } from "node:events";
import { loadTables, readTable, pickTable, tableChoices, moveOldFiles, answeringTable, describeTable, pinServers } from "../src/tables.mjs";
import { AngelBot } from "../src/bot.mjs";
import { Session, LISTEN_ONLY_REPLY, summaryText } from "../src/session.mjs";
import { DEFAULTS } from "../src/config.mjs";
import { tonePackets, sleep } from "./helpers.mjs";

const quiet = { info() {}, warn() {}, error() {}, debug() {} };
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "angel-t-"));

function makeTable(root, name, settings, files = {}) {
  const dir = path.join(root, name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "table.json"), typeof settings === "string" ? settings : JSON.stringify(settings));
  for (const [f, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, f), text);
  return dir;
}

const guildA = { id: "111", name: "Our Server" };
const guildB = { id: "222", name: "Friend's Server" };

test("(tb-1) a table folder is read; anything that can't be read leaves it out or keeps her listening only", () => {
  const root = tmp(), problems = [];
  makeTable(root, "first", { server: "111", channels: ["#rules-test", "333"], game: "Pathfinder 2e", answers: true });
  const t = readTable(path.join(root, "first"), problems);
  assert.deepEqual([t.server, t.channels, t.answers], ["111", ["rules-test", "333"], true]);
  assert.equal(t.files.houseRules, path.join(root, "first", "house-rules.md"));
  makeTable(root, "noserver", { game: "pf2e" });
  makeTable(root, "broken", "{ server: oops");
  makeTable(root, "numberid", '{ "server": 123456789012345678 }');
  makeTable(root, "otherGame", { server: "222", game: "Another Game", answers: true });
  makeTable(root, "unsure", { server: "222", game: "pf2e", answers: "maybe" });
  makeTable(root, "unsaid", { server: "222", game: "pf2e" });
  fs.mkdirSync(path.join(root, "nofile"));
  const all = loadTables({ dir: root });
  assert.equal(all.legacy, false);
  assert.deepEqual(all.list.map(x => x.name).sort(), ["first", "otherGame", "unsaid", "unsure"]);
  assert.equal(all.list.find(x => x.name === "otherGame").answers, false, "answering only where the rules source exists");
  assert.equal(all.list.find(x => x.name === "unsure").answers, false, "a switch that can't be read means listen only");
  assert.equal(all.list.find(x => x.name === "unsaid").answers, false, "no switch means listen only");
  assert.equal(all.problems.length, 6, all.problems.join("\n"));
  assert.ok(all.problems.some(p => /quote marks/.test(p)));
  assert.match(describeTable(all.list.find(x => x.name === "first")), /111, #rules-test, #333; Pathfinder 2e; answering/);
});

test("(tb-2) no tables folder: one table as before 0.2.0, the files beside the code and config.json's server", () => {
  const t = loadTables({ dir: path.join(tmp(), "none"), guildId: "111", legacyFiles: { houseRules: "h", keyterms: "k", speakers: "s" } });
  assert.equal(t.legacy, true);
  assert.equal(t.list.length, 1);
  assert.deepEqual([t.list[0].server, t.list[0].answers, t.list[0].files.speakers], ["111", true, "s"]);
  assert.equal(pickTable(t, guildA, { id: "any" }).table, t.list[0]);
  assert.equal(pickTable(t, guildB, { id: "any" }).table, null, "another server isn't served, as with guildId before");
  const open = loadTables({ dir: path.join(tmp(), "none") });
  assert.ok(pickTable(open, guildB, { id: "x" }).table, "no guildId: every server, as before");
});

test("(tb-3) the table is picked by where it is typed: the channel's table beats the server's; none or several: none", () => {
  const root = tmp();
  makeTable(root, "main", { server: "Our Server", game: "pf2e", answers: true });
  makeTable(root, "quiet", { server: "111", channels: ["listen-test"], game: "pf2e", answers: false });
  /* a server named by name is served only once its id is written in (review 4) */
  assert.equal(pickTable(loadTables({ dir: root }), guildA, { id: "9", name: "general" }).table.name, "quiet", "the by-name table doesn't serve yet");
  assert.deepEqual(pinServers(loadTables({ dir: root }), [guildA, guildB], quiet), ["main"]);
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, "main", "table.json"), "utf8")).server, "111");
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, "main", "table.json"), "utf8")).answers, true, "its other settings kept");
  makeTable(root, "friend", { server: "222", game: "Another Game" });
  const tables = loadTables({ dir: root });
  const name = (g, c) => pickTable(tables, g, c).table?.name ?? null;
  assert.equal(name(guildA, { id: "9", name: "general" }), "main", "a server's other channels: the table naming no channel");
  assert.equal(name(guildA, { id: "8", name: "Listen-Test" }), "quiet", "by channel name, any case");
  assert.equal(name(guildA, { id: "7", name: "Thread", type: 11, parentId: "8", parent: { name: "listen-test" } }), "quiet", "a thread counts as its channel");
  assert.equal(name(guildB, { id: "1", name: "x" }), "friend", "the one table on a server, by id");
  assert.equal(name({ id: "333", name: "Elsewhere" }, { id: "1" }), null, "a server with no table");
  makeTable(root, "second", { server: "111", game: "pf2e", answers: true });
  const two = pickTable(loadTables({ dir: root }), guildA, { id: "9", name: "general" });
  assert.equal(two.table, null, "two tables on one server with no channel named: she can't tell, so none");
  assert.equal(two.why, "several");
  assert.equal(pickTable(loadTables({ dir: root }), guildA, { id: "8", name: "listen-test" }).table.name, "quiet", "the channel still decides");
});

test("(tb-4) the files beside the code move into the one answering table; a differing copy is kept as .old", () => {
  const root = tmp(), dir = path.join(root, "tables");
  makeTable(dir, "main", { server: "111", game: "pf2e", answers: true }, { "house-rules.md": "Rules A" });
  makeTable(dir, "quiet", { server: "222", game: "Another Game" });
  fs.writeFileSync(path.join(root, "house-rules.md"), "Rules OLD");
  fs.writeFileSync(path.join(root, "keyterms.txt"), "Name One");
  fs.writeFileSync(path.join(root, "speakers.json"), '{"1":{"name":"Mira"}}');
  const r = moveOldFiles({ tables: loadTables({ dir }), root, log: quiet });
  assert.equal(r.target, "main");
  assert.equal(fs.readFileSync(path.join(dir, "main", "speakers.json"), "utf8"), '{"1":{"name":"Mira"}}');
  assert.equal(fs.readFileSync(path.join(dir, "main", "keyterms.txt"), "utf8"), "Name One");
  assert.equal(fs.readFileSync(path.join(dir, "main", "house-rules.md"), "utf8"), "Rules A", "the table's own copy wins");
  assert.equal(fs.readFileSync(path.join(root, "house-rules.md.old"), "utf8"), "Rules OLD", "the old one is kept, not lost");
  for (const f of ["house-rules.md", "keyterms.txt", "speakers.json"]) assert.ok(!fs.existsSync(path.join(root, f)), `${f} moved`);
  assert.equal(fs.existsSync(path.join(dir, "quiet", "speakers.json")), false, "nothing reaches the other table");
  assert.equal(moveOldFiles({ tables: loadTables({ dir }), root, log: quiet }), null, "a second start finds nothing to move");
  /* an identical copy is simply removed */
  fs.writeFileSync(path.join(root, "keyterms.txt"), "Name One");
  moveOldFiles({ tables: loadTables({ dir }), root, log: quiet });
  assert.ok(!fs.existsSync(path.join(root, "keyterms.txt")) && !fs.existsSync(path.join(root, "keyterms.txt.old")));
  /* two answering tables and no guildId: it can't tell, so nothing moves */
  makeTable(dir, "third", { server: "333", game: "pf2e", answers: true });
  fs.writeFileSync(path.join(root, "speakers.json"), "{}");
  const warned = [];
  assert.equal(moveOldFiles({ tables: loadTables({ dir }), root, log: { ...quiet, warn: t => warned.push(t) } }), null);
  assert.ok(fs.existsSync(path.join(root, "speakers.json")) && warned.length === 1);
  /* with guildId it can */
  assert.equal(moveOldFiles({ tables: loadTables({ dir }), root, guildId: "333", log: quiet }).target, "third");
  assert.equal(moveOldFiles({ tables: loadTables({ dir: path.join(root, "none") }), root, log: quiet }), null, "no tables: nothing moves");
});

test("(tb-5) Test Angel.cmd answers for the one table that answers", () => {
  const root = tmp();
  makeTable(root, "main", { server: "111", game: "pf2e", answers: true });
  makeTable(root, "quiet", { server: "222", game: "Another Game" });
  assert.equal(answeringTable(loadTables({ dir: root })).table.name, "main");
  makeTable(root, "third", { server: "333", game: "pf2e", answers: true });
  assert.match(answeringTable(loadTables({ dir: root })).why, /2 tables answer/);
});

/* ---- a listen-only session ---- */

class FakeVoice extends EventEmitter {
  constructor() { super(); this.spoken = []; this.left = false; }
  speak(clips, { onStart } = {}) { onStart?.(); this.spoken.push(...clips); return Promise.resolve(); }
  stopSpeaking() {}
  inEchoWindow() { return false; }
  ignore() {}
  leave() { this.left = true; }
}
const made = [];
afterEach(() => { for (const x of made.splice(0)) { try { x.end(); } catch { /* ended */ } } });

test("(tb-6) where she only listens: every line is transcribed, and no check, answer, lookup or word aloud follows", async () => {
  const voice = new FakeVoice(), posted = [];
  const heard = ["Angel, what does grabbed do?", "Angel, stop.", "Hey Angel, you there?", "We go left at the river."];
  const calls = { gate: 0, answer: 0, tts: 0, hold: 0, ready: 0 };
  const s = new Session({
    cfg: { ...DEFAULTS }, voice, listenOnly: true,
    post: { send: async text => { posted.push(text); return { edit: async () => {} }; } },
    stt: async () => ({ text: heard.shift() ?? "", seconds: 1 }),
    tts: async () => { calls.tts++; return [Buffer.from("x")]; },
    gate: async () => { calls.gate++; return { toAngel: true, complete: true }; },
    hold: async () => { calls.hold++; return { kind: "none" }; },
    readyLine: async () => { calls.ready++; return { text: "Ready" }; },
    answer: async () => { calls.answer++; return { say: "No.", sources: [], dollars: 0 }; },
    speakerOf: id => ({ name: id === "gm" ? "Dana" : "Mira", role: id === "gm" ? "GM" : "player" }),
    log: quiet,
  });
  made.push(s);
  await s.start();
  const t0 = Date.now();
  for (let k = 0; k < 4; k++) voice.emit("speech", { userId: k % 2 ? "gm" : "p1", packets: tonePackets(1), startedAt: t0 + k * 1000, final: true });
  for (let i = 0; i < 40; i++) await sleep(5);
  await s.answering;
  assert.deepEqual(s.transcript.lines.map(l => l.text), ["Angel, what does grabbed do?", "Angel, stop.", "Hey Angel, you there?", "We go left at the river."]);
  /* (tr-12) each line keeps when its piece ended (a second of sound after it began), for tidying the transcript */
  assert.deepEqual(s.transcript.lines.map(l => l.end - l.at), [1000, 1000, 1000, 1000]);
  assert.deepEqual(calls, { gate: 0, answer: 0, tts: 0, hold: 0, ready: 0 }, "nothing but listening is paid for");
  assert.equal(voice.spoken.length, 0, "never a word aloud");
  assert.equal(posted.length, 0, "nothing posted either");
  assert.equal(s.floor, null, "no busy-table watch");
  /* a typed question: kept, and one short line back */
  const replies = [];
  await s.textQuestion({ userId: "p1", asker: "Mira", text: "Angel, is this right?", reply: { send: async t => { replies.push(t); } } });
  assert.deepEqual(replies, [LISTEN_ONLY_REPLY]);
  assert.equal(calls.answer, 0);
  assert.equal(s.transcript.lines.find(l => l.text === "Angel, is this right?")?.kind, "text");
  /* after going deaf and rejoining: a written note only */
  await s.rejoined();
  await sleep(5);
  assert.equal(posted.length, 1);
  assert.match(posted[0], /rejoined the voice channel/);
  assert.doesNotMatch(posted[0], /asked me/);
  assert.equal(voice.spoken.length, 0, "the rejoin isn't said aloud there");
  assert.equal(calls.tts, 0);
  const st = s.end();
  assert.equal(st.listenOnly, true);
  assert.ok(st.costs.stt > 0);
  assert.match(summaryText(st), /^Session over: \d+ min, 5 transcript lines\. Cost about \$0\.\d\d \(listening\)\.$/);
});

/* ---- the bot with tables ---- */

class FakeVoiceLink extends EventEmitter {
  constructor(opts) { super(); this.opts = opts; }
  async join() {}
  speak(clips, { onStart } = {}) { onStart?.(); return Promise.resolve(); }
  stopSpeaking() {}
  inEchoWindow() { return false; }
  ignore() {}
  leave() { this.left = true; }
}

function world(guild = guildA) {
  const sent = [];
  const mk = (id, name) => ({ id, name, send: async m => { const msg = { content: m.content ?? m, channel: id, edit: async t => { msg.content = t; } }; sent.push(msg); return msg; } });
  const members = new Map([
    ["gm", { displayName: "Dana", user: { bot: false }, permissions: { has: () => true } }],
    ["p1", { displayName: "Sam", user: { bot: false }, permissions: { has: () => false } }],
  ]);
  const g = { ...guild, ownerId: "gm", members: { cache: members }, voiceAdapterCreator: () => ({}), channels: { cache: new Map() } };
  const vc = { id: "vc1", name: "Game Night", guild: g, members: { filter: f => ({ size: [...members.values()].filter(f).length }) } };
  g.channels.cache.set("vc1", vc);
  return { sent, guild: g, vc, general: mk("c1", "general"), listen: mk("c2", "listen-test") };
}

/* starting and ending a session is the GM's or the owner's (ABS-5, 0.2.3): the made-up GM does it unless a test says who */
const CONTROL_SUBS = new Set(["join", "leave"]);
function interaction(w, sub, channel, { user = CONTROL_SUBS.has(sub) ? "gm" : "p1", strings = {} } = {}) {
  const i = {
    replies: [], edits: [],
    isChatInputCommand: () => true, commandName: "angel",
    options: { getSubcommand: () => sub, getString: k => strings[k] },
    guildId: w.guild.id, guild: w.guild, channel, channelId: channel.id,
    user: { id: user }, member: { voice: { channel: w.vc } },
    reply: async r => { i.replies.push(r); },
    deferReply: async () => {},
    editReply: async t => { i.edits.push(typeof t === "string" ? t : t.content); },
  };
  return i;
}

/* a table picked from the list a plain /angel join offered (2026-12-14) */
function picked(w, channel, value, { user = "gm" } = {}) {
  const i = {
    followUps: [], updates: [],
    isStringSelectMenu: () => true, isChatInputCommand: () => false, customId: "angel-join-table", values: [value],
    guildId: w.guild.id, guild: w.guild, channel, channelId: channel.id,
    user: { id: user }, member: { voice: { channel: w.vc } },
    update: async r => { i.updates.push(r); },
    followUp: async r => { const m = { ...(typeof r === "string" ? { content: r } : r), edits: [] }; i.followUps.push(m); return m; },
    /* a follow-up is changed through the interaction, with the message named (review 21) */
    editReply: async b => { if (!b.message) throw new Error("editReply without a message edits the list"); b.message.edits.push(b.content); },
  };
  return i;
}

function makeBot(tablesDir, { owner = "gm", dmFails = false, fetchImpl = undefined, readFile = undefined } = {}) {
  const dataDir = tmp(), answers = [], sttTerms = [];
  const services = {
    keytermCount: 1,
    keytermsOf: t => ["Angel", `${t.name}-term`],
    stt: async (wav, o = {}) => { sttTerms.push(o.terms); return { text: "", seconds: 0 }; },
    tts: async () => [], gate: async () => ({ toAngel: false }), hold: async () => ({ kind: "none" }), readyLine: async () => ({ text: "Ready." }),
    answer: async q => { answers.push(q); return { say: `Answer: ${q.question}`, sources: [], dollars: 0.01 }; },
  };
  const bot = new AngelBot({ cfg: { ...DEFAULTS, ackPhrase: "", guildId: "999" }, log: quiet, services, dataDir, speakersFile: path.join(dataDir, "speakers.json"), tablesDir, VoiceLinkClass: FakeVoiceLink, ...(fetchImpl ? { fetchImpl } : {}), ...(readFile ? { readFile } : {}) });
  /* the bot's owner: by default the made-up servers' owner, so their costs are posted as before */
  const dms = [];
  const ownerUser = { id: owner, username: "owner", send: async m => { if (dmFails) throw new Error("Cannot send messages to this user"); dms.push(m.content ?? m); return { id: "dm1" }; } };
  bot.client = { user: { id: "angel1" }, destroy() {}, application: { fetch: async () => { if (owner === null) throw new Error("offline"); return { owner: ownerUser }; } } };
  return { bot, answers, dataDir, sttTerms, dms };
}

function twoTables() {
  const root = tmp();
  makeTable(root, "main", { server: "111", game: "pf2e", answers: true }, { "house-rules.md": "Main rules", "speakers.json": '{"p1":{"name":"Kael"}}' });
  makeTable(root, "quiet", { server: "111", channels: ["listen-test"], game: "Another Game", answers: false, transcriptKeptBy: "Sam" });
  return root;
}

test("(tb-7) /angel join where she only listens: says so once in text, never speaks, keeps the transcript in that table's folder", async () => {
  const root = twoTables(), w = world(), { bot, dataDir, answers, sttTerms } = makeBot(root);
  const i = interaction(w, "join", w.listen);
  await bot.onInteraction(i);
  assert.match(i.edits[0], /At this table I only listen: I won't speak or answer questions/);
  assert.match(i.edits[0], /on Sam's computer/);
  assert.match(i.edits[0], /\/angel optout/);
  assert.doesNotMatch(i.edits[0], /Angel, \.\.\.|stop/, "no invitation to ask her");
  const live = bot.sessions.get("111");
  assert.equal(live.table.name, "quiet");
  assert.equal(live.session.listenOnly, true);
  await live.session.stt(Buffer.from("x"), { names: [] });
  assert.deepEqual(sttTerms.at(-1), ["Angel", "quiet-term"], "(wk-16) no \"stop\" where she only listens");
  assert.ok(fs.existsSync(path.join(dataDir, "sessions", "quiet")), "the transcript is in that table's own folder");
  assert.ok(!fs.existsSync(path.join(dataDir, "sessions", "main")));
  /* typed to her, in that channel: one short line, no answer */
  const replies = [];
  await bot.onMessage({ author: { id: "p1", bot: false }, guild: w.guild, channel: w.listen, channelId: "c2", content: "Angel, what's the rule?", reply: async r => { replies.push(r.content); } });
  await bot.onMessage({ author: { id: "p1", bot: false }, guild: w.guild, channel: w.listen, channelId: "c2", content: "<@angel1> flanking?", reply: async r => { replies.push(r.content); } });
  assert.deepEqual(replies, [LISTEN_ONLY_REPLY, LISTEN_ONLY_REPLY]);
  const ask = interaction(w, "ask", w.listen, { strings: { question: "flanking?" } });
  await bot.onInteraction(ask);
  assert.equal(ask.replies[0].content, LISTEN_ONLY_REPLY);
  assert.equal(answers.length, 0, "no answer and no lookup at all");
  assert.ok(live.session.transcript.lines.some(l => l.text === "flanking?"), "what was typed to her is in the transcript");
  /* /angel iam there writes that table's speakers only */
  await bot.onInteraction(interaction(w, "iam", w.listen, { strings: { name: "Wren" } }));
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, "quiet", "speakers.json"), "utf8")).p1.name, "Wren");
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, "main", "speakers.json"), "utf8")).p1.name, "Kael", "the other table's name is untouched");
  assert.equal(live.session.speakerOf("p1").name, "Wren", "the session uses its own table's names");
  await bot.end("111", "test");
  assert.match(w.sent.at(-1).content, /\(listening\)/);
});

test("(tb-8) the answering table on the same server: its own house rules, names and key terms; another server with no table is refused", async () => {
  const root = twoTables(), w = world(), { bot, answers, dataDir, sttTerms } = makeBot(root);
  const i = interaction(w, "join", w.general);
  await bot.onInteraction(i);
  assert.match(i.edits[0], /so I can answer rules questions/);
  assert.match(i.edits[0], /on the GM's computer/, "the notice of before 0.2.0");
  const live = bot.sessions.get("111");
  assert.equal(live.table.name, "main");
  assert.equal(live.session.listenOnly, false);
  assert.equal(live.session.speakerOf("p1").name, "Kael");
  assert.ok(fs.existsSync(path.join(dataDir, "sessions", "main")));
  await live.session.stt(Buffer.from("x"), { names: [] });
  assert.deepEqual(sttTerms.at(-1), ["Angel", "stop", "main-term"], "the transcriber gets this table's key terms, and \"stop\" where she answers (0.2.1)");
  assert.equal(live.session.keytermCount, 3, "and they are counted");
  await bot.onMessage({ author: { id: "p1", bot: false }, guild: w.guild, channel: w.general, channelId: "c1", content: "Angel, flanking?", reply: async () => ({ edit: async () => {} }) });
  await live.session.answering;
  assert.equal(answers.length, 1);
  assert.equal(answers[0].table.name, "main", "answered with that table's house rules");
  /* typed in the listen-only channel while the main session runs: not the session's, and no answer */
  const replies = [];
  await bot.onMessage({ author: { id: "p1", bot: false }, guild: w.guild, channel: w.listen, channelId: "c2", content: "Angel, flanking?", reply: async r => { replies.push(r.content); } });
  assert.deepEqual(replies, [LISTEN_ONLY_REPLY]);
  assert.equal(answers.length, 1);
  await bot.end("111", "test");
  /* a server with no table: nothing */
  const other = world({ id: "555", name: "Stranger" });
  const j = interaction(other, "join", other.general);
  await bot.onInteraction(j);
  assert.match(j.replies[0].content, /No table is set up for this server/);
  assert.equal(bot.sessions.size, 0);
  assert.equal(bot.serves({ id: "999" }), false, "guildId in config.json isn't used while there are tables");
});

test("(tb-9) two tables on a server and a channel neither names: she doesn't join, and says why", async () => {
  const root = tmp();
  makeTable(root, "one", { server: "111", game: "pf2e", answers: true });
  makeTable(root, "two", { server: "111", game: "pf2e", answers: true });
  const w = world(), { bot } = makeBot(root);
  const i = interaction(w, "join", w.general);
  await bot.onInteraction(i);
  assert.match(i.replies[0].content, /More than one table is set up on this server \(one, two\)/);
  assert.equal(bot.sessions.size, 0);
});

test("(tb-10) both spending caps count every table together", async () => {
  const root = tmp();
  makeTable(root, "main", { server: "111", game: "pf2e", answers: true });
  makeTable(root, "far", { server: "222", game: "Another Game" });
  const { bot } = makeBot(root);
  bot.cfg.maxDailyDollars = 1;
  const a = world(guildA), b = world(guildB);
  await bot.onInteraction(interaction(a, "join", a.general));
  await bot.onInteraction(interaction(b, "join", b.general));
  assert.equal(bot.sessions.size, 2);
  bot.sessions.get("111").session.costs.stt = 0.6;
  bot.sessions.get("222").session.costs.stt = 0.5;
  assert.equal(bot.dailyOver(), true, "0.60 + 0.50 is past the day's $1");
  assert.equal(bot.sessions.get("222").session.overCap(), true, "the listening table stops too");
  await bot.endAll("test");
});

test("(tb-15) /angel is set up on each table's server at start and when she is invited to one while running; nowhere else", async () => {
  const root = tmp();
  makeTable(root, "main", { server: "111", game: "pf2e", answers: true });
  makeTable(root, "far", { server: "Friend's Server", game: "Another Game" });
  const { bot } = makeBot(root);
  const logged = [];
  bot.log = { ...quiet, info: t => logged.push(t), warn: t => logged.push(t) };
  const server = g => ({ ...g, set: [], commands: { set: async c => { server.calls.push(g.id); return c; } } });
  server.calls = [];
  await bot.onReady({ user: { tag: "Angel#0001", id: "42" }, guilds: { cache: new Map([["111", server(guildA)], ["555", server({ id: "555", name: "Stranger" })]]) } });
  assert.deepEqual(server.calls, ["111"]);
  assert.ok(logged.some(t => /table far: .*not in that server yet/.test(t)));
  /* two servers of the name: nothing written, both ids named */
  const warnedTwo = [];
  pinServers(loadTables({ dir: root }), [guildB, { id: "223", name: "Friend's Server" }], { ...quiet, warn: t => warnedTwo.push(t) });
  assert.match(warnedTwo[0], /2 servers I'm in have that name \(ids 222, 223\)/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, "far", "table.json"), "utf8")).server, "Friend's Server");
  /* a server in an outage at the time: nothing is pinned (review 5) */
  assert.deepEqual(pinServers(loadTables({ dir: root }), [guildB, { id: "224", available: false }], quiet), []);
  assert.ok(logged.some(t => /to invite me to another table's server: https:\/\/discord\.com\/oauth2\/authorize\?client_id=42&/.test(t)));
  /* invited while running: a table naming that server by name gets its id written in, and /angel is set up */
  bot.client.guilds = { cache: new Map([["111", guildA]]) };
  await bot.onNewServer(server(guildB));
  assert.deepEqual(server.calls, ["111", "222"]);
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, "far", "table.json"), "utf8")).server, "222");
  /* a second server of the same name later: not this table's */
  await bot.onNewServer(server({ id: "999", name: "Friend's Server" }));
  await bot.onNewServer(server({ id: "777", name: "Nobody" }));
  assert.deepEqual(server.calls, ["111", "222"]);
});

test("(tb-16) review 1: a thread counts only as its parent; a voice channel another table names isn't joined as this one; an earlier .old is kept; guildId's table comes first; a mid-session table.json edit doesn't split the session", async () => {
  const root = tmp();
  makeTable(root, "main", { server: "111", game: "pf2e", answers: true });
  makeTable(root, "quiet", { server: "111", channels: ["listen-test", "vc-quiet"], game: "Another Game", answers: false });
  const tables = loadTables({ dir: root });
  assert.equal(pickTable(tables, guildA, { id: "t1", name: "listen-test", isThread: () => true, parentId: "9", parent: { name: "general" } }).table.name, "main", "a thread named like another table's channel is still its parent's");
  /* the voice channel */
  const w = world(), { bot } = makeBot(root);
  const quietVoice = { ...w.vc, id: "vc-quiet", name: "vc-quiet" };
  const i = interaction(w, "join", w.general);
  i.member.voice.channel = quietVoice;
  await bot.onInteraction(i);
  assert.match(i.replies[0].content, /belongs to another table \(quiet\)/);
  assert.equal(bot.sessions.size, 0);
  /* .old never overwritten */
  const pc = tmp(), dir = path.join(pc, "tables");
  makeTable(dir, "main", { server: "111", game: "pf2e", answers: true }, { "house-rules.md": "A" });
  fs.writeFileSync(path.join(pc, "house-rules.md.old"), "FIRST");
  fs.writeFileSync(path.join(pc, "house-rules.md"), "SECOND");
  moveOldFiles({ tables: loadTables({ dir }), root: pc, log: quiet });
  assert.equal(fs.readFileSync(path.join(pc, "house-rules.md.old"), "utf8"), "FIRST");
  assert.equal(fs.readFileSync(path.join(pc, "house-rules.md.old2"), "utf8"), "SECOND");
  /* guildId's table before the one answering table */
  makeTable(dir, "home", { server: "777", game: "Another Game" });
  fs.writeFileSync(path.join(pc, "speakers.json"), "{}");
  assert.equal(moveOldFiles({ tables: loadTables({ dir }), root: pc, guildId: " 777 ", log: quiet }).target, "home");
  /* answers switched off mid-session: the session's typed side stays as joined */
  const w2 = world(), b2 = makeBot(root);
  await b2.bot.onInteraction(interaction(w2, "join", w2.general));
  fs.writeFileSync(path.join(root, "main", "table.json"), JSON.stringify({ server: "111", game: "pf2e", answers: false }));
  const replies = [];
  await b2.bot.onMessage({ author: { id: "p1", bot: false }, guild: w2.guild, channel: w2.general, channelId: "c1", content: "Angel, flanking?", reply: async r => { replies.push(r.content); return { edit: async () => {} }; } });
  await b2.bot.sessions.get("111").session.answering;
  assert.equal(b2.answers.length, 1, "answered as the session was joined");
  await b2.bot.endAll("test");
});

test("(tb-18) review 3: leave, stop, status and rejoin from another table's channel don't touch the server's session; plain 'Pathfinder' isn't taken as 2e", async () => {
  const root = twoTables(), w = world(), { bot } = makeBot(root);
  await bot.onInteraction(interaction(w, "join", w.listen));
  for (const sub of ["leave", "stop", "status", "rejoin"]) {
    const i = interaction(w, sub, w.general);
    await bot.onInteraction(i);
    assert.match(i.replies[0].content, /another table on this server right now \(quiet\)/, sub);
  }
  assert.equal(bot.sessions.size, 1, "still running");
  const own = interaction(w, "leave", w.listen);
  await bot.onInteraction(own);
  assert.equal(bot.sessions.size, 0);
  const r2 = tmp();
  makeTable(r2, "old", { server: "1", game: "Pathfinder", answers: true });
  assert.equal(loadTables({ dir: r2 }).list[0].answers, false);
  for (const g of ["pf2e", "PF 2e", "Pathfinder 2e", "Pathfinder 2nd Edition", "Pathfinder Second Edition", "Pathfinder 2e (Remaster)", "PF2e Remaster"]) {
    makeTable(r2, "old", { server: "1", game: g, answers: true });
    assert.equal(loadTables({ dir: r2 }).list[0].answers, true, g);
  }
  /* the session's table gone (renamed during the session): leave still works from anywhere */
  const r3 = twoTables(), w3 = world(), b3 = makeBot(r3).bot;
  await b3.onInteraction(interaction(w3, "join", w3.listen));
  fs.renameSync(path.join(r3, "quiet"), path.join(r3, "quiet2"));
  const gone = interaction(w3, "leave", w3.general);
  await b3.onInteraction(gone);
  assert.equal(b3.sessions.size, 0);
  /* the session's table moved to another server during the session: leave still works (review 5) */
  const r4 = twoTables(), w4 = world(), b4 = makeBot(r4).bot;
  await b4.onInteraction(interaction(w4, "join", w4.listen));
  fs.writeFileSync(path.join(r4, "quiet", "table.json"), JSON.stringify({ server: "999", channels: ["listen-test"], game: "Another Game" }));
  await b4.onInteraction(interaction(w4, "leave", w4.general));
  assert.equal(b4.sessions.size, 0);
});

test("(tb-17) review 2: a channel in a category is still itself; an unknown channel where tables share a server picks none; guildId's server with two tables takes the answering one", () => {
  const root = tmp();
  makeTable(root, "main", { server: "111", game: "pf2e", answers: true });
  makeTable(root, "quiet", { server: "111", channels: ["listen-test"], game: "Another Game", answers: false });
  const tables = loadTables({ dir: root });
  assert.equal(pickTable(tables, guildA, { id: "8", name: "listen-test", type: 0, parentId: "cat", parent: { name: "Text Channels" } }).table.name, "quiet", "a text channel in a category");
  assert.equal(pickTable(tables, guildA, { id: "8", name: "listen-test", isThread: () => false, parentId: "cat", parent: { name: "Text Channels" } }).table.name, "quiet");
  assert.equal(pickTable(tables, guildA, { id: "9", name: "general", type: 0, parentId: "cat", parent: { name: "listen-test" } }).table.name, "main", "a category named like a channel doesn't count");
  assert.equal(pickTable(tables, guildA, { id: "8", unknown: true }).why, "unknown");
  const pc = tmp(), dir = path.join(pc, "tables");
  makeTable(dir, "a-quiet", { server: "111", game: "Another Game" });
  makeTable(dir, "b-main", { server: "111", game: "pf2e", answers: true });
  fs.writeFileSync(path.join(pc, "speakers.json"), "{}");
  assert.equal(moveOldFiles({ tables: loadTables({ dir }), root: pc, guildId: "111", log: quiet }).target, "b-main");
});

test("(tb-19) the session's cost: posted on the bot owner's own server; on someone else's the table sees no cost and the owner gets it by direct message (Rhea, 2026-11-28)", async () => {
  /* her own server (the server's owner is the bot's owner): as before, the cost in the summary, no direct message */
  let root = twoTables(), w = world(), made = makeBot(root);
  await made.bot.onInteraction(interaction(w, "join", w.general));
  await made.bot.end("111", "test"); await made.bot.costNote;
  assert.match(w.sent.at(-1).content, /^Session over: .*Cost about \$/);
  assert.equal(made.dms.length, 0, "nothing sent to the owner on her own server");

  /* someone else's server: the summary without any money, and the whole line to the owner, naming where */
  root = twoTables(); w = world(); made = makeBot(root, { owner: "rhea" });
  await made.bot.onInteraction(interaction(w, "join", w.listen));
  await made.bot.end("111", "test"); await made.bot.costNote;
  assert.equal(w.sent.at(-1).content, "Session over: 0 min, 0 transcript lines.");
  assert.ok(!w.sent.some(m => /\$/.test(m.content)), "no cost anywhere in the channel");
  assert.equal(made.dms.length, 1);
  assert.match(made.dms[0], /^Our Server, table quiet: Session over: 0 min, 0 transcript lines\. Cost about \$0\.00 \(listening\)\.$/);

  /* an answering table there: the questions are still counted for the table, the money only in the direct message */
  root = twoTables(); w = world(); made = makeBot(root, { owner: "rhea" });
  await made.bot.onInteraction(interaction(w, "join", w.general));
  await made.bot.end("111", "test"); await made.bot.costNote;
  assert.equal(w.sent.at(-1).content, "Session over: 0 min, 0 transcript lines, 0 questions.");
  assert.match(made.dms[0], /table main: Session over: .*Cost about \$0\.\d\d \(Claude/);
});

test("(tb-20) the costs setting wins either way; not knowing the bot's owner, or a direct message that fails, never puts the cost in the channel", async () => {
  /* "costs": "owner" on her own server: sent to her, not posted */
  let root = tmp(); makeTable(root, "mine", { server: "111", game: "pf2e", answers: true, costs: "owner" });
  let w = world(), made = makeBot(root);
  await made.bot.onInteraction(interaction(w, "join", w.general));
  await made.bot.end("111", "test"); await made.bot.costNote;
  assert.doesNotMatch(w.sent.at(-1).content, /\$/);
  assert.equal(made.dms.length, 1);
  /* "costs": "channel" on someone else's: posted, as asked */
  root = tmp(); makeTable(root, "theirs", { server: "111", game: "Another Game", costs: "Channel" });
  w = world(); made = makeBot(root, { owner: "rhea" });
  await made.bot.onInteraction(interaction(w, "join", w.general));
  await made.bot.end("111", "test"); await made.bot.costNote;
  assert.match(w.sent.at(-1).content, /Cost about \$/);
  assert.equal(made.dms.length, 0);
  /* the owner can't be looked up: treated as someone else's server, and the direct message fails too: nothing posted */
  root = twoTables(); w = world();
  const warned = [];
  made = makeBot(root, { owner: null });
  made.bot.log = { ...quiet, warn: t => warned.push(t) };
  await made.bot.onInteraction(interaction(w, "join", w.listen));
  await made.bot.end("111", "test"); await made.bot.costNote;
  assert.equal(w.sent.at(-1).content, "Session over: 0 min, 0 transcript lines.");
  assert.ok(warned.some(t => /couldn't send the owner the session's cost/.test(t)), warned.join("\n"));
  /* the owner known but the direct message refused: the same */
  root = twoTables(); w = world(); made = makeBot(root, { owner: "rhea", dmFails: true });
  await made.bot.onInteraction(interaction(w, "join", w.listen));
  await made.bot.end("111", "test"); await made.bot.costNote;
  assert.ok(!w.sent.some(m => /\$/.test(m.content)));
  /* a costs value she can't read: the safe way, the owner, and it says so */
  const problems = [];
  root = tmp(); makeTable(root, "odd", { server: "111", game: "pf2e", costs: "everyone" });
  assert.equal(readTable(path.join(root, "odd"), problems).costs, "owner");
  assert.match(problems[0], /"costs" should be "channel" or "owner"/);
  assert.equal(readTable(path.join(twoTables(), "main"), []).costs, null, "left out: decided by whose server it is");
});

test("(tb-21) /angel status on someone else's server shows the money only to the bot's owner", async () => {
  const root = twoTables(), w = world(), { bot } = makeBot(root, { owner: "rhea" });
  await bot.onInteraction(interaction(w, "join", w.general));
  const theirs = interaction(w, "status", w.general, { user: "p1" });
  await bot.onInteraction(theirs);
  assert.match(theirs.replies[0].content, /^Listening in <#vc1> for 0 min: 0 lines, 0 questions\.$/);
  const hers = interaction(w, "status", w.general, { user: "rhea" });
  await bot.onInteraction(hers);
  assert.match(hers.replies[0].content, /about \$0\.\d\d so far/);
  /* on her own server anyone sees it, as before */
  const w2 = world(), mine = makeBot(twoTables());
  await mine.bot.onInteraction(interaction(w2, "join", w2.general));
  const st = interaction(w2, "status", w2.general, { user: "p1" });
  await mine.bot.onInteraction(st);
  assert.match(st.replies[0].content, /about \$/);
});

test("(tb-23) review 13: the legacy table posts money only where guildId names its server; a team's owner by its ownerId; the cap line has no figure elsewhere; a slow or failed owner lookup hides the money", async () => {
  const { bot } = makeBot(tmp(), { owner: "rhea" });
  const theirs = { id: "222", ownerId: "gm" };
  /* the legacy table with guildId set is the owner's own; with none it serves every server, so it is decided by owner */
  assert.equal(await bot.costsPublic(theirs, { legacy: true, server: "222" }), true);
  assert.equal(await bot.costsPublic(theirs, { legacy: true, server: "" }), false);
  assert.equal(await bot.costsPublic({ id: "333", ownerId: "rhea" }, { legacy: true, server: "" }), true);
  /* a team-owned app whose owner member is missing: the team's ownerId, never the team's own id */
  const team = makeBot(tmp()).bot;
  team.client.application = { fetch: async () => ({ owner: { id: "team1", ownerId: "rhea", members: new Map(), owner: null } }) };
  assert.equal(await team.botOwnerId(), "rhea");
  team.client.users = { fetch: async id => ({ id, username: "rhea", send: async () => ({}) }) };
  assert.match((await team.sendOut({ to: "owner", text: "hi" })).where, /direct message to rhea/);
  /* the owner looked up once and kept */
  let asked = 0;
  const once = makeBot(tmp()).bot;
  once.client.application = { fetch: async () => { asked++; return { owner: { id: "gm", send: async () => ({}) } }; } };
  await once.costsPublic(theirs, {}); await once.costsPublic(theirs, {}); await once.sendOut({ to: "owner", text: "x" });
  assert.equal(asked, 1);
  /* a lookup that hangs counts as someone else's server within about 1.5 s */
  const slow = makeBot(tmp()).bot;
  slow.client.application = { fetch: () => new Promise(() => {}) };
  const t0 = Date.now();
  assert.equal(await slow.costsPublic(theirs, {}), false);
  assert.ok(Date.now() - t0 < 2500);
  /* the cap line: the figure only where money is shown */
  const capped = (showCosts, spent) => {
    const s = new Session({ cfg: { ...DEFAULTS, maxSessionDollars: 5 }, voice: new FakeVoiceLink(), post: { send: async () => ({}) }, log: quiet, stt: async () => ({ text: "" }), tts: async () => [], gate: async () => ({}), answer: async () => ({}), speakerOf: () => ({ name: "Sam" }), showCosts });
    s.costs.claude = spent;
    return s.capMessage();
  };
  assert.match(capped(true, 6), /session's spending cap \(\$5\)/);
  assert.doesNotMatch(capped(false, 6), /\$/);
  assert.doesNotMatch(capped(false, 0), /\$/, "the daily one too");
  /* /angel status there when the owner can't be found: answered, without money */
  const root = twoTables(), w = world(), lost = makeBot(root, { owner: null });
  await lost.bot.onInteraction(interaction(w, "join", w.general));
  assert.equal(lost.bot.sessions.get("111").session.showCosts, false, "a session on a server not known to be hers shows no money");
  const st = interaction(w, "status", w.general, { user: "p1" });
  await lost.bot.onInteraction(st);
  assert.doesNotMatch(st.replies[0].content, /\$/);
});

const SITE_GAME = "11111111-2222-3333-4444-555555555555";
const SITE_KEY = "Q".repeat(20) + "0123456789abcdefghijklmnopqrst";

test("(tb-24) a table's site block: read when whole; a wrong game id, address or missing public key leaves it off with why", () => {
  const root = tmp();
  const ok = readTable(makeTable(root, "a", { server: "111", game: "Another Game", site: { game: SITE_GAME.toUpperCase(), url: "https://site.invalid", apikey: "pub" } }));
  assert.equal(ok.site.game, SITE_GAME);
  assert.equal(ok.site.url, "https://site.invalid");
  assert.match(ok.site.keyFile, /secrets[\\/]angel-site-key\.txt$/);
  assert.match(describeTable(ok), /names sent live to its site/);
  const own = readTable(makeTable(root, "own", { server: "111", site: { game: SITE_GAME, url: "https://site.invalid", apikey: "pub", keyFile: path.join(root, "k.txt") } }));
  assert.equal(own.site.keyFile, path.join(root, "k.txt"));
  const rel = readTable(makeTable(root, "rel", { server: "111", site: { game: SITE_GAME, url: "https://site.invalid", apikey: "pub", keyFile: "keys/k.txt" } }));
  assert.ok(path.isAbsolute(rel.site.keyFile) && rel.site.keyFile.endsWith(path.join("keys", "k.txt")), "a relative key file is beside the code, not wherever she was started from");
  for (const [name, site, why] of [
    ["b", { game: "Moonhollow", url: "https://site.invalid", apikey: "pub" }, /needs "game"/],
    ["c", { game: SITE_GAME, url: "http://site.invalid", apikey: "pub" }, /needs "url"/],
    ["d", { game: SITE_GAME, url: "https://site.invalid" }, /needs "apikey"/],
    ["e", "yes", /should be/],
  ]) {
    const problems = [];
    const t = readTable(makeTable(root, name, { server: "111", site }), problems);
    assert.equal(t.site, null, name);
    assert.match(problems[0], why, name);
  }
  assert.equal(readTable(makeTable(root, "f", { server: "111" })).site, null, "no block, nothing sent");
});

test("(tb-25) at a site table the table's lines go to the site every few seconds, Angel's never, and the end clears them; another table sends nothing", async () => {
  const root = tmp();
  makeTable(root, "dh", { server: "111", channels: ["listen-test"], game: "Another Game", answers: false, site: { game: SITE_GAME, url: "https://site.invalid", apikey: "pub", keyFile: "keyfile" } });
  makeTable(root, "main", { server: "111", game: "pf2e", answers: true });
  const calls = [];
  const fetchImpl = async (url, o) => { calls.push({ name: url.split("/").at(-1), body: JSON.parse(o.body) }); return { status: 200, ok: true, json: async () => ({ on: true, changed: 1 }) }; };
  const w = world(), { bot } = makeBot(root, { fetchImpl, readFile: f => (path.basename(f) === "keyfile" ? SITE_KEY : "") });
  await bot.onInteraction(interaction(w, "join", w.listen));
  const live = bot.sessions.get("111");
  assert.ok(live.feed, "the feed is made for this table");
  await bot.onMessage({ author: { id: "p1", bot: false }, guild: w.guild, channel: w.listen, channelId: "c2", content: "We ride for the old mill", reply: async () => {} });
  live.session.transcript.add({ speaker: "Angel", role: "angel", kind: "angel", text: "an answer of hers" });
  await live.feed.tick();
  assert.deepEqual(calls, [{ name: "journal_heard", body: { in_key: SITE_KEY, in_game: SITE_GAME, in_text: "We ride for the old mill" } }]);
  await bot.end("111", "test");
  for (let n = 0; n < 20 && calls.length < 2; n++) await sleep(5);
  assert.deepEqual(calls.at(-1), { name: "journal_heard_end", body: { in_key: SITE_KEY, in_game: SITE_GAME } });
  /* the Pathfinder-like table on the same server: no feed at all */
  calls.length = 0;
  await bot.onInteraction(interaction(w, "join", w.general));
  assert.equal(bot.sessions.get("111").feed, null);
  await bot.onMessage({ author: { id: "p1", bot: false }, guild: w.guild, channel: w.general, channelId: "c1", content: "the old mill again", reply: async () => ({ edit: async () => {} }) });
  await bot.end("111", "test");
  await sleep(20);
  assert.equal(calls.length, 0);
});

test("(tb-26) a site table whose key file is missing still joins and transcribes; nothing is sent", async () => {
  const root = tmp();
  makeTable(root, "dh", { server: "111", game: "Another Game", answers: false, site: { game: SITE_GAME, url: "https://site.invalid", apikey: "pub", keyFile: "nofile" } });
  const calls = [];
  const w = world(), { bot } = makeBot(root, { fetchImpl: async u => { calls.push(u); return { status: 200, ok: true, json: async () => ({}) }; }, readFile: () => { throw new Error("ENOENT"); } });
  await bot.onInteraction(interaction(w, "join", w.listen));
  const live = bot.sessions.get("111");
  assert.equal(live.feed, null);
  assert.ok(live.session);
  await bot.end("111", "test");
  assert.equal(calls.length, 0);
});

test("(tb-27) review 15: a quick rejoin waits for the last session's clear before sending; shutting down waits for the clear", async () => {
  const root = tmp();
  makeTable(root, "dh", { server: "111", game: "Another Game", answers: false, site: { game: SITE_GAME, url: "https://site.invalid", apikey: "pub", keyFile: "keyfile" } });
  const calls = [];
  let release;
  const slowEnd = new Promise(r => { release = r; });
  const fetchImpl = async (url, o) => {
    const name = url.split("/").at(-1);
    calls.push(name);
    const ends = calls.filter(c => c === name).length;
    if (name === "journal_heard_end" && ends === 1) await slowEnd;
    if (name === "journal_heard_end" && ends === 2) { await sleep(50); calls.push("cleared"); }
    return { status: 200, ok: true, json: async () => ({ on: true }) };
  };
  const w = world(), { bot } = makeBot(root, { fetchImpl, readFile: () => SITE_KEY });
  await bot.onInteraction(interaction(w, "join", w.listen));
  await bot.end("111", "test");
  await bot.onInteraction(interaction(w, "join", w.listen));
  const live = bot.sessions.get("111");
  live.session.transcript.add({ speaker: "Sam", text: "the new session's names" });
  await live.feed.tick();
  assert.ok(!calls.includes("journal_heard"), "nothing sent before the old clear is done");
  release();
  for (let n = 0; n < 20 && bot.feedEnds.size; n++) await sleep(5);
  await live.feed.tick();
  assert.equal(calls.at(-1), "journal_heard");
  const stopping = bot.stop();
  await stopping;
  assert.equal(calls.at(-1), "cleared", "the clear finished before stop() returned");
});

test("(tb-28) review 16: an old session's clear finishing late never removes a newer session's pending clear", async () => {
  const root = tmp();
  makeTable(root, "dh", { server: "111", game: "Another Game", answers: false, site: { game: SITE_GAME, url: "https://site.invalid", apikey: "pub", keyFile: "keyfile" } });
  const releases = [];
  const fetchImpl = async url => {
    if (url.endsWith("journal_heard_end")) await new Promise(r => releases.push(r));
    return { status: 200, ok: true, json: async () => ({ on: true }) };
  };
  const w = world(), { bot } = makeBot(root, { fetchImpl, readFile: () => SITE_KEY });
  await bot.onInteraction(interaction(w, "join", w.listen));
  await bot.end("111", "a");
  for (let n = 0; n < 20 && releases.length < 1; n++) await sleep(5);
  await bot.onInteraction(interaction(w, "join", w.listen));
  await bot.end("111", "b");
  const second = bot.feedEnds.get(SITE_GAME);
  releases[0]();
  await sleep(20);
  assert.equal(bot.feedEnds.get(SITE_GAME), second, "B's clear is still waited for");
  for (let n = 0; n < 20 && releases.length < 2; n++) await sleep(5);
  releases[1]();
  for (let n = 0; n < 20 && bot.feedEnds.size; n++) await sleep(5);
  assert.equal(bot.feedEnds.size, 0);
});

/* ---- picking a table by name in /angel join (2026-12-05: a second game in the same channels as the usual one) ---- */
function withGuest() {
  const root = twoTables();
  makeTable(root, "guest", { server: "111", game: "pf2e", answers: true, byName: true }, { "house-rules.md": "", "speakers.json": '{"p1":{"name":"Rook","role":"GM"},"gm":{"name":"Dana","role":"player"}}' });
  return root;
}

test("(tb-29) a byName table is never the usual one; picked by name only on its own server; a wrong byName leaves it out", () => {
  const root = withGuest();
  makeTable(root, "elsewhere", { server: "222", game: "pf2e", answers: true, byName: true });
  makeTable(root, "typo", { server: "111", game: "pf2e", answers: true, byName: "sometimes" });
  const t = loadTables({ dir: root });
  assert.ok(!t.list.some(x => x.name === "typo"), "a byName that can't be read leaves the table out");
  assert.ok(t.problems.some(p => /"byName" should be true or false/.test(p)));
  assert.equal(pickTable(t, guildA, { id: "c1", name: "general" }).table.name, "main", "the usual table is unchanged");
  assert.equal(pickTable(t, guildA, { id: "c2", name: "listen-test" }).table.name, "quiet", "a channel's own table too");
  const g = pickTable(t, guildA, { id: "c1", name: "general" }, { name: "Guest" });
  assert.deepEqual([g.table.name, g.byName], ["guest", true], "by name, any case, in any channel");
  assert.equal(pickTable(t, guildA, { id: "c2", name: "listen-test" }, { name: "main" }).table.name, "main", "a name beats the channel");
  const no = pickTable(t, guildA, { id: "c1" }, { name: "elsewhere" });
  assert.equal(no.table, null, "another server's table can never be picked");
  assert.equal(no.why, "noSuch");
  assert.deepEqual(no.names.sort(), ["guest", "main", "quiet"]);
  const only = loadTables({ dir: (() => { const r = tmp(); makeTable(r, "g", { server: "111", game: "pf2e", answers: true, byName: true }); return r; })() });
  assert.equal(pickTable(only, guildA, { id: "c1" }).why, "byNameOnly");
  assert.deepEqual(tableChoices(t, guildA, ""), [{ name: "main", value: "main" }, { name: "quiet", value: "quiet" }, { name: "guest (picked by name)", value: "guest" }]);
  assert.deepEqual(tableChoices(t, guildA, "GU").map(c => c.value), ["guest"]);
  assert.deepEqual(tableChoices(t, guildB, "").map(c => c.value), ["elsewhere"], "each server sees only its own");
  assert.match(describeTable(t.list.find(x => x.name === "guest")), /only when picked by name/);
  assert.equal(answeringTable(t).table?.name, "main", "Test Angel.cmd uses the usual answering table, not a byName one");
});

test("(tb-30) /angel join table:guest uses that table's GM, rules and folder; leave, stop and typed questions in its channel stay with it", async () => {
  const root = withGuest(), w = world(), { bot, answers, dataDir } = makeBot(root);
  const i = interaction(w, "join", w.general, { strings: { table: "guest" } });
  await bot.onInteraction(i);
  const live = bot.sessions.get("111");
  assert.equal(live.table.name, "guest");
  assert.equal(live.byName, true);
  assert.equal(live.session.speakerOf("p1").role, "GM", "the table's own GM");
  assert.equal(live.session.speakerOf("gm").role, "player", "the server's manager is a player here");
  assert.equal(bot.gmName(w.guild, live.table), "Rook");
  assert.ok(fs.existsSync(path.join(dataDir, "sessions", "guest")));
  assert.ok(!fs.existsSync(path.join(dataDir, "sessions", "main")));
  /* in the channel it was joined from, whose usual table is main: still the guest table */
  const replies = [];
  await bot.onMessage({ author: { id: "p1", bot: false }, guild: w.guild, channel: w.general, channelId: "c1", content: "Angel, flanking?", reply: async r => { replies.push(r.content); } });
  await sleep(20);
  const st = interaction(w, "status", w.general);
  await bot.onInteraction(st);
  assert.doesNotMatch(JSON.stringify(st.replies), /another table/, "status there is about this session");
  const again = interaction(w, "join", w.general);
  await bot.onInteraction(again);
  assert.match(JSON.stringify(again.replies), /already listening/);
  /* another channel's own table can't end it */
  const other = interaction(w, "leave", w.listen);
  await bot.onInteraction(other);
  assert.match(JSON.stringify(other.replies), /another table on this server right now \(guest\)/);
  const leave = interaction(w, "leave", w.general);
  await bot.onInteraction(leave);
  assert.equal(bot.sessions.has("111"), false, "/angel leave in its own channel ends it");
  assert.ok(answers.every(a => a.table?.name !== "main"), "nothing was answered with the usual table's rules");
});

test("(tb-31) /angel join with a table that isn't this server's, or only byName tables and no choice: she says so and doesn't join", async () => {
  const root = withGuest(), w = world(), { bot } = makeBot(root);
  const i = interaction(w, "join", w.general, { strings: { table: "nope" } });
  await bot.onInteraction(i);
  assert.match(i.replies[0].content, /no table called "nope" on this server \(its tables: guest, main, quiet\)/);
  assert.equal(bot.sessions.has("111"), false);
  const r = tmp(); makeTable(r, "g", { server: "111", game: "pf2e", answers: true, byName: true });
  const { bot: b2 } = makeBot(r);
  const j = interaction(w, "join", w.general);
  await b2.onInteraction(j);
  assert.match(j.replies[0].content, /only used when picked by name \(g\)/);
  /* the choice offered as it is typed: this server's tables */
  let offered = null;
  await bot.onInteraction({ isAutocomplete: () => true, commandName: "angel", guildId: "111", guild: w.guild, options: { getFocused: () => "ue" }, respond: async c => { offered = c; } });
  assert.deepEqual(offered.map(c => c.value), ["guest"]);
});

test("(tb-33) review 17: a usual table naming the shared voice channel doesn't refuse a table picked by name; a byName table naming it doesn't refuse the usual one; long names left out of the choice; folders differing in case", async () => {
  const root = tmp();
  makeTable(root, "main", { server: "111", channels: ["general", "vc1"], game: "pf2e", answers: true });
  makeTable(root, "guest", { server: "111", game: "pf2e", answers: true, byName: true });
  const w = world(), { bot } = makeBot(root);
  await bot.onInteraction(interaction(w, "join", w.general, { strings: { table: "guest" } }));
  assert.equal(bot.sessions.get("111")?.table.name, "guest", "joined although main names the voice channel");
  await bot.end("111", "test");
  const r2 = tmp();
  makeTable(r2, "main", { server: "111", game: "pf2e", answers: true });
  makeTable(r2, "guest", { server: "111", channels: ["vc1"], game: "pf2e", answers: true, byName: true });
  const { bot: b2 } = makeBot(r2);
  await b2.onInteraction(picked(w, w.general, "main"));
  assert.equal(b2.sessions.get("111")?.table.name, "main", "the usual join isn't refused by a byName table's channel");
  await b2.end("111", "test");
  const r3 = tmp();
  makeTable(r3, "x".repeat(61), { server: "111", game: "pf2e", answers: true, byName: true });
  makeTable(r3, "Guest", { server: "111", game: "pf2e", answers: true, byName: true });
  makeTable(r3, "guest", { server: "111", game: "pf2e", answers: true, byName: true });
  const t3 = loadTables({ dir: r3 });
  assert.deepEqual(tableChoices(t3, guildA, "").map(c => c.value).sort(), ["Guest", "guest"]);
  assert.equal(pickTable(t3, guildA, { id: "c1" }, { name: "guest" }).table.name, "guest", "the exact spelling wins");
  assert.equal(pickTable(t3, guildA, { id: "c1" }, { name: "GUEST" }).table, null, "two that differ only in case: neither");
});

test("(sh-2) a table's shared accounts are read; anything wrong is left out with a note", () => {
  const root = tmp();
  makeTable(root, "one", { server: "111", shared: { "123456789012345678": ["Sam", " Lee ", "sam"], "323456789012345678": ["A", "B", "C", "D", "E", "F", "G"], "abc": ["A", "B"], "223456789012345678": ["Solo"] } });
  makeTable(root, "two", { server: "111", shared: ["no"] });
  const t = loadTables({ dir: root });
  const one = t.list.find(x => x.name === "one"), two = t.list.find(x => x.name === "two");
  assert.deepEqual(one.shared, { "123456789012345678": ["Sam", "Lee"], "323456789012345678": ["A", "B", "C", "D", "E", "F"] });
  assert.ok(t.problems.some(p => /323456789012345678 has 7 names; only the first 6/.test(p)));
  assert.deepEqual(two.shared, {});
  assert.ok(t.problems.some(p => /"shared" has "abc"/.test(p)));
  assert.ok(t.problems.some(p => /"shared" for 223456789012345678 needs two or more names/.test(p)));
  assert.ok(t.problems.some(p => /tables\/two\/table.json: "shared" should be/.test(p)));
});

test("(tb-34) `quietTest` is read as true only when it is true; anything else is off with a problem line", () => {
  const root = tmp(), problems = [];
  makeTable(root, "on", { server: "111", game: "pf2e", quietTest: true });
  makeTable(root, "unset", { server: "111", game: "pf2e" });
  makeTable(root, "bad", { server: "111", game: "pf2e", quietTest: "yes" });
  assert.equal(readTable(path.join(root, "on"), problems).quietTest, true);
  assert.equal(readTable(path.join(root, "unset"), problems).quietTest, false);
  assert.equal(problems.length, 0);
  assert.equal(readTable(path.join(root, "bad"), problems).quietTest, false);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /"quietTest" should be true or false/);
});

test("(tb-35) a plain /angel join on a server with a by-name table offers a list of its tables, the channel's usual one first; picking one joins it with the public notice; elsewhere a plain join joins at once", async () => {
  const root = withGuest(), w = world(), { bot } = makeBot(root);
  const i = interaction(w, "join", w.general);
  await bot.onInteraction(i);
  assert.equal(bot.sessions.has("111"), false, "not joined yet");
  const offer = i.replies[0];
  assert.match(offer.content, /Which game is this\?/);
  assert.ok(offer.flags, "only the one who asked sees the list");
  const menu = offer.components[0].toJSON().components[0];
  assert.equal(menu.custom_id, "angel-join-table");
  assert.deepEqual(menu.options.map(o => o.value), ["main", "quiet", "guest"], "the channel's usual table first, then the rest");
  assert.equal(menu.options[0].description, "this channel's usual table");
  assert.ok(menu.options.every(o => o.value === "main" || !o.description));
  const inListen = interaction(w, "join", w.listen);
  await bot.onInteraction(inListen);
  assert.deepEqual(inListen.replies[0].components[0].toJSON().components[0].options.map(o => o.value), ["quiet", "main", "guest"], "there, its own table first");
  /* someone who may not start a session can't start one from the list either */
  const p = picked(w, w.general, "guest", { user: "p9" });
  await bot.onInteraction(p);
  assert.equal(bot.sessions.has("111"), false);
  assert.match(JSON.stringify(p.followUps), /GM|owner/);
  /* the GM picks the by-name table: joined as it, the list replaced, the "I'm in" notice public */
  const g = picked(w, w.general, "guest");
  await bot.onInteraction(g);
  assert.equal(bot.sessions.get("111")?.table.name, "guest");
  assert.equal(bot.sessions.get("111")?.byName, true);
  assert.deepEqual(g.updates[0], { content: "Picked **guest**.", components: [] });
  const notice = g.followUps.find(m => /I'm in \*\*Game Night\*\*/.test(m.content));
  assert.ok(notice, "the public notice");
  assert.ok(!notice.flags, "seen by the table");
  /* a second plain join while she's in: told so, no list */
  const again = interaction(w, "join", w.general);
  await bot.onInteraction(again);
  assert.match(JSON.stringify(again.replies), /already listening/);
  await bot.end("111", "test");
  /* a name no longer this server's (a list left open while table.json changed): said, nothing joined */
  const gone = picked(w, w.general, "elsewhere");
  await bot.onInteraction(gone);
  assert.equal(bot.sessions.has("111"), false);
  assert.match(gone.updates[0].content, /no table called "elsewhere"/);
  assert.deepEqual(gone.updates[0].components, []);
  /* typed with table: still joins at once */
  await bot.onInteraction(interaction(w, "join", w.general, { strings: { table: "main" } }));
  assert.equal(bot.sessions.get("111")?.table.name, "main");
  await bot.end("111", "test");
  /* a server whose tables are all channel tables: a plain join joins at once, as before */
  const { bot: b2 } = makeBot(twoTables());
  const j = interaction(w, "join", w.general);
  await b2.onInteraction(j);
  assert.ok(!j.replies.some(r => r?.components), "no list");
  assert.ok(b2.sessions.has("111"), "joined at once");
  await b2.end("111", "test");
});

test("(tb-37) review 21: a channel table picked from the list keeps to its own channels; a failed update is logged, not thrown; a follow-up changed later goes through the interaction", async () => {
  const root = tmp();
  makeTable(root, "main", { server: "111", channels: ["general"], game: "pf2e", answers: true });
  makeTable(root, "other", { server: "111", channels: ["listen-test", "vc1"], game: "pf2e", answers: true });
  makeTable(root, "guest", { server: "111", game: "pf2e", answers: true, byName: true });
  const w = world(), { bot } = makeBot(root);
  const p = picked(w, w.general, "main");
  await bot.onInteraction(p);
  assert.equal(bot.sessions.has("111"), false, "main isn't joined in other's voice channel");
  assert.match(JSON.stringify(p.followUps), /belongs to another table \(other\)/);
  const g = picked(w, w.general, "guest");
  await bot.onInteraction(g);
  assert.equal(bot.sessions.get("111")?.table.name, "guest", "a by-name table still may");
  await bot.end("111", "test");
  const bad = picked(w, w.general, "guest");
  bad.update = async () => { throw new Error("Unknown interaction"); };
  await bot.onInteraction(bad);
  assert.equal(bot.sessions.has("111"), false);
  /* afterPick: a reply then an edit changes that same follow-up, through the interaction */
  const { afterPick } = await import("../src/bot.mjs");
  const x = picked(w, w.general, "guest");
  const a = afterPick(x);
  await a.reply({ content: "one" });
  await a.editReply("two");
  assert.equal(x.followUps.length, 1);
  assert.deepEqual(x.followUps[0].edits, ["two"]);
  assert.equal(a.guildId, "111", "the rest of the interaction shows through");
});

test("(tb-38) a table's title is shown to people; the folder's name stays the value, the transcript's folder and a way to name it", async () => {
  const root = tmp();
  makeTable(root, "main", { server: "111", game: "pf2e", answers: true, title: "  The **Long**  Road " });
  makeTable(root, "quiet", { server: "111", channels: ["listen-test"], game: "Daggerheart", answers: false });
  const t = loadTables({ dir: root });
  assert.deepEqual(t.problems, []);
  assert.deepEqual(tableChoices(t, guildA, ""), [{ name: "quiet", value: "quiet" }, { name: "The Long Road", value: "main" }]);
  assert.deepEqual(tableChoices(t, guildA, "road").map(c => c.value), ["main"], "found by its title");
  assert.deepEqual(tableChoices(t, guildA, "mai").map(c => c.value), ["main"], "and by its folder");
  assert.equal(pickTable(t, guildA, { id: "c1" }, { name: "the long road" }).table?.name, "main", "the title typed out");
  assert.equal(pickTable(t, guildA, { id: "c1" }, { name: "main" }).table?.name, "main");
  assert.deepEqual(pickTable(t, guildA, { id: "c1" }, { name: "nope" }).names.sort(), ["The Long Road", "quiet"]);
  assert.match(describeTable(t.list.find(x => x.name === "main")), /shown as "The Long Road"/);
  /* with no by-name table on the server, a plain join goes straight in, into the folder's own transcripts */
  const w = world(), { bot } = makeBot(root);
  const j = interaction(w, "join", w.general);
  await bot.onInteraction(j);
  assert.ok(!j.replies.some(r => r?.components), "no list");
  const live = bot.sessions.get("111");
  assert.equal(live?.table.name, "main");
  assert.equal(path.basename(path.dirname(live.session.transcript.dir)), "main", "the transcript stays in the folder's name");
  const other = interaction(w, "leave", w.listen);
  await bot.onInteraction(other);
  assert.match(other.replies[0].content, /another table on this server right now \(The Long Road\)/);
  await bot.end("111", "test");
  /* with one, the list and the pick show the title */
  makeTable(root, "guest", { server: "111", game: "pf2e", answers: true, byName: true, title: "Guest Night" });
  const { bot: b2 } = makeBot(root);
  const l = interaction(w, "join", w.general);
  await b2.onInteraction(l);
  assert.deepEqual(l.replies[0].components[0].toJSON().components[0].options.map(o => [o.label, o.value]), [["The Long Road", "main"], ["quiet", "quiet"], ["Guest Night (picked by name)", "guest"]]);
  const g = picked(w, w.general, "guest");
  await b2.onInteraction(g);
  assert.equal(g.updates[0].content, "Picked **Guest Night**.");
  await b2.end("111", "test");
});

test("(tb-39) a title that can't be used is left off with a problem line, and the table still works; a folder's name wins over another's title", () => {
  const root = tmp();
  makeTable(root, "a", { server: "111", game: "pf2e", answers: true, title: 7 });
  makeTable(root, "b", { server: "111", channels: ["x"], game: "pf2e", answers: true, title: " ** " });
  makeTable(root, "c", { server: "111", channels: ["y"], game: "pf2e", answers: true, title: "A" });
  const t = loadTables({ dir: root });
  assert.equal(t.list.length, 3);
  assert.equal(t.problems.filter(p => /"title" should be the name to show/.test(p)).length, 2);
  assert.deepEqual(tableChoices(t, guildA, "").map(c => c.value).sort(), ["a", "b", "c"]);
  assert.equal(pickTable(t, guildA, { id: "c1" }, { name: "A" }).table?.name, "a");
  makeTable(root, "long", { server: "111", channels: ["z"], game: "pf2e", answers: true, byName: true, title: "y".repeat(300) });
  const long = tableChoices(loadTables({ dir: root }), guildA, "yyy")[0];
  assert.ok(long.name.length <= 100, "Discord's limit on a choice's name");
});
