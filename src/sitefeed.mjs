/* Names said at the table, sent live to a game's site (0.2.1, the owner's ask of 2026-12-04): at a table whose
   table.json has a `site` block, every few seconds the new transcript lines (what the table said and typed, never
   Angel's own) go to the site's `journal_heard` call, which turns names it knows into links for that game's journal.
   At the session's end `journal_heard_end` clears them. Only text goes, never audio; the site keeps which journal
   entry was heard and when, and throws the words away.

   Nothing here may touch listening or the transcript: every failure is logged and the session goes on. A refusal
   (400, 401, 403: a wrong key or game) is logged once and ends sending for the session; anything else (the network,
   the site busy) keeps the lines for the next try. */
import fs from "node:fs";
import { addSecret } from "./log.mjs";

export const SEND_EVERY_MS = 3000;
/* the GM has live names off for the game (the owner, 2026-12-07: "Angel should not still be trying to send them",
   then "how would she then know if we turn it back on?"): only the newest line goes, this often, so turning it on is
   still noticed during the session */
export const CHECK_OFF_MS = 5 * 60 * 1000;
/* ...and sooner when the table talks about it (the owner, 2026-12-07: "it would probably be spoken that we were going
   to turn them back on"): a line with "journal" in it while off brings checks this long after it */
export const CUE_CHECKS_MS = [30000, 120000];
/* after five failures in a row (a wrong address, the site down): tried only this often */
export const SEND_EVERY_OFF_MS = 30000;
export const MAX_CALL_CHARS = 4000;
/* the most kept for a later try while the site can't be reached; the oldest lines go first */
export const MAX_WAITING_CHARS = 40000;
const CALL_TIMEOUT_MS = 10000;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isGameId = v => UUID.test(String(v ?? "").trim());

/* The key from its own file (one line, kept out of config.json and the repo): { key } or { why } (never the key in it). */
export function readSiteKey(file, readFile = fs.readFileSync) {
  let text;
  try { text = String(readFile(file, "utf8")); }
  catch (e) { return { why: e?.code === "ENOENT" ? "is missing" : `can't be read (${e?.code ?? "error"})` }; }
  const key = text.replace(/^\uFEFF/, "").trim();
  if (!key) return { why: "is empty" };
  if (key.length < 32) return { why: "holds a key that is too short" };
  if (!/^[A-Za-z0-9_-]+$/.test(key)) return { why: "holds more than one line, or characters a key can't have" };
  return { key };
}

/* Split lines into calls of at most `max` characters, whole lines kept together; a single longer line is cut. */
export function batches(lines, max = MAX_CALL_CHARS) {
  const out = [];
  let cur = "";
  for (const raw of lines) {
    let line = raw;
    while (line.length > max) { if (cur) { out.push(cur); cur = ""; } out.push(line.slice(0, max)); line = line.slice(max); }
    if (!line) continue;
    if (cur && cur.length + 1 + line.length > max) { out.push(cur); cur = ""; }
    cur = cur ? `${cur}\n${line}` : line;
  }
  if (cur) out.push(cur);
  return out;
}

export class SiteFeed {
  constructor({ url, apikey, key, game, fetchImpl = fetch, log = null, every = SEND_EVERY_MS, everyOff = SEND_EVERY_OFF_MS, checkOff = CHECK_OFF_MS,
    now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout, timeoutMs = CALL_TIMEOUT_MS }) {
    this.base = String(url).replace(/\/+$/, "");
    this.apikey = apikey;
    this.key = key;
    this.game = game;
    this.fetch = fetchImpl;
    this.log = log;
    this.every = every;
    this.everyOff = everyOff;
    this.checkOff = checkOff;
    this.now = now;
    this.setTimer = setTimer;
    this.clearTimer = clearTimer;
    this.timeoutMs = timeoutMs;
    this.waiting = [];
    /* the site said the GM has live names off for this game: only the newest line is kept, sent every CHECK_OFF_MS */
    this.off = false;
    this.cueChecks = []; /* times a "journal" line asked for a check while off */
    this.lastSent = 0;
    this.stopped = false;
    this.ended = false;
    this.sending = null;
    this.timer = null;
    this.failures = 0;
    this.counts = { calls: 0, lines: 0, changed: 0 };
    this.before = null;
  }

