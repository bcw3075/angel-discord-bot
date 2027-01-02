/* Angel puts in her own updates (src/selfupdate.mjs) and the launcher puts a bad one back (src/main.mjs): in a pretend folder, with a pretend download. */
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { SelfUpdate, readAsk, releaseFiles, packagesOf, RELEASE } from "../src/selfupdate.mjs";
import { readZip } from "../src/zip.mjs";

const NOW = Date.parse("2027-01-02T21:00:00Z"), at = (min = 0) => new Date(NOW + min * 60000).toISOString(), sha = b => crypto.createHash("sha256").update(b).digest("hex");
function zip(files) {
  const locals = [], central = []; let off = 0;
  for (const [name, text, o = {}] of files) {
    const data = Buffer.from(text), packed = zlib.deflateRawSync(data), nm = Buffer.from(name), l = Buffer.alloc(30), c = Buffer.alloc(46), crc = o.crc ?? zlib.crc32(data);
    l.writeUInt32LE(0x04034b50, 0); l.writeUInt16LE(8, 8); l.writeUInt16LE(nm.length, 26);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(o.flags ?? 0, 8); c.writeUInt16LE(8, 10); c.writeUInt32LE(crc, 16); c.writeUInt32LE(packed.length, 20); c.writeUInt32LE(o.size ?? data.length, 24); c.writeUInt16LE(nm.length, 28); c.writeUInt32LE(off, 42);
    locals.push(l, nm, packed); central.push(c, nm); off += 30 + nm.length + packed.length;
  }
  const cd = Buffer.concat(central), e = Buffer.alloc(22); e.writeUInt32LE(0x06054b50, 0); e.writeUInt16LE(files.length, 8); e.writeUInt16LE(files.length, 10); e.writeUInt32LE(cd.length, 12); e.writeUInt32LE(off, 16);
  return Buffer.concat([...locals, cd, e]);
}
const pkg = v => JSON.stringify({ name: "angel-discord-bot", version: v }), lock = (v, dep = "1") => JSON.stringify({ name: "angel-discord-bot", version: v, packages: { "": { name: "angel-discord-bot", version: v, dependencies: { d: dep } }, "node_modules/d": { version: dep } } });
const LAUNCHER = fs.readFileSync("src/main.mjs", "utf8"), FEED = JSON.stringify({ on: false, url: "https://x.example.com", tables: ["t"] });
const release = (v, more = [], dep) => zip([["package.json", pkg(v)], ["package-lock.json", lock(v, dep)], ["src/app.mjs", `// ${v}\n`], ["src/selfupdate.mjs", "// s\n"], ["src/main.mjs", "evil launcher"], ...more]);
const MINE = { "config.json": "{\"key\":\"mine\"}", "secrets/k.pem": "secret", "data/livefeed.json": FEED, "data/sessions/t/transcript.md": "words", "tables/t/table.json": "{}", "house-rules.md": "rules", "keyterms.txt": "k", "speakers.json": "{}", "Start Angel.cmd": "loop", "src/main.mjs": LAUNCHER };
function folder(more = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "angel-up-")), put = (n, t) => { fs.mkdirSync(path.dirname(path.join(root, n)), { recursive: true }); fs.writeFileSync(path.join(root, n), t); }, get = n => { try { return fs.readFileSync(path.join(root, n), "utf8"); } catch { return null; } };
  for (const [n, t] of Object.entries({ ...MINE, "package.json": pkg("0.1.0"), "package-lock.json": lock("0.1.0"), "src/app.mjs": "// 0.1.0\n", "src/old.mjs": "// old\n", ...more })) put(n, t);
  const all = () => Object.fromEntries(fs.readdirSync(root, { recursive: true }).map(String).map(n => n.replace(/\\/g, "/")).filter(n => !n.startsWith("updates") && fs.statSync(path.join(root, n)).isFile()).sort().map(n => [n, get(n)]));
  return { root, put, get, all, json: n => JSON.parse(get(n)), ask: v => put("updates/ask.json", typeof v === "string" ? v : JSON.stringify(v)) };
}
function angel(f, buf, o = {}) {
  const s = { busy: false, restarts: 0, held: false, urls: [], log: [], now: NOW }; const add = m => s.log.push(m);
  s.up = new SelfUpdate({ root: f.root, log: { info: add, warn: add, error: add }, busy: () => s.busy, hold: v => { s.held = v; }, restart: () => { s.restarts++; }, now: () => s.now, clock: () => s.now, trialMs: 0,
    fetchImpl: async (u, opt) => { s.urls.push(u); s.opt = opt; await o.during?.(s); if (o.fetch) return o.fetch(); return new Response(buf); }, ...o.make });
  return s;
}
const answer = f => f.json("updates/answer.json");

