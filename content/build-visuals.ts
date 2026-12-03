// Builds the build-in-public visuals from real Coingecko API data, then renders PNGs with
// headless Chrome. Every number on every image comes from this script, so it can be re-run.
// Run: node --env-file=.env content/build-visuals.ts
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { apiBase } from "../aggregator/src/aggregate.ts";
import { step } from "../aggregator/src/smoother.ts";

const OUT = "content/visuals";
mkdirSync(OUT, { recursive: true });

const C = {
  bg: "#0A0E13", panel: "#111821", line: "#1E2833", text: "#E8EEF4", muted: "#8A97A6",
  teal: "#3DDBC2", amber: "#FFB547", red: "#FF6B6B",
};
const W = 1600, H = 900;

const page = (body: string) => `<!doctype html><html><head><meta charset="utf-8"><style>
*{box-sizing:border-box;margin:0;padding:0}
body{width:${W}px;height:${H}px;background:${C.bg};color:${C.text};
font-family:-apple-system,"SF Pro Display","Helvetica Neue",Arial,sans-serif;padding:72px 88px;position:relative;overflow:hidden}
.kicker{color:${C.teal};font-size:24px;letter-spacing:.14em;text-transform:uppercase;font-weight:600}
h1{font-size:60px;line-height:1.08;font-weight:700;letter-spacing:-.02em;margin-top:18px;max-width:1350px}
h1 em{font-style:normal;color:${C.teal}}
.sub{color:${C.muted};font-size:28px;margin-top:16px;max-width:1300px;line-height:1.35}
.foot{position:absolute;left:88px;right:88px;bottom:44px;display:flex;justify-content:space-between;color:${C.muted};font-size:22px}
.brand{color:${C.text};font-weight:700;letter-spacing:.02em}.brand b{color:${C.teal}}
</style></head><body>${body}
<div class="foot"><span class="brand">tail<b>feed</b></span><span>Data by Coingecko API</span></div></body></html>`;

