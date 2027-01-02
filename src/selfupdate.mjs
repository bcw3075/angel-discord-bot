/* Angel puts in her own updates (0.2.4, the owner's yes of 2027-01-02), so a release that was agreed needs no session on the owner's PC.
   A Claude chat that can write in her folder leaves one small file, updates/ask.json; she looks every 15 seconds and writes what came of it to
   updates/answer.json. Nothing on the network can ask: there is no door, only the file.

   { "id": "2027-01-02-a", "at": "2027-01-02T21:00:00Z", "sha256": "<the release zip's>", "hearing": true, "quick": false }
   sha256: install that release. hearing, quick: the two switches of data/livefeed.json (docs/features/livefeed.md, quick.md). At least one of the three.

   Only while she is in no voice channel, and only within 30 minutes of "at". A release comes only from her own repo's main branch, and only the zip
   with that exact hash. It may write src/ (never the launcher, src/main.mjs), package.json, package-lock.json, README.md and examples/, nothing else:
   config.json, secrets/, data/, tables/ and the .cmd files are never written. What is replaced is kept in updates/backup/. */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { ROOT } from "./config.mjs";
import { readFeed } from "./livefeed.mjs";
import { readZip } from "./zip.mjs";

export const RELEASE = "https://raw.githubusercontent.com/bcw3075/angel-discord-bot/main/dist/angel-discord-bot.zip";
const LOOK_MS = 15000, TRIAL_MS = 60000, MAX_AGE_MS = 30 * 60000, AHEAD_MS = 5 * 60000, HALF_MS = 120000, MAX_ZIP = 20 * 1024 * 1024, KEEP_BACKUPS = 5;
const MAY = /^(src\/(?!main\.mjs$).+|examples\/.+|package\.json|package-lock\.json|README\.md)$/i;
const hash = b => crypto.createHash("sha256").update(b).digest("hex");
const readJson = file => { try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return null; } };
/* the launcher's record: null only when there is none (or it is nonsense); one that can't be read just now is no "none" */
const readRecord = file => { let t; try { t = fs.readFileSync(file, "utf8"); } catch (e) { if (e.code === "ENOENT") return null; throw new Error(`updates/last.json can't be read (${e.code ?? "error"})`); } try { return JSON.parse(t); } catch { return null; } };
const openRecord = r => (!r || r.confirmed || r.rolledBack ? "" : r.failed || r.writing ? "failed" : "trial");
/* on the disk before it counts: what the launcher needs after a power cut */
const writeSure = (file, data) => { fs.mkdirSync(path.dirname(file), { recursive: true }); const fd = fs.openSync(file, "w"); try { fs.writeFileSync(fd, data); fs.fsyncSync(fd); } finally { fs.closeSync(fd); } };
const writeWhole = (file, text) => { writeSure(file + ".tmp", text); fs.renameSync(file + ".tmp", file); };
const stamp = at => new Date(at).toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);

/* an ask's text checked: { id, at, sha256?, hearing?, quick? }, or { why } */
export function readAsk(text) {
  let v; try { v = JSON.parse(String(text).replace(/^\uFEFF/, "")); } catch { return { why: "it isn't valid JSON", half: true }; }
  if (!v || typeof v !== "object" || Array.isArray(v)) return { why: "it isn't one object" };
  const id = typeof v.id === "string" && /^[\w.-]{1,60}$/.test(v.id) ? v.id : null, at = typeof v.at === "string" ? Date.parse(v.at) : NaN;
  if (!id) return { why: 'it has no usable "id"' };
  const odd = Object.keys(v).find(k => !["id", "at", "sha256", "hearing", "quick"].includes(k));
  if (odd) return { id, why: `it asks for something I don't do (${odd.replace(/[^\w.-]/g, "?").slice(0, 30)})` };
  if (!Number.isFinite(at)) return { id, why: 'it has no usable "at"' };
  if (v.sha256 !== undefined && !(typeof v.sha256 === "string" && /^[0-9a-f]{64}$/i.test(v.sha256))) return { id, why: "its sha256 isn't one" };
  for (const k of ["hearing", "quick"]) if (v[k] !== undefined && typeof v[k] !== "boolean") return { id, why: `its "${k}" must be true or false` };
  if (v.sha256 === undefined && v.hearing === undefined && v.quick === undefined) return { id, why: "it asks for nothing" };
  return { id, at, ...(v.sha256 ? { sha256: v.sha256.toLowerCase() } : {}), ...(v.hearing !== undefined ? { hearing: v.hearing } : {}), ...(v.quick !== undefined ? { quick: v.quick } : {}) };
}

