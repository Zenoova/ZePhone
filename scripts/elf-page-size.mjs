// Google Play (Android 15+) refuses native libraries whose loadable segments are not aligned on 16 KB pages.
// This reads the program headers of ELF files and says which ones are not.
//
//   node scripts/elf-page-size.mjs <file.so>...      exits 1 if one of them is not 16 KB aligned
import { readFileSync } from "node:fs";

const PT_LOAD = 1;
export const PAGE = 16384;

/** The alignment of the loadable segments of an ELF file (64-bit, little endian), as the list of values. */
export function loadAlignments(buf) {
  if (buf.length < 64 || buf.readUInt32BE(0) !== 0x7f454c46) throw new Error("not an ELF file");
  if (buf[4] !== 2 || buf[5] !== 1) throw new Error("only 64-bit little endian ELF files are read");
  const phoff = Number(buf.readBigUInt64LE(32));
  const phentsize = buf.readUInt16LE(54);
  const phnum = buf.readUInt16LE(56);
  const aligns = [];
  for (let i = 0; i < phnum; i++) {
    const at = phoff + i * phentsize;
    if (buf.readUInt32LE(at) === PT_LOAD) aligns.push(Number(buf.readBigUInt64LE(at + 48)));
  }
  return aligns;
}

export function isAligned(buf) {
  const aligns = loadAlignments(buf);
  return aligns.length > 0 && aligns.every((a) => a >= PAGE && a % PAGE === 0);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const files = process.argv.slice(2);
  if (!files.length) {
    console.error("usage: node scripts/elf-page-size.mjs <file.so>...");
    process.exit(2);
  }
  let bad = 0;
  for (const f of files) {
    const aligns = loadAlignments(readFileSync(f));
    const ok = aligns.length > 0 && aligns.every((a) => a >= PAGE && a % PAGE === 0);
    console.log(`${ok ? "ok " : "BAD"} ${f}  (alignment ${[...new Set(aligns)].map((a) => "0x" + a.toString(16)).join(", ")})`);
    if (!ok) bad++;
  }
  if (bad) {
    console.error(`${bad} file(s) not aligned on 16 KB pages`);
    process.exit(1);
  }
}
