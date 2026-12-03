// Local dev server for the explorer: serves web/public and runs api/*.ts the way a serverless host
// would. Reads SOLANA_RPC_URL from .env (server side only).
//   npm run web      ->  http://localhost:5173

import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const PORT = Number(process.env.PORT ?? 5173);
const ROOT = fileURLToPath(new URL("./public/", import.meta.url));
const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css",
  ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon", ".json": "application/json",
};

createServer(async (req, res) => {
  const path = new URL(req.url ?? "/", "http://local").pathname;
  const api = /^\/api\/([a-z]+)$/.exec(path);
  if (api) {
    try {
      const mod = await import(`../api/${api[1]}.ts`);
      return await mod.default(req, res);
    } catch {
      res.statusCode = 404;
      return res.end("not found");
    }
  }
  const file = normalize(join(ROOT, path === "/" ? "index.html" : path));
  if (!file.startsWith(ROOT)) return res.writeHead(403).end();
  try {
    const body = await readFile(file);
    res.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream", "cache-control": "no-cache" }).end(body);
  } catch {
    res.writeHead(404).end("not found");
  }
}).listen(PORT, () => console.log(`Tailfeed explorer on http://localhost:${PORT}`));
