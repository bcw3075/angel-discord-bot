/* A small zip reader for src/selfupdate.mjs: stored and deflated entries, no zip64, no encryption. The same as the owner's Foundry bridge's. */
import zlib from "node:zlib";

/* whether every part of a path lands on Windows as written: no ":" (a hidden stream), no trailing dot or space (dropped), no device name, no short name */
export const windowsSafe = name => String(name).split("/").every(s => s && !/[:<>"|?*\x00-\x1f]/.test(s) && !/[. ]$/.test(s) && !/~\d/.test(s) && !/^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\..*)?$/i.test(s));

/* the files in a zip as [{ name, data }], folders left out; throws on anything odd */
export function readZip(buf, { maxBytes = 50 * 1024 * 1024, maxFiles = 2000 } = {}) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i--) if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error("that download isn't a zip file");
  const count = buf.readUInt16LE(eocd + 10), files = [], seen = new Set();
  let p = buf.readUInt32LE(eocd + 16), total = 0;
  if (count > maxFiles || p === 0xFFFFFFFF) throw new Error("that zip is too large");
  for (let n = 0; n < count; n++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) throw new Error("that zip's directory is damaged");
    const flags = buf.readUInt16LE(p + 8), method = buf.readUInt16LE(p + 10), crc = buf.readUInt32LE(p + 16), csize = buf.readUInt32LE(p + 20), usize = buf.readUInt32LE(p + 24), local = buf.readUInt32LE(p + 42);
    const nlen = buf.readUInt16LE(p + 28), name = buf.subarray(p + 46, p + 46 + nlen).toString("utf8").replace(/\\/g, "/");
    p += 46 + nlen + buf.readUInt16LE(p + 30) + buf.readUInt16LE(p + 32);
    if (name.endsWith("/")) continue;
    if (name.split("/").some(s => s === ".." || s === ".") || !windowsSafe(name)) throw new Error(`that zip has an unsafe file name: ${JSON.stringify(name.slice(0, 80))}`);
    if (seen.has(name.toLowerCase())) throw new Error(`that zip has ${JSON.stringify(name.slice(0, 80))} twice`);
    seen.add(name.toLowerCase());
    if (flags & 1) throw new Error("that zip is encrypted");
    if ((total += usize) > maxBytes) throw new Error("that zip is too large");
    if (local + 30 > buf.length || buf.readUInt32LE(local) !== 0x04034b50) throw new Error("that zip is damaged");
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28), packed = buf.subarray(start, start + csize);
    let data = null;
    try { data = method === 0 ? Buffer.from(packed) : method === 8 ? zlib.inflateRawSync(packed, { maxOutputLength: Math.max(1, usize) }) : null; } catch { /* said below */ }
    if (!data || data.length !== usize || zlib.crc32(data) !== crc) throw new Error(`${name} in that zip is damaged`);
    files.push({ name, data });
  }
  return files;
}
