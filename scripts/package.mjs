import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createZip } from "./zip.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const extension = path.join(root, "extension");
const manifest = JSON.parse(await readFile(path.join(extension, "manifest.json"), "utf8"));
async function collect(directory, prefix = "") {
  const entries = (await readdir(directory, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name, "en"));
  const result = [];
  for (const entry of entries) {
    const full = path.join(directory, entry.name);
    const name = `${prefix}${entry.name}`;
    if (entry.isDirectory()) result.push(...await collect(full, `${name}/`));
    else result.push({ name, data: await readFile(full) });
  }
  return result;
}
const entries = await collect(extension);
const output = path.join(root, "dist", `chrome-page-opacity-${manifest.version}.zip`);
await mkdir(path.dirname(output), { recursive: true });
const zip = createZip(entries);
await writeFile(output, zip);
console.log(`Packaged ${entries.length} extension files (${zip.length} bytes): ${output}`);