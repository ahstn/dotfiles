// Finds Playwright for the skill's scripts: $PLAYWRIGHT_MODULE, then the current project, then the skill's cache install.
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

export const cacheDir = join(process.env.XDG_CACHE_HOME ?? join(homedir(), ".cache"), "automated-control", "playwright");

const fromProject = (name) => {
  try {
    return dirname(createRequire(join(process.cwd(), "noop.js")).resolve(`${name}/package.json`));
  } catch {
    return undefined;
  }
};

export async function loadPlaywright() {
  const candidates = [
    process.env.PLAYWRIGHT_MODULE,
    fromProject("playwright"),
    fromProject("playwright-core"),
    join(cacheDir, "node_modules", "playwright-core"),
  ];
  const dir = candidates.find((candidate) => candidate && existsSync(join(candidate, "index.mjs")));

  if (!dir) {
    throw new Error(
      `Playwright not found. Install it once:\n  npm install --prefix "${cacheDir}" playwright-core\n  node "${cacheDir}/node_modules/playwright-core/cli.js" install chromium`,
    );
  }

  return import(pathToFileURL(join(dir, "index.mjs")).href);
}
