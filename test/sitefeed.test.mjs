/* Names said at the table sent live to a game's site (0.2.1): the calls, what goes in them, refusals, the network
   failing, "off" for the game, and the end of the session. A stand-in fetch and stand-in timers; no site. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { SiteFeed, batches, readSiteKey, isGameId, feedFor, MAX_CALL_CHARS } from "../src/sitefeed.mjs";
import { Transcript } from "../src/transcript.mjs";
import { redact } from "../src/log.mjs";

const GAME = "11111111-2222-3333-4444-555555555555";
const KEY = "k".repeat(24) + "0123456789ABCDEFGHIJKLMNabcdef";
function logger() { const lines = []; return { lines, info: t => lines.push(["info", t]), warn: t => lines.push(["warn", t]), error: t => lines.push(["error", t]) }; }
function site(answer = () => ({ status: 200, body: { on: true, changed: 1 } })) {
  const calls = [];
  const fetchImpl = async (url, opts) => {
    const body = JSON.parse(opts.body);
    calls.push({ url, headers: opts.headers, body });
    const a = await answer(calls.length, body, url);
    if (a instanceof Error) throw a;
    return { status: a.status, ok: a.status >= 200 && a.status < 300, json: async () => a.body ?? null };
  };
  return { calls, fetchImpl };
}
function timers() {
  const t = { list: [], now: 0 };
  t.setTimer = (fn, ms) => { const h = { fn, at: t.now + ms }; t.list.push(h); return h; };
  t.clearTimer = h => { t.list = t.list.filter(x => x !== h); };
  return t;
}
const make = (s, extra = {}) => new SiteFeed({ url: "https://example.invalid/", apikey: "public-key", key: KEY, game: GAME, fetchImpl: s.fetchImpl, ...extra });

test("(lm-1) new lines go in one call, joined by newlines, with the key, the game and the public key; Angel's own lines never", async () => {
  const s = site(), f = make(s);
  f.push({ text: "We reach the old mill.", kind: "voice", role: "player" });
  f.push({ text: "Angel answers here", kind: "angel", role: "angel" });
  f.push({ text: "Typed: the ferryman", kind: "text", role: "gm" });
  f.push({ text: "   ", kind: "voice" });
  await f.tick();
  assert.equal(s.calls.length, 1);
  assert.equal(s.calls[0].url, "https://example.invalid/rest/v1/rpc/journal_heard");
  assert.equal(s.calls[0].headers.apikey, "public-key");
  assert.equal(s.calls[0].headers["Content-Type"], "application/json");
  assert.deepEqual(s.calls[0].body, { in_key: KEY, in_game: GAME, in_text: "We reach the old mill.\nTyped: the ferryman" });
  await f.tick();
  assert.equal(s.calls.length, 1, "nothing new, nothing sent");
});

test("(lm-2) more than 4,000 characters is split into several calls, whole lines kept together", async () => {
  const lines = Array.from({ length: 30 }, (_, n) => `${n} ${"x".repeat(298)}`);
  const parts = batches(lines);
  assert.ok(parts.length > 1 && parts.every(p => p.length <= MAX_CALL_CHARS));
  assert.deepEqual(parts.join("\n").split("\n"), lines);
  const long = "y".repeat(9000);
  assert.deepEqual(batches([long]).map(p => p.length), [4000, 4000, 1000]);
  const s = site(), f = make(s);
  for (const l of lines) f.push({ text: l, kind: "voice" });
  await f.tick();
  assert.equal(s.calls.length, parts.length);
});

test("(lm-3) a refusal (401) is logged once and ends sending for the session; nothing is sent at the end either", async () => {
  const log = logger(), s = site(() => ({ status: 401, body: { message: "Only Angel can send heard text" } })), f = make(s, { log });
  f.push({ text: "one", kind: "voice" });
  await f.tick();
  f.push({ text: "two", kind: "voice" });
  await f.tick();
  await f.end();
  assert.equal(s.calls.length, 1);
  assert.equal(log.lines.filter(l => l[0] === "warn").length, 1);
  assert.match(log.lines[0][1], /Only Angel/);
  assert.ok(!log.lines.some(l => l[1].includes(KEY)), "the key is never in the log");
});

test("(lm-4) the network failing keeps the lines for the next round, logged once, and the order is kept", async () => {
  let down = true;
  const log = logger(), s = site(() => (down ? new Error("fetch failed") : { status: 200, body: { on: true, changed: 0 } })), f = make(s, { log });
  f.push({ text: "first", kind: "voice" });
  await f.tick();
  f.push({ text: "second", kind: "voice" });
  await f.tick();
  assert.equal(log.lines.filter(l => l[0] === "warn").length, 1, "one warning, not one a try");
  down = false;
  await f.tick();
  assert.equal(s.calls.at(-1).body.in_text, "first\nsecond");
  assert.match(log.lines.at(-1)[1], /answers again/);
  await f.tick();
  assert.equal(s.calls.length, 3);
});

test("(lm-5) a 500 is a try-again, not a refusal", async () => {
  let n = 0;
  const s = site(() => (++n === 1 ? { status: 500, body: {} } : { status: 200, body: { on: true } })), f = make(s);
  f.push({ text: "hello", kind: "voice" });
  await f.tick();
  assert.equal(f.stopped, false);
  await f.tick();
  assert.equal(s.calls.at(-1).body.in_text, "hello");
});

test("(lm-6) the GM's switch off: only the newest line, every 5 minutes; all of it every 3 s again once on; no end call unless names were marked", async () => {
  let on = false;
  const clock = { t: 0 }, log = logger();
  const s = site(() => ({ status: 200, body: { on, changed: on ? 1 : 0 } })), f = make(s, { now: () => clock.t, log });
  f.push({ text: "a", kind: "voice" });
  await f.tick();
  assert.equal(s.calls.length, 1);
  for (const [t, text] of [[3000, "b"], [30000, "c"], [120000, "d"]]) { clock.t = t; f.push({ text, kind: "voice" }); await f.tick(); }
  assert.equal(s.calls.length, 1, "nothing more inside 5 minutes");
  assert.deepEqual(f.waiting, ["d"], "only the newest line is kept");
  clock.t = 300000; await f.tick();
  assert.equal(s.calls.length, 2);
  assert.equal(s.calls[1].body.in_text, "d");
  on = true;
  clock.t = 600000; f.push({ text: "e", kind: "voice" }); await f.tick();
  clock.t = 603000; f.push({ text: "f", kind: "voice" }); f.push({ text: "g", kind: "voice" }); await f.tick();
  assert.deepEqual(s.calls.map(c => c.body.in_text).slice(2), ["e", "f\ng"], "on again: every line, every 3 s");
  assert.equal(log.lines.filter(([, l]) => /off for this game/.test(l)).length, 1);
  assert.equal(log.lines.filter(([, l]) => /on for this game again/.test(l)).length, 1);
  /* off the whole session: what waits isn't sent at the end, and no end call (nothing was marked) */
  const s2 = site(() => ({ status: 200, body: { on: false, changed: 0 } })), f2 = make(s2);
  f2.push({ text: "x", kind: "voice" }); await f2.tick();
  f2.push({ text: "y", kind: "voice" });
  await f2.end();
  assert.deepEqual(s2.calls.map(c => c.url.split("/").at(-1)), ["journal_heard"]);
  /* turned off after names were marked: the end call clears them */
  let on3 = true;
  const s3 = site(() => ({ status: 200, body: { on: on3, changed: on3 ? 2 : 0 } })), f3 = make(s3);
  f3.push({ text: "c", kind: "voice" }); await f3.tick();
  on3 = false;
  f3.push({ text: "d", kind: "voice" }); await f3.tick();
  await f3.end();
  assert.deepEqual(s3.calls.map(c => c.url.split("/").at(-1)), ["journal_heard", "journal_heard", "journal_heard_end"]);
});

