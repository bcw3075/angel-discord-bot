/* Angel's launcher (`npm start`, `Start Angel.cmd`): puts a bad update back, then starts src/app.mjs. No update ever replaces this file (src/selfupdate.mjs),
   so it still works when an update brought code that won't start. After an update, until the new code has been logged in to Discord for a minute (`confirmed`
   in updates/last.json), each start is counted; the fourth puts the old files back. New packages are installed here, before anything has loaded the old ones
   (Windows won't replace a file in use). Plain Node only: nothing of the program is imported but the program itself. */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { execSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), ".."), DIR = path.join(ROOT, "updates"), LAST = path.join(DIR, "last.json");
const NPM = process.env.ANGEL_TEST_NPM || "npm install --omit=dev --ignore-scripts --no-audit --no-fund"; /* the tests put their own here */
const START_MS = Number(process.env.ANGEL_TEST_START_MS) || 180000;
const two = n => String(n).padStart(2, "0");
const say = text => {
  const d = new Date(), line = `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())} INFO update: ${text}`;
  console.log(line); try { fs.appendFileSync(path.join(ROOT, "data", "angel.log"), line + "\n"); } catch { /* the window has it */ }
};
const read = file => { try { return JSON.parse(fs.readFileSync(file, "utf8")); } catch { return null; } };
/* on the disk before it counts: after a power cut a file only half there would be worse than none */
const sure = (file, data) => { const fd = fs.openSync(file, "w"); try { fs.writeFileSync(fd, data); fs.fsyncSync(fd); } finally { fs.closeSync(fd); } };
const write = (file, v) => { sure(file + ".tmp", JSON.stringify(v, null, 1)); fs.renameSync(file + ".tmp", file); };
const sha = b => crypto.createHash("sha256").update(b).digest("hex");
const npm = () => { try { execSync(NPM, { cwd: ROOT, stdio: "inherit", timeout: 600000 }); return true; } catch { return false; } };

function putBack(rec, why) {
  say(`${why}: putting ${rec.from} back`);
  /* said in the record before a file is touched: cut off in here, the next start goes on with it, and the old program never marks the update as good */
  rec.failed = why; try { write(LAST, rec); } catch { /* tried again below */ }
  /* a second try touches only what the first couldn't put back: the rest may have been mended by hand since */
  const left = [], todo = Array.isArray(rec.left) ? new Set(rec.left) : null, due = n => !todo || todo.has(n), FEED = "data/livefeed.json";
  for (const n of [...(rec.changed ?? []), ...(rec.removed ?? [])]) {
    if (rec.created?.includes(n) || !due(n)) continue;
    const to = path.join(ROOT, n), want = rec.hashes?.[n];
    try { if (want && sha(fs.readFileSync(to)) === want) continue; } catch { /* not there */ }
    try {
      const old = fs.readFileSync(path.join(rec.backup, n));
      if (want && sha(old) !== want) throw new Error("a damaged backup");
      fs.mkdirSync(path.dirname(to), { recursive: true }); sure(to, old);
    } catch { left.push(n); }
  }
  for (const n of rec.created ?? []) if (due(n)) try { fs.rmSync(path.join(ROOT, n), { force: true }); } catch { if (fs.existsSync(path.join(ROOT, n))) left.push(n); }
  /* the switches the same ask turned go back with the files */
  if (typeof rec.feedWas === "string" && due(FEED)) try { sure(path.join(ROOT, FEED), rec.feedWas); } catch { left.push(FEED); }
  if (rec.npm && !left.length && !npm()) left.push("the old packages (npm install failed)");
  rec.left = left;
  /* something couldn't be put back (a file held by another program): the next start tries again */
  if (!left.length) rec.rolledBack = new Date().toISOString();
  const text = left.length ? `${why}. Not everything could be put back: ${left.slice(0, 5).join(", ")}` : `${why}, so ${rec.from} is back and nothing of the update is left`;
  say(text);
  try { write(path.join(DIR, "answer.json"), { id: rec.id, state: left.length ? "failed" : "rolled back", text, at: new Date().toISOString(), from: rec.from, to: rec.to, sha256: rec.sha256 }); } catch { /* the log has it */ }
}

let rec = read(LAST);
if (rec && !rec.confirmed && !rec.rolledBack) {
  rec.starts = (rec.starts ?? 0) + 1;
  try { write(LAST, rec); } catch (e) { say(`couldn't count this start (${e.code ?? "error"})`); }
  if (rec.failed) putBack(rec, rec.failed);
  else if (rec.writing) putBack(rec, `the update to ${rec.to} was cut off while its files were written`);
  else if (rec.starts > 3) putBack(rec, `the update to ${rec.to} didn't get Angel running in three starts`);
  else {
    say(`start ${rec.starts} of the update to ${rec.to}`);
    if (rec.npm && !rec.npmDone) { if (npm()) rec.npmDone = true; else putBack(rec, `the packages of the update to ${rec.to} couldn't be installed`); }
  }
  try { write(LAST, rec); } catch (e) { say(`couldn't write the update's record (${e.code ?? "error"})`); }
  if (!rec.rolledBack) {
    const waiting = () => { const now = read(LAST); return !!now && !now.confirmed && !now.rolledBack; };
    /* "needs setup" ends Start Angel.cmd's loop, and with it the way back: not while an update is on trial */
    process.on("exit", code => { if (code === 2 && waiting()) process.exitCode = 1; });
    /* running but never logged in counts as a start that failed */
    if (!rec.failed) {
      const limit = setTimeout(() => { if (waiting()) { say("not logged in after three minutes: starting again"); process.exit(1); } }, START_MS); limit.unref();
      process.once("angel-logged-in", () => clearTimeout(limit));
    }
  }
}

await import("./app.mjs");
