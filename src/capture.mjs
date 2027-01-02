/* Gathers one speaker's Opus packets into pieces of speech. Discord sends a speaker's audio only while they talk;
   @discordjs/voice ends the stream after a pause (AfterSilence). A long monologue is cut every maxPackets so the
   transcript keeps up. The library destroys a stream with an error when a packet can't be decrypted: that ends the
   piece (what was heard is kept), and onBroken lets the caller listen again if they're still talking.
   With lullMs, onLull is given the piece so far each time no packet has come for that long (well before the pause
   that ends it), so the quick answers can start early on words that are probably complete (docs/features/quick.md). */

export function gather(stream, { maxPackets, onSegment, onBroken, onClosed, now = Date.now, lullMs = 0, onLull = null }) {
  let packets = [], startedAt = now(), done = false;
  let lull = null;
  const quiet = () => { if (!done && packets.length) { try { onLull({ packets: packets.slice(), startedAt }); } catch { /* listening goes on */ } } };
  const flush = final => {
    if (packets.length) onSegment({ packets, startedAt, final, endedAt: now() });
    packets = []; startedAt = now();
  };
  stream.on("data", packet => {
    if (done) return;
    if (!packets.length) startedAt = now();
    packets.push(packet);
    if (lullMs && onLull) { if (lull) lull.refresh(); else { lull = setTimeout(quiet, lullMs); lull.unref?.(); } }
    if (packets.length >= maxPackets) flush(false);
  });
  const finish = (err) => {
    if (done) return;
    done = true;
    clearTimeout(lull);
    flush(true);
    if (err && onBroken) onBroken(err);
    if (onClosed) onClosed(err);
  };
  stream.once("end", () => finish(null));
  /* `on`, not `once`: a second error with no listener would crash the process */
  stream.on("error", err => finish(err));
  stream.once("close", () => finish(null));
  return { stop: () => { if (!done) { done = true; clearTimeout(lull); packets = []; try { stream.destroy(); } catch { /* already gone */ } } } };
}
