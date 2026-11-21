import test from "node:test";
import assert from "node:assert/strict";
import { inflateRawSync } from "node:zlib";
import { crc32, createZip } from "../../scripts/zip.mjs";

test("ZIP CRC matches the standard test vector", () => {
  assert.equal(crc32(Buffer.from("123456789")), 0xcbf43926);
});

test("ZIP stores UTF-8 filenames and recoverable compressed contents deterministically", () => {
  const entries = [{ name: "manifest.json", data: "{}" }, { name: "说明.txt", data: "你好" }];
  const zip = createZip(entries);
  assert.deepEqual(zip, createZip(entries));
  let offset = 0;
  for (const entry of entries) {
    assert.equal(zip.readUInt32LE(offset), 0x04034b50);
    const compressedSize = zip.readUInt32LE(offset + 18);
    const nameLength = zip.readUInt16LE(offset + 26);
    assert.equal(zip.subarray(offset + 30, offset + 30 + nameLength).toString(), entry.name);
    const compressed = zip.subarray(offset + 30 + nameLength, offset + 30 + nameLength + compressedSize);
    assert.equal(inflateRawSync(compressed).toString(), entry.data);
    offset += 30 + nameLength + compressedSize;
  }
  assert.equal(zip.readUInt32LE(zip.length - 22), 0x06054b50);
  assert.equal(zip.readUInt16LE(zip.length - 12), 2);
});

test("ZIP refuses traversal and Windows path separators", () => {
  for (const name of ["../x", "/x", "a\\b"]) assert.throws(() => createZip([{ name, data: "x" }]), /Unsafe/);
});