test("(lm-17) while off, a line with \"journal\" in it brings checks 30 s and 2 minutes later; once on, no more", async () => {
  let on = false;
  const clock = { t: 0 };
  const s = site(() => ({ status: 200, body: { on, changed: 0 } })), f = make(s, { now: () => clock.t });
  f.push({ text: "a", kind: "voice" }); await f.tick();
  clock.t = 10000; f.push({ text: "Can you turn the live Journals back on?", kind: "voice" }); await f.tick();
  clock.t = 39000; await f.tick();
  assert.equal(s.calls.length, 1, "not before 30 s");
  clock.t = 40000; await f.tick();
  assert.equal(s.calls.length, 2);
  assert.match(s.calls[1].body.in_text, /Journals/);
  clock.t = 60000; f.push({ text: "one sec", kind: "voice" }); await f.tick();
  assert.equal(s.calls.length, 2, "no cue in that line");
  clock.t = 130000; await f.tick();
  assert.equal(s.calls.length, 3, "the 2-minute check");
  on = true;
  clock.t = 140000; f.push({ text: "the journal is up", kind: "voice" }); await f.tick();
  assert.equal(s.calls.length, 3, "a new cue: its check is 30 s later");
  clock.t = 170000; await f.tick();
  assert.equal(s.calls.length, 4);
  clock.t = 173000; f.push({ text: "b", kind: "voice" }); await f.tick();
  assert.equal(s.calls.length, 5, "on again: every 3 s");
});