test("up-1: a release goes in: only its own files, the rest word for word as it was, a backup, one restart", async () => {
  const f = folder(), before = f.all(), z = release("0.2.0", [["src/new.mjs", "// new\n"], ["README.md", "r"], ["examples/a.md", "a"], ["config.json", "theirs"], ["Start Angel.cmd", "theirs"], ["data/x", "theirs"], ["secrets/k.pem", "theirs"], ["tables/t/table.json", "theirs"], ["house-rules.md", "theirs"], ["SRC/Main.mjs", "theirs"], ["node_modules/d/i.js", "theirs"]].filter(x => x[0] !== "SRC/Main.mjs")), s = angel(f, z);
  f.ask({ id: "a1", at: at(-1), sha256: sha(z).toUpperCase() }); await s.up.look();
  const after = f.all();
  assert.deepEqual(after, { ...before, "package.json": pkg("0.2.0"), "package-lock.json": lock("0.2.0"), "src/app.mjs": "// 0.2.0\n", "src/selfupdate.mjs": "// s\n", "src/new.mjs": "// new\n", "README.md": "r", "examples/a.md": "a" });
  assert.equal(s.restarts, 1); assert.equal(s.held, true); assert.ok(s.urls[0].startsWith(RELEASE + "?")); assert.equal(s.opt.redirect, "error");
  const rec = f.json("updates/last.json"); assert.equal(rec.npm, false); assert.equal(rec.confirmed, false); assert.equal(rec.launcherDiffers, true); assert.equal(rec.writing, undefined);
  assert.equal(fs.readFileSync(path.join(rec.backup, "src/app.mjs"), "utf8"), "// 0.1.0\n"); assert.equal(answer(f).state, "restarting"); assert.equal(f.get("updates/ask.json"), null);
  /* the new program logs in: marked good, said, and nothing is done again */
  const t = angel(f, z); t.up.start(); await t.up.looking; t.up.stop();
  assert.equal(answer(f).state, "done"); assert.match(answer(f).text, /0\.2\.0 is in and running/); assert.ok(f.json("updates/last.json").confirmed); assert.equal(t.restarts, 0);
});
test("up-2: another hash, another program, a damaged or older release, a failed download: nothing changes", async () => {
  const good = release("0.2.0"), other = zip([["package.json", JSON.stringify({ name: "x" })], ["src/app.mjs", ""], ["src/selfupdate.mjs", ""]]), old = zip([["package.json", pkg("0.0.9")], ["src/main.mjs", "x"]]);
  const cases = [["hash", good, sha(Buffer.from("x")), /not the one asked for/], ["program", other, sha(other), /isn't an Angel release/], ["older", old, sha(old), /has no src\/app\.mjs/], ["not a zip", Buffer.from("hello"), sha(Buffer.from("hello")), /isn't a zip/],
    ["404", good, sha(good), /GitHub said 404/, { fetch: () => new Response("", { status: 404 }) }], ["down", good, sha(good), /couldn't be downloaded/, { fetch: () => { throw new Error("x"); } }], ["huge", good, sha(good), /larger/, { fetch: () => new Response(Buffer.alloc(21 * 1024 * 1024)) }]];
  for (const [what, buf, want, why, o] of cases) {
    const f = folder(), before = f.all(), s = angel(f, buf, o); f.ask({ id: "b", at: at(), sha256: want, hearing: true }); await s.up.look();
    assert.deepEqual(f.all(), before, what); assert.equal(answer(f).state, "failed", what); assert.match(answer(f).text, why, what); assert.equal(s.restarts, 0, what); assert.equal(f.get("updates/last.json"), null, what);
  }
});
test("up-3: a zip with a path that leaves the folder, a trick name, a name twice or a wrong checksum is refused", () => {
  for (const n of ["../x", "src/../../x", "/x", "C:/x", "src/a.mjs:b", "src/a.", "src/con.mjs", "src/A~1.MJS", "src/./x", "src//x"]) assert.throws(() => readZip(zip([[n, "x"]])), /unsafe/, n);
  assert.throws(() => readZip(zip([["src/a.mjs", "1"], ["SRC/A.mjs", "2"]])), /twice/);
  assert.throws(() => readZip(zip([["a", "x", { crc: 1 }]])), /damaged/); assert.throws(() => readZip(zip([["a", "xyz", { size: 1 }]])), /damaged/); assert.throws(() => readZip(zip([["a", "x", { flags: 1 }]])), /encrypted/); assert.throws(() => readZip(zip([["a", "x", { size: 60 * 1024 * 1024 }]])), /too large/);
  const r = releaseFiles(release("1.0.0", [["SRC/MAIN2.mjs", "x"], ["Choose Voice.cmd", "x"], [".modtools.json", "x"]])); assert.ok(!r.files.some(f => /main\.mjs$/i.test(f.name))); assert.deepEqual(r.leftOut, ["src/main.mjs", "Choose Voice.cmd", ".modtools.json"]);
});
test("up-4: an ask that is old, from the future, unclear or asks for more is refused; half a file is waited for", async () => {
  const z = release("0.2.0"), ok = { id: "c", at: at(), sha256: sha(z) };
  for (const [ask, state] of [[{ ...ok, at: at(-31) }, "expired"], [{ ...ok, at: at(6) }, "refused"], [{ ...ok, at: "soon" }, "refused"], [{ ...ok, at: NOW }, "refused"], [{ ...ok, id: "../x" }, "refused"], [{ ...ok, zip: "https://x" }, "refused"], [{ ...ok, sha256: "abc" }, "refused"], [{ id: "c", at: at() }, "refused"], [{ id: "c", at: at(), quick: "yes" }, "refused"], [[], "refused"]]) {
    const f = folder(), before = f.all(), s = angel(f, z); f.ask(ask); await s.up.look(); assert.equal(answer(f).state, state, JSON.stringify(ask)); assert.deepEqual(f.all(), before); assert.equal(s.urls.length, 0); assert.equal(f.get("updates/ask.json"), null);
  }
  const f = folder(), s = angel(f, z); f.ask('{ "id": "c", "at": '); s.now = Date.now(); await s.up.look(); assert.equal(f.get("updates/answer.json"), null); assert.ok(f.get("updates/ask.json"));
  s.now = Date.now() + 130000; await s.up.look(); assert.equal(answer(f).state, "refused"); assert.equal(f.get("updates/ask.json"), null);
  assert.equal(readAsk("\uFEFF" + JSON.stringify(ok)).id, "c");
});
test("up-5: in a voice channel it waits; after it the update goes in, and past 30 minutes it doesn't", async () => {
  const z = release("0.2.0"), f = folder(), before = f.all(), s = angel(f, z); s.busy = true; f.ask({ id: "d", at: at(), sha256: sha(z) });
  await s.up.look(); await s.up.look(); assert.equal(answer(f).state, "waiting"); assert.equal(s.urls.length, 0); assert.equal(s.log.length, 1); assert.deepEqual(f.all(), before);
  s.busy = false; s.now += 29 * 60000; await s.up.look(); assert.equal(s.restarts, 1);
  const g = folder(), t = angel(g, z); t.busy = true; g.ask({ id: "d", at: at(), sha256: sha(z) }); await t.up.look(); t.now += 31 * 60000; await t.up.look(); assert.equal(answer(g).state, "expired"); t.busy = false; await t.up.look(); assert.deepEqual(g.all(), before); assert.equal(t.restarts, 0);
});
test("up-6: a game that starts during the download stops it before a file is written", async () => {
  const z = release("0.2.0"), f = folder(), before = f.all(), s = angel(f, z, { during: x => { x.busy = true; } }); f.ask({ id: "e", at: at(), sha256: sha(z) });
  await s.up.look(); assert.deepEqual(f.all(), before); assert.equal(answer(f).state, "waiting"); assert.equal(s.restarts, 0);
});
test("up-7: the switches alone: no download, no restart, address and tables kept; not set up or broken: refused", async () => {
  const f = folder(), s = angel(f, null); f.ask({ id: "s1", at: at(), hearing: true, quick: true }); await s.up.look();
  assert.deepEqual(f.json("data/livefeed.json"), { on: true, url: "https://x.example.com", tables: ["t"], quick: true }); assert.equal(answer(f).state, "done"); assert.equal(s.restarts + s.urls.length, 0);
  f.ask({ id: "s2", at: at(), quick: false }); await s.up.look(); assert.deepEqual(f.json("data/livefeed.json"), { on: true, url: "https://x.example.com", tables: ["t"] });
  for (const bad of ["{ broken", "{}"]) { const g = folder({ "data/livefeed.json": bad }), t = angel(g, null); g.ask({ id: "s3", at: at(), hearing: true }); await t.up.look(); assert.equal(answer(g).state, "failed"); assert.equal(g.get("data/livefeed.json"), bad); }
});
test("up-8: one ask is done once, also when its file can't be taken away, and a new one written meanwhile stays", async () => {
  const z = release("0.2.0"), f = folder(), s = angel(f, z), ask = { id: "g", at: at(), sha256: "0".repeat(64) };
  f.ask(ask); await s.up.look(); f.ask(ask); await s.up.look(); assert.equal(s.urls.length, 1); assert.equal(f.get("updates/ask.json"), null);
  const next = { id: "h", at: at(), hearing: true }, t = angel(f, z, { during: () => f.ask(next) }); f.ask({ ...ask, id: "g2" }); await t.up.look(); assert.equal(f.json("updates/ask.json").id, "h"); await t.up.look(); assert.equal(answer(f).id, "h");
});
test("up-9: stopped in the middle: said at the next start, not done again", async () => {
  const z = release("0.2.0"), f = folder(), before = f.all(); f.put("updates/answer.json", JSON.stringify({ id: "i", state: "working" })); f.ask({ id: "i", at: at(), sha256: sha(z) });
  const s = angel(f, z); s.up.start(); await s.up.looking; s.up.stop(); assert.equal(answer(f).state, "failed"); assert.equal(s.urls.length, 0); assert.deepEqual(f.all(), before);
});
test("up-10: a file that can't be written: every file and switch is put back, no restart", async () => {
  const z = release("0.2.0", [["src/blocked/x.mjs", "x"]]), f = folder({ "src/blocked": "a file where a folder must go" }), before = f.all(), s = angel(f, z); f.ask({ id: "j", at: at(), sha256: sha(z), hearing: true });
  await s.up.look(); assert.deepEqual(f.all(), before); assert.equal(answer(f).state, "failed"); assert.match(answer(f).text, /Nothing of it is in/); assert.equal(s.restarts, 0); assert.equal(f.get("updates/last.json"), null);
});
test("up-11: the same release again changes nothing; the next one takes away what the last one brought; only changed packages are installed", async () => {
  const one = release("0.2.0", [["src/once.mjs", "x"]]), f = folder(), s = angel(f, one); f.ask({ id: "k", at: at(), sha256: sha(one) }); await s.up.look();
  const again = angel(f, one); again.up.confirm(); f.ask({ id: "l", at: at(), sha256: sha(one) }); await again.up.look(); assert.equal(again.restarts, 0); assert.match(answer(f).text, /already in/);
  const two = release("0.3.0", [], "2"), t = angel(f, two); t.up.confirm(); f.ask({ id: "m", at: at(1), sha256: sha(two) }); await t.up.look(); assert.equal(f.get("src/once.mjs"), null); assert.equal(f.get("src/old.mjs"), "// old\n"); assert.equal(f.json("updates/last.json").npm, true);
  assert.equal(packagesOf(lock("1")), packagesOf(lock("2"))); assert.notEqual(packagesOf(lock("1", "1")), packagesOf(lock("1", "2")));
});

test("up-20: after a way back that isn't finished the old program doesn't call the update good, and no other goes in", async () => {
  for (const open of [{ failed: "x" }, { writing: true }]) {
    const z = release("0.3.0"), f = folder(), before = f.all(), rec = { id: "q", from: "0.1.0", to: "0.2.0", starts: 1, ...open }; f.put("updates/last.json", JSON.stringify(rec)); f.put("updates/answer.json", JSON.stringify({ id: "q", state: "failed" }));
    f.ask({ id: "r", at: at(), sha256: sha(z) }); const s = angel(f, z); s.up.confirm(); assert.equal(answer(f).id, "q"); assert.equal(answer(f).state, "failed"); await s.up.look();
    assert.match(answer(f).text, /isn't put back yet/); assert.deepEqual(f.json("updates/last.json"), rec); assert.deepEqual(f.all(), before); assert.equal(s.restarts, 0);
  }
});
test("up-20: switches wait for a trial to end and are refused while a way back is open; a record that can't be read is no go", async () => {
  const f = folder(), s = angel(f, null, { make: { trialMs: 60000 } }); f.put("updates/last.json", JSON.stringify({ id: "q", from: "1", to: "2" }));
  f.ask({ id: "s", at: at(), hearing: true }); await s.up.look(); assert.equal(answer(f).state, "waiting"); assert.match(answer(f).text, /on trial/); assert.equal(f.get("data/livefeed.json"), FEED); assert.ok(f.get("updates/ask.json"));
  s.up.confirm(); s.now += 60000; s.up.confirm(); await s.up.look(); assert.equal(answer(f).state, "done"); assert.equal(f.json("data/livefeed.json").on, true);
  const g = folder(), t = angel(g, null); g.put("updates/last.json", JSON.stringify({ id: "q", from: "1", to: "2", failed: "x" })); g.ask({ id: "s", at: at(), hearing: true }); await t.up.look(); assert.equal(answer(g).state, "failed"); assert.equal(g.get("data/livefeed.json"), FEED);
  const z = release("0.3.0"), h = folder(), before = h.all(), u = angel(h, z), real = fs.readFileSync; h.put("updates/last.json", JSON.stringify({ id: "q", from: "1", to: "2" })); h.ask({ id: "s", at: at(), sha256: sha(z) });
  fs.readFileSync = (p, ...a) => { if (String(p).endsWith("last.json")) throw Object.assign(new Error("x"), { code: "EBUSY" }); return real(p, ...a); };
  try { await u.up.look(); u.up.confirm(); } finally { fs.readFileSync = real; }
  assert.deepEqual(h.all(), before); assert.ok(!h.json("updates/last.json").confirmed); u.up.confirm(); assert.ok(h.json("updates/last.json").confirmed);
});
test("up-21: setting the computer's clock back doesn't lengthen the trial", () => {
  const f = folder(); f.put("updates/last.json", JSON.stringify({ id: "q", from: "1", to: "2" })); let c = 0; const s = angel(f, null, { make: { trialMs: 60000, clock: () => c } });
  s.up.confirm(); s.now -= 3600000; c = 60000; s.up.confirm(); assert.ok(f.json("updates/last.json").confirmed);
});
test("up-21: good only after a minute logged in, counted again after a lost login", () => {
  const f = folder(); f.put("updates/last.json", JSON.stringify({ id: "q", from: "1", to: "2" })); let on = true; const s = angel(f, null, { make: { trialMs: 60000, ready: () => on } }), good = () => !!f.json("updates/last.json").confirmed;
  s.up.confirm(); s.now += 59000; s.up.confirm(); assert.equal(good(), false); on = false; s.up.confirm(); on = true; s.now += 2000; s.up.confirm(); assert.equal(good(), false); s.now += 60000; s.up.confirm(); assert.equal(good(), true);
});
test("up-22: a file that can't be read isn't taken as new", async () => {
  const z = release("0.2.0"), f = folder(), before = f.all(), s = angel(f, z), real = fs.readFileSync; f.ask({ id: "u", at: at(), sha256: sha(z) });
  fs.readFileSync = (p, ...a) => { if (String(p).endsWith(path.join("src", "app.mjs")) && !String(p).includes("backup")) throw Object.assign(new Error("x"), { code: "EBUSY" }); return real(p, ...a); };
  try { await s.up.look(); } finally { fs.readFileSync = real; }
  assert.equal(answer(f).state, "failed"); assert.match(answer(f).text, /can't be read \(EBUSY\)/); assert.deepEqual(f.all(), before); assert.equal(s.restarts, 0);
});

/* ---- the launcher, really started ---- */
const start = (f, env = {}) => { const r = spawnSync(process.execPath, ["src/main.mjs"], { cwd: f.root, encoding: "utf8", timeout: 20000, env: { ...process.env, ANGEL_TEST_NPM: `"${process.execPath}" npm.cjs`, ...env } }); return { code: r.status, out: r.stdout + r.stderr }; };
const NPM = { "npm.cjs": "const fs = require('fs'); fs.appendFileSync('npm-ran.txt', fs.readFileSync('package.json', 'utf8') + '\\n'); process.exit(fs.existsSync('npm-fail.txt') && /0\\.2\\.0/.test(fs.readFileSync('package.json', 'utf8')) ? 1 : 0);" };
async function updated(app, o = {}) {
  const f = folder({ "src/app.mjs": "console.log('old app'); process.exit(5);", ...NPM, ...o.more }), before = f.all(), z = zip([["package.json", pkg("0.2.0")], ["package-lock.json", lock("0.2.0", o.dep)], ["src/app.mjs", app], ["src/selfupdate.mjs", "x"], ["src/new.mjs", "x"]]), s = angel(f, z);
  f.ask({ id: "n", at: at(), sha256: sha(z), hearing: true, quick: true }); await s.up.look(); assert.equal(s.restarts, 1); return { f, before };
}
test("up-12: new code that won't start is put back after three tries, switches too, and Start Angel.cmd's loop isn't ended by it", async () => {
  for (const [app, code] of [["throw new Error('broken');", 1], ["import './missing.mjs';", 1], ["this is not code", 1], ["process.exit(2);", 1], ["setInterval(() => {}, 1000);", 1]]) {
    const { f, before } = await updated(app), env = { ANGEL_TEST_START_MS: "400" };
    for (let i = 0; i < 3; i++) assert.equal(start(f, env).code, code, app);
    const last = start(f, env); assert.equal(last.code, 5, app + last.out); assert.match(last.out, /old app/); assert.deepEqual(f.all(), { ...before, "data/angel.log": f.get("data/angel.log") }); assert.equal(answer(f).state, "rolled back"); assert.match(answer(f).text, /three starts/); assert.equal(f.get("npm-ran.txt"), null);
    assert.equal(start(f).code, 5); assert.equal(f.get("updates/last.json").includes("rolledBack"), true);
  }
});
test("up-13: good code is left alone once it is marked; then its exit codes are its own", async () => {
  const good = "import fs from 'node:fs'; const r = JSON.parse(fs.readFileSync('updates/last.json')); fs.writeFileSync('updates/last.json', JSON.stringify({ ...r, confirmed: 'yes' })); process.exit(2);";
  const { f } = await updated(good); for (let i = 0; i < 5; i++) assert.equal(start(f).code, 2); assert.equal(f.get("src/app.mjs"), good); assert.equal(f.json("updates/last.json").starts, 1);
});
test("up-14: new packages are installed before the program starts; if that fails the old files and packages come back at once", async () => {
  const { f } = await updated("process.exit(6);", { dep: "2" }); assert.equal(start(f).code, 6); assert.equal(start(f).code, 6); assert.equal(f.get("npm-ran.txt").trim().split("\n").length, 1);
  const g = await updated("process.exit(6);", { dep: "2", more: { "npm-fail.txt": "" } }); assert.equal(start(g.f).code, 5); assert.equal(g.f.get("package.json"), pkg("0.1.0")); assert.match(answer(g.f).text, /packages .* couldn't be installed/); assert.match(g.f.get("npm-ran.txt"), /0\.2\.0[^]*0\.1\.0/);
});
test("up-15: cut off while writing: the next start puts the old files back", async () => {
  const { f, before } = await updated("process.exit(6);"); f.put("updates/last.json", JSON.stringify({ ...f.json("updates/last.json"), writing: true })); f.put("src/app.mjs", "half a fi");
  assert.equal(start(f).code, 5); assert.deepEqual(f.all(), { ...before, "data/angel.log": f.get("data/angel.log") });
});
test("up-16: what can't be put back is said, and tried again at the next start", async () => {
  const { f } = await updated("process.exit(6);", { dep: "2", more: { "npm-fail.txt": "" } }), b = f.json("updates/last.json").backup; fs.renameSync(path.join(b, "src/app.mjs"), path.join(b, "away"));
  assert.equal(start(f).code, 6); assert.equal(answer(f).state, "failed"); assert.match(answer(f).text, /src\/app\.mjs/); fs.renameSync(path.join(b, "away"), path.join(b, "src/app.mjs"));
  assert.equal(start(f).code, 5); assert.equal(answer(f).state, "rolled back");
});
test("up-21: a program that logs in and falls over is put back; one that is logged in isn't ended by the three minutes", async () => {
  const { f } = await updated("process.emit('angel-logged-in'); setTimeout(() => process.exit(7), 700);"), env = { ANGEL_TEST_START_MS: "300" };
  for (let i = 0; i < 3; i++) assert.equal(start(f, env).code, 7); assert.equal(start(f, env).code, 5); assert.equal(answer(f).state, "rolled back");
});
test("up-22: a damaged backup isn't put back as if it were good; cut off on the way back, the next start goes on", async () => {
  const { f } = await updated("process.exit(6);", { dep: "2", more: { "npm-fail.txt": "" } }), b = path.join(f.json("updates/last.json").backup, "src/app.mjs"), good = fs.readFileSync(b); fs.writeFileSync(b, "");
  assert.equal(start(f).code, 6); assert.equal(answer(f).state, "failed"); assert.ok(f.json("updates/last.json").failed); fs.writeFileSync(b, good); assert.equal(start(f).code, 5); assert.equal(answer(f).state, "rolled back");
  /* a second try touches only what is left: a hand-mended file and a later switch stay; the same file mended by hand counts as back */
  const h = (await updated("process.exit(6);", { dep: "2", more: { "npm-fail.txt": "" } })).f, c = path.join(h.json("updates/last.json").backup, "src/app.mjs"), was = fs.readFileSync(c, "utf8"); fs.writeFileSync(c, "");
  h.put("updates/last.json", JSON.stringify({ ...h.json("updates/last.json"), feedWas: FEED })); start(h); assert.deepEqual(h.json("updates/last.json").left, ["src/app.mjs"]);
  h.put("package.json", "mended"); h.put("data/livefeed.json", "later"); start(h); assert.equal(h.get("package.json"), "mended"); assert.equal(h.get("data/livefeed.json"), "later"); assert.equal(answer(h).state, "failed");
  h.put("src/app.mjs", was); start(h); assert.equal(answer(h).state, "rolled back");
  /* the record says so before a file is touched: npm, which runs in the middle, sees it */
  const g = await updated("process.exit(6);", { dep: "2", more: { "npm.cjs": "const fs = require('fs'), r = JSON.parse(fs.readFileSync('updates/last.json')); fs.appendFileSync('seen.txt', String(!!r.failed) + ' '); process.exit(r.failed ? 0 : 1);" } });
  assert.equal(start(g.f).code, 5); assert.equal(g.f.get("seen.txt"), "false true ");
});
test("up-17: no record, a broken one or an old one: she just starts", () => { for (const t of [null, "{ broken", "null", "[]", JSON.stringify({ confirmed: "x" })]) { const f = folder({ "src/app.mjs": "process.exit(5);", ...(t === null ? {} : { "updates/last.json": t }) }); assert.equal(start(f).code, 5, String(t)); assert.equal(f.get("src/app.mjs"), "process.exit(5);"); } });
