/* Sends made-up, marked lines to a bridge the way the bot does, then asks it to refuse four bad requests. Free; says only what came back.
   node feedtry.mjs <bot folder> <bridge address>   (livefeed.mjs of the version to try beside this file). The key is read by the program, never shown. */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { LiveFeed, signed } from "./livefeed.mjs";
const [root, url] = process.argv.slice(2), key = crypto.createPrivateKey(fs.readFileSync(path.join(root, "secrets", "livefeed.pem")));
const PATH = "/table/lines", session = `try-${Date.now()}`, wait = ms => new Promise(r => setTimeout(r, ms));
const f = new LiveFeed({ url, key, table: "feedtry", session, quick: true, log: { info: m => console.log(m), warn: m => console.log(m) } });
const say = async (what, l) => {
  const t = Date.now(), lost = f.dropped; l.at = t; f.push(l); await f.sending; /* the same object: the marks find a line by it */ console.log(`${what}: ${f.waiting.length || f.dropped > lost ? "NOT sent" : `sent in ${Date.now() - t} ms`}`); return l; };
await say("plain line", { speaker: "Kim", role: "player", text: "feedtry: nice roll" });
const q = { speaker: "Kim", role: "player", text: "feedtry: Angel, did you see that?", mark: { quick: true } }; await say("quick line", q);
await wait(1200); await say("her answer", { speaker: "Angel", kind: "angel", text: "feedtry: I saw it, and I'm <b>framing</b> it.", mark: { re: q } });
const q2 = { speaker: "Dana", role: "GM", text: "feedtry: Angel, whose turn is it?", mark: { quick: true } }; await say("quick line", q2);
await wait(1200); await say("her answer, handed on", { speaker: "Angel", kind: "angel", text: "feedtry: Checking the order.", mark: { re: q2, handed: true } });
const q3 = { speaker: "Kim", role: "player", text: "feedtry: Angel said that before", mark: { quick: true } }; await say("quick line", q3); f.settle(q3); await f.sending;
/* what must be refused */
const body = Buffer.from(JSON.stringify({ session: `${session}-bad`, table: "feedtry", lines: [{ n: 1, at: Date.now(), who: "X", role: "player", text: "feedtry: must not arrive" }] }));
const post = async (h, b = body) => (await fetch(url + PATH, { method: "POST", headers: { "content-type": "application/json", ...h }, body: b })).status;
const empty = Buffer.from(JSON.stringify({ session: `${session}-r`, table: "feedtry", lines: [] })), once = signed(key, PATH, empty);
console.log(`a good request: ${await post(once, empty)} (200), the same again: ${await post(once, empty)} (401)`);
console.log(`ten minutes old: ${await post(signed(key, PATH, body, Date.now() - 600e3))} (401)`);
console.log(`words changed after signing: ${await post(signed(key, PATH, empty))} (401)`);
console.log(`another key: ${await post(signed(crypto.generateKeyPairSync("ed25519").privateKey, PATH, body))} (401)`);
/* the line to the bridge left alone for a minute, as in a quiet game */
await wait(60000); await say("after a quiet minute", { speaker: "Kim", role: "player", text: "feedtry: still here" });
await f.end();
