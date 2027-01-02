/* The quick answers (src/quick.mjs and its part of the session), with stand-ins: no paid call. */
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { Quick, callsHer, readQuick, quickAnswer } from "../src/quick.mjs";
import { Session } from "../src/session.mjs";
import { LiveFeed } from "../src/livefeed.mjs";
import { Transcript } from "../src/transcript.mjs";
import { gather } from "../src/capture.mjs";
import { DEFAULTS } from "../src/config.mjs";
import { FakeStream, tonePackets, sleep } from "./helpers.mjs";

class FakeVoice extends EventEmitter { stopSpeaking() {} inEchoWindow() { return false; } leave() {} shouldListen() { return true; } ignore() {} }
const made = []; afterEach(() => { for (const s of made.splice(0)) s.end(); });
function setup({ say = "Loud and clear. [on it]", words = ["Angel, can you hear us?"], share = {}, cfg = {}, sttMs = 0, askMs = 0, maxDollars = 3 } = {}) {
  const asked = [], heard = [], settled = [], pushed = [], logs = [], posted = [], voice = new FakeVoice();
  const quick = new Quick({ maxDollars, settle: l => settled.push(l.text), log: { info: m => logs.push(m), warn: m => logs.push(m) }, ask: async q => { asked.push(q); await sleep(askMs); if (say instanceof Error) throw say; return { raw: typeof say === "function" ? say(q) : say, dollars: 0.002 }; } });
  const s = new Session({ cfg: { ...DEFAULTS, hearingCheckMs: 3_600_000, ...cfg }, voice, quick, shared: share, post: { send: async t => { posted.push(t); return {}; } },
    stt: async () => { const t = words[Math.min(heard.length, words.length - 1)]; heard.push(t); await sleep(sttMs); if (t instanceof Error) throw t; return { text: t, seconds: 60 }; },
    tts: async () => [], gate: async () => { throw new Error("the old path ran"); }, answer: async () => { throw new Error("the old path ran"); }, speakerOf: id => ({ name: id, role: id === "Gem" ? "GM" : "player" }),
    transcript: new Transcript({ onLine: l => pushed.push(l) }), log: { info: m => logs.push(m), warn: m => logs.push(m), error: m => logs.push(m) } });
  made.push(s); return { s, quick, voice, asked, heard, settled, pushed, logs, posted };
}
const said = x => x.pushed.map(l => l.text), twice = (x, first, second) => { let n = 0; x.s.stt = async () => { const [ms, t] = n++ ? second : first; await sleep(ms); if (t instanceof Error) throw t; return { text: t, seconds: 60 }; }; };
const settle = () => sleep(80), P = tonePackets(1), at = Date.now();
const lull = (x, packets = P, userId = "Sam", startedAt = at) => x.voice.emit("lull", { userId, packets, startedAt });
const speech = (x, packets = P, userId = "Sam", startedAt = at) => x.voice.emit("speech", { userId, packets, startedAt, final: true });

