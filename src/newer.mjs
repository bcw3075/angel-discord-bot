/* Is a newer Claude model out than the ones in use? Anthropic's model list is read a few times a day, and the owner
   is told once about each newer model of the same line (Opus, Sonnet, Haiku, Fable). Nothing is ever switched here:
   the list holds no prices and a new model can answer differently, so the switch waits for the owner's yes (the
   owner, 2026-12-21: "Yes, tell me and I'll decide"). Reading the list costs nothing.
   The same file is in angel-discord-bot and foundry-claude-bridge: change both. */
import fs from "node:fs";
import path from "node:path";

export const MODELS_API = "https://api.anthropic.com/v1/models";
const HOUR = 3600000;

/* The list, as { id, name, line, active, released (ms, or null when unknown) }. An error's words never hold the key. */
export async function listModels({ key, url = MODELS_API, fetchImpl = fetch, timeoutMs = 20000 }) {
  let res, body;
  try {
    res = await fetchImpl(`${url}?limit=1000`, { headers: { "x-api-key": key, "anthropic-version": "2026-10-21" }, redirect: "error", signal: AbortSignal.timeout(timeoutMs) });
    if (res.ok) body = await res.json();
  } catch (e) { throw new Error(`the model list couldn't be read (${e?.name === "TimeoutError" ? "no answer in time" : e?.cause?.code ?? e?.name ?? "error"})`); }
  if (!res.ok) throw new Error(`the model list couldn't be read (the API answered ${res.status})`);
  if (!Array.isArray(body?.data)) throw new Error("the model list came in a shape I don't know");
  return body.data.filter(m => typeof m?.id === "string").map(m => {
    const at = Date.parse(m.created_at);
    return { id: m.id, name: String(m.display_name || m.id).slice(0, 80), line: m.line ?? null, active: m.lifecycle === "active", released: at > 0 ? at : null };
  });
}

/* For each model in use, the newest active model of its line released after it. `uses` is a list of ids. `unknown` are
   the ids whose line or release date the list doesn't give: nothing can be said about those. */
export function newerModels(list, uses) {
  const newer = [], unknown = [];
  for (const id of new Set(uses)) {
    /* an id without its date (claude-haiku-4-5) is listed with it (claude-haiku-4-5-20251001) */
    const now = list.find(m => m.id === id) ?? list.find(m => m.id.startsWith(`${id}-`) && /^\d{8}$/.test(m.id.slice(id.length + 1)));
    if (!now?.line || !now.released) { unknown.push(id); continue; }
    const best = list.filter(m => m.active && m.line === now.line && m.released > now.released).sort((a, b) => b.released - a.released)[0];
    if (best) newer.push({ using: id, usingName: now.name, id: best.id, name: best.name, released: new Date(best.released).toISOString().slice(0, 10) });
  }
  return { newer, unknown };
}

/* What the owner is told. `who` is the tool ("I'm", "The Foundry bridge is"). */
export function newerWords(newer, who) {
  const lines = newer.map(n => `• ${n.name} is out (released ${n.released}). ${who} still on ${n.usingName}.`);
  return `${newer.length === 1 ? "There's a newer Claude model:" : "There are newer Claude models:"}\n${lines.join("\n")}\n`
    + "Nothing has changed, and nothing will until you say so. To switch, tell Angel in your Claude project; she'll check the price and test it first.";
}

/* Looks soon after the start, then every `everyMs`; after a failure (the list, or the telling) again after `retryMs`. Each
   newer model is told once, kept in `file`, and only counted as told when `tell` worked. While `busy()` it waits. */
export class ModelWatch {
  constructor({ key, uses, who, tell, file, log, url, fetchImpl, busy = () => false, everyMs = 6 * HOUR, retryMs = HOUR / 6, tickMs = 60000 }) {
    Object.assign(this, { key, uses, who, tell, file, log, url, fetchImpl, busy, everyMs, retryMs, tickMs });
    this.nextAt = 0; this.newer = []; this.unknown = []; this.error = null; this.checkedAt = null; this.looking = false; this.lastSaid = null;
    /* told this run: a file that can't be written must not mean the same message every ten minutes */
    this.told = new Set();
  }
  start() {
    if (this.timer || !this.key) return;
    this.timer = setInterval(() => { this.tick(); }, this.tickMs);
    this.timer.unref?.();
  }
  stop() { clearInterval(this.timer); this.timer = null; }
  /* `cantTell` and `error` are there only when they say something: an empty `newer` alone means up to date */
  status() {
    return { checkedAt: this.checkedAt, newer: this.newer.map(({ using, id, name, released }) => ({ using, newer: id, name, released })),
      ...(this.unknown.length ? { cantTell: this.unknown } : {}), ...(this.error ? { error: this.error } : {}) };
  }

  /* never throws: it runs on a timer beside the real work */
  async tick(now = Date.now()) {
    if (this.looking || now < this.nextAt) return;
    this.looking = true;
    try {
      if (this.busy()) return;
      if (await this.look() === "busy") return;
      this.nextAt = now + this.everyMs; this.lastSaid = null; this.error = null;
    } catch (e) {
      this.nextAt = now + this.retryMs; this.error = e.message;
      this.say(`newer models: ${e.message}; trying again later`);
    } finally { this.looking = false; }
  }
  /* the same trouble is logged once until it changes */
  say(text) { if (text !== this.lastSaid) this.log(text); this.lastSaid = text; }

  async look() {
    const { newer, unknown } = newerModels(await listModels({ key: this.key, url: this.url, fetchImpl: this.fetchImpl }), this.uses());
    this.newer = newer; this.unknown = unknown; this.checkedAt = new Date().toISOString();
    if (unknown.length && !this.saidUnknown) { this.saidUnknown = true; this.log(`newer models: the list doesn't place ${unknown.join(", ")}, so I can't tell whether something newer is out for it`); }
    const told = this.readTold(), fresh = newer.filter(n => !this.told.has(n.id) && !Object.hasOwn(told, n.id));
    if (!fresh.length) return;
    /* a session or fight that started while the list was read: told at the first free tick */
    if (this.busy()) return "busy";
    await this.tell(newerWords(fresh, this.who), fresh.map(n => n.id));
    for (const n of fresh) { this.told.add(n.id); told[n.id] = { at: this.checkedAt, using: n.using }; }
    this.log(`newer models: told the owner about ${fresh.map(n => n.id).join(", ")}`);
    try { fs.mkdirSync(path.dirname(this.file), { recursive: true }); fs.writeFileSync(this.file, JSON.stringify(told, null, 2) + "\n"); }
    catch (e) { this.log(`newer models: couldn't save ${path.basename(this.file)} (${e.code ?? e.name}), so I'll say it again after a restart`); }
  }
  readTold() {
    try { const t = JSON.parse(fs.readFileSync(this.file, "utf8")); return t && typeof t === "object" && !Array.isArray(t) ? t : {}; }
    catch { return {}; /* no file yet, or a damaged one: at worst she is told once more */ }
  }
}