/* a release zip's files that may be written, its version, and what was left out */
export function releaseFiles(buf) {
  const all = readZip(buf), pick = n => all.find(f => f.name === n);
  let pkg = null; try { pkg = JSON.parse(pick("package.json").data.toString("utf8")); } catch { /* said below */ }
  if (pkg?.name !== "angel-discord-bot") throw new Error("that zip isn't an Angel release");
  /* an older release has no way to update itself, and couldn't say that it started */
  for (const n of ["src/app.mjs", "src/selfupdate.mjs"]) if (!pick(n)) throw new Error(`that release has no ${n}`);
  return { version: String(pkg.version ?? "unknown"), files: all.filter(f => MAY.test(f.name)), leftOut: all.filter(f => !MAY.test(f.name)).map(f => f.name), launcher: pick("src/main.mjs")?.data ?? null };
}

/* the packages a lock file asks for, without this program's own name and version (those change with every release) */
export function packagesOf(text) {
  try { const p = { ...JSON.parse(String(text)).packages }, { dependencies, optionalDependencies } = p[""] ?? {}; p[""] = { dependencies, optionalDependencies }; return JSON.stringify(p); } catch { return null; }
}

export class SelfUpdate {
  /* busy(): in a voice channel or joining one. hold(true): no new session may start. ready(): logged in. restart(): ends the program; its Start window starts it again. */
  constructor({ root = ROOT, log, busy, hold = () => {}, ready = () => true, restart, fetchImpl = fetch, now = Date.now, clock = () => performance.now(), lookMs = LOOK_MS, trialMs = TRIAL_MS }) {
    Object.assign(this, { root, log, busy, hold, ready, restart, fetchImpl, now, clock, lookMs, trialMs }); this.since = null;
    this.dir = path.join(root, "updates"); this.askFile = path.join(this.dir, "ask.json"); this.answerFile = path.join(this.dir, "answer.json"); this.lastFile = path.join(this.dir, "last.json");
    this.feedFile = path.join(root, "data", "livefeed.json"); this.looking = null; this.timers = []; this.stopped = false;
  }
  start() {
    /* begun before a restart that never finished: said, never done again by itself */
    const a = readJson(this.answerFile);
    if (a?.state === "working") this.answer(a.id, "failed", "I was stopped in the middle of it. Nothing of it is running; ask again with a new id.");
    this.confirm();
    this.timers = [setInterval(() => this.confirm(), 2000), setInterval(() => this.look(), this.lookMs)];
    for (const t of this.timers) t.unref?.();
    this.look();
  }
  stop() { this.stopped = true; for (const t of this.timers) clearInterval(t); }

  answer(id, state, text, more = {}) {
    try { writeWhole(this.answerFile, JSON.stringify({ id, state, text, at: new Date(this.now()).toISOString(), ...more }, null, 1)); } catch (e) { this.log.warn(`update: couldn't write the answer (${e.code ?? "error"})`); }
    this.log.info(`update ${id ?? "(no id)"}: ${state}: ${text}`);
  }

  /* a minute logged in on the new code: the launcher stops watching it (one that falls over right after the login is still on trial) */
  confirm() {
    if (this.confirmed) return;
    if (!this.ready()) { this.since = null; return; }
    if (this.since === null) { this.since = this.clock(); process.emit("angel-logged-in"); }
    if (this.clock() - this.since < this.trialMs) return;
    let rec; try { rec = readRecord(this.lastFile); } catch { return; }
    this.confirmed = true;
    /* failed or half written: the old program is running, and the launcher isn't done putting it back */
    if (!rec || rec.confirmed || rec.rolledBack || rec.failed || rec.writing) return;
    try { writeWhole(this.lastFile, JSON.stringify({ ...rec, confirmed: new Date(this.now()).toISOString() }, null, 1)); }
    catch (e) { this.confirmed = false; if (!this.warned) { this.warned = true; this.log.warn(`update: couldn't mark it as good (${e.code ?? "error"})`); } return; }
    this.answer(rec.id, "done", `${rec.to} is in and running${rec.switches ? `; ${rec.switches}` : ""}.`, { from: rec.from, to: rec.to, sha256: rec.sha256, files: rec.changed?.length ?? 0, ...(rec.launcherDiffers ? { launcherDiffers: true } : {}) });
    try { const all = fs.readdirSync(path.join(this.dir, "backup")).filter(n => /^\d{8}-\d{6}-/.test(n)).sort(); for (const n of all.slice(0, -KEEP_BACKUPS)) fs.rmSync(path.join(this.dir, "backup", n), { recursive: true, force: true }); } catch { /* none yet */ }
  }