test("(qk-1) her names as said and as transcribed; other words not", () => {
  for (const t of ["Angel, hi", "hey VA", "V a. Did you see", "V.A., look", "okay Ava", "AVA?", "angle, what"]) assert.ok(callsHer(t), t);
  for (const t of ["I have a sword", "the van", "avatar", "nova attack", "evangel", "lava"]) assert.ok(!callsHer(t), t);
});
test("(qk-2) the marks are read and never shown", () => {
  assert.deepEqual(readQuick("On my way. [on it]"), { text: "On my way.", handed: true });
  assert.deepEqual(readQuick("*Ha!* Nice."), { text: "Ha! Nice.", handed: false });
  assert.deepEqual(readQuick("[not me]"), { notMe: true }); assert.equal(readQuick(" "), null);
  assert.equal(readQuick("[on it]").handed, true); assert.ok(readQuick("[on it]").text); assert.equal(readQuick("<b>x</b>").text, "bx/b");
});
test("(qk-3) a pause gives the piece so far, again after more talk, and never after the end", async () => {
  const st = new FakeStream(), lulls = [], segs = []; gather(st, { maxPackets: 1000, lullMs: 40, onLull: l => lulls.push(l.packets.length), onSegment: s => segs.push(s.packets.length) });
  st.feed(P.slice(0, 5)); await sleep(70); assert.deepEqual(lulls, [5]); await sleep(60); assert.deepEqual(lulls, [5], "once a pause");
  st.feed(P.slice(0, 3)); await sleep(70); assert.deepEqual(lulls, [5, 8]); st.feed(P.slice(0, 1)); st.end(); await sleep(70); assert.deepEqual(lulls, [5, 8]); assert.deepEqual(segs, [9]);
});
test("(qk-4) begun at the pause, said when the piece turns out the same; heard and paid once; the old path never runs", async () => {
  const x = setup(); await x.s.start(); lull(x); await settle(); assert.equal(x.asked.length, 1); assert.equal(x.pushed.length, 0, "nothing is shown before the piece is whole");
  speech(x); await settle(); assert.equal(x.heard.length, 1); assert.equal(x.asked.length, 1);
  assert.deepEqual(x.pushed.map(l => [l.speaker, l.text]), [["Sam", "Angel, can you hear us?"], ["Angel", "Loud and clear."]]);
  assert.deepEqual(x.posted, ["-# Sam: Angel, can you hear us?\nLoud and clear."]);
  assert.equal(x.pushed[0].mark.quick, true); assert.equal(x.pushed[1].mark.re, x.pushed[0]); assert.equal(x.pushed[1].mark.handed, true);
  assert.ok(!JSON.stringify(x.pushed).includes("mark"), "the marks stay out of the file");
  assert.ok(Math.abs(x.s.costs.claude - 0.002) < 1e-9); assert.ok(x.s.costs.stt > 0.004 && x.s.costs.stt < 0.008); assert.ok(!x.logs.some(m => /old path/.test(m)), x.logs.join());
});
test("(qk-5) the speaker goes on: the early answer is thrown away and the whole question gets its own", async () => {
  const x = setup({ words: ["Angel, can you", "Angel, can you sing?"], say: q => (/sing/.test(q.last) ? "La la la." : "Can I what?") }); await x.s.start();
  lull(x, P.slice(0, 30)); await settle(); speech(x); await settle();
  assert.deepEqual(x.pushed.map(l => l.text), ["Angel, can you sing?", "La la la."]); assert.equal(x.asked.length, 2); assert.ok(Math.abs(x.s.costs.claude - 0.004) < 1e-9);
});
test("(qk-6) a piece that ends before its side hearing is back uses it all the same", async () => {
  const x = setup({ sttMs: 40, askMs: 20 }); await x.s.start(); lull(x); speech(x); await sleep(200); assert.equal(x.heard.length, 1); assert.equal(x.asked.length, 1); assert.equal(x.pushed.length, 2);
});
test("(qk-7) talk that isn't for her costs no answer; no pause heard, the whole piece still gets one", async () => {
  const x = setup({ words: ["pass the chips", "VA, hello"] }); await x.s.start(); speech(x); await settle(); assert.equal(x.asked.length, 0); assert.equal(x.pushed[0].mark, undefined);
  speech(x, P, "Sam", at + 5000); await settle(); assert.equal(x.asked.length, 1); assert.equal(x.pushed.length, 3);
});
test("(qk-8) the one she answered may go on without her name, and is told so; others may not", async () => {
  const x = setup({ words: ["Angel, hi", "and how are you?", "nice dice"], say: q => (/wasn't said/.test(q.last) ? "[not me]" : "Hello you.") }); await x.s.start();
  speech(x); await settle(); speech(x, P, "Sam", at + 3000); await settle(); assert.equal(x.asked.length, 2); assert.deepEqual(x.settled, ["and how are you?"]); assert.equal(x.pushed.length, 3, "not for her: nothing said");
  speech(x, P, "Kim", at + 6000); await settle(); assert.equal(x.asked.length, 2);
});
test("(qk-9) a failed answer or hearing loses no line, and the line stays marked for the bridge to hand on", async () => {
  const x = setup({ say: new Error("Claude answered 529") }); await x.s.start(); lull(x); await settle(); speech(x); await settle();
  assert.deepEqual(x.pushed.map(l => l.text), ["Angel, can you hear us?"]); assert.equal(x.pushed[0].mark.quick, true); assert.ok(x.s.costs.claude > 0);
  const y = setup({ words: [new Error("Deepgram 500"), "Angel, hi"] }); await y.s.start(); lull(y); await settle(); speech(y); await settle(); assert.deepEqual(y.pushed.map(l => l.text), ["Angel, hi", "Loud and clear."]);
});
test("(qk-10) past her own limit, or near the session's, lines go on unmarked and nothing is asked", async () => {
  const x = setup({ maxDollars: 0.031 }); await x.s.start(); speech(x); await settle(); speech(x, P, "Sam", at + 3000); await settle(); assert.equal(x.asked.length, 1); assert.equal(x.pushed.at(-1).mark, undefined); assert.equal(x.pushed.length, 3);
  const y = setup({ cfg: { maxSessionDollars: 1 } }); await y.s.start(); lull(y); speech(y); await settle(); assert.equal(y.asked.length, 0); assert.equal(y.pushed.length, 1);
});
test("(qk-11) at most four side hearings a piece, none over 15 s, none for a shared account", async () => {
  const x = setup({ words: ["so anyway"] }); await x.s.start(); for (let i = 1; i <= 7; i++) { lull(x, P.slice(0, 25 + i)); await sleep(5); } assert.equal(x.heard.length, 4);
  lull(x, tonePackets(16), "Kim"); await settle(); assert.equal(x.heard.length, 4);
  const y = setup({ share: { Sam: ["Sam", "Lee"] } }); await y.s.start(); lull(y); await settle(); assert.equal(y.heard.length, 0);
});
test("(qk-12) on the wire: the marks point at the line's number", async () => {
  const sent = [], f = new LiveFeed({ url: "http://x", key: null, table: "t", session: "s" }); f.post = async l => { sent.push(...l); return null; };
  const t = new Transcript({ onLine: l => f.push(l) }); t.add({ at: 1, speaker: "A", text: "chat" });
  const a = t.add({ at: 2, speaker: "A", text: "Angel?", mark: { quick: true } }); t.add({ at: 3, speaker: "Angel", text: "Yes?", kind: "angel", mark: { re: a, handed: true } }); f.settle(a); await settle();
  assert.deepEqual(sent.map(l => [l.n, l.role, !!l.quick, l.re, !!l.handed, !!l.skip]), [[1, "player", false, undefined, false, false], [2, "player", true, undefined, false, false], [3, "angel", false, 2, true, false], [4, "angel", false, 2, false, true]]);
});
test("(qk-13) the call: one try, the prompt cached, effort low; a refused or cut-off reply isn't said", async () => {
  let body, o; const claude = { create: async (b, x) => { body = b; o = x; return { stop_reason: "end_turn", content: [{ type: "thinking", thinking: "" }, { type: "text", text: "Hi." }], usage: {} }; }, cost: () => 0.5 };
  assert.deepEqual(await quickAnswer({ claude, model: "m", lines: "", last: "A: Angel" }), { raw: "Hi.", dollars: 0.5 }); assert.equal(o.retries, 0); assert.equal(body.system[0].cache_control.type, "ephemeral"); assert.equal(body.output_config.effort, "low"); assert.match(body.messages[0].content, /A: Angel$/);
  claude.create = async () => ({ stop_reason: "refusal", content: [{ type: "text", text: "I" }] }); assert.equal((await quickAnswer({ claude, model: "m", lines: "", last: "" })).raw, "");
});
test("(qk-14) \"Angel, stop\" cuts her off and gets no quick answer, and the line goes to the chat unmarked", async () => {
  const x = setup({ words: ["Angel, stop."] }); let cut = 0; x.voice.stopSpeaking = () => { cut++; }; await x.s.start(); speech(x); await settle();
  assert.equal(cut, 1); assert.equal(x.asked.length, 0); assert.deepEqual(x.pushed.map(l => [l.text, l.mark]), [["Angel, stop.", undefined]]);
});
test("(qk-15) a call still out when the session ends is waited for and counted", async () => {
  const x = setup({ askMs: 120 }); await x.s.start(); lull(x); await sleep(30); assert.equal(x.asked.length, 1); const s = x.s.end(); assert.equal(s.costs.claude, 0);
  await x.s.settled(); assert.ok(Math.abs(x.s.costs.claude - 0.002) < 1e-9);
  const y = setup({ sttMs: 120 }); await y.s.start(); speech(y); await sleep(30); y.s.end(); await y.s.settled(); assert.ok(y.s.costs.stt > 0); assert.equal(y.asked.length, 0);
});
test("(qk-16) the last lines go even when the bridge can't take one of them", async () => {
  const sent = [], f = new LiveFeed({ url: "http://x", key: null, table: "t", session: "s", waits: [1] }); let open = false, ended = 0;
  f.post = async (l, end) => { if (!open) return "no answer in time"; if (l.some(x => x.text === "bad")) return "the bridge said 400"; sent.push(...l.map(x => x.text)); if (end) ended++; return null; };
  for (const text of ["a", "bad", "b"]) f.push({ at: 1, speaker: "A", text }); f.clearTimer(f.timer); open = true; await f.end(); assert.deepEqual(sent, ["a", "b"]); assert.equal(ended, 1);
});
test("(qk-17) a speech cut at 30 s is written down and not answered in the middle", async () => {
  const x = setup({ words: ["Angel, so what I want to know is", "whether I can jump that far?"] }); await x.s.start();
  x.voice.emit("speech", { userId: "Sam", packets: P, startedAt: at, final: false }); await settle(); assert.equal(x.asked.length, 0); assert.equal(x.pushed.length, 1); assert.equal(x.pushed[0].mark, undefined, "her name in it calls the chat");
  speech(x, P, "Sam", at + 1000); await settle(); assert.equal(x.asked.length, 0); assert.equal(x.pushed.length, 2);
});
test("(qk-18) one speaker's lines go out in the order they were said, a slow one first; another speaker isn't held up", async () => {
  const x = setup({ words: ["first", "second", "third"] }); let n = 0; x.s.stt = async () => { const k = n++; await sleep(k ? 5 : 150); return { text: ["first", "second", "third"][k], seconds: 1 }; }; await x.s.start();
  speech(x); speech(x, P, "Sam", at + 2000); speech(x, P, "Kim", at + 3000); await sleep(60); assert.deepEqual(x.pushed.map(l => l.text), ["third"]); await sleep(200); assert.deepEqual(x.pushed.map(l => l.text), ["third", "first", "second"]); assert.equal(x.s.heardOrder.size, 0);
});
test("(qk-19) a quiet piece is tried on the side four times at most, and only three people at once", async () => {
  const quiet = Array.from({ length: 50 }, () => Buffer.from([0xf8, 0xff, 0xfe])), x = setup(); await x.s.start(); let made = 0; const was = x.s.newDecoder.bind(x.s); x.s.newDecoder = () => { made++; return was(); };
  for (let i = 1; i <= 9; i++) { lull(x, quiet.slice(0, 30 + i)); while (x.s.sideNow) await sleep(2); } assert.equal(made, 4); assert.equal(x.heard.length, 0); assert.equal(x.s.sideNow, 0);
  const y = setup({ words: ["hm"], sttMs: 400 }); await y.s.start(); for (const u of ["A", "B", "C", "D", "E"]) lull(y, P, u); await sleep(250); assert.equal(y.heard.length, 3); await sleep(500); assert.equal(y.s.sideNow, 0);
});
test("(qk-20) somebody who opts out in the middle: their words start no answer", async () => {
  const x = setup({ sttMs: 40 }); await x.s.start(); lull(x); x.voice.shouldListen = () => false; await settle(); assert.equal(x.asked.length, 0);
});
test("(qk-21) two calls at once can't run past the limit together", async () => {
  const x = setup({ maxDollars: 0.05, askMs: 40 }); await x.s.start(); speech(x); speech(x, P, "Kim", at + 10); await sleep(150); assert.equal(x.asked.length, 1); assert.equal(x.pushed.filter(l => l.kind !== "angel").length, 2);
});
/* review 3 (ChatGPT's second look, 2027-01-02) */
test("(qk-22) a side hearing that hangs gets company, and whichever brings words is used: nothing heard is lost, one answer", async () => {
  const x = setup(); twice(x, [4300, "Angel, hi"], [900, new Error("503")]); await x.s.start(); lull(x); await sleep(20); speech(x); await sleep(4600); assert.deepEqual(said(x), ["Angel, hi", "Loud and clear."]); assert.equal(x.asked.length, 1); assert.equal(x.pushed[0].mark.quick, true);
  const y = setup(); twice(y, [4600, "Angel, hi"], [100, "Angel, hello"]); await y.s.start(); lull(y); await sleep(20); speech(y); await sleep(5000); assert.deepEqual(said(y), ["Angel, hello", "Loud and clear."]); assert.equal(y.asked.length, 1, "the late one starts nothing");
});
test("(qk-23) after those four seconds nothing new is bought for a session that ended, somebody who opted out, or past the cap", async () => {
  const run = async change => { const x = setup(); twice(x, [4300, "Angel, hi"], [1, "again"]); let calls = 0; const was = x.s.stt; x.s.stt = (...a) => { calls++; return was(...a); }; await x.s.start(); lull(x); await sleep(20); speech(x); await sleep(200); change(x); await sleep(4300); return [calls, said(x), x.asked.length]; };
  const [a, b, c] = await Promise.all([run(x => { x.voice.shouldListen = () => false; }), run(x => x.s.end()), run(x => { x.s.costs.stt = 99; })]);
  assert.deepEqual(a, [1, [], 0]); assert.deepEqual(b, [1, [], 0]); assert.deepEqual(c, [1, ["Angel, hi"], 0]);
});
test("(qk-24) a short, failed or empty piece doesn't let the next one pass an earlier slow one", async () => {
  for (const middle of ["short", "fails"]) {
    const x = setup(); let n = 0; x.s.stt = async () => { const k = n++; if (k === 0) { await sleep(150); return { text: "first", seconds: 1 }; } if (middle === "fails" && k === 1) throw new Error("500"); return { text: "last", seconds: 1 }; }; await x.s.start();
    speech(x); speech(x, middle === "short" ? P.slice(0, 2) : P, "Sam", at + 2000); speech(x, P, "Sam", at + 4000); await sleep(60); assert.deepEqual(said(x), []); await sleep(200); assert.deepEqual(said(x), ["first", "last"], middle); assert.equal(x.s.heardOrder.size, 0);
  }
});
test("(qk-25) words already heard are written down when the session ends, though an earlier piece is still out", async () => {
  const x = setup(); twice(x, [200, "too late"], [1, "I choose the left door."]); await x.s.start(); speech(x); speech(x, P, "Sam", at + 2000); await sleep(50); assert.deepEqual(said(x), []); x.s.end(); assert.deepEqual(said(x), ["I choose the left door."]); await sleep(250); assert.equal(x.pushed.length, 1);
});
test("(qk-26) \"Angel, stop\" works at once behind a slow piece, and starts no answer at the pause", async () => {
  const x = setup(); let n = 0, cut = 0; x.voice.stopSpeaking = () => { cut++; }; x.s.stt = async () => { if (!n++) { await sleep(250); return { text: "so", seconds: 1 }; } return { text: "Angel, stop.", seconds: 1 }; }; await x.s.start();
  speech(x); lull(x, P, "Sam", at + 2000); await sleep(40); speech(x, P, "Sam", at + 2000); await sleep(60); assert.equal(cut, 1); assert.deepEqual(said(x), []); assert.equal(x.asked.length, 0); await sleep(250); assert.deepEqual(said(x), ["so", "Angel, stop."]);
});
test("(qk-27) going on without her name counts from when they spoke, not from when the words came back", () => {
  let now = 1e6; const q = new Quick({ ask: async () => ({ raw: "x" }), now: () => now }); q.said("Sam", 0, false); now += 21200; assert.ok(q.wants("Sam", "and how far?", 1e6 + 14000)); assert.ok(!q.wants("Sam", "and how far?", 1e6 + 20500)); assert.ok(!q.wants("Kim", "and how far?", 1e6 + 14000));
});
test("(qk-28) a long speech whose first half called the chat is the chat's to the end; the next question isn't", async () => {
  const x = setup({ words: ["Angel, what I want to know is", "whether, Angel, I can jump that far", "Angel, and you?"] }); await x.s.start();
  x.voice.emit("speech", { userId: "Sam", packets: P, startedAt: at, final: false }); await settle(); speech(x, P, "Sam", at + 1010); await settle(); assert.equal(x.asked.length, 0); assert.equal(x.pushed.length, 2);
  speech(x, P, "Sam", at + 6000); await settle(); assert.equal(x.asked.length, 1);
});
test("(qk-29) people pausing together are decoded one at a time, with the others' sound let in between", async () => {
  const x = setup({ words: ["hm"] }); await x.s.start(); const log = [], was = x.s.newDecoder.bind(x.s); x.s.newDecoder = () => { log.push("decode"); setImmediate(() => log.push("sound")); return was(); };
  for (const u of ["A", "B", "C"]) lull(x, P, u); assert.deepEqual(log, []); await settle(); assert.deepEqual(log.slice(0, 5), ["decode", "sound", "decode", "sound", "decode"]);
});
test("(qk-32) the hearing that loses can't throw the winner's answer away, and its cost is still counted", async () => {
  const x = setup({ words: [""] }); let n = 0; x.s.stt = async () => { const k = n++; await sleep([5200, 4100, 700][k]); return { text: ["so", "Angel, hi", "Angel, hi"][k], seconds: 60 }; }; await x.s.start();
  speech(x); await sleep(10); lull(x, P, "Sam", at + 2000); await sleep(20); speech(x, P, "Sam", at + 2000); await sleep(4900); assert.equal(x.asked.length, 1); assert.deepEqual(said(x), []); await sleep(500); assert.deepEqual(said(x), ["so", "Angel, hi", "Loud and clear."]); assert.equal(x.asked.length, 1);
  const y = setup(); twice(y, [4200, "Angel, hi"], [900, "Angel, hi"]); await y.s.start(); lull(y); await sleep(20); speech(y); await sleep(4300); const one = y.s.costs.stt; y.s.end(); await y.s.settled(); assert.ok(Math.abs(y.s.costs.stt - 2 * one) < 1e-9, `${one} ${y.s.costs.stt}`);
});
test("(qk-33) a stop from a shared account works too; talk begun long before her answer isn't a follow-up; a side hearing waiting its turn is dropped at an opt-out", async () => {
  const x = setup({ share: { Sam: ["Sam", "Lee"] }, words: ["Angel, stop."] }); let cut = 0; x.voice.stopSpeaking = () => { cut++; }; await x.s.start(); speech(x); await settle(); assert.equal(cut, 1);
  const q = new Quick({ ask: async () => ({ raw: "x" }), now: () => 1e6 }); q.said("Sam", 0, false); assert.ok(q.wants("Sam", "oh and", 1e6 - 3000)); assert.ok(!q.wants("Sam", "so anyway", 1e6 - 12000));
  const y = setup(); await y.s.start(); lull(y); y.voice.shouldListen = () => false; await settle(); assert.equal(y.heard.length, 0);
});
test("(qk-34) a long speech with short pauses stays the chat's: its first half ends by the clock", async () => {
  const x = setup({ words: ["Angel, what I want to know is", "whether, Angel, I can jump that far"] }); await x.s.start();
  x.voice.emit("speech", { userId: "Sam", packets: P, startedAt: at, final: false, endedAt: at + 4000 }); await settle(); speech(x, P, "Sam", at + 4020); await settle(); assert.equal(x.asked.length, 0);
});
