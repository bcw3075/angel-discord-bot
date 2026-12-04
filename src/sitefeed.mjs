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
/* the site turned live names off for the game: still sent, but slowly, so turning it on again is noticed */
export const SEND_EVERY_OFF_MS = 30000;
export const MAX_CALL_CHARS = 4000;
/* the most kept for a later try while the site can't be reached; the oldest lines go first */
export const MAX_WAITING_CHARS = 40000;
const CALL_TIMEOUT_MS = 10000;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isGameId = v => UUID.test(String(v ?? "").trim());

/* The key from its own file (one line, kept out of config.json and the repo). Missing, empty or too short: null. */
export function readSiteKey(file, readFile = fs.readFileSync) {
  try {
    const key = String(readFile(file, "utf8")).replace(/^﻿/, "").trim();
    return key.length >= 32 && /^[A-Za-z0-9_-]+$/.test(key) ? key : null;
  } catch { return null; }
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
  constructor({ url, apikey, key, game, fetchImpl = fetch, log = null, every = SEND_EVERY_MS, everyOff = SEND_EVERY_OFF_MS,
    now = Date.now, setTimer = setTimeout, clearTimer = clearTimeout, timeoutMs = CALL_TIMEOUT_MS }) {
    this.base = String(url).replace(/\/+$/, "");
    this.apikey = apikey;
    this.key = key;
    this.game = game;
    this.fetch = fetchImpl;
    this.log = log;
    this.every = every;
    this.everyOff = everyOff;
    this.now = now;
    this.setTimer = setTimer;
    this.clearTimer = clearTimer;
    this.timeoutMs = timeoutMs;
    this.waiting = [];
    this.on = true;
    this.lastSent = 0;
    this.stopped = false;
    this.ended = false;
    this.sending = null;
    this.timer = null;
    this.failures = 0;
    this.counts = { calls: 0, lines: 0, changed: 0 };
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
    this.waiting.push(text);
    let size = this.waiting.reduce((n, t) => n + t.length + 1, 0);
    while (size > MAX_WAITING_CHARS && this.waiting.length > 1) size -= this.waiting.shift().length + 1;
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
    if (this.stopped || !this.waiting.length) return;
    if (!this.on && this.now() - this.lastSent < this.everyOff) return;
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
        const on = r.data?.on !== false;
        if (on !== this.on) this.log?.info?.(on ? "live names: on for this game again" : "live names: the GM has them off for this game; sending every 30 s until they're on");
        this.on = on;
        this.counts.calls++;
        this.counts.changed += Number(r.data?.changed) || 0;
        continue;
      }
      if (r.status === 400 || r.status === 401 || r.status === 403) {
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
      return;
    }
    this.counts.lines += lines.length;
  }

  /* The session ended: what is still waiting is sent once more, then the site is told to clear its names. Never
     throws; never holds the session's end up (the caller doesn't wait for it). */
  async end() {
    if (this.ended) return;
    this.ended = true;
    if (this.timer) { this.clearTimer(this.timer); this.timer = null; }
    if (this.stopped) return;
    try { await this.sending; } catch { /* logged */ }
    if (!this.stopped && this.waiting.length) { try { await this.sendWaiting(); } catch { /* logged */ } }
    this.waiting = [];
    if (this.stopped) return;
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
  const key = readSiteKey(site.keyFile || keyFile, readFile);
  if (!key) { log?.warn?.(`table ${table.name}: live names are set up, but the site key file is missing or empty, so none are sent`); return null; }
  addSecret(key);
  return new SiteFeed({ url: site.url, apikey: site.apikey, key, game: site.game, fetchImpl, log });
}