test("(lm-18) review 20: more \"journal\" lines don't push the checks back; lines said during a check that comes back on are all sent; a failure while off keeps the 5-minute pace", async () => {
  let on = false, fail = false;
  const clock = { t: 0 };
  const s = site(() => fail ? { status: 500 } : { status: 200, body: { on, changed: 0 } }), f = make(s, { now: () => clock.t });
  f.push({ text: "a", kind: "voice" }); await f.tick();
  for (const t of [10000, 25000, 38000]) { clock.t = t; f.push({ text: `journal ${t}`, kind: "voice" }); await f.tick(); }
  clock.t = 40000; await f.tick();
  assert.equal(s.calls.length, 2, "the first cue's 30 s check still comes");
  /* a check in flight that comes back on: what is said meanwhile is kept */
  let release;
  const s2calls = [];
  const slow = { fetchImpl: async (url, opts) => { s2calls.push(JSON.parse(opts.body)); if (s2calls.length === 1) return { status: 200, ok: true, json: async () => ({ on: false }) }; if (s2calls.length === 2) await new Promise(r => { release = r; }); return { status: 200, ok: true, json: async () => ({ on: true }) }; } };
  const c2 = { t: 0 }, f2 = make(slow, { now: () => c2.t });
  f2.push({ text: "x", kind: "voice" }); await f2.tick();
  c2.t = 300000; f2.push({ text: "y", kind: "voice" });
  const going = f2.tick();
  f2.push({ text: "z1", kind: "voice" }); f2.push({ text: "z2", kind: "voice" });
  while (!release) await new Promise(r => setImmediate(r));
  release(); await going;
  c2.t = 303000; await f2.tick();
  assert.equal(s2calls.at(-1).in_text, "z1\nz2");
  /* a failure while off: still only every 5 minutes */
  fail = true;
  clock.t = 400000; f.push({ text: "c", kind: "voice" }); await f.tick();
  assert.equal(s.calls.at(-1).body.in_text, "c", "the 5-minute check, failing");
  const n = s.calls.length;
  clock.t = 410000; f.push({ text: "b", kind: "voice" }); await f.tick();
  assert.equal(s.calls.length, n, "not every 3 s after one failure");
});

