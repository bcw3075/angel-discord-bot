/* What is said at the table, sent at once to the owner's Foundry bridge, so the Claude chat that follows her game hears
   it in about a second instead of reading the transcript file (0.2.4, the owner's ask of 2027-01-01). On only when
   data/livefeed.json says so, for the tables it names: { "on": true, "url": "https://...", "tables": ["<folder>"] };
   "quick": true there also turns on her quick answers (src/quick.mjs).
   Each request is signed with this PC's own key (secrets/livefeed.pem, made by --init, never printed or sent); the
   bridge holds its public half and keeps the lines in memory only. Lines go one way: nothing the bridge answers can
   make Angel speak, write or stop.

   Nothing here may touch listening or the transcript: push() only queues, every failure is logged once and retried
   with longer waits, and what can't be sent is still in the transcript.

   node src/livefeed.mjs --init <bridge address> <table> [<table> ...]   makes the key, prints the public half, leaves it off
   node src/livefeed.mjs --on | --off | --quick-on | --quick-off | --test */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { ROOT, DATA_DIR, readText } from "./config.mjs";

export const FEED_FILE = path.join(DATA_DIR, "livefeed.json");
export const FEED_KEY = path.join(ROOT, "secrets", "livefeed.pem");
const PATH = "/table/lines", TIMEOUT_MS = 6000, MAX_WAITING = 300, MAX_BATCH = 50, WAITS_MS = [1000, 3000, 10000, 30000], BAD = "the bridge said 400", END_MS = 20000;

/* the bridge checks exactly this string: method, path, time, nonce and the body's sha256, one per line */
export function signed(key, urlPath, body, now = Date.now(), nonce = crypto.randomBytes(16).toString("hex")) {
  const hash = crypto.createHash("sha256").update(body).digest("hex");
  const sig = crypto.sign(null, Buffer.from(`POST\n${urlPath}\n${now}\n${nonce}\n${hash}`), key).toString("base64");
  return { "x-draft-time": String(now), "x-draft-nonce": nonce, "x-draft-hash": hash, "x-draft-sig": sig };
}

/* data/livefeed.json checked: { on, url, tables } or { why }. https only, except to this machine (the tests) */
export function readFeed(text) {
  let v; try { v = JSON.parse(String(text).replace(/^\uFEFF/, "")); } catch { return { why: "isn't valid JSON" }; }
  let u; try { u = new URL(v?.url); } catch { return { why: 'has no usable "url"' }; }
  if (u.protocol !== "https:" && !["127.0.0.1", "localhost"].includes(u.hostname)) return { why: 'needs an https "url"' };
  const tables = Array.isArray(v.tables) ? v.tables.filter(t => typeof t === "string" && t.trim()).map(t => t.trim().toLowerCase()) : [];
  if (!tables.length) return { why: 'names no "tables"' };
  return { on: v.on === true, url: u.origin, tables, quick: v.quick === true };
}