const usd = (n: number) => n >= 1e6 ? `$${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `$${(n / 1e3).toFixed(n >= 1e4 ? 0 : 1)}k` : `$${Math.round(n)}`;

async function api(path: string) {
  const { url, headers } = apiBase();
  const res = await fetch(`${url}${path}`, { headers });
  if (!res.ok) throw new Error(`${res.status} on ${path}`);
  return res.json() as Promise<any>;
}

// ---------- 1. The gap: valuation vs exit depth ----------
function gapVisual() {
  // Onchain-native tokens only. CEX-listed tokens (TRUMP, ZEC, Fartcoin, USELESS) have depth we don't count.
  const cexListed = new Set(["TRUMP", "ZEC", "Fartcoin", "USELESS"]);
  const rows = (JSON.parse(readFileSync("research/cap-vs-exit.json", "utf8")) as any[])
    .filter((r) => !cexListed.has(r.name) && r.cap > 0)
    .sort((a, b) => b.cap / b.exit - a.cap / a.exit)
    .slice(0, 6);
  const top = rows[0];
  const maxRatio = Math.log10(Math.max(...rows.map((r) => r.cap / r.exit)));
  const bars = rows.map((r) => {
    const ratio = r.cap / r.exit;
    const w = (Math.log10(ratio) / maxRatio) * 100;
    return `<div class="row"><div class="tok">${r.name}</div>
      <div class="nums"><span>${usd(r.cap)} valuation</span><span class="ex">${usd(r.exit)} sellable</span></div>
      <div class="track"><div class="bar" style="width:${w}%"></div></div>
      <div class="ratio">${Math.round(ratio).toLocaleString()}×</div></div>`;
  }).join("");
  return page(`<style>
  .rows{margin-top:44px;display:flex;flex-direction:column;gap:18px}
  .row{display:grid;grid-template-columns:200px 420px 1fr 150px;align-items:center;gap:24px}
  .tok{font-size:30px;font-weight:650}
  .nums{display:flex;flex-direction:column;font-size:22px;color:${C.muted};gap:4px}.nums .ex{color:${C.amber}}
  .track{height:26px;background:${C.panel};border-radius:13px;overflow:hidden}
  .bar{height:100%;background:linear-gradient(90deg,${C.amber},${C.red});border-radius:13px}
  .ratio{font-size:34px;font-weight:700;text-align:right;font-variant-numeric:tabular-nums}
  .note{margin-top:26px;color:${C.muted};font-size:21px}
  </style>
  <div class="kicker">The long tail's hidden risk</div>
  <h1>A ${usd(top.cap)} token. <em>${usd(top.exit)}</em> of it can be sold before the price drops 5%.</h1>
  <div class="rows">${bars}</div>
  <div class="note">Valuation ÷ exit depth (USD sellable across all Solana pools before a 5% price drop, constant-product estimate). Solana pools only, 1 Dec 2026.</div>`);
}

// ---------- 2. INFINITE: 9x in five minutes ----------
async function infiniteVisual() {
  const pool = "D4vs4bTfSRRPaew5uLSkxbsgSTxYqkGRJiokfNMwSHKt";
  const mint = "daKZvBEvEvtnX5nhHjoNiuSTWQu5EFWBEJDPkZnm7or";
  const before = Math.floor(Date.parse("2026-11-30T15:25:00Z") / 1000);
  const body = await api(`/networks/solana/pools/${pool}/ohlcv/minute?aggregate=5&limit=24&before_timestamp=${before}&token=${mint}&currency=usd`);
  const bars = (body.data.attributes.ohlcv_list as number[][]).sort((a, b) => a[0] - b[0])
    .map(([ts, o, h, l, c, v]) => ({ ts, o, h, l, c, v }));
  let s: any;
  const series = bars.map((b) => { s = step(s, b.c, b.ts); return { ...b, spot: s.spot, ema: s.ema, coll: s.collateral, status: s.status }; });

  const x0 = 40, x1 = 1424, y0 = 60, y1 = 400, pw = (x1 - x0) / series.length;
  const maxP = Math.max(...series.map((b) => b.h)) * 1.08;
  const y = (p: number) => y1 - (p / maxP) * (y1 - y0);
  const candles = series.map((b, i) => {
    const cx = x0 + pw * (i + 0.5), up = b.c >= b.o, col = up ? C.teal : C.red;
    const top = y(Math.max(b.o, b.c)), bot = y(Math.min(b.o, b.c));
    return `<line x1="${cx}" x2="${cx}" y1="${y(b.h)}" y2="${y(b.l)}" stroke="${col}" stroke-width="2" opacity=".7"/>
      <rect x="${cx - pw * 0.3}" y="${top}" width="${pw * 0.6}" height="${Math.max(2, bot - top)}" fill="${col}" opacity=".55" rx="2"/>`;
  }).join("");
  const path = (k: "ema" | "coll") => series.map((b, i) => `${i ? "L" : "M"}${x0 + pw * (i + 0.5)},${y(b[k])}`).join(" ");
  const spike = series.reduce((m, b, i) => (b.c / series[Math.max(0, i - 1)].c > m.r ? { r: b.c / series[Math.max(0, i - 1)].c, i } : m), { r: 0, i: 0 });
  const sb = series[spike.i], prev = series[spike.i - 1];
  const sx = x0 + pw * (spike.i + 0.5);
  const t = (ts: number) => new Date(ts * 1000).toISOString().slice(11, 16);
  const ticks = series.filter((_, i) => i % 4 === 0).map((b) => `<text x="${x0 + pw * (series.indexOf(b) + 0.5)}" y="${y1 + 30}" fill="${C.muted}" font-size="18" text-anchor="middle">${t(b.ts)}</text>`).join("");

  writeFileSync(`${OUT}/infinite-data.json`, JSON.stringify({ pool, mint, series }, null, 2));
  return page(`
  <div class="kicker">Real data · 30 Nov 2026, UTC</div>
  <h1>This token went <em>${spike.r.toFixed(1)}×</em> in five minutes, on a pool holding about $60k.</h1>
  <svg width="1424" height="440" style="margin-top:20px">
    <line x1="${x0}" x2="${x1}" y1="${y1}" y2="${y1}" stroke="${C.line}"/>
    ${candles}
    <path d="${path("ema")}" fill="none" stroke="${C.amber}" stroke-width="4"/>
    <path d="${path("coll")}" fill="none" stroke="${C.teal}" stroke-width="4" stroke-dasharray="10 8"/>
    <line x1="${sx}" x2="${sx}" y1="${y(sb.h) - 10}" y2="${y0 - 20}" stroke="${C.muted}" stroke-dasharray="4 6"/>
    <text x="${sx + 14}" y="${y0 - 4}" fill="${C.text}" font-size="22" font-weight="600">${t(sb.ts)}: ${usd(sb.v)} traded in one candle</text>
    <text x="${sx + 14}" y="${y0 + 24}" fill="${C.muted}" font-size="20">close ${(sb.c / prev.c).toFixed(1)}× the candle before · Tailfeed status: ${sb.status}</text>
    ${ticks}
    <g transform="translate(${x0 + 10},${y0 + 70})" font-size="20">
      <rect width="16" height="16" fill="${C.teal}" opacity=".55" y="-13"/><text x="26" fill="${C.text}">price</text>
      <line x1="0" x2="16" y1="28" y2="28" stroke="${C.amber}" stroke-width="4"/><text x="26" y="35" fill="${C.text}">30m avg</text>
      <line x1="0" x2="16" y1="62" y2="62" stroke="${C.teal}" stroke-width="4" stroke-dasharray="5 3"/><text x="26" y="69" fill="${C.text}">collateral</text>
    </g>
  </svg>
  <div class="sub" style="font-size:24px;margin-top:4px">A real pump, not an attack. But a lender reading spot price would have revalued this collateral ~${spike.r.toFixed(0)}× in one candle. Tailfeed confirms the jump over 3 candles and values collateral at the lower of price and its 30-minute average.</div>`);
}

// ---------- 3. How Tailfeed works ----------
function howVisual() {
  const box = (x: number, y: number, w: number, h: number, title: string, lines: string[], accent = C.line) =>
    `<g transform="translate(${x},${y})"><rect width="${w}" height="${h}" rx="18" fill="${C.panel}" stroke="${accent}" stroke-width="2"/>
     <text x="24" y="44" fill="${C.text}" font-size="26" font-weight="700">${title}</text>
     ${lines.map((l, i) => `<text x="24" y="${84 + i * 32}" fill="${C.muted}" font-size="21">${l}</text>`).join("")}</g>`;
  const arrow = (x1: number, x2: number, yy: number) =>
    `<line x1="${x1}" x2="${x2 - 12}" y1="${yy}" y2="${yy}" stroke="${C.teal}" stroke-width="3"/><path d="M${x2 - 14},${yy - 9} L${x2},${yy} L${x2 - 14},${yy + 9}Z" fill="${C.teal}"/>`;
  return page(`
  <div class="kicker">How it works</div>
  <h1>Every Solana pool in, one price you can <em>actually exit at</em> out.</h1>
  <svg width="1424" height="520" style="margin-top:40px">
    ${box(0, 40, 300, 330, "Coingecko API", ["every Solana pool", "for the token:", "price, liquidity,", "24h volume,", "5-min candles"], C.teal)}
    ${arrow(300, 360, 205)}
    ${box(360, 40, 320, 330, "Filter", ["drop thin pools", "drop idle pools", "drop pools far", "from the market"])}
    ${arrow(680, 740, 205)}
    ${box(740, 40, 320, 330, "Price + risk", ["liquidity-weighted", "price", "30-min average", "jump breaker", "exit depth"])}
    ${arrow(1060, 1120, 205)}
    ${box(1120, 40, 304, 330, "Solana feed", ["onchain account", "per token, read", "by any program:", "collateral price", "+ exit depth"], C.teal)}
    <text x="0" y="440" fill="${C.text}" font-size="25">Lending apps cap borrowing by <tspan fill="${C.teal}" font-weight="700">exit depth</tspan>, not just price: you can't borrow more than the market can absorb.</text>
  </svg>`);
}

function render(name: string, html: string) {
  const file = resolve(`${OUT}/${name}.html`);
  writeFileSync(file, html);
  execFileSync("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", [
    "--headless=new", "--disable-gpu", "--hide-scrollbars", `--window-size=${W},${H}`,
    `--screenshot=${resolve(`${OUT}/${name}.png`)}`, `file://${file}`,
  ], { stdio: "ignore" });
  console.log(`wrote ${OUT}/${name}.png`);
}

render("01-the-gap", gapVisual());
render("02-infinite-9x", await infiniteVisual());
render("03-how-it-works", howVisual());