test("(lm-7) the end sends what is waiting, then journal_heard_end with the key and game, once; a failing end never throws", async () => {
  const s = site(), f = make(s);
  f.push({ text: "last words", kind: "voice" });
  await f.end();
  await f.end();
  assert.deepEqual(s.calls.map(c => c.url.split("/").at(-1)), ["journal_heard", "journal_heard_end"]);
  assert.deepEqual(s.calls[1].body, { in_key: KEY, in_game: GAME });
  f.push({ text: "after", kind: "voice" });
  await f.tick();
  assert.equal(s.calls.length, 2, "nothing after the end");
  const bad = make(site(() => new Error("offline")), { log: logger() });
  await assert.doesNotReject(bad.end());
});

test("(lm-8) the timer runs a round every 3 s and stops at the end", async () => {
  const t = timers(), s = site(), f = make(s, { setTimer: t.setTimer, clearTimer: t.clearTimer });
  f.start();
  assert.equal(t.list.length, 1);
  assert.equal(t.list[0].at, 3000);
  f.push({ text: "x", kind: "voice" });
  const h = t.list.shift();
  h.fn();
  await f.sending;
  await new Promise(r => setImmediate(r));
  assert.equal(s.calls.length, 1);
  assert.equal(t.list.length, 1, "the next round is set");
  await f.end();
  assert.equal(t.list.filter(x => x.at === 3000).length, 0, "no round after the end");
  assert.equal(t.list.length, 0);
});

test("(lm-9) the transcript tells the feed of each line; a listener that throws never stops a line", () => {
  const got = [];
  const tr = new Transcript({ onLine: l => got.push(l.text) });
  tr.add({ speaker: "Sam", text: "hello there" });
  const bad = new Transcript({ onLine: () => { throw new Error("boom"); } });
  assert.ok(bad.add({ speaker: "Sam", text: "still kept" }));
  assert.deepEqual(got, ["hello there"]);
  assert.equal(bad.lines.length, 1);
});

test("(lm-10) the key file: read and trimmed, too short or missing is none; the key is blanked from the log", () => {
  assert.equal(readSiteKey("k", () => `\uFEFF${KEY}\r\n`).key, KEY);
  assert.match(readSiteKey("k", () => "short").why, /too short/);
  assert.match(readSiteKey("k", () => `${KEY}+/=`).why, /characters/);
  assert.match(readSiteKey("k", () => { throw Object.assign(new Error("nope"), { code: "ENOENT" }); }).why, /is missing/);
  assert.equal(readSiteKey("k", () => "short").key, undefined);
  assert.equal(isGameId(GAME), true);
  assert.equal(isGameId("Moonhollow"), false);
  const log = logger();
  assert.equal(feedFor({ name: "t", site: { game: GAME, url: "https://x.invalid", apikey: "p", keyFile: "k" } }, { log, readFile: () => "" }), null);
  assert.match(log.lines[0][1], /key file is empty/);
  const f = feedFor({ name: "t", site: { game: GAME, url: "https://x.invalid", apikey: "p", keyFile: "k" } }, { log, readFile: () => KEY });
  assert.ok(f instanceof SiteFeed);
  assert.equal(redact(`a ${KEY} b`), "a [hidden] b");
  assert.equal(feedFor({ name: "t" }, { log }), null, "no site block, no feed");
});

test("(lm-12) review 15: the end while a send is under way waits for it, sends nothing twice and then clears", async () => {
  let release;
  const gate = new Promise(r => { release = r; });
  const s = site(async n => { if (n === 1) await gate; return { status: 200, body: { on: true } }; }), f = make(s);
  f.push({ text: "one", kind: "voice" });
  const first = f.tick();
  f.push({ text: "two", kind: "voice" });
  const ending = f.end();
  release();
  await first; await ending;
  assert.deepEqual(s.calls.map(c => [c.url.split("/").at(-1), c.body.in_text]), [["journal_heard", "one"], ["journal_heard", "two"], ["journal_heard_end", undefined]]);
});