  /* an earlier session's clear for the same game: nothing is sent until it is done (review 15) */
  waitFor(promise) {
    this.before = Promise.resolve(promise).catch(() => {}).then(() => { this.before = null; });
  }

  /* a session that never started: nothing sent, nothing cleared */
  drop() {
    /* already ending (the session was ended while it started): that end finishes its clear (review 16) */
    if (this.ended) return;
    this.stopped = true;
    this.ended = true;
    this.waiting = [];
    if (this.timer) { this.clearTimer(this.timer); this.timer = null; }
  }

  trim() {
    let size = this.waiting.reduce((n, t) => n + t.length + 1, 0), dropped = 0;
    while (size > MAX_WAITING_CHARS && this.waiting.length > 1) { size -= this.waiting.shift().length + 1; dropped++; }
    if (dropped && !this.droppedTold) { this.droppedTold = true; this.log?.warn?.("live names: more than 40,000 characters were waiting to be sent, so the oldest are dropped"); }
  }

  start() {
    if (this.stopped || this.timer) return;
    const tick = () => {
      this.timer = null;
      if (this.ended || this.stopped) return;
      this.tick().catch(e => this.log?.warn?.(`live names: ${e.message}`)).finally(() => {
        if (!this.ended && !this.stopped) { this.timer = this.setTimer(tick, this.every); this.timer?.unref?.(); }
      });
    };
    this.timer = this.setTimer(tick, this.every);
    this.timer?.unref?.();
  }

  /* a transcript line: the table's speech and typing; Angel's own lines never go */
  push(line) {
    if (this.stopped || this.ended || !line || line.kind === "angel" || line.role === "angel") return;
    const text = String(line.text ?? "").trim();
    if (!text) return;
    /* off: only the newest line is kept, for the next check */
    if (this.off) {
      /* a check under way may come back "on": what is said meanwhile is all kept for it (the cap below holds) */
      if (this.sending) this.waiting.push(text);
      else this.waiting = [text];
      /* a plain substring test, nothing that can backtrack; checks already waiting aren't pushed back by more
         "journal" lines (review 20) */
      if (!this.cueChecks.length && text.toLowerCase().includes("journal")) this.cueChecks = CUE_CHECKS_MS.map(ms => this.now() + ms);
    } else this.waiting.push(text);
    this.trim();
  }

  async call(name, body) {
    const ctrl = typeof AbortController === "function" ? new AbortController() : null;
    const t = ctrl ? this.setTimer(() => ctrl.abort(), this.timeoutMs) : null;
    t?.unref?.();
    try {
      const res = await this.fetch(`${this.base}/rest/v1/rpc/${name}`, {
        method: "POST",
        headers: { apikey: this.apikey, "Content-Type": "application/json" },
        body: JSON.stringify(body),
        /* never followed: a redirect would send the key and the table's lines on to another address (security note
           ABS-7); fetch then fails, which is a failed send like any other */
        redirect: "error",
        ...(ctrl ? { signal: ctrl.signal } : {}),
      });
      let data = null;
      try { data = await res.json(); } catch { /* no body */ }
      return { status: res.status, ok: res.ok, data };
    } finally { if (t) this.clearTimer(t); }
  }

  /* one round: send what is waiting, unless the site said "off" less than `everyOff` ago */
  async tick() {
    if (this.sending) return this.sending;
    /* off with nothing to send: a cue that comes due now has nothing to check with, so it lapses */
    if (this.off && !this.waiting.length) this.cueChecks = this.cueChecks.filter(t => t > this.now());
    if (this.stopped || !this.waiting.length || this.before) return;
    /* off for the game: one line every 5 minutes; failing again and again (a wrong address): every 30 s */
    if (this.failures >= 5 && this.now() - this.lastSent < this.everyOff) return;
    if (this.off) {
      if (this.now() - this.lastSent < this.checkOff && !this.cueChecks.some(t => t <= this.now())) return;
      /* this check covers any cue already due */
      this.cueChecks = this.cueChecks.filter(t => t > this.now());
    }
    this.sending = this.sendWaiting().finally(() => { this.sending = null; });
    return this.sending;
  }

