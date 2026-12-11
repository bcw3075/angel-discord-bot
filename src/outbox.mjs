/* Messages the owner has approved, sent by Angel (0.2.0, the owner's ask of 2026-11-23: "have you send people
   messages and updates for me"). A Claude chat writes one small JSON file per message into data/outbox/ on her PC,
   only after the owner said yes to that exact message; Angel sends it and files it away. She never writes a
   message of her own here and never sends a file twice.

   A message file:   { "to": "owner", "text": "..." }
                     { "to": { "channel": "<channel id>" }, "text": "..." }
                     { "to": { "user": "<user id>" }, "text": "..." }
                     { "to": { "contact": "<name>" }, "text": "..." }
   A contact is a name in data/contacts.json on her PC ({ "<name>": { "user": "<id>" }, { "username": "<Discord
   username>" } or { "channel": "<id>" } }; a username is looked up on the servers she shares with them),
   so a chat in another project can message someone without knowing (or keeping) their Discord id.
   "owner" is whoever owns the bot in the Discord Developer Portal (a direct message). A channel must be a text
   channel on a server she is in; a user gets a direct message, which Discord allows only when they share a server
   with her and accept direct messages from its members. Nobody is pinged: mentions in the text show as names only.

   The folders: data/outbox/*.json waiting; sending/ taken (a file is moved there before it is sent, so a crash
   can't send it again: one found there at the start is filed as failed, not sent); sent/ with where it went and
   when; failed/ with why. data/places.json lists the servers and the channels she can post in, with their ids. */
import fs from "node:fs";
import path from "node:path";

export const MAX_TEXT = 2000; /* Discord's limit for one message */
const SNOWFLAKE = /^\d{15,21}$/;

/* the message in a file's text, or an Error saying what is wrong with it */
export function readMessage(raw) {
  let m;
  try { m = JSON.parse(String(raw).replace(/^﻿/, "")); } catch (e) { return new Error(`not JSON: ${e.message}`); }
  if (!m || typeof m !== "object" || Array.isArray(m)) return new Error("not a message object");
  const text = typeof m.text === "string" ? m.text.trim() : "";
  if (!text) return new Error('no "text"');
  if (text.length > MAX_TEXT) return new Error(`"text" is ${text.length} characters; Discord's limit is ${MAX_TEXT}`);
  const to = m.to;
  if (to === "owner") return { to: "owner", text };
  if (to && typeof to === "object") {
    const keys = Object.keys(to);
    /* an id written as a JSON number has already lost digits (past 2^53) and could name someone else: text only (review 10) */
    if (keys.length === 1 && (keys[0] === "channel" || keys[0] === "user") && typeof to[keys[0]] === "string" && SNOWFLAKE.test(to[keys[0]])) return { to: { [keys[0]]: String(to[keys[0]]) }, text };
    if (keys.length === 1 && keys[0] === "contact" && typeof to.contact === "string" && to.contact.trim()) return { to: { contact: to.contact.trim() }, text };
  }
  return new Error('"to" must be "owner", { "channel": "<id>" }, { "user": "<id>" } or { "contact": "<name>" }');
}

/* a contact's name made into its user or channel, from data/contacts.json; an Error when it isn't there */
export function resolveContact(msg, contacts) {
  if (!msg.to?.contact) return msg;
  const want = msg.to.contact.toLowerCase();
  const key = Object.keys(contacts ?? {}).find(k => k.toLowerCase() === want);
  const c = key ? contacts[key] : null;
  if (c && !c.user && !c.channel && typeof c.username === "string" && /^[a-z0-9_.]{2,32}$/i.test(c.username.trim())) return { to: { username: c.username.trim().toLowerCase() }, text: msg.text, contact: key };
  const found = c ? readMessage(JSON.stringify({ to: c.user ? { user: c.user } : c.channel ? { channel: c.channel } : c, text: msg.text })) : null;
  if (!found || found instanceof Error || found.to === "owner" || found.to.contact) return new Error(`no contact "${msg.to.contact}" with a user id, a username or a channel id in contacts.json`);
  return { ...found, contact: key };
}

export class Outbox {
  /* send({ to, text }) → { where, id } is passed in (the bot's Discord side), so tests stand in for Discord */
  constructor({ dir, log, send, contactsFile = null, everyMs = 5000, maxPerHour = 20, now = Date.now }) {
    Object.assign(this, { dir, log, send, contactsFile, everyMs, maxPerHour, now });
    this.recent = [];
    this.busy = false;
  }

