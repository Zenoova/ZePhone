import assert from "node:assert/strict";
import { test } from "node:test";

import { isAligned, loadAlignments } from "./elf-page-size.mjs";

/** A minimal 64-bit little endian ELF header followed by one program header per given segment. */
function elf(segments) {
  const buf = Buffer.alloc(64 + segments.length * 56);
  buf.writeUInt32BE(0x7f454c46, 0);
  buf[4] = 2; // 64-bit
  buf[5] = 1; // little endian
  buf.writeBigUInt64LE(64n, 32); // program headers right after the header
  buf.writeUInt16LE(56, 54); // size of a program header
  buf.writeUInt16LE(segments.length, 56);
  segments.forEach(({ type, align }, i) => {
    const at = 64 + i * 56;
    buf.writeUInt32LE(type, at);
    buf.writeBigUInt64LE(BigInt(align), at + 48);
  });
  return buf;
}

test("loadable segments aligned on 16 KB are accepted", () => {
  assert.deepEqual(loadAlignments(elf([{ type: 1, align: 0x4000 }, { type: 1, align: 0x4000 }])), [0x4000, 0x4000]);
  assert.equal(isAligned(elf([{ type: 1, align: 0x4000 }])), true);
  assert.equal(isAligned(elf([{ type: 1, align: 0x10000 }])), true);
});

test("a library built for 4 KB pages (the NDK 27 default) is refused", () => {
  assert.equal(isAligned(elf([{ type: 1, align: 0x1000 }, { type: 1, align: 0x1000 }])), false);
  assert.equal(isAligned(elf([{ type: 1, align: 0x4000 }, { type: 1, align: 0x1000 }])), false);
});

test("only the loadable segments count", () => {
  assert.equal(isAligned(elf([{ type: 1, align: 0x4000 }, { type: 6, align: 8 }, { type: 2, align: 8 }])), true);
});

test("a file with no loadable segment is refused, and what is not an ELF file is an error", () => {
  assert.equal(isAligned(elf([{ type: 6, align: 8 }])), false);
  assert.throws(() => loadAlignments(Buffer.from("not an elf file at all, just text".repeat(4))));
});
