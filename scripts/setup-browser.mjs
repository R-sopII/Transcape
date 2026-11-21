import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";

const require = createRequire(import.meta.url);
const cli = path.join(path.dirname(require.resolve("playwright/package.json")), "cli.js");
const browserCache = fileURLToPath(new URL("../.cache/browsers/", import.meta.url));
const result = spawnSync(process.execPath, [cli, "install", "chromium", "--no-shell"], {
  env: {
    ...process.env,
    PLAYWRIGHT_BROWSERS_PATH: browserCache,
    PLAYWRIGHT_DOWNLOAD_NO_PROGRESS: process.env.PLAYWRIGHT_DOWNLOAD_NO_PROGRESS ?? "1",
    PLAYWRIGHT_DOWNLOAD_CONNECTION_TIMEOUT: process.env.PLAYWRIGHT_DOWNLOAD_CONNECTION_TIMEOUT ?? "30000",
  },
  stdio: "inherit",
});
process.exitCode = result.status ?? 1;