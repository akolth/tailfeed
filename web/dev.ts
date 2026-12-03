// Local dev server for the explorer: serves web/public and runs web/api/*.ts the way a serverless host
// would. Reads SOLANA_RPC_URL from .env (server side only).
//   npm run web      ->  http://localhost:5173

import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import * as fx from "./fixtures.ts";

const PORT = Number(process.env.PORT ?? 5173);
const ROOT = fileURLToPath(new URL("./public/", import.meta.url));
const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css",
  ".svg": "image/svg+xml", ".png": "image/png", ".ico": "image/x-icon", ".json": "application/json",
};

createServer(async (req, res) => {
  const path = new URL(req.url ?? "/", "http://local").pathname;
  const api = /^\/api\/([a-z]+)$/.exec(path);
  // Break-test data (dev only): the toggle sets a cookie, and fixtures replace the live API.
  const state = /(?:^|;\s*)tf-data=(\w+)/.exec(req.headers.cookie ?? "")?.[1] as fx.DataState | undefined;
  if (api && state && fx.STATES.includes(state)) {
    const q = new URL(req.url ?? "/", "http://local").searchParams;
    const r = api[1] === "feeds" ? fx.feeds(state)
      : api[1] === "history" ? fx.history(state, q.get("mint") ?? q.get("symbol") ?? "")
      : api[1] === "quote" ? fx.quote(state, q.get("mint") ?? q.get("symbol") ?? "", Number(q.get("usd")))
      : { status: 404, body: { error: "not found" } };
    return res.writeHead(r.status, { "content-type": "application/json", "cache-control": "no-store" }).end(JSON.stringify(r.body));
  }
  if (api) {
    try {
      res.setHeader("vary", "Cookie"); // so the browser doesn't serve live data cached before a toggle
      const mod = await import(`./api/${api[1]}.ts`);
      return await mod.default(req, res);
    } catch {
      res.statusCode = 404;
      return res.end("not found");
    }
  }
  const file = normalize(join(ROOT, path === "/" ? "index.html" : path));
  if (!file.startsWith(ROOT)) return res.writeHead(403).end();
  try {
    let body: Buffer | string = await readFile(file);
    if (file.endsWith("index.html")) body = String(body).replace("<head>", "<head>\n" + TOGGLE);
    res.writeHead(200, { "content-type": TYPES[extname(file)] ?? "application/octet-stream", "cache-control": "no-cache" }).end(body);
  } catch {
    res.writeHead(404).end("not found");
  }
}).listen(PORT, () => console.log(`Tailfeed explorer on http://localhost:${PORT}`));

// Demo / Worst case switch, injected into the page by the dev server only. The choice lives in
// ?data= (so a reload keeps it) and is mirrored into a cookie the API routes above read.
const TOGGLE = `<script>(() => {
  const S = ["demo", "worst", "empty", "one", "many", "error"];
  const L = { demo: "Demo data", worst: "Worst case", empty: "Empty", one: "One", many: "60 feeds", error: "API error" };
  const cur = S.includes(new URLSearchParams(location.search).get("data")) ? new URLSearchParams(location.search).get("data") : "demo";
  document.cookie = cur === "demo" ? "tf-data=; path=/; max-age=0" : "tf-data=" + cur + "; path=/";
  addEventListener("DOMContentLoaded", () => {
    const bar = document.createElement("div");
    bar.setAttribute("style", "position:fixed;left:50%;bottom:calc(12px + env(safe-area-inset-bottom,0px));transform:translateX(-50%);z-index:99;display:flex;gap:2px;padding:3px;background:#e5e7eb;border-radius:999px;font:500 12px -apple-system,system-ui,sans-serif;box-shadow:0 1px 3px rgba(0,0,0,.15);max-width:calc(100vw - 24px);overflow-x:auto");
    bar.innerHTML = S.map((s) => '<button data-s="' + s + '" style="border:0;border-radius:999px;padding:6px 10px;cursor:pointer;white-space:nowrap;color:#111;background:' + (s === cur ? "#fff" : "transparent") + '">' + L[s] + '</button>').join("");
    bar.onclick = (e) => { const s = e.target.dataset?.s; if (!s) return; const u = new URL(location.href); s === "demo" ? u.searchParams.delete("data") : u.searchParams.set("data", s); location.href = u.toString(); };
    document.body.appendChild(bar);
    // Make test data impossible to mistake for live data: a band at the top of the sticky header,
    // and a prefix on the tab title.
    if (cur !== "demo") {
      document.title = "TEST · " + document.title;
      const band = document.createElement("div");
      band.setAttribute("role", "status");
      band.setAttribute("style", "background:#fde68a;color:#422006;font:500 13px -apple-system,system-ui,sans-serif;padding:8px max(16px,env(safe-area-inset-left,0px));display:flex;gap:12px;flex-wrap:wrap;align-items:baseline;justify-content:center;text-align:center");
      band.innerHTML = "<span><b>Test data: " + L[cur] + ".</b> Nothing on this page is live.</span>" +
        '<button type="button" style="font:600 13px -apple-system,system-ui,sans-serif;color:#422006;background:none;border:0;padding:0;text-decoration:underline;cursor:pointer">Back to live data</button>';
      band.querySelector("button").onclick = () => { const u = new URL(location.href); u.searchParams.delete("data"); location.href = u.toString(); };
      (document.querySelector(".masthead") ?? document.body).prepend(band);
    }
  });
})();</script>`;