test("(lm-13) review 15: part 2 failing after part 1 went: only part 2 and later are sent again; a refusal during the end sends no clear", async () => {
  let n = 0;
  const s = site(() => (++n === 2 ? new Error("reset") : { status: 200, body: { on: true } })), f = make(s, { log: logger() });
  const lines = Array.from({ length: 20 }, (_, i) => `${i} ${"z".repeat(398)}`);
  for (const l of lines) f.push({ text: l, kind: "voice" });
  await f.tick();
  await f.tick();
  const sent = s.calls.filter(c => c.body.in_text).map(c => c.body.in_text);
  assert.deepEqual(sent.filter((_, i) => i !== 1).join("\n").split("\n"), lines, "every line once, in order");
  assert.equal(f.counts.lines, 20);
  const r = site(() => ({ status: 403, body: {} })), g = make(r, { log: logger() });
  g.push({ text: "x", kind: "voice" });
  await g.end();
  assert.deepEqual(r.calls.map(c => c.url.split("/").at(-1)), ["journal_heard"]);
});

test("(lm-14) review 15: a 404 (a wrong address) is a refusal; five failures in a row slow it to every 30 s; the waiting cap holds after a failure", async () => {
  const s = site(() => ({ status: 404, body: {} })), f = make(s, { log: logger() });
  f.push({ text: "x", kind: "voice" }); await f.tick();
  assert.equal(f.stopped, true);
  const clock = { t: 0 };
  const d = site(() => new Error("down")), g = make(d, { log: logger(), now: () => clock.t });
  g.push({ text: "x".repeat(30000), kind: "voice" });
  for (let i = 0; i < 5; i++) { clock.t += 3000; await g.tick(); }
  assert.equal(d.calls.length, 5, "one try a round while it fails");
  const before = d.calls.length;
  clock.t += 3000; await g.tick();
  assert.equal(d.calls.length, before, "slowed");
  clock.t += 30000; await g.tick();
  assert.ok(d.calls.length > before);
  g.push({ text: "y".repeat(30000), kind: "voice" });
  assert.ok(g.waiting.reduce((a, t) => a + t.length + 1, 0) <= 40000);
});

test("(lm-15) review 15: a feed told to wait for an earlier clear sends nothing until it is done; drop() sends nothing at all", async () => {
  let release;
  const s = site(), f = make(s);
  f.waitFor(new Promise(r => { release = r; }));
  f.push({ text: "new session", kind: "voice" });
  await f.tick();
  assert.equal(s.calls.length, 0);
  release(); await new Promise(r => setImmediate(r));
  await f.tick();
  assert.equal(s.calls.length, 1);
  const d = site(), g = make(d);
  g.push({ text: "x", kind: "voice" });
  g.drop();
  await g.end();
  assert.equal(d.calls.length, 0);
});

test("(lm-16) review 16: lines pushed while a send is under way, then the send failing: the cap holds before any later push", async () => {
  let release;
  const gate = new Promise(r => { release = r; });
  const s = site(async () => { await gate; return new Error("down"); }), f = make(s, { log: logger() });
  f.push({ text: "a".repeat(3000), kind: "voice" });
  const sending = f.tick();
  for (let i = 0; i < 4; i++) f.push({ text: String(i).repeat(9990), kind: "voice" });
  release();
  await sending;
  assert.ok(f.waiting.reduce((n, t) => n + t.length + 1, 0) <= 40000);
});

test("lm-19: the site feed never follows a redirect, so its key and the table's lines can't be sent on to another address (security note ABS-7)", async () => {
  const s = site(), redirects = [];
  const inner = s.fetchImpl;
  s.fetchImpl = (url, opts) => { redirects.push(opts.redirect); return inner(url, opts); };
  const f = make(s);
  f.push({ at: 1, speaker: "Mira", text: "We go to the old mill.", kind: "voice", userId: "p1", role: "player" });
  await f.tick();
  assert.ok(redirects.length >= 1);
  assert.ok(redirects.every(r => r === "error"));
});