export class LiveFeed {
  constructor({ url, key, table, session, fetchImpl = fetch, log = null, quick = false, setTimer = setTimeout, clearTimer = clearTimeout, waits = WAITS_MS }) {
    Object.assign(this, { url, key, table, session, fetch: fetchImpl, log, quick, setTimer, clearTimer, waits });
    this.n = 0; this.waiting = []; this.sending = null; this.timer = null; this.failures = 0; this.ended = false; this.sent = 0; this.dropped = 0; this.batch = MAX_BATCH;
    this.numbers = new WeakMap(); /* line → its number, for the marks that point back at one */
  }
  /* a transcript line, Angel's own included (marked as hers) */
  push(line) {
    if (this.ended || !line?.text) return;
    const m = line.mark, re = m?.re ? this.numbers.get(m.re) : null;
    this.numbers.set(line, ++this.n);
    this.waiting.push({ n: this.n, at: line.at, who: line.speaker, role: line.kind === "angel" ? "angel" : line.role === "GM" ? "GM" : "player", text: line.text,
      ...(m?.quick ? { quick: true } : {}), ...(re ? { re } : {}), ...(m?.handed ? { handed: true } : {}) });
    this.queued();
  }
  /* a line the quick answers took turned out not to be for her: the chat needn't wake for it */
  settle(line) {
    const re = this.numbers.get(line); if (this.ended || !re) return;
    this.waiting.push({ n: ++this.n, at: line.at, who: "Angel", role: "angel", text: "(not for her)", re, skip: true });
    this.queued();
  }
  queued() {
    if (this.waiting.length > MAX_WAITING) { this.waiting.shift(); this.dropped++; }
    if (!this.timer) this.go();
  }
  go() { if (!this.sending) this.sending = this.run().finally(() => { this.sending = null; if (this.waiting.length && !this.timer && !this.ended) this.go(); }); return this.sending; }
  async run() {
    while (this.waiting.length && !this.ended) {
      const part = this.waiting.slice(0, this.batch), why = await this.post(part);
      if (!why) {
        const top = part.at(-1).n; this.waiting = this.waiting.filter(l => l.n > top); this.sent += part.length;
        if (this.failures) this.log?.info?.("live hearing: the bridge answers again"); this.failures = 0; this.batch = MAX_BATCH; continue;
      }
      /* a batch the bridge can't take (400) is cut in half, down to the one line it can't, which is left out: nothing behind it waits */
      if (why === BAD) { if (part.length > 1) { this.batch = Math.ceil(part.length / 2); continue; } this.waiting = this.waiting.filter(l => l !== part[0]); if (!this.refused) { this.refused = true; this.log?.warn?.("live hearing: the bridge can't take a line; it is left out (said once)"); } this.dropped++; continue; }
      if (!this.failures++) this.log?.warn?.(`live hearing: couldn't send (${why}); the transcript goes on, trying again`);
      if (this.ended) return;
      this.timer = this.setTimer(() => { this.timer = null; this.go(); }, this.waits[Math.min(this.failures, this.waits.length) - 1]); this.timer?.unref?.();
      return;
    }
  }
  /* null when it went, else why not in a few words (never the lines or the key) */
  async post(lines, ended = false) {
    try {
      const body = Buffer.from(JSON.stringify({ session: this.session, table: this.table, lines, ...(ended ? { ended } : {}) }));
      const r = await this.fetch(this.url + PATH, { method: "POST", redirect: "error", headers: { "content-type": "application/json", ...signed(this.key, PATH, body) }, body, signal: AbortSignal.timeout(TIMEOUT_MS) });
      r.body?.cancel?.().catch?.(() => {});
      return r.ok ? null : `the bridge said ${r.status}`;
    } catch (e) { return e?.name === "TimeoutError" ? "no answer in time" : "the bridge can't be reached"; }
  }
  /* the session is over: everything that waits, then the end, with a few tries; never waited for by the session */
  async end() {
    if (this.ended) return; this.ended = true; const until = Date.now() + END_MS;
    if (this.timer) { this.clearTimer(this.timer); this.timer = null; }
    await this.sending; let why = null, tries = 0;
    this.batch = MAX_BATCH;
    for (;;) {
      const part = this.waiting.slice(0, this.batch), last = part.length === this.waiting.length; why = await this.post(part, last);
      if (!why) { this.waiting = this.waiting.slice(part.length); this.sent += part.length; if (last) break; this.batch = MAX_BATCH; continue; }
      /* as in run(): the one line the bridge can't take is found and left out, and the end still goes */
      if (why === BAD && part.length && Date.now() < until) { if (part.length > 1) this.batch = Math.ceil(part.length / 2); else { this.waiting = this.waiting.slice(1); this.dropped++; this.batch = MAX_BATCH; } continue; }
      if (++tries > 3 || Date.now() > until) break;
      await new Promise(r => this.setTimer(r, this.waits[0]));
    }
    this.log?.info?.(`live hearing: ${this.sent} of ${this.n} lines sent${this.dropped ? `, ${this.dropped} left out` : ""}${why ? `, the end wasn't (${why})` : ""}`);
  }
  /* a session that never started */
  drop() { this.ended = true; this.waiting = []; if (this.timer) { this.clearTimer(this.timer); this.timer = null; } }
}

/* The feed for a session at a table (its name made unique: a second join in the same minute counts its lines from 1 again), or null when it is off, isn't for this table, or its file or key is no good (said in
   the log). Never throws: a mistake here must not stop her joining. */
export function liveFeedFor(table, { session, fetchImpl, log, feedFile = FEED_FILE, keyFile = FEED_KEY } = {}) {
  try {
    if (!fs.existsSync(feedFile)) return null;
    const f = readFeed(readText(feedFile));
    if (f.why) { log?.warn?.(`live hearing is off: data/livefeed.json ${f.why}`); return null; }
    if (!f.on || !f.tables.includes(String(table?.name ?? "").toLowerCase())) return null;
    const key = crypto.createPrivateKey(fs.readFileSync(keyFile));
    if (key.asymmetricKeyType !== "ed25519") throw new Error("wrong kind");
    return new LiveFeed({ url: f.url, key, table: table.name, session: `${session}-${crypto.randomBytes(4).toString("hex")}`, fetchImpl, log, quick: f.quick });
  } catch { log?.warn?.("live hearing is off: its key or settings file can't be read"); return null; }
}

/* ---- the command line ---- */
const publicHalf = key => crypto.createPublicKey(key).export({ format: "der", type: "spki" }).subarray(12).toString("base64");
export async function main(args, { feedFile = FEED_FILE, keyFile = FEED_KEY, say = console.log } = {}) {
  const [what, url, ...tables] = args;
  const write = v => { fs.mkdirSync(path.dirname(feedFile), { recursive: true }); fs.writeFileSync(feedFile, JSON.stringify(v, null, 2) + "\n"); };
  if (what === "--init") {
    const v = { on: false, url, tables }, f = readFeed(JSON.stringify(v)); if (f.why) { say(`Not done: this ${f.why}.`); return 1; }
    fs.mkdirSync(path.dirname(keyFile), { recursive: true });
    /* an existing key is kept: the bridge knows its public half */
    if (!fs.existsSync(keyFile)) fs.writeFileSync(keyFile, crypto.generateKeyPairSync("ed25519").privateKey.export({ format: "pem", type: "pkcs8" }), { mode: 0o600, flag: "wx" });
    write(v); say(`Ready, and off. The bridge's tableKey: ${publicHalf(fs.readFileSync(keyFile))}`); return 0;
  }
  if (what === "--on" || what === "--off") {
    const f = readFeed(readText(feedFile)); if (f.why) { say(`Not done: data/livefeed.json ${f.why}.`); return 1; }
    write({ on: what === "--on", url: f.url, tables: f.tables, ...(f.quick ? { quick: true } : {}) }); say(`Live hearing is ${what.slice(2)} from the next /angel join.`); return 0;
  }
  if (what === "--quick-on" || what === "--quick-off") {
    const f = readFeed(readText(feedFile)); if (f.why) { say(`Not done: data/livefeed.json ${f.why}.`); return 1; }
    write({ on: f.on, url: f.url, tables: f.tables, ...(what === "--quick-on" ? { quick: true } : {}) }); say(`Quick answers are ${what.slice(8)} from the next /angel join${f.on ? "" : " (once live hearing is on)"}.`); return 0;
  }
  if (what === "--test") {
    const f = readFeed(readText(feedFile)); if (f.why) { say(`data/livefeed.json ${f.why}.`); return 1; }
    const feed = new LiveFeed({ url: f.url, key: crypto.createPrivateKey(fs.readFileSync(keyFile)), table: "test", session: `test-${Date.now()}` });
    const t0 = Date.now(), why = await feed.post([{ n: 1, at: Date.now(), who: "Test", role: "player", text: "This is a test line from the bot's PC." }]);
    say(why ? `It didn't go: ${why}.` : `It went, in ${Date.now() - t0} ms.`); return why ? 1 : 0;
  }
  say("node src/livefeed.mjs --init <bridge address> <table> [<table> ...] | --on | --off | --quick-on | --quick-off | --test"); return 1;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main(process.argv.slice(2)).then(c => { process.exitCode = c; }, e => { console.error(`Not done: ${e.code ?? "error"}`); process.exitCode = 1; });
