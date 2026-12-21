/* A newer Claude model is told to the owner once and never switched to (src/newer.mjs). */
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { listModels, newerModels, newerWords, ModelWatch } from "../src/newer.mjs";

const KEY = "sk-ant-test-123";
const model = (id, line, created_at, more = {}) => ({ type: "model", id, display_name: id.replace("claude-", "Claude "), line, created_at, lifecycle: "active", ...more });
const LIST = [
  model("claude-sonnet-6", "sonnet", "2027-03-01T00:00:00Z"),
  model("claude-sonnet-5-7", "sonnet", "2027-01-10T00:00:00Z"),
  model("claude-opus-5-6", "opus", "2026-12-20T00:00:00Z"),
  model("claude-sonnet-5-6", "sonnet", "2026-12-20T00:00:00Z"),
  model("claude-haiku-4-5-20251001", "haiku", "2025-10-01T00:00:00Z"),
  model("claude-haiku-5-5", "haiku", "2026-10-01T00:00:00Z"),
];
const answer = (data, status = 200) => async () => ({ ok: status === 200, status, json: async () => ({ data }) });
const listOf = data => listModels({ key: KEY, fetchImpl: answer(data) });

function watch(extra = {}) {
  const told = [], logs = [], dir = fs.mkdtempSync(path.join(os.tmpdir(), "newer-"));
  const w = new ModelWatch({ key: KEY, uses: () => ["claude-sonnet-5-6", "claude-haiku-5-5"], who: "I'm", tell: async t => { told.push(t); }, file: path.join(dir, "data", "models-told.json"), log: t => logs.push(t), fetchImpl: answer(LIST), ...extra });
  return { w, told, logs };
}

test("(nm-1) the newest active model of the same line is named; another line, an older one and a retiring one are not", async () => {
  const { newer, unknown } = newerModels(await listOf(LIST), ["claude-sonnet-5-6", "claude-opus-5-6", "claude-haiku-5-5"]);
  assert.deepEqual(newer.map(n => [n.using, n.id, n.released]), [["claude-sonnet-5-6", "claude-sonnet-6", "2027-03-01"]]);
  assert.deepEqual(unknown, []);
  const retiring = LIST.map(m => (m.id === "claude-sonnet-6" ? { ...m, lifecycle: "deprecated" } : m));
  assert.equal(newerModels(await listOf(retiring), ["claude-sonnet-5-6"]).newer[0].id, "claude-sonnet-5-7");
});

test("(nm-2) an id without its date is found; one the list doesn't place is unknown, not up to date", async () => {
  const list = await listOf([...LIST, model("claude-odd", null, "2026-01-01T00:00:00Z"), model("claude-undated", "opus", "1970-01-01T00:00:00Z")]);
  assert.equal(newerModels(list, ["claude-haiku-4-5"]).newer[0].id, "claude-haiku-5-5");
  assert.deepEqual(newerModels(list, ["claude-gone", "claude-odd", "claude-undated"]), { newer: [], unknown: ["claude-gone", "claude-odd", "claude-undated"] });
  const { w } = watch({ uses: () => ["claude-gone"] });
  await w.tick(1);
  assert.deepEqual(w.status().cantTell, ["claude-gone"]);
});

test("(nm-3) the owner is told once, also after a restart, and again only for the next model", async () => {
  const { w, told } = watch();
  await w.tick(1); await w.tick(1 + w.everyMs);
  assert.equal(told.length, 1);
  assert.match(told[0], /claude-sonnet-6|Claude sonnet-6/);
  assert.match(told[0], /Nothing has changed/);
  const again = watch({ file: w.file });
  await again.w.tick(1);
  assert.equal(again.told.length, 0);
  assert.equal(again.w.status().newer[0].newer, "claude-sonnet-6", "still shown in the status");
  const next = watch({ file: w.file, fetchImpl: answer([model("claude-sonnet-7", "sonnet", "2027-09-01T00:00:00Z"), ...LIST]) });
  await next.w.tick(1);
  assert.equal(next.told.length, 1);
});

test("(nm-4) a telling that fails isn't counted as told, and is tried again after retryMs, not before", async () => {
  let fail = true; const got = [];
  const { w, logs } = watch({ tell: async t => { if (fail) throw new Error("no direct messages"); got.push(t); } });
  await w.tick(1); fail = false;
  await w.tick(2);
  assert.equal(got.length, 0);
  await w.tick(1 + w.retryMs);
  assert.equal(got.length, 1);
  assert.ok(logs.some(l => /no direct messages/.test(l)));
});

test("(nm-5) nothing is looked up or told while a session runs, and it happens at the first tick after", async () => {
  let busy = true, calls = 0;
  const { w, told } = watch({ busy: () => busy, fetchImpl: async () => { calls++; return answer(LIST)(); } });
  await w.tick(1);
  assert.equal(calls + told.length, 0);
  busy = false;
  await w.tick(2);
  assert.equal(told.length, 1);
  /* a session that starts while the list is being read */
  let live = false;
  const mid = watch({ busy: () => live, fetchImpl: async () => { live = true; return answer(LIST)(); } });
  await mid.w.tick(1);
  assert.equal(mid.told.length, 0);
  live = false; mid.w.fetchImpl = answer(LIST);
  await mid.w.tick(2);
  assert.equal(mid.told.length, 1);
});

test("(nm-6) a refused or unreachable list is logged once, without the key, and tells nobody anything", async () => {
  for (const fetchImpl of [answer([], 401), async () => { throw new TypeError(`bad header ${KEY}`); }, async () => ({ ok: true, status: 200, json: async () => ({}) })]) {
    const { w, told, logs } = watch({ fetchImpl });
    await w.tick(1); await w.tick(1 + w.retryMs);
    assert.equal(told.length, 0);
    assert.equal(logs.length, 1);
    assert.ok(!logs[0].includes(KEY));
    assert.match(w.status().error, /model list/, "a failing look never reads as up to date");
  }
});

test("(nm-7) a file that can't be written doesn't repeat the message in the same run", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "newer-")), blocked = path.join(dir, "blocked");
  fs.writeFileSync(blocked, "a file where the folder should be");
  const { w, told } = watch({ file: path.join(blocked, "models-told.json") });
  await w.tick(1); await w.tick(1 + w.everyMs);
  assert.equal(told.length, 1);
});

test("(nm-8) the words name each model, what is in use and who switches", () => {
  const text = newerWords([{ using: "a", usingName: "Claude A 1", id: "b", name: "Claude A 2", released: "2027-01-01" }], "I'm");
  assert.match(text, /Claude A 2 is out \(released 2027-01-01\)\. I'm still on Claude A 1\./);
  assert.match(text, /nothing will until you say so/);
});
