/* Direct-message replies with a stand-in Claude: only contacts with notes are answered, from their notes; requests,
   bugs and unanswered questions are saved for the owner and sent to her; both sides are kept; the limits hold. */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DirectReplies, readReply, systemPromptDm } from "../src/dm.mjs";
import { AngelBot } from "../src/bot.mjs";
import { DEFAULTS } from "../src/config.mjs";

const quiet = { info() {}, warn() {}, error() {}, debug() {} };
const GM = "123456789012345678";

function setup({ answer = { reply: "It's under **Games**.", kind: "answer", forOwner: "" }, contacts, notes = "Games: create a game under **Games**.", fail = false, ...extra } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "angel-dm-"));
  fs.writeFileSync(path.join(dir, "contacts.json"), JSON.stringify(contacts ?? { "table-gm": { user: GM, notes: "site.md", about: "runs the game" }, _owner: "Sam" }));
  if (notes !== null) { fs.mkdirSync(path.join(dir, "notes")); fs.writeFileSync(path.join(dir, "notes", "site.md"), notes); }
  const calls = [], owner = [], spends = [];
  const claude = {
    spent: 0,
    cost: (model, usage) => usage?.dollars ?? 0,
    async create(body) {
      calls.push(body);
      if (fail) throw new Error("Claude answered 529: overloaded");
      this.spent += 0.01;
      return { usage: { dollars: 0.01 }, content: [{ type: "text", text: typeof answer === "string" ? answer : JSON.stringify(answer) }] };
    },
  };
  const d = new DirectReplies({ dataDir: dir, log: quiet, claude, model: "m", addSpend: x => spends.push(x), dmOwner: async t => { owner.push(t); }, ...extra });
  const replies = [];
  const ask = (text, userId = GM) => d.onDirect({ userId, text, reply: async t => { replies.push(t); } });
  return { dir, d, calls, owner, spends, replies, ask };
}

test("readReply takes the JSON asked for, a fenced or wrapped one, and prose as an unknown", () => {
  assert.deepEqual(readReply('{"reply":"hi","kind":"chat","forOwner":""}'), { reply: "hi", kind: "chat", forOwner: "" });
  assert.equal(readReply('```json\n{"reply":"a","kind":"bug","forOwner":"x"}\n```').kind, "bug");
  assert.equal(readReply('Sure! {"reply":"b","kind":"answer"}').reply, "b");
  assert.equal(readReply('{"reply":"c","kind":"weird"}').kind, "unknown");
  const prose = readReply("Just words");
  assert.equal(prose.reply, "Just words");
  assert.equal(prose.kind, "unknown");
});

test("the prompt holds the notes, the contact and the owner's name, and says to answer only from the notes", () => {
  const p = systemPromptDm({ contact: "table-gm", about: "runs it", notes: "NOTES-HERE", ownerName: "Sam" });
  assert.match(p, /NOTES-HERE/);
  assert.match(p, /table-gm/);
  assert.match(p, /ONLY from the notes/);
  assert.match(p, /check with Sam/);
  assert.match(p, /no run-on sentences/);
  assert.match(p, /bullets for any list/);
  assert.match(p, /list of rules calls/);
  assert.match(p, /Bugs don't wait for Sam's approval/);
  assert.match(p, /Sam will look it over/);
});