  look() { return this.looking ??= this.one().catch(e => this.log.warn(`update: ${e.message}`)).finally(() => { this.looking = null; }); }

  async one() {
    if (this.stopped) return;
    let text, at;
    try { const s = fs.statSync(this.askFile); at = s.mtimeMs; if (s.size > 4096) text = ""; else text = fs.readFileSync(this.askFile, "utf8"); } catch { return; }
    const ask = readAsk(text);
    /* perhaps still being written */
    if (ask.half && this.now() - at < HALF_MS) return;
    const id = ask.id ?? null, last = readJson(this.answerFile);
    /* handled, but the file couldn't be taken away */
    if (last && last.id === id && last.state !== "waiting" && (id || last.mtime === at)) return this.clear(text);
    const end = (state, why, more) => { this.answer(id, state, why, { ...(id ? {} : { mtime: at }), ...more }); this.clear(text); };
    if (ask.why) return end("refused", `Nothing was changed: ${ask.why}.`);
    const age = this.now() - ask.at;
    if (age > MAX_AGE_MS) return end("expired", "Nothing was changed: the ask is more than 30 minutes old.");
    if (age < -AHEAD_MS) return end("refused", "Nothing was changed: the ask's time is in the future.");
    if (this.busy()) { if (last?.id !== id) this.answer(id, "waiting", "I'm in a voice channel. I'll do it when I've left, if that is within 30 minutes of the ask."); return; }
    /* until the last update is good or wholly put back nothing else goes in: its way back would undo the switches too */
    const open = openRecord(readRecord(this.lastFile));
    if (open === "failed") return end("failed", "The last update isn't put back yet; my next start goes on with that. Nothing of this one is in.");
    if (open) { if (last?.id !== id) this.answer(id, "waiting", "The last update is still on trial. I'll do it when that one has run for a minute, if that is within 30 minutes of the ask."); return; }
    this.answer(id, "working", "On it.");
    try {
      const release = ask.sha256 ? releaseFiles(await this.download(ask.sha256)) : null;
      /* a game may have started during the download: from here to the end nothing waits, so none can start any more */
      if (this.stopped) return;
      if (this.busy()) return this.answer(id, "waiting", "Someone called me into a voice channel. I'll do it when I've left, if that is within 30 minutes of the ask.");
      const feedWas = ask.hearing === undefined && ask.quick === undefined ? null : this.feedNow();
      if (!release) { const said = this.flip(ask, feedWas); return end("done", `${said}, from the next /angel join.`); }
      const r = this.install(ask, release, feedWas);
      if (!r.changed) return end("done", `${release.version} was already in, file for file${r.switches ? `; ${r.switches}, from the next /angel join` : ""}.`);
      this.hold(true); this.stop(); end("restarting", `${release.version} is written (${r.changed} files). Starting again on it.`);
      this.restart();
    } catch (e) { end("failed", `${e.message}. ${e.left ? "" : "Nothing of it is in."}`.trim()); }
  }

  /* an ask is taken away once answered, unless another one has been written over it */
  clear(text) { try { if (fs.readFileSync(this.askFile, "utf8") === text || !text) fs.rmSync(this.askFile, { force: true }); } catch { /* the id says it was handled */ } }

  async download(want) {
    let r; const limit = AbortSignal.timeout(60000);
    try { r = await this.fetchImpl(`${RELEASE}?t=${this.now()}`, { redirect: "error", signal: limit, headers: { "cache-control": "no-cache", "user-agent": "angel-discord-bot" } }); } catch { throw new Error("the release couldn't be downloaded"); }
    if (!r.ok) throw new Error(`the release couldn't be downloaded (GitHub said ${r.status})`);
    const parts = []; let size = 0;
    try { for await (const c of r.body) { if ((size += c.length) > MAX_ZIP) break; parts.push(c); } } catch { throw new Error("the release's download was cut off"); }
    if (size > MAX_ZIP) throw new Error("the release is larger than it can be");
    const buf = Buffer.concat(parts), got = hash(buf);
    if (got !== want) throw new Error(`the release on main has the sha256 ${got.slice(0, 12)}..., not the one asked for (GitHub can take five minutes to show a new one)`);
    return buf;
  }

