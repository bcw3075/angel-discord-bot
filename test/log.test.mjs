/* The logger's blanking of keys (security note ABS-6), and the config error that names only where the mistake is. */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { redact, setSecrets, guardConsole } from "../src/log.mjs";
import { loadConfig, whereInText } from "../src/config.mjs";

const KEY = "sk-ant-api03-" + "Zq7Wv2Xr9Lm4Np8Tk3Hs6Jd1Fb5Gc0Ye".repeat(2);

test("st-14: a key is blanked as written, URL-escaped, base64-encoded and cut short; the scripts' own printing is blanked too (security note ABS-6)", () => {
  setSecrets({ anthropicApiKey: KEY });
  assert.equal(redact(`a ${KEY} b`), "a [hidden] b");
  assert.ok(!redact(`x=${encodeURIComponent(KEY)}`).includes(KEY.slice(14, 30)));
  assert.ok(!redact(Buffer.from(KEY).toString("base64")).includes(Buffer.from(KEY).toString("base64").slice(0, 20)));
  assert.match(redact(`invalid key ${KEY.slice(0, 30)}…`), /\[hidden\]/, "cut short");
  assert.ok(redact(`starts ${KEY.slice(0, 12)}`).includes(KEY.slice(0, 12)), "the start setup shows is left alone");
  const out = [];
  const fake = { log: t => out.push(t), info: t => out.push(t), warn: t => out.push(t), error: t => out.push(t) };
  guardConsole(fake);
  fake.log(`Failed: ${KEY}`);
  fake.error(new Error(`bad ${KEY}`));
  assert.ok(out.every(t => !String(t).includes(KEY.slice(12, 24))), out.join("\n"));
});

test("st-15: a config.json that can't be read says where, never the text around the mistake (security note ABS-6)", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "angel-c-"));
  const f = path.join(dir, "config.json");
  fs.writeFileSync(f, `{\n  "anthropicApiKey": "${KEY}"x\n}`);
  assert.throws(() => loadConfig(f), e => /line 2, column/.test(e.message) && !e.message.includes(KEY.slice(-10)));
  assert.equal(whereInText("{\"a\":1,", "Unexpected end of JSON input"), "it ends too early (something is missing at the end)");
  assert.equal(whereInText("nope", `Unexpected token 'o', "nope" is not valid JSON`), "it isn't valid JSON");
});