test("a contact's question is answered from the notes, counted against the cap, and both sides kept", async () => {
  const { dir, calls, replies, spends, owner, ask } = setup();
  const r = await ask("Where do I make a game?");
  assert.deepEqual(r, { answered: true, kind: "answer" });
  assert.deepEqual(replies, ["It's under **Games**."]);
  assert.match(calls[0].system[0].text, /create a game under \*\*Games\*\*/);
  assert.match(calls[0].system[0].text, /check with Sam/);
  assert.deepEqual(calls[0].system[0].cache_control, { type: "ephemeral", ttl: "1h" });
  assert.deepEqual(calls[0].messages, [{ role: "user", content: "Where do I make a game?" }]);
  assert.deepEqual(spends, [0.01]);
  assert.equal(owner.length, 0);
  const md = fs.readFileSync(path.join(dir, "conversations", "table-gm.md"), "utf8");
  assert.match(md, /\*\*table-gm:\*\* Where do I make a game\?/);
  assert.match(md, /\*\*Angel:\*\* It's under \*\*Games\*\*\./);
  assert.ok(!fs.existsSync(path.join(dir, "inbox")));
});

test("the conversation goes on: earlier exchanges are given with the next message", async () => {
  const { calls, ask } = setup();
  await ask("first");
  await ask("second");
  assert.deepEqual(calls[1].messages.map(m => m.role), ["user", "assistant", "user"]);
  assert.equal(calls[1].messages[0].content, "first");
  assert.equal(calls[1].messages[2].content, "second");
});

test("a request or a bug is thanked, saved in the inbox and sent to the owner", async () => {
  const { dir, owner, ask } = setup({ answer: { reply: "Thanks! I've passed it on.", kind: "bug", forOwner: "The Fear tracker doesn't update" } });
  await ask("Fear didn't update for me");
  const inbox = fs.readdirSync(path.join(dir, "inbox"));
  assert.equal(inbox.length, 1);
  const saved = JSON.parse(fs.readFileSync(path.join(dir, "inbox", inbox[0]), "utf8"));
  assert.equal(saved.from, "table-gm");
  assert.equal(saved.kind, "bug");
  assert.equal(saved.them, "Fear didn't update for me");
  assert.equal(owner.length, 1);
  assert.match(owner[0], /table-gm sent a bug: The Fear tracker doesn't update/);
  assert.match(owner[0], /What I told them: Thanks!/);
});

test("someone who isn't a contact, or a contact without notes, gets no answer and costs nothing", async () => {
  const { calls, replies, ask } = setup({ contacts: { "table-gm": { user: GM, notes: "site.md" }, plain: { user: "999999999999999999" } } });
  assert.equal((await ask("hi", "555555555555555555")).why, "not a contact");
  assert.equal((await ask("hi", "999999999999999999")).why, "not a contact");
  assert.equal(calls.length, 0);
  assert.equal(replies.length, 0);
});

test("a missing notes file, a notes path outside data/notes, a failed call or the limit: a holding reply, saved for the owner", async () => {
  const a = setup({ notes: null });
  assert.equal((await a.ask("hi")).why, "the notes file site.md is missing");
  assert.match(a.replies[0], /passed that to Sam/);
  assert.equal(a.calls.length, 0);
  assert.equal(a.owner.length, 1);
  assert.equal(fs.readdirSync(path.join(a.dir, "inbox")).length, 1);

  const b = setup({ contacts: { "table-gm": { user: GM, notes: "../contacts.json" } } });
  assert.match((await b.ask("hi")).why, /missing/);
  assert.equal(b.calls.length, 0);

  const c = setup({ fail: true });
  assert.equal((await c.ask("hi")).why, "the answer failed");
  assert.match(c.replies[0], /couldn't look that up/);

  const d = setup({ maxPerDay: 1 });
  await d.ask("one");
  assert.equal((await d.ask("two")).why, "today's limit reached");
  assert.equal(d.calls.length, 1);

  const e = setup({ canSpend: () => false });
  assert.equal((await e.ask("hi")).why, "today's limit reached");
  assert.equal(e.calls.length, 0);
});

test("two messages at once are answered one after the other, in order", async () => {
  const { replies, calls, ask } = setup({ answer: { reply: "ok", kind: "chat", forOwner: "" } });
  await Promise.all([ask("a"), ask("b")]);
  assert.equal(replies.length, 2);
  assert.equal(calls[1].messages.at(-1).content, "b");
  assert.equal(calls[1].messages.length, 3);
});

test("the bot sends a direct message to DirectReplies and answers in that channel with no pings; directReplies: false turns it off", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "angel-dmb-"));
  fs.writeFileSync(path.join(dir, "contacts.json"), JSON.stringify({ "table-gm": { user: GM, notes: "site.md" } }));
  fs.mkdirSync(path.join(dir, "notes")); fs.writeFileSync(path.join(dir, "notes", "site.md"), "notes");
  const claude = { spent: 0, async create() { return { content: [{ type: "text", text: '{"reply":"hello <@everyone>","kind":"chat"}' }] }; } };
  const b = new AngelBot({ cfg: { ...DEFAULTS }, log: quiet, services: { claude }, dataDir: dir, tablesDir: path.join(dir, "tables") });
  clearInterval(b.bookTimer);
  const sent = [];
  const m = { author: { id: GM, bot: false }, guild: null, content: "hi", channel: { send: async x => { sent.push(x); return {}; } } };
  await b.onMessage(m);
  assert.deepEqual(sent, [{ content: "hello <@everyone>", allowedMentions: { parse: [] } }]);
  await b.onMessage({ ...m, author: { id: GM, bot: true } });
  assert.equal(sent.length, 1);
  b.cfg.directReplies = false;
  await b.onMessage(m);
  assert.equal(sent.length, 1);
});

