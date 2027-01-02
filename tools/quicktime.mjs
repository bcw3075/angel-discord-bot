/* How fast can the quick answer be? Times speech to text and the first written sentence, model by model, on the owner's
   PC with the owner's keys. Paid: stops by itself at the limit. Writes no file, changes nothing, never prints a key.
   node quicktime.mjs <the bot's folder> [limit in dollars]   (quick.mjs beside it) */
import path from "node:path";
import { pathToFileURL } from "node:url";
import { QUICK_SYSTEM, quickUser } from "./quick.mjs";

const root = process.argv[2], limit = Number(process.argv[3] ?? 0.6);
const load = f => import(pathToFileURL(path.join(root, "src", f)).href);
const { loadConfig } = await load("config.mjs");
const { Claude } = await load("claude.mjs");
const { transcribe } = await load("stt.mjs");
const { synthesize } = await load("tts.mjs");
const cfg = loadConfig(path.join(root, "config.json"));
let spent = 0;

const TALK = [
  "GM: So you come down the stairs and it smells like wet dog.",
  "Sam: Great. My favourite.",
  "Kim: I light a torch. Do I need a check for that?",
  "GM: No, you just light it.",
  "Sam: I go first, sword out.",
  "GM: Something scratches behind the door.",
  "Kim: Nope. Nope nope nope.",
  "Sam: It's fine. It's probably a cat.",
  "GM: Roll perception for me, both of you.",
  "Kim: Four. I'm looking at the torch.",
  "Sam: Nineteen!",
  "GM: You hear three of them, small, close to the floor.",
  "Kim: Three cats.",
  "GM: Roll initiative.",
].join("\n");
const ASK = [
  "GM: Angel, can you hear us?",
  "Sam: VA, did you see that? Natural twenty on the first swing!",
  "Kim: Hey Angel, what happens if somebody falls twenty feet?",
  "GM: VA, give me a name for a grumpy innkeeper.",
  "Sam: Angel, be honest, are we going to die in this basement?",
  "Kim: Okay but Angel was right about the torch.",
];
const low = { output_config: { effort: "low" } };
const RUNS = [
  { name: "haiku 5.5, no thinking", model: "claude-haiku-5-5", extra: { thinking: { type: "disabled" } } },
  { name: "haiku 5.5, low", model: "claude-haiku-5-5", extra: low },
  { name: "sonnet 5.5, no thinking before the text, low", model: "claude-sonnet-5-5", extra: { thinking: { type: "between_tools" }, ...low } },
  { name: "sonnet 5.6, low", model: "claude-sonnet-5-6", extra: low },
  { name: "opus 5.6, low", model: "claude-opus-5-6", extra: low },
  { name: "opus 5.6, low, fast", model: "claude-opus-5-6", extra: { ...low, speed: "fast" }, dearer: 2 },
];
const PRICES = {
  "claude-haiku-5-5": [0.1, 0.125, 0.01, 0.5],
  "claude-sonnet-5-5": [2, 2.5, 0.1, 10],
  "claude-sonnet-5-6": [2, 2.5, 0.1, 10],
  "claude-opus-5-6": [4, 5, 0.2, 20],
};
const middle = list => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)];
const flat = s => String(s).split("\n").join(" ").trim();

console.log("SPEECH TO TEXT, one request after the last word");
const heard = [];
for (const line of ASK.slice(0, 4)) {
  const say = line.slice(line.indexOf(": ") + 2).replace("VA", "V A");
  const wav = await synthesize(say, { apiKey: cfg.deepgramApiKey, voice: cfg.ttsVoice, format: "wav" });
  spent += say.length * 0.03 / 1000;
  for (let i = 0; i < 2; i++) {
    const t = Date.now();
    const r = await transcribe(wav, { apiKey: cfg.deepgramApiKey, model: cfg.sttModel, keyterms: ["Angel", "VA"] });
    heard.push(Date.now() - t);
    spent += r.seconds / 60 * 0.0061;
    console.log("  " + heard.at(-1) + " ms for " + r.seconds.toFixed(1) + " s: " + r.text);
  }
}
console.log("  MIDDLE " + middle(heard) + " ms");

for (const run of RUNS) {
  const claude = new Claude({ apiKey: cfg.anthropicApiKey, prices: PRICES });
  const dearer = run.dearer ?? 1, first = [], whole = [];
  console.log(run.name);
  for (const line of ASK) {
    if (spent >= limit) { console.log("  stopped at the limit"); break; }
    const t = Date.now();
    let at = null, text = "";
    const onDelta = ({ delta }) => {
      if (delta.type !== "text_delta") return;
      text += delta.text;
      if (at == null && [".", "!", "?", "]"].some(c => text.includes(c))) at = Date.now() - t;
    };
    const body = {
      model: run.model, max_tokens: 1000,
      system: [{ type: "text", text: QUICK_SYSTEM, cache_control: { type: "ephemeral" } }],
      messages: [{ role: "user", content: quickUser(TALK, line) }],
      ...run.extra,
    };
    try {
      const m = await claude.stream(body, { retries: 0, timeoutMs: 20000, onDelta });
      const all = Date.now() - t, d = claude.cost(run.model, m.usage) * dearer;
      spent += d; first.push(at ?? all); whole.push(all);
      console.log("  sentence " + (at ?? "-") + " ms, all " + all + " ms, out " + m.usage.output_tokens + ", cached " + (m.usage.cache_read_input_tokens ?? 0) + ", $" + d.toFixed(4) + " | " + line + " > " + flat(text));
    } catch (e) {
      if (e.usage) spent += claude.cost(run.model, e.usage) * dearer;
      console.log("  failed: " + e.message.slice(0, 200));
      break;
    }
  }
  if (first.length) console.log("  MIDDLE first sentence " + middle(first) + " ms, slowest " + Math.max(...first) + " ms, whole " + middle(whole) + " ms");
}
console.log("spent about $" + spent.toFixed(3));
