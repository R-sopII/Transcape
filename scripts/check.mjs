import assert from "node:assert/strict";
import { readdir, readFile, access } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const root = fileURLToPath(new URL("../", import.meta.url));
async function walk(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  return (await Promise.all(entries.map(async (entry) => {
    const full = path.join(directory, entry.name);
    return entry.isDirectory() ? walk(full) : [full];
  }))).flat();
}
const files = (await Promise.all(["extension", "scripts", "tests"].map((dir) => walk(path.join(root, dir))))).flat();
for (const file of files.filter((file) => /\.(?:m?js)$/.test(file))) {
  const result = spawnSync(process.execPath, ["--check", file], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
}
const manifest = JSON.parse(await readFile(path.join(root, "extension/manifest.json"), "utf8"));
const metadata = JSON.parse(await readFile(path.join(root, "package.json"), "utf8"));
const lock = JSON.parse(await readFile(path.join(root, "package-lock.json"), "utf8"));
assert.equal(manifest.version, metadata.version);
assert.equal(manifest.version, lock.version);
assert.equal(manifest.version, lock.packages[""].version);
assert.equal(manifest.manifest_version, 3);
assert.equal(manifest.web_accessible_resources, undefined);
assert.equal(manifest.externally_connectable, undefined);
assert.deepEqual(manifest.permissions, ["storage", "scripting"]);
assert.deepEqual(manifest.host_permissions, ["http://*/*", "https://*/*"]);
assert.equal(manifest.content_scripts[0].all_frames, false);
assert.equal(manifest.content_scripts[0].run_at, "document_start");
assert.equal(manifest.minimum_chrome_version, "102");
assert.deepEqual(manifest.options_ui, { page: "profiles.html", open_in_tab: true });
const referenced = [manifest.options_ui.page, manifest.background.service_worker, manifest.action.default_popup, ...Object.values(manifest.icons), ...manifest.content_scripts.flatMap((script) => script.js)];
for (const file of referenced) await access(path.join(root, "extension", file));
console.log(`Syntax and manifest checks passed (${files.filter((file) => /\.(?:m?js)$/.test(file)).length} JavaScript files).`);