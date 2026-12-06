/* Speech to text: Deepgram Nova-3, pre-recorded (one request per piece of speech, billed per second).
   Key terms (the table's names, from keyterms.txt) help it spell them right. */

export const DEEPGRAM = "https://api.deepgram.com";

/* Deepgram explains a refusal in JSON ({"err_msg": ...}): keep the words, not the braces */
export async function deepgramError(what, res) {
  const body = await res.text();
  let why = body;
  try { const j = JSON.parse(body); why = j.err_msg || j.message || j.reason || body; } catch { /* plain text */ }
  return new Error(`Deepgram ${what} answered ${res.status}: ${String(why).slice(0, 300)}`);
}

export async function transcribe(wav, { apiKey, model = "nova-3", keyterms = [], diarize = false, fetchImpl = fetch, timeoutMs = 20000 }) {
  const params = new URLSearchParams({ model, language: "en", smart_format: "true", punctuate: "true" });
  /* an account two people sometimes share: the voices in the piece told apart (no extra charge for pre-recorded) */
  if (diarize) params.set("diarize", "true");
  for (const term of keyterms) params.append("keyterm", term);
  const res = await fetchImpl(`${DEEPGRAM}/v1/listen?${params}`, {
    method: "POST",
    headers: { Authorization: `Token ${apiKey}`, "Content-Type": "audio/wav" },
    body: wav,
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw await deepgramError("listen", res);
  const json = await res.json();
  const alt = json?.results?.channels?.[0]?.alternatives?.[0];
  return {
    text: (alt?.transcript ?? "").trim(),
    confidence: alt?.confidence ?? 0,
    seconds: Number(json?.metadata?.duration ?? 0),
    ...(diarize ? { turns: turnsOf(alt?.words) } : {}),
  };
}

/* the piece's words grouped into turns, one per run of the same voice. Voice numbers hold only within this piece. */
export function turnsOf(words) {
  const turns = [];
  for (const w of Array.isArray(words) ? words : []) {
    const said = String(w?.punctuated_word ?? w?.word ?? "").trim();
    if (!said) continue;
    const voice = Number.isInteger(w?.speaker) ? w.speaker : 0;
    const last = turns[turns.length - 1];
    if (last && last.voice === voice) { last.text += ` ${said}`; last.end = Number(w.end) || last.end; }
    else turns.push({ voice, text: said, start: Number(w.start) || 0, end: Number(w.end) || 0 });
  }
  return turns;
}
