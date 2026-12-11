/* One logger: the console window and data/angel.log. Every line has the secret keys blanked out. */
import fs from "node:fs";
import path from "node:path";
import { DATA_DIR, SECRET_KEYS } from "./config.mjs";

let secrets = [];
let file = null;

export function initLog(cfg, dir = DATA_DIR) {
  setSecrets(cfg);
  fs.mkdirSync(dir, { recursive: true });
  file = path.join(dir, "angel.log");
}

/* the keys to blank, without a log file: `npm run check` and `npm run setup` print to the window only (security note
   ABS-6: they blanked nothing) */
export function setSecrets(cfg) {
  for (const v of SECRET_KEYS.map(k => cfg?.[k])) addSecret(v);
}

/* everything those scripts print goes through `redact` too, whichever console call prints it */
export function guardConsole(c = console) {
  if (c.__angelGuarded) return;
  c.__angelGuarded = true;
  for (const k of ["log", "info", "warn", "error"]) {
    const orig = c[k].bind(c);
    c[k] = (...parts) => orig(...parts.map(p => (typeof p === "string" ? redact(p) : p instanceof Error ? redact(p.stack || p.message) : p)));
  }
}

/* a secret read from its own file (the site key): blanked like config.json's */
export function addSecret(value) {
  if (typeof value === "string" && value.length >= 8 && !secrets.includes(value)) secrets.push(value);
}

/* Each secret is blanked as written, URL-escaped and base64-encoded; a long one also by its 13th to 24th or its last 12
   characters, so a key cut short in an error message is blanked too (security note ABS-6: exact matches only). */
export function redact(text) {
  let out = String(text);
  for (const s of secrets) {
    const forms = [s, encodeURIComponent(s), Buffer.from(s).toString("base64").replace(/=+$/, "")];
    if (s.length >= 36) forms.push(s.slice(12, 24), s.slice(-12)); /* not the first 12: setup shows those, and a key's start is often its public kind ("sk-ant-api03") */
    for (const f of forms) out = out.split(f).join("[hidden]");
  }
  return out;
}

const stamp = () => {
  const d = new Date(), p = n => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
};

function write(level, parts) {
  const text = redact(parts.map(p => (p instanceof Error ? (p.stack || p.message) : typeof p === "string" ? p : JSON.stringify(p))).join(" "));
  const line = `${stamp()} ${level} ${text}`;
  (level === "ERROR" ? console.error : console.log)(line);
  if (file) { try { fs.appendFileSync(file, line + "\n"); } catch { /* a full disk must not stop the bot */ } }
}

export const log = {
  info: (...p) => write("INFO", p),
  warn: (...p) => write("WARN", p),
  error: (...p) => write("ERROR", p),
  debug: (...p) => { if (process.env.ANGEL_DEBUG) write("DEBUG", p); },
};
