/* From the 2026-12-05 game (a table where the owner plays): a stop heard before her "I'm ready" goes over the table (se-19), anyone's
   bare "stop" while she speaks (se-20, q-4), and the follow-up check told who else spoke since her answer (se-21, q-3).
   Stand-ins for Discord, Deepgram and Claude. */
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { Session } from "../src/session.mjs";
import { DEFAULTS } from "../src/config.mjs";
import { tonePackets, sleep } from "./helpers.mjs";

class FakeVoice extends EventEmitter {
  constructor() { super(); this.spoken = []; this.stops = 0; this.speakMs = 0; this.periods = []; this.cut = null; }
  /* with speakMs set, each clip takes that long and is in her own speech; stopSpeaking ends it early, as live */
  speak(clips, { onStart } = {}) { onStart?.();
    this.spoken.push(...clips.map(String));
    if (!this.speakMs) return Promise.resolve();
    const p = [Date.now(), null];
    this.periods.push(p);
    return new Promise(r => {
      const t = setTimeout(done, this.speakMs * clips.length);
      function done() { clearTimeout(t); if (p[1] === null) p[1] = Date.now(); r(); }
      this.cut = done;
    });
  }
  ownSpeech() { return this.periods; }
  stopSpeaking() { this.stops++; this.cut?.(); }
  inEchoWindow() { return false; }
  ignore() {}
  leave() {}
  talk(userId, speaking, at = Date.now()) { this.emit("talking", { userId, speaking, at }); }
}

const made = [];
afterEach(() => { for (const x of made.splice(0)) { try { x.end(); } catch { /* already ended */ } } });

const FAST = { silenceMs: 0, busyBlipMs: 30, busyPauseMs: 40, busyFirstWaitMs: 300, busyGapMs: 80, busyMaxHoldMs: 3000, cutInHearMs: 2500, ackPhrase: "" };

function setup({ stt, cfg = {}, readyMs = 0, gate = a => ({ toAngel: true, complete: true, stop: false, question: a.bareText }) } = {}) {
  const voice = new FakeVoice();
  const posted = [], readies = [], asked = [], gates = [], logs = [];
  const post = { send: async text => { const m = { text, edits: [], edit: async t => { m.edits.push(t); }, delete: async () => { m.deleted = true; } }; posted.push(m); return m; } };
  const s = new Session({
    cfg: { ...DEFAULTS, ...FAST, ...cfg },
    voice, post, stt,
    tts: async text => [Buffer.from(`clip:${text}`)],
    gate: async a => { gates.push(a); return { dollars: 0.0001, ...gate(a) }; },
    hold: async () => ({ dollars: 0.0001, kind: "none" }),
    readyLine: async a => { readies.push(a); if (readyMs) await sleep(readyMs); return { dollars: 0.0001, text: "Got it, whenever you're ready." }; },
    answer: async q => { asked.push(q); return { say: `Answer to: ${q.question}`, sources: [], lookups: 1, dollars: 0.02 }; },
    speakerOf: id => ({ name: { p1: "Mira", p2: "Sam", p3: "Dana" }[id] ?? id, role: "player" }),
    log: { info: m => { logs.push(m); if (process.env.DBG) console.log(Date.now() % 100000, m); }, warn: m => logs.push(m), error() {}, debug() {} },
  });
  made.push(s);
  return { s, voice, posted, readies, asked, gates, logs };
}

const speech = (voice, userId, at = Date.now(), seconds = 1) => voice.emit("speech", { userId, packets: tonePackets(seconds), startedAt: at, final: true });
const until = async (cond, ms = 3000) => { const end = Date.now() + ms; while (!cond()) { if (Date.now() > end) throw new Error("timed out waiting"); await sleep(5); } };
async function started(x) { await x.s.start(); if (x.s.floor) x.s.floor.pollMs = 5; return x; }

/* each piece's text, in order; a function entry is awaited first (a piece still with the transcriber) */
const scripted = list => async () => { const next = list.shift(); if (typeof next === "function") return { text: await next(), seconds: 1 }; return { text: next ?? "", seconds: 1 }; };