  async sendWaiting() {
    const lines = this.waiting;
    this.waiting = [];
    const parts = batches(lines);
    for (let n = 0; n < parts.length; n++) {
      let r;
      try { r = await this.call("journal_heard", { in_key: this.key, in_game: this.game, in_text: parts[n] }); }
      catch (e) { r = { error: e }; }
      this.lastSent = this.now();
      if (r.ok) {
        if (this.failures) this.log?.info?.(`live names: the site answers again (after ${this.failures} failed tr${this.failures === 1 ? "y" : "ies"})`);
        this.failures = 0;
        this.counts.calls++;
        this.counts.lines += parts[n].split("\n").length;
        this.counts.changed += Number(r.data?.changed) || 0;
        const off = r.data?.on === false;
        if (off !== this.off) this.log?.info?.(off ? "live names: the GM has them off for this game; only checking every 5 minutes with one line until they're on" : "live names: on for this game again");
        this.off = off;
        if (!off) this.cueChecks = [];
        if (off) {
          /* the rest of this round and anything newer: only the newest line waits for the next check */
          const newest = this.waiting.at(-1) ?? parts.at(-1).split("\n").at(-1);
          this.waiting = n < parts.length - 1 || this.waiting.length ? [newest] : [];
          return;
        }
        continue;
      }
      /* a wrong key or game (400, 401, 403) or a site without the call (404) */
      if (r.status === 400 || r.status === 401 || r.status === 403 || r.status === 404) {
        const why = typeof r.data?.message === "string" ? r.data.message.slice(0, 200) : `HTTP ${r.status}`;
        this.log?.warn?.(`live names: the site refused them (${why}), so none are sent for the rest of this session`);
        this.stopped = true;
        this.waiting = [];
        if (this.timer) { this.clearTimer(this.timer); this.timer = null; }
        return;
      }
      /* the network or the site: these lines and the rest wait for the next round */
      this.failures++;
      if (this.failures === 1 || this.failures % 20 === 0) this.log?.warn?.(`live names: couldn't reach the site (${r.error ? r.error.message : `HTTP ${r.status}`}); trying again in a few seconds`);
      const rest = parts.slice(n).join("\n").split("\n");
      this.waiting = [...rest, ...this.waiting];
      this.trim();
      return;
    }
  }

  /* The session ended: what is still waiting is sent once more, then the site is told to clear its names. Never
     throws; never holds the session's end up (the caller doesn't wait for it). */
  async end() {
    if (this.ended) return;
    this.ended = true;
    if (this.timer) { this.clearTimer(this.timer); this.timer = null; }
    if (this.stopped) return;
    try { await this.sending; } catch { /* logged */ }
    try { await this.before; } catch { /* nothing */ }
    if (!this.stopped && !this.off && this.waiting.length) { try { await this.sendWaiting(); } catch { /* logged */ } }
    /* off: what waits was only kept for a check, so it isn't sent at the end */
    this.waiting = [];
    if (this.stopped) return;
    /* off: the end is sent only if names were marked before the GM turned them off, so the site clears them */
    if (this.off && !this.counts.changed) { this.log?.info?.(`live names: ${this.counts.calls} sends, ${this.counts.lines} lines, off for this game`); return; }
    try {
      const r = await this.call("journal_heard_end", { in_key: this.key, in_game: this.game });
      if (!r.ok) this.log?.warn?.(`live names: the site didn't take the end of the session (HTTP ${r.status}); it clears them itself after 30 minutes`);
    } catch (e) { this.log?.warn?.(`live names: couldn't tell the site the session ended (${e.message}); it clears them itself after 30 minutes`); }
    this.log?.info?.(`live names: ${this.counts.calls} sends, ${this.counts.lines} lines, ${this.counts.changed} names marked`);
  }
}

/* The feed for a table, or null (with why in the log) when its `site` block or the key is missing. */
export function feedFor(table, { keyFile, fetchImpl, log, readFile } = {}) {
  const site = table?.site;
  if (!site) return null;
  const { key, why } = readSiteKey(site.keyFile || keyFile, readFile);
  if (!key) { log?.warn?.(`table ${table.name}: live names are set up, but the site key file ${why}, so none are sent`); return null; }
  addSecret(key);
  return new SiteFeed({ url: site.url, apikey: site.apikey, key, game: site.game, fetchImpl, log });
}
