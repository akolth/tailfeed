// Build the explorer for Vercel using its Build Output API (.vercel/output): the static site from
// web/public, and each web/api/*.ts route bundled by esbuild into one self-contained Node function.
// Bundling avoids relying on Vercel's TypeScript handling of the repo's `.ts` imports.
// The routes live in web/api, not a top-level api/: Vercel auto-builds a top-level api/ folder
// itself, unbundled, and its build crashed on a CommonJS dependency of @solana/web3.js requiring an
// ES module (ERR_REQUIRE_ESM in rpc-websockets -> uuid).
//   npm run build:vercel
// On Vercel, set this as the build command; SOLANA_RPC_URL goes in the project's environment variables.

import { build } from "esbuild";
import { cpSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const out = `${root}.vercel/output`;
rmSync(out, { recursive: true, force: true });

// static site (the dev server's fixtures and test toggle are not part of it)
cpSync(`${root}web/public`, `${out}/static`, { recursive: true });

// one function per route; files starting with _ are shared helpers, not routes
const routes = readdirSync(`${root}web/api`).filter((f) => f.endsWith(".ts") && !f.startsWith("_"));
for (const file of routes) {
  const name = file.replace(/\.ts$/, "");
  const dir = `${out}/functions/api/${name}.func`;
  mkdirSync(dir, { recursive: true });
  await build({
    entryPoints: [`${root}web/api/${file}`],
    outfile: `${dir}/index.mjs`,
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
    minify: true,
    legalComments: "none",
    // optional native speed-ups that ws tries to load; it works without them
    external: ["bufferutil", "utf-8-validate"],
    // CommonJS dependencies call require(); give the ESM bundle one
    banner: { js: `import { createRequire as __cr } from "node:module"; const require = __cr(import.meta.url);` },
    logLevel: "warning",
  });
  writeFileSync(`${dir}/.vc-config.json`, JSON.stringify({
    runtime: "nodejs22.x", handler: "index.mjs", launcherType: "Nodejs", shouldAddHelpers: false, maxDuration: 30,
  }, null, 2));
  writeFileSync(`${dir}/package.json`, JSON.stringify({ type: "module" }));
}

writeFileSync(`${out}/config.json`, JSON.stringify({ version: 3 }, null, 2));
console.log(`built .vercel/output: static site + ${routes.length} functions (${routes.map((r) => r.replace(".ts", "")).join(", ")})`);