test("(se-19) 'Angel stop' still with the transcriber when she would cut in: she waits for it, and says no 'I'm ready'", async () => {
  let release;
  const slow = new Promise(r => { release = r; });
  const x = await started(setup({ stt: scripted(["Angel, how do you remove enfeebled?", () => slow.then(() => "Angel Stop")]) }));
  x.voice.talk("p3", true, Date.now() - 500);  // the table is busy
  speech(x.voice, "p1");
  await until(() => x.s.holding);              // her answer is ready, she waits
  speech(x.voice, "p2");                       // Sam's piece has ended and is being transcribed
  await until(() => x.readies.length === 1);
  await sleep(500);                            // past the first wait: before the fix she cut in here
  assert.deepEqual(x.voice.spoken, [], "no 'I'm ready' over a piece still being heard");
  release();
  await x.s.answering;
  assert.deepEqual(x.voice.spoken, [], "the stop drops it: nothing said");
  assert.ok(x.logs.some(m => /Sam said stop/.test(m)));
  assert.match(x.posted[0].edits.at(-1) ?? "", /Answer to/, "the written answer stays");
});

test("(se-19) a piece with the transcriber that is only table talk: she cuts in once it is heard", async () => {
  let release;
  const slow = new Promise(r => { release = r; });
  const x = await started(setup({ stt: scripted(["Angel, how do you remove enfeebled?", () => slow.then(() => "There's a treat condition feat.")]) }));
  x.voice.talk("p3", true, Date.now() - 500);
  speech(x.voice, "p1");
  await until(() => x.s.holding);
  speech(x.voice, "p2");
  await sleep(500);
  assert.deepEqual(x.voice.spoken, [], "waiting for the piece");
  release();
  await until(() => x.voice.spoken.length === 1);
  assert.deepEqual(x.voice.spoken, ["clip:Got it, whenever you're ready."], "then she cuts in as before");
});

test("(se-19) a piece stuck with the transcriber holds her cut-in back at most cutInHearMs", async () => {
  const x = await started(setup({ cfg: { cutInHearMs: 200 }, stt: scripted(["Angel, how do you remove enfeebled?", () => new Promise(() => {})]) }));
  x.voice.talk("p3", true, Date.now() - 500);
  speech(x.voice, "p1");
  await until(() => x.s.holding);
  speech(x.voice, "p2");
  await until(() => x.voice.spoken.length === 1, 2000);
  assert.deepEqual(x.voice.spoken, ["clip:Got it, whenever you're ready."]);
});

test("(se-20) anyone's bare 'Stop.' while she speaks cuts her off (q-4); the same word when she is quiet is table talk", async () => {
  const x = await started(setup({ stt: scripted(["Angel, what does grabbed do?", "Stop.", "Stop."]) }));
  x.voice.speakMs = 400;
  speech(x.voice, "p1");
  await until(() => x.voice.spoken.length === 1);
  speech(x.voice, "p2");                       // said while she speaks
  await until(() => x.voice.stops >= 1, 1500);
  assert.ok(x.logs.some(m => /Sam said stop/.test(m)), "logged as a stop");
  await x.s.answering;
  const stopsThen = x.voice.stops;
  const gatesThen = x.gates.length;
  await sleep(1700);                           // past the gap allowed between her sentences
  speech(x.voice, "p2");                       // said with her quiet
  await sleep(150);
  assert.equal(x.voice.stops, stopsThen, "not a stop when she isn't speaking");
  assert.equal(x.gates.length, gatesThen, "and, without her name, not even checked");
});

test("(se-21) a reply without her name is checked as a follow-up, told who else spoke since her answer (q-3)", async () => {
  const x = await started(setup({ cfg: { busyTable: false }, stt: scripted(["Angel, how do you remove enfeebled?", "Restoration also lowers it.", "So it must have its own way of being removed."]) }));
  speech(x.voice, "p1");
  await until(() => x.voice.spoken.length === 1);
  await x.s.answering;
  await sleep(20);
  speech(x.voice, "p2");                       // Sam talks to the table
  await sleep(50);
  speech(x.voice, "p1");                       // Mira, no name, inside her reply window
  await until(() => x.gates.length === 2);
  assert.equal(x.gates[1].replying, true);
  assert.deepEqual(x.gates[1].others, ["Sam"], "the check is told Sam spoke since her answer");
});

