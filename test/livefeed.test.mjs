/* What is said at the table sent to the owner's bridge (src/livefeed.mjs), with a stand-in bridge. */
import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { LiveFeed, liveFeedFor, readFeed, main } from "../src/livefeed.mjs";
import { Transcript } from "../src/transcript.mjs";
import { sleep } from "./helpers.mjs";

const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
const until = async f => { for (let i = 0; i < 200 && !f(); i++) await sleep(10); assert.ok(f(), "in time"); };
const logger = () => { const out = []; const add = m => out.push(m); return { out, info: add, warn: add, error: add }; };
/* a bridge that checks the signature the way the real one does */
async function bridge() {
  const b = { status: 200, got: [], bad: 0 };
  const s = http.createServer((q, r) => { const p = []; q.on("data", d => p.push(d)); q.on("end", () => {
    const body = Buffer.concat(p), h = q.headers, hash = crypto.createHash("sha256").update(body).digest("hex");
    const ok = h["x-draft-hash"] === hash && crypto.verify(null, Buffer.from(`POST\n/table/lines\n${h["x-draft-time"]}\n${h["x-draft-nonce"]}\n${hash}`), publicKey, Buffer.from(h["x-draft-sig"], "base64"));
    if (!ok) b.bad++; if (b.hang) return; if (b.status === 200) b.got.push(JSON.parse(body)); r.writeHead(b.status, b.status === 302 ? { location: "/elsewhere" } : {}); r.end("{}"); }); });
  await new Promise(r => s.listen(0, "127.0.0.1", r)); b.url = `http://127.0.0.1:${s.address().port}`; b.close = () => { s.close(); s.closeAllConnections(); };
  return b;
}
const make = (b, o = {}) => new LiveFeed({ url: b.url, key: privateKey, table: "t", session: "s", log: o.log, waits: [30, 60], ...o });
const line = (text, o = {}) => ({ at: 1000, speaker: "Dana", role: "GM", kind: "voice", text, userId: "123456789012345678", ...o });