  start() {
    try { fs.mkdirSync(this.dir, { recursive: true }); } catch (e) { this.log.warn(`couldn't make the outbox folder: ${e.message}`); return; }
    /* taken but never finished: Angel stopped mid-send. Not sent again, so nothing can go out twice */
    for (const name of this.list("sending")) this.file("sending", name, "failed", { error: "Angel stopped while sending this; not sent again so it can't go out twice. Check Discord, then send it again if it isn't there." });
    /* the hourly limit counts what was sent in the last hour before a restart too (code review CR-17): from the
       times of the files in sent/ */
    const hourAgo = this.now() - 3600000;
    for (const name of this.list("sent")) {
      try { const t = fs.statSync(path.join(this.dir, "sent", name)).mtimeMs; if (t > hourAgo && t <= this.now() + 60000) this.recent.push(t); } catch { /* gone */ }
    }
    this.log.info(`outbox ready: approved messages put in ${this.dir} are sent`);
    this.timer = setInterval(() => this.poll().catch(e => this.log.warn(`outbox: ${e.message}`)), this.everyMs);
    this.timer.unref?.();
  }

  stop() { clearInterval(this.timer); }

  list(sub = "") {
    try { return fs.readdirSync(path.join(this.dir, sub), { withFileTypes: true }).filter(d => d.isFile() && d.name.endsWith(".json")).map(d => d.name).sort(); }
    catch { return []; }
  }

  /* moves a file into a folder beside it; extra is written in with it (the result) */
  file(from, name, to, extra) {
    const src = path.join(this.dir, from, name);
    let dest = path.join(this.dir, to, name);
    /* an earlier message of the same name already filed there is kept: this one gets the time in its name (code
       review CR-17); "sending" is never renamed, the poll reads it back by its own name */
    if (to !== "sending" && to !== "" && fs.existsSync(dest)) dest = path.join(this.dir, to, `${name.replace(/\.json$/, "")}.${new Date(this.now()).toISOString().replace(/[:.]/g, "-")}.json`);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    if (!extra) { fs.renameSync(src, dest); return dest; }
    let body;
    try { body = JSON.parse(fs.readFileSync(src, "utf8").replace(/^﻿/, "")); } catch { body = { raw: fs.readFileSync(src, "utf8") }; }
    if (!body || typeof body !== "object" || Array.isArray(body)) body = { raw: body };
    fs.writeFileSync(dest, JSON.stringify({ ...body, ...extra }, null, 2) + "\n");
    fs.rmSync(src, { force: true });
    return dest;
  }

  async poll() {
    if (this.busy) return;
    this.busy = true;
    try {
      for (const name of this.list()) {
        /* a file written in the last two seconds may still be arriving: the next look takes it */
        try { if (this.now() - fs.statSync(path.join(this.dir, name)).mtimeMs < 2000) continue; } catch { continue; }
        const hourAgo = this.now() - 3600000;
        this.recent = this.recent.filter(t => t > hourAgo);
        if (this.recent.length >= this.maxPerHour) { this.log.warn(`outbox: ${this.maxPerHour} messages sent in the last hour; the rest wait`); return; }
        /* taken first: once it is in sending/ no second look can send it again */
        try { this.file("", name, "sending"); } catch { continue; } /* still being copied in, or gone */
        let msg = readMessage(fs.readFileSync(path.join(this.dir, "sending", name), "utf8"));
        if (!(msg instanceof Error) && msg.to.contact) {
          let contacts = {};
          try { contacts = JSON.parse(fs.readFileSync(this.contactsFile, "utf8").replace(/^\uFEFF/, "")); } catch { /* none yet */ }
          msg = resolveContact(msg, contacts);
        }
        if (msg instanceof Error) {
          this.log.warn(`outbox: ${name} not sent: ${msg.message}`);
          this.file("sending", name, "failed", { error: msg.message, at: new Date(this.now()).toISOString() });
          continue;
        }
        let r;
        try {
          r = await this.send({ to: msg.to, text: msg.text, ...(msg.to.username && msg.contact ? { contact: msg.contact } : {}) });
        } catch (e) {
          this.log.warn(`outbox: ${name} not sent: ${e.message}`);
          /* an error after Discord took it (the answer lost on the way back) looks the same: say to look first (review 10) */
          this.file("sending", name, "failed", { error: e.message, at: new Date(this.now()).toISOString(), check: "Look in Discord before sending it again: an error that came after it was taken looks the same." });
          continue;
        }
        this.recent.push(this.now());
        this.log.info(`outbox: ${name} sent (${r?.where})`);
        /* sent: filing it can't turn it into a failure. If sent/ can't be written it stays in sending/, which is
           filed as failed with "not sent again" at the next start, never resent (review 10) */
        try { this.file("sending", name, "sent", { sentAt: new Date(this.now()).toISOString(), where: r?.where, messageId: r?.id, ...(msg.contact ? { contact: msg.contact } : {}) }); }
        catch (e) { this.log.warn(`outbox: ${name} was sent but couldn't be filed in sent/: ${e.message}`); }
      }
    } finally { this.busy = false; }
  }
}

/* the servers she is in and the text channels she can post in there, for whoever writes a message file */
export function placesOf(guilds, me, canPost) {
  return guilds.map(g => ({
    server: g.name, id: g.id,
    channels: [...(g.channels?.cache?.values?.() ?? [])].filter(c => c.isTextBased?.() && !c.isThread?.() && !c.isVoiceBased?.() && canPost(c, me)).map(c => ({ name: c.name, id: c.id })),
  }));
}
