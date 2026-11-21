import { mkdir, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";
import { crc32 } from "./zip.mjs";

const output = fileURLToPath(new URL("../extension/icons/", import.meta.url));
await mkdir(output, { recursive: true });
function chunk(type, data) {
  const tag = Buffer.from(type);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  const checksum = Buffer.alloc(4);
  checksum.writeUInt32BE(crc32(Buffer.concat([tag, data])));
  return Buffer.concat([length, tag, data, checksum]);
}
function rounded(x, y, left, top, width, height, radius) {
  if (x < left || y < top || x > left + width || y > top + height) return false;
  const dx = Math.max(left + radius - x, 0, x - (left + width - radius));
  const dy = Math.max(top + radius - y, 0, y - (top + height - radius));
  return dx * dx + dy * dy <= radius * radius;
}
function colorAt(x, y) {
  if (!rounded(x, y, 0, 0, 64, 64, 15)) return [0, 0, 0, 0];
  let color = [45, 103, 166, 255];
  if (rounded(x, y, 13, 13, 29, 31, 5)) color = [130, 180, 221, 255];
  if (rounded(x, y, 23, 23, 28, 29, 5)) color = [233, 245, 255, 255];
  if (x > 29 && x < 44 && y > 30 && y < 33) color = [95, 147, 194, 255];
  if (x > 29 && x < 40 && y > 37 && y < 40) color = [162, 193, 219, 255];
  return color;
}
for (const size of [16, 32, 48, 128]) {
  const scanlines = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const sum = [0, 0, 0, 0];
      for (let sy = 0; sy < 4; sy++) for (let sx = 0; sx < 4; sx++) {
        const sample = colorAt((x + (sx + .5) / 4) * 64 / size, (y + (sy + .5) / 4) * 64 / size);
        for (let channel = 0; channel < 4; channel++) sum[channel] += sample[channel];
      }
      for (let channel = 0; channel < 4; channel++) scanlines[y * (size * 4 + 1) + 1 + x * 4 + channel] = Math.round(sum[channel] / 16);
    }
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header[8] = 8;
  header[9] = 6;
  const png = Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", header), chunk("IDAT", deflateSync(scanlines)), chunk("IEND", Buffer.alloc(0))]);
  await writeFile(`${output}/icon-${size}.png`, png);
}
console.log("Generated 16/32/48/128 px extension icons.");