test("lf-1: a line goes at once, signed, with who said it, their role and a number; no Discord id", async () => {
  const b = await bridge(); try {
    const f = make(b); f.push(line("one")); await until(() => b.got.length === 1); f.push(line("two", { role: "player", speaker: "Sam" })); f.push(line("hi", { kind: "angel" })); await until(() => b.got.flatMap(g => g.lines).length === 3);
    assert.equal(b.bad, 0);
    assert.deepEqual(b.got.flatMap(g => g.lines), [{ n: 1, at: 1000, who: "Dana", role: "GM", text: "one" }, { n: 2, at: 1000, who: "Sam", role: "player", text: "two" }, { n: 3, at: 1000, who: "Dana", role: "angel", text: "hi" }]);
    await f.end(); assert.equal(b.got.at(-1).ended, true);
  } finally { b.close(); }
});
test("lf-2: a bridge that refuses or is away keeps the lines in order for the next try, warned about once, never the words", async () => {
  const b = await bridge(), log = logger(); try {
    b.status = 401; const f = make(b, { log }); f.push(line("secret plan")); await sleep(150); f.push(line("more")); b.status = 200; await until(() => b.got.length);
    await until(() => b.got.flatMap(g => g.lines).length === 2);
    assert.deepEqual(b.got.flatMap(g => g.lines).map(l => l.n), [1, 2]);
    assert.equal(log.out.filter(m => /couldn't send/.test(m)).length, 1); assert.ok(log.out.some(m => /answers again/.test(m))); assert.ok(!log.out.join().includes("secret"));
    await f.end();
  } finally { b.close(); }
  const dead = make({ url: "http://127.0.0.1:1" }, { log }); dead.push(line("x")); await dead.end(); assert.equal(dead.timer, null);
});
test("lf-3: at most 300 lines wait, the oldest go first", async () => {
  const f = make({ url: "http://127.0.0.1:1" }); for (let i = 0; i < 400; i++) f.push(line(`l${i}`)); assert.equal(f.waiting.length, 300); assert.equal(f.waiting.at(-1).n, 400); f.drop(); assert.equal(f.waiting.length, 0);
});
test("lf-4: a redirect is never followed", async () => {
  const b = await bridge(); try { b.status = 302; const f = make(b); assert.match(await f.post([]), /can't be reached/); assert.equal(b.got.length, 0); } finally { b.close(); }
});
test("lf-5: the settings file: off, another table, a plain-http address, no tables, broken or keyless never start it and never throw", () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "angel-lf-")), feedFile = path.join(d, "livefeed.json"), keyFile = path.join(d, "k.pem"), log = logger();
  const get = (v, name = "Home") => { fs.writeFileSync(feedFile, typeof v === "string" ? v : JSON.stringify(v)); return liveFeedFor({ name }, { session: "s", log, feedFile, keyFile }); };
  const good = { on: true, url: "https://b.example/x", tables: ["home"] };
  assert.equal(liveFeedFor({ name: "Home" }, { feedFile: path.join(d, "none"), keyFile, log }), null); assert.equal(log.out.length, 0, "no file, not a word");
  assert.equal(get(good), null, "no key"); fs.writeFileSync(keyFile, privateKey.export({ format: "pem", type: "pkcs8" }));
  const f = get(good); assert.equal(f.url, "https://b.example"); assert.equal(f.table, "Home"); assert.match(f.session, /^s-[0-9a-f]{8}$/); assert.notEqual(f.session, get(good).session);
  for (const v of [{ ...good, on: false }, { ...good, on: "true" }, { ...good, url: "http://b.example" }, { ...good, tables: [] }, "{", "null"]) assert.equal(get(v), null);
  assert.equal(get(good, "other"), null); assert.equal(liveFeedFor(null, { feedFile, keyFile, log }), null);
  assert.ok(readFeed("[]").why);
});
test("lf-6: --init makes the key once and leaves it off; --on and --off; the private key is never shown", async () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "angel-lf-")), o = { feedFile: path.join(d, "data", "livefeed.json"), keyFile: path.join(d, "secrets", "k.pem"), say: m => said.push(m) }, said = [];
  assert.equal(await main(["--init", "http://x.example", "home"], o), 1); assert.equal(fs.existsSync(o.keyFile), false);
  assert.equal(await main(["--init", "https://x.example", "home", "listen"], o), 0); const pem = fs.readFileSync(o.keyFile, "utf8"), pub = said.at(-1).split(": ")[1];
  assert.equal(Buffer.from(pub, "base64").length, 32); assert.equal(JSON.parse(fs.readFileSync(o.feedFile)).on, false);
  await main(["--init", "https://x.example", "home"], o); assert.equal(fs.readFileSync(o.keyFile, "utf8"), pem); assert.ok(said.at(-1).endsWith(pub));
  await main(["--on"], o); assert.equal(JSON.parse(fs.readFileSync(o.feedFile)).on, true); await main(["--off"], o); assert.equal(JSON.parse(fs.readFileSync(o.feedFile)).on, false);
  await main(["--quick-on"], o); await main(["--on"], o); assert.deepEqual([JSON.parse(fs.readFileSync(o.feedFile))].map(f => [f.on, f.quick])[0], [true, true]); await main(["--quick-off"], o); assert.equal(readFeed(fs.readFileSync(o.feedFile, "utf8")).quick, false);
  assert.ok(!said.join("\n").includes(pem.split("\n")[1]));
});
test("lf-7: a hanging bridge never holds up the transcript", async () => {
  const b = await bridge(); try { b.hang = true; const f = make(b), t = new Transcript({ onLine: l => f.push(l) }), t0 = Date.now(); for (let i = 0; i < 50; i++) t.add({ at: i, speaker: "A", text: "x" }); assert.ok(Date.now() - t0 < 100); assert.equal(t.lines.length, 50); f.drop(); } finally { b.close(); }
});
test("lf-9: the end sends everything that waits, in order, and tries again", async () => {
  const b = await bridge(); try {
    b.status = 500; const f = make(b, { waits: [40, 5000] }); f.push(line("l0")); await sleep(30); for (let i = 1; i < 120; i++) f.push(line(`l${i}`)); await sleep(20);
    setTimeout(() => { b.status = 200; }, 60); await f.end();
    const all = b.got.flatMap(g => g.lines).map(l => l.n); assert.deepEqual(all, Array.from({ length: 120 }, (_, i) => i + 1)); assert.deepEqual(b.got.map(g => !!g.ended), [false, false, true]);
  } finally { b.close(); }
});
test("lf-10: a line the bridge can't take is left out and the rest goes", async () => {
  const sent = [], f = make({ url: "http://x" }, { fetchImpl: async (u, o) => { const g = JSON.parse(o.body); if (g.lines.some(l => l.text === "bad")) return { ok: false, status: 400 }; sent.push(...g.lines.map(l => l.n)); return { ok: true, status: 200 }; } });
  for (const t of ["a", "b", "bad", "c", "d"]) f.push(line(t)); await until(() => sent.length === 4); assert.deepEqual(sent, [1, 2, 4, 5]); assert.equal(f.dropped, 1);
});
test("lf-11: a line that comes just as a send finishes goes without waiting for the next one", async () => {
  const sent = []; let f; f = make({ url: "http://x" }, { fetchImpl: async (u, o) => { sent.push(...JSON.parse(o.body).lines.map(l => l.n)); return { ok: true, status: 200 }; } });
  const run = f.run.bind(f); let once = true; f.run = () => run().then(() => { if (once) { once = false; f.push(line("late")); } }); f.push(line("first")); await until(() => sent.length === 2);
});