test("(se-21) with nobody else heard since her answer, the follow-up check gets no names", async () => {
  const x = await started(setup({ cfg: { busyTable: false }, stt: scripted(["Angel, how do you remove enfeebled?", "And with Restoration?"]) }));
  speech(x.voice, "p1");
  await until(() => x.voice.spoken.length === 1);
  await x.s.answering;
  await sleep(20);
  speech(x.voice, "p1");
  await until(() => x.gates.length === 2);
  assert.equal(x.gates[1].replying, true);
  assert.equal(x.gates[1].others, undefined);
});

test("(se-19) the wait never runs into the hold's limit: no 'I'm ready' said at the limit and then the answer let go (review 19)", async () => {
  const x = await started(setup({ readyMs: 700, cfg: { busyMaxHoldMs: 1000 }, stt: scripted(["Angel, how do you remove enfeebled?", () => new Promise(() => {})]) }));
  x.voice.talk("p3", true, Date.now() - 500);
  speech(x.voice, "p1");
  await until(() => x.s.holding);
  speech(x.voice, "p2");                       // stuck with the transcriber
  await until(() => x.s.counts.letGo === 1, 3000);
  await x.s.answering;
  assert.deepEqual(x.voice.spoken, [], "nothing said at the limit");
});

test("(se-19) talk that ended a moment ago, its piece not sent yet: waited for too; 'Angel stop' in it means no 'I'm ready' (review 19)", async () => {
  const x = await started(setup({ cfg: { minUtteranceMs: 100 }, stt: scripted(["Angel, how do you remove enfeebled?", "Angel stop"]) }));
  x.voice.talk("p3", true, Date.now() - 500);  // the table stays busy
  speech(x.voice, "p1");
  await until(() => x.s.holding);
  const began = Date.now();
  x.voice.talk("p2", true, began);             // Sam starts after the question
  await sleep(250);
  x.voice.talk("p2", false);                   // and stops just before she would cut in
  await sleep(130);
  speech(x.voice, "p2", began);                // his piece reaches her a moment later
  await x.s.answering;
  await sleep(50);
  assert.deepEqual(x.voice.spoken, [], "no 'I'm ready' over it");
  assert.ok(x.logs.some(m => /Sam said stop/.test(m)));
});

test("(se-20) a bare stop said in the gap between two sentences of her answer counts; one said long after doesn't; her own echo doesn't (review 19)", async () => {
  const x = await started(setup({ stt: scripted([]) }));
  const now = Date.now();
  x.voice.periods = [[now - 4000, now - 2500], [now - 2200, now - 800]];
  assert.ok(x.s.isStop("Stop.", now - 2400, now - 2300), "in the gap between clips");
  assert.ok(x.s.isStop("Stop.", now - 500, now - 200), "just after a clip, before the next");
  assert.ok(!x.s.isStop("Stop.", now + 1500, now + 1800), "long after she finished");
  x.voice.inEchoWindow = () => true;
  x.s.lastSaid = "That's enough.";
  assert.ok(!x.s.isStop("That's enough.", now - 1000, now - 900), "her own words coming back");
});

test("(se-21) the names left out: talk begun before her answer ended, and her answer coming back through a mic (review 19)", async () => {
  const x = await started(setup({ stt: scripted([]) }));
  const from = Date.now() - 1000;
  x.s.lastSaid = "Enfeebled has no cure of its own.";
  x.voice.inEchoWindow = at => at < from + 2500;
  x.s.transcript.add({ at: from - 3000, end: from + 500, userId: "p3", speaker: "Dana", role: "player", text: "Mhmm, right.", kind: "voice" });
  x.s.transcript.add({ at: from + 100, end: from + 900, userId: "p2", speaker: "Sam", role: "player", text: "Enfeebled has no cure of its own.", kind: "voice" });
  assert.deepEqual(x.s.othersSince(from, "p1"), []);
  x.s.transcript.add({ at: from + 3000, end: from + 4000, userId: "p2", speaker: "Sam", role: "player", text: "Treat condition works.", kind: "voice" });
  assert.deepEqual(x.s.othersSince(from, "p1"), ["Sam"]);
});