  /* the switches' file as text; only an already set up one can be switched */
  feedNow() {
    let text = null; try { text = fs.readFileSync(this.feedFile, "utf8"); } catch { /* said below */ }
    const f = text === null ? { why: "isn't there" } : readFeed(text);
    if (f.why) throw new Error(`data/livefeed.json ${f.why}, so nothing can be switched`);
    return text;
  }
  flip(ask, was) {
    const f = readFeed(was), on = ask.hearing ?? f.on, quick = ask.quick ?? f.quick;
    writeWhole(this.feedFile, JSON.stringify({ on, url: f.url, tables: f.tables, ...(quick ? { quick: true } : {}) }, null, 2) + "\n");
    return `live hearing is ${on ? "on" : "off"}, quick answers are ${quick ? "on" : "off"}`;
  }

  /* writes the release over the old files; all of it or nothing. No await in here: nothing else of Angel runs meanwhile */
  install(ask, { version, files, launcher }, feedWas) {
    const at = n => path.join(this.root, n), now = n => { try { return fs.readFileSync(at(n)); } catch (e) { if (e.code === "ENOENT" || e.code === "ENOTDIR") return null; throw new Error(`${n} can't be read (${e.code ?? "error"})`); } };
    const prev = readRecord(this.lastFile);
    /* its backup is the only way back: nothing may be written over it (one() looked too, before the download) */
    if (openRecord(prev)) throw new Error("the last update isn't finished yet");
    const from = readJson(at("package.json"))?.version ?? "unknown", changed = files.filter(f => !now(f.name)?.equals(f.data)), names = new Set(files.map(f => f.name.toLowerCase()));
    /* what the last update brought and this release no longer has */
    const had = (prev?.rolledBack ? prev.filesWas : prev?.files) ?? [], removed = had.filter(n => typeof n === "string" && MAY.test(n) && !n.split(/[\\/]/).includes("..") && !names.has(n.toLowerCase()) && now(n));
    if (!changed.length && !removed.length) return { changed: 0, switches: feedWas === null ? null : this.flip(ask, feedWas) };
    const lock = files.find(f => f.name === "package-lock.json"), npm = packagesOf(lock?.data ?? "") !== packagesOf(now("package-lock.json") ?? ""), mine = now("src/main.mjs");
    const backup = path.join(this.dir, "backup", `${stamp(this.now())}-${from.replace(/[^\w.-]/g, "_")}`), created = changed.filter(f => !now(f.name)).map(f => f.name), hashes = {};
    for (const n of [...changed.map(f => f.name), ...removed]) { if (created.includes(n)) continue; const b = path.join(backup, n), old = now(n); writeSure(b, old); hashes[n] = hash(old); if (!fs.readFileSync(b).equals(old)) throw new Error("the backup didn't read back as written"); }
    const rec = { id: ask.id, at: new Date(this.now()).toISOString(), from, to: version, sha256: ask.sha256, backup, changed: changed.map(f => f.name), created, removed, hashes, files: files.map(f => f.name), filesWas: had, npm, ...(feedWas === null ? {} : { feedWas }),
      ...(launcher && mine && !launcher.equals(mine) ? { launcherDiffers: true } : {}), starts: 0, confirmed: false };
    /* the record first: if the program dies in the middle, the launcher puts the files back */
    writeWhole(this.lastFile, JSON.stringify({ ...rec, writing: true }, null, 1));
    try {
      for (const f of changed) { fs.mkdirSync(path.dirname(at(f.name)), { recursive: true }); writeSure(at(f.name), f.data); }
      for (const n of removed) fs.rmSync(at(n), { force: true });
      const wrong = changed.find(f => !now(f.name)?.equals(f.data)); if (wrong) throw new Error(`${wrong.name} didn't read back as written`);
      if (feedWas !== null) rec.switches = this.flip(ask, feedWas);
      writeWhole(this.lastFile, JSON.stringify(rec, null, 1));
      return { changed: changed.length + removed.length, switches: rec.switches };
    } catch (e) {
      const left = [], put = (n, f) => { try { f(); } catch { left.push(n); } };
      for (const n of [...rec.changed, ...removed]) put(n, () => (created.includes(n) ? fs.existsSync(at(n)) && fs.rmSync(at(n), { force: true }) : fs.copyFileSync(path.join(backup, n), at(n))));
      if (feedWas !== null) put("data/livefeed.json", () => fs.writeFileSync(this.feedFile, feedWas));
      /* not all back: the record stays as it was, and the next start puts the rest back */
      if (!left.length) put("updates/last.json", () => (prev ? writeWhole(this.lastFile, JSON.stringify(prev, null, 1)) : fs.rmSync(this.lastFile, { force: true })));
      const out = new Error(`the files couldn't be written (${e.code ?? e.message})${left.length ? `, and these couldn't be put back yet: ${left.slice(0, 5).join(", ")}. My next start tries again` : ""}`);
      if (left.length) out.left = left; throw out;
    }
  }
}