test("a contact named by username is answered when that username writes, whatever its capitals", async () => {
  const { replies, ask, d } = setup({ contacts: { "table-gm": { username: "some_gm", notes: "site.md" } } });
  const r = await d.onDirect({ userId: "777777777777777777", username: "Some_GM", text: "hi", reply: async t => { replies.push(t); } });
  assert.equal(r.answered, true);
  assert.equal((await ask("hi", "888888888888888888")).why, "not a contact");
});

test("a reply written twice with words around it (seen live, 2026-11-23): only the last object's reply is sent", async () => {
  const live = 'Good question! Here\'s the list:\n- one\n\n```json\n{"reply": "First {draft} with \\"quotes\\"", "kind": "answer", "forOwner": ""}\n```\n\nWait, correcting myself: the output must be only the JSON object.\n\n{"reply": "Final answer", "kind": "unknown", "forOwner": "asked about a list"}';
  assert.deepEqual(readReply(live), { reply: "Final answer", kind: "unknown", forOwner: "asked about a list" });
  const { replies, ask } = setup({ answer: live });
  await ask("q");
  assert.deepEqual(replies, ["Final answer"]);
  assert.equal(readReply("prose ```json\n{broken\n```").reply, "prose");
  assert.ok(!/```/.test(readReply("```json\n{nope}\n```").reply));
});

import { splitNotes, indexText, searchNotes, readSections, SECTIONS_MARKER } from "../src/dm.mjs";

const LONG = `# Summary\nWhat is live.\n${SECTIONS_MARKER}\n# Docs\n## Feature doc: table\nAbout tables.\n### Rests\nThe session bar shows Short rests in a row: n of 3.\n### Fear\nThe Fear tracker.\n#### Fear at rests\nFear rolls at Finish.\n\nA long paragraph that the index never shows, because only the first 140 characters of a section are listed there, and this is more than that: SECRET-DEEP-LINE.\n`;

test("long notes split at the marker into a summary and titled sections, with an index; without the marker, whole", () => {
  const { summary, sections } = splitNotes(LONG);
  assert.equal(summary, "# Summary\nWhat is live.");
  assert.deepEqual(sections.map(x => [x.id, x.title]), [[1, "Feature doc: table"], [2, "Feature doc: table > Rests"], [3, "Feature doc: table > Fear"], [4, "Feature doc: table > Fear > Fear at rests"]]);
  assert.match(indexText(sections), /^\[1\] Feature doc: table — About tables\./);
  assert.deepEqual(splitNotes("plain notes"), { summary: "plain notes", sections: [] });
});

test("search_notes finds the sections with every word, any capitals; read_sections gives them whole", () => {
  const { sections } = splitNotes(LONG);
  const hit = searchNotes(sections, "short RESTS in a row");
  assert.match(hit, /^\[2\] Feature doc: table > Rests\n/);
  assert.match(hit, /\n {4}The session bar shows Short rests in a row: n of 3\./);
  assert.match(searchNotes(sections, "dragons"), /No section has all of: dragons/);
  const read = readSections(sections, [4, 99]);
  assert.match(read, /\[4\] Feature doc: table > Fear > Fear at rests\n#### Fear at rests\nFear rolls at Finish\./);
  assert.match(read, /\[99\] no such section/);
});

test("with sectioned notes she gets the summary and the index, looks things up with the tools, and the answer is sent", async () => {
  const { dir, d, replies, calls } = setup({ notes: LONG });
  const steps = [
    { stop_reason: "tool_use", content: [{ type: "tool_use", id: "t1", name: "search_notes", input: { query: "short rests" } }] },
    { stop_reason: "tool_use", content: [{ type: "tool_use", id: "t2", name: "read_sections", input: { ids: [2] } }] },
    { stop_reason: "end_turn", content: [{ type: "text", text: '{"reply":"It counts short rests since your last long rest.","kind":"answer","forOwner":""}' }] },
  ];
  d.claude = { spent: 0, async create(body) { calls.push(JSON.parse(JSON.stringify(body))); this.spent += 0.01; return steps.shift(); } };
  const r = await d.onDirect({ userId: GM, text: "What is 0 of 3?", reply: async t => { replies.push(t); } });
  assert.deepEqual(r, { answered: true, kind: "answer" });
  assert.deepEqual(replies, ["It counts short rests since your last long rest."]);
  assert.equal(calls.length, 3);
  assert.match(calls[0].system[0].text, /What is live\./);
  assert.match(calls[0].system[0].text, /<index>\n\[1\] Feature doc: table/);
  assert.ok(!calls[0].system[0].text.includes("SECRET-DEEP-LINE"));
  assert.deepEqual(calls[0].tools.map(t => t.name), ["search_notes", "read_sections"]);
  assert.match(calls[1].messages.at(-1).content[0].content, /\[2\] Feature doc: table > Rests/);
  assert.match(calls[2].messages.at(-1).content[0].content, /Short rests in a row: n of 3/);
  assert.ok(fs.existsSync(path.join(dir, "conversations", "table-gm.md")));
});

test("past the lookup limit she is told to answer from what she has, with no more tools", async () => {
  const { d, replies, calls } = setup({ notes: LONG, maxLookups: 1 });
  const loop = { stop_reason: "tool_use", content: [{ type: "tool_use", id: "t", name: "search_notes", input: { query: "fear" } }] };
  d.claude = { spent: 0, async create(body) { calls.push(body); return body.tool_choice?.type === "none" ? { stop_reason: "end_turn", content: [{ type: "text", text: '{"reply":"done","kind":"answer"}' }] } : loop; } };
  await d.onDirect({ userId: GM, text: "q", reply: async t => { replies.push(t); } });
  assert.deepEqual(replies, ["done"]);
  assert.equal(calls.length, 3);
  assert.equal(calls[2].tool_choice.type, "none");
});

/* review 10 */
test("each call's own cost is counted, even when a later lookup fails; another call on the shared client is not", async () => {
  const LONG = "Summary.\n" + "<!-- angel: sections below -->" + "\n## Rests\nShort rests in a row.\n";
  const { d, spends, replies } = setup({ notes: LONG });
  let n = 0;
  d.claude = {
    spent: 0, cost: (m, u) => u?.dollars ?? 0,
    async create() {
      this.spent += 5; /* the table's answers on the same client meanwhile */
      if (n++ === 0) return { stop_reason: "tool_use", usage: { dollars: 0.3 }, content: [{ type: "tool_use", id: "t1", name: "search_notes", input: { query: "rests" } }] };
      const e = new Error("Claude answered 400: too long"); e.usage = { dollars: 0.02 }; throw e;
    },
  };
  await d.onDirect({ userId: GM, text: "rests?", reply: async t => { replies.push(t); } });
  assert.equal(spends.length, 1);
  assert.ok(Math.abs(spends[0] - 0.32) < 1e-9, String(spends[0]));
  assert.match(replies[0], /couldn't look that up/);
});

test("several reads in one round share one limit for the reply", async () => {
  const big = "x ".repeat(20000);
  const LONG = "Summary.\n<!-- angel: sections below -->\n" + [1, 2, 3, 4].map(i => `## Part ${i}\n${big}\n`).join("");
  const { d } = setup({ notes: LONG });
  const sizes = [];
  let n = 0;
  d.claude = {
    spent: 0, cost: () => 0,
    async create(body) {
      if (n++ === 0) return { stop_reason: "tool_use", content: [0, 1, 2, 3].map(i => ({ type: "tool_use", id: `t${i}`, name: "read_sections", input: { ids: [i + 1] } })) };
      for (const r of body.messages.at(-1).content) sizes.push(r.content.length);
      return { stop_reason: "end_turn", content: [{ type: "text", text: '{"reply":"ok","kind":"answer"}' }] };
    },
  };
  await d.onDirect({ userId: GM, text: "all of it", reply: async () => {} });
  assert.equal(sizes.length, 4); /* every tool_use still gets its tool_result */
  assert.ok(sizes.reduce((a, b) => a + b, 0) <= 120000 + 200, String(sizes));
});

test("a contact named by username is pinned to the first id: someone else with that username later is not answered", async () => {
  const { d, replies, calls } = setup({ contacts: { gm: { username: "Some_GM", notes: "site.md" } } });
  await d.onDirect({ userId: "111111111111111111", username: "some_gm", text: "hi", reply: async t => { replies.push(t); } });
  const r = await d.onDirect({ userId: "222222222222222222", username: "some_gm", text: "hi", reply: async t => { replies.push(t); } });
  assert.equal(replies.length, 1);
  assert.equal(calls.length, 1);
  assert.equal(r.answered, false);
});

test("past the day's limit the owner hears once, not at every message", async () => {
  const { owner, ask, replies } = setup({ maxPerDay: 1 });
  await ask("one");
  await ask("two");
  await ask("three");
  assert.equal(replies.length, 3);
  assert.equal(owner.filter(t => /limit/.test(t)).length, 1);
});

test("each exchange keeps its own cost in the conversation file; a held one with no call costs nothing", async () => {
  const { dir, ask } = setup();
  await ask("Where do I make a game?");
  const h = JSON.parse(fs.readFileSync(path.join(dir, "conversations", "table-gm.json"), "utf8"));
  assert.equal(h.length, 1);
  assert.equal(h[0].dollars, 0.01);
  const failed = setup({ fail: true });
  await failed.ask("Where do I make a game?");
  const f = JSON.parse(fs.readFileSync(path.join(failed.dir, "conversations", "table-gm.json"), "utf8"));
  assert.equal(f[0].dollars, 0);
});

/* ms-21, ms-22: what she has already sent a contact (the owner's ask, 2026-11-29: she twice told the GM her notes
   didn't say outright a feature was live, after her own update to him had said it was) */
import { toldMessages, toldBlock } from "../src/dm.mjs";

function sentFile(dir, name, body) {
  const d = path.join(dir, "outbox", "sent");
  fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(d, name), JSON.stringify(body));
}

test("the messages already sent to a contact reach her instructions, newest first, and only that contact's", async () => {
  const contacts = { "table-gm": { username: "gm_name", notes: "site.md" }, player: { username: "pl_name", notes: "site.md" }, tester: { username: "me_name", notes: "site.md", alsoTold: ["TABLE-GM"] }, "id-only": { user: "222222222222222222", notes: "site.md" }, _owner: "Sam" };
  const { dir, calls, d } = setup({ notes: LONG, contacts });
  const ids = { gm_name: "111111111111111101", pl_name: "111111111111111102", me_name: "111111111111111103" };
  sentFile(dir, "a.json", { to: { contact: "table-gm" }, text: "OLDER-NOTE: the dice tray is live now.", sentAt: "2026-11-27T10:00:00Z", where: "direct message to gm_name", contact: "table-gm" });
  sentFile(dir, "b.json", { to: { contact: "Table-GM" }, text: "NEWER-NOTE: the rest window is live now.", sentAt: "2026-11-28T10:00:00Z", where: "direct message to gm_name", contact: "Table-GM" });
  sentFile(dir, "p.json", { to: { contact: "player" }, text: "PLAYER-ONLY-NOTE", sentAt: "2026-11-28T11:00:00Z", where: "direct message to pl_name", contact: "player" });
  sentFile(dir, "t.json", { to: { contact: "tester" }, text: "TESTER-ONLY-NOTE", sentAt: "2026-11-28T11:30:00Z", where: "direct message to me_name", contact: "tester" });
  /* to the owner, whose username the test contact shares: never given (review 13) */
  sentFile(dir, "o.json", { to: "owner", text: "OWNER-ONLY-NOTE", sentAt: "2026-11-28T12:00:00Z", where: "direct message to me_name" });
  /* by user id to someone who once had the GM's username: not the GM's (review 13) */
  sentFile(dir, "u.json", { to: { user: "333333333333333333" }, text: "OLD-NAME-NOTE", sentAt: "2026-11-28T13:00:00Z", where: "direct message to gm_name" });
  sentFile(dir, "i.json", { to: { user: "222222222222222222" }, text: "BY-ID-NOTE", sentAt: "2026-11-26T10:00:00Z", where: "direct message to someone" });
  fs.writeFileSync(path.join(dir, "outbox", "sent", "bad.json"), "{not json");
  const as = (who, text) => d.onDirect({ userId: ids[who] ?? who, username: who, text, reply: async () => {} });
  const all = n => calls[n].system.map(b => b.text).join("\n");
  await as("gm_name", "Is the dice tray live?");
  const sys = calls[0].system;
  assert.equal(sys.length, 2);
  assert.match(sys[0].text, /Never tell table-gm that something is not live/);
  assert.match(sys[0].text, /"not run live" or "not verified live" is about how it was tested/);
  assert.ok(sys[1].cache_control, "the sent messages are their own cached block");
  const t = sys[1].text;
  assert.ok(t.indexOf("NEWER-NOTE") < t.indexOf("OLDER-NOTE"), "newest first, a contact name in any capitals");
  assert.match(t, /sent="Nov 28, 2026, 5:00 AM" to="table-gm"/);
  for (const not of ["PLAYER-ONLY-NOTE", "OWNER-ONLY-NOTE", "TESTER-ONLY-NOTE", "OLD-NAME-NOTE", "BY-ID-NOTE"]) assert.ok(!all(0).includes(not), not);
  /* the player sees only theirs */
  await as("pl_name", "anything new?");
  assert.match(all(1), /PLAYER-ONLY-NOTE/);
  assert.ok(!/OLDER-NOTE|NEWER-NOTE|OWNER-ONLY-NOTE|TESTER-ONLY-NOTE/.test(all(1)));
  /* alsoTold (any capitals): the owner's test contact sees the GM's too, marked as the GM's, never the owner's own */
  await as("me_name", "test");
  assert.match(all(2), /TESTER-ONLY-NOTE/);
  assert.match(all(2), /to="table-gm">\nNEWER-NOTE/);
  assert.ok(!all(2).includes("OWNER-ONLY-NOTE"));
  /* a contact named by user id gets what was sent to that id */
  await as("222222222222222222", "hi");
  assert.match(all(3), /BY-ID-NOTE/);
  assert.ok(!/OLDER-NOTE|PLAYER-ONLY-NOTE/.test(all(3)));
});

test("a new sent message changes only her second block; the notes block and the tools stay as they were", async () => {
  const { dir, calls, ask } = setup({ notes: LONG });
  sentFile(dir, "a.json", { to: { contact: "table-gm" }, text: "FIRST", sentAt: "2026-11-27T10:00:00Z", contact: "table-gm" });
  await ask("one");
  sentFile(dir, "b.json", { to: { contact: "table-gm" }, text: "SECOND", sentAt: "2026-11-28T10:00:00Z", contact: "table-gm" });
  await ask("two");
  assert.equal(calls[0].system[0].text, calls[1].system[0].text);
  assert.deepEqual(calls[0].tools, calls[1].tools);
  assert.notEqual(calls[0].system[1].text, calls[1].system[1].text);
  assert.match(calls[1].system[1].text, /SECOND[\s\S]*FIRST/);
});

test("with nothing sent she has one block; every sent message is searchable, the newest whole up to the limit; at most four in a search", async () => {
  const { calls, ask } = setup({ notes: LONG });
  await ask("hi");
  assert.equal(calls[0].system.length, 1);
  const told = [3, 2, 1].map(i => ({ at: Date.UTC(2026, 10, 20 + i), to: "table-gm", text: `NOTE-${i} ` + "y".repeat(500) }));
  const b = toldBlock(told, 5, 1200);
  assert.match(b.text, /NOTE-3/);
  assert.match(b.text, /NOTE-2/);
  assert.ok(!b.text.includes("NOTE-1"), "past the limit, left to the search");
  assert.deepEqual(b.sections.map(s => s.id), [5, 6, 7]);
  assert.match(searchNotes(b.sections, "note-1"), /^\[7\] Message sent Nov 20, 2026, 7:00 PM to table-gm/);
  assert.match(readSections(b.sections, [6]), /NOTE-2/);
  const many = toldBlock(Array.from({ length: 9 }, (_, i) => ({ at: Date.UTC(2026, 10, 1 + i), text: "rests are live now" })), 5).sections;
  const { sections } = splitNotes(LONG);
  const hit = searchNotes([...sections, ...many], "rests");
  assert.equal((hit.match(/Message sent/g) ?? []).length, 4);
  assert.match(hit, /Feature doc: table > Rests/);
  assert.deepEqual(toldMessages("/no/such/dir", [{ name: "x" }]), []);
});

test("ms-24: a reply cut off before the end of its JSON sends the words of its reply, never the raw JSON (code review CR-15)", () => {
  const cut = readReply('{"reply": "The sheet has a new tab for spells,\\nand the GM can', );
  assert.ok(!/[{}"]/.test(cut.reply.split(" … ")[0].slice(0, 5)), "no JSON at the start");
  assert.match(cut.reply, /^The sheet has a new tab for spells,\nand the GM can … \(that got cut off/);
  assert.match(cut.forOwner, /cut off/);
  assert.equal(readReply('{"rep').reply, "Sorry, my reply got cut off. Could you ask me again?");
  assert.match(readReply('{"reply": "ends on an escape \\').reply, /^ends on an escape … /);
});

test("ms-27: a damaged contact-ids.json answers no one by username and is not written over (security note ABS-9)", async () => {
  const { d, dir, replies } = setup({ contacts: { gm: { username: "Some_GM", notes: "site.md" } } });
  fs.writeFileSync(path.join(dir, "contact-ids.json"), "{ broken");
  const r = await d.onDirect({ userId: "222222222222222222", username: "some_gm", text: "hi", reply: async t => { replies.push(t); } });
  assert.equal(r.answered, false);
  assert.equal(fs.readFileSync(path.join(dir, "contact-ids.json"), "utf8"), "{ broken", "left for the owner to look at");
});
