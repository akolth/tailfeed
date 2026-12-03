// Tailfeed explorer. Plain JS, hash routes: #/ (feeds), #/feed/SYMBOL, #/borrow, #/method.
// All chain reads go through /api/* so the RPC key stays on the server.

const ORACLE = "4VknSN9bJYo7FZfCB3Cas9WWZLMQPwQZo6Myg3LZfEwv";
const LEND = "4MUprZtrMJFYjZkLXjJfuDrJiK6HK5iofNJFet6hcQwS";
const MAX_FEED_AGE = 600; // the lend markets refuse feeds older than this
const LTV = 0.5;
// chart colours come from the stylesheet's tokens, so they follow the light or dark theme
const C = {};
function readColours() {
  const cs = getComputedStyle(document.documentElement), v = (n) => cs.getPropertyValue(n).trim();
  Object.assign(C, { ink: v("--ink"), ink2: v("--ink-2"), ink3: v("--ink-3"), rule: v("--rule"), held: v("--held"), sheet: v("--sheet") });
}
readColours();
const chartColours = () => ({
  layout: { background: { color: C.sheet }, textColor: C.ink2 },
  grid: { vertLines: { visible: false }, horzLines: { color: C.rule } },
  crosshair: { mode: 0, vertLine: { color: C.ink3, labelBackgroundColor: C.ink }, horzLine: { color: C.ink3, labelBackgroundColor: C.ink } },
});
// "#rrggbb" at an opacity, for the depth area fill
const fade = (hex, a) => `rgba(${parseInt(hex.slice(1, 3), 16)},${parseInt(hex.slice(3, 5), 16)},${parseInt(hex.slice(5, 7), 16)},${a})`;
const view = document.getElementById("view");

// ---------- theme: follows the system until the switch is used, then remembers the choice ----------
const themeBtn = document.getElementById("theme");
const darkMq = matchMedia("(prefers-color-scheme: dark)");
const isDark = () => (document.documentElement.dataset.theme ?? (darkMq.matches ? "dark" : "light")) === "dark";
let retheme = () => {};
function themeChanged() {
  readColours();
  themeBtn.textContent = isDark() ? "Light" : "Dark";
  themeBtn.setAttribute("aria-label", isDark() ? "Switch to light theme" : "Switch to dark theme");
  retheme();
}
themeBtn.addEventListener("click", () => {
  const next = isDark() ? "light" : "dark";
  document.documentElement.dataset.theme = next;
  try { localStorage.setItem("tf-theme", next); } catch {}
  themeChanged();
});
darkMq.addEventListener("change", themeChanged);
themeChanged();

// The skip link must not touch the hash, which drives routing.
document.getElementById("skip").addEventListener("click", (e) => { e.preventDefault(); view.focus(); });

const explorer = (kind, id) => `https://explorer.solana.com/${kind}/${id}?cluster=devnet`;
document.getElementById("prog-oracle").href = explorer("address", ORACLE);
document.getElementById("prog-lend").href = explorer("address", LEND);

// ---------- formatting ----------
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const DASH = `<span class="quiet">—</span>`;
// significant digits for prices under $1, shared by the text and the chart axis
const priceDigits = (n) => Math.min(12, Math.max(4, 3 - Math.floor(Math.log10(n)) + 1));
function price(n) {
  if (!Number.isFinite(n)) return "—";
  if (n === 0) return "$0";
  if (n < 0) return "−" + price(-n);
  if (n >= 1) return "$" + n.toLocaleString("en-US", { minimumFractionDigits: 4, maximumFractionDigits: 4 });
  return "$" + n.toFixed(priceDigits(n));
}
const usd = (n, d = 0) => "$" + Number(n).toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
// cents only where they matter: above zero and under $1,000
const usd2 = (n) => usd(n, n > 0 && n < 1000 ? 2 : 0);
const compact = (n) => "$" + Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 }).format(n);
// clamp: the publisher's clock can run a few seconds ahead of the server
function ago(s) {
  s = Math.max(0, s);
  return s < 90 ? `${s}s ago` : s < 5400 ? `${Math.round(s / 60)} min ago` : s < 172_800 ? `${Math.round(s / 3600)} h ago` : `${Math.round(s / 86_400)} days ago`;
}
const short = (a) => `${a.slice(0, 4)}…${a.slice(-4)}`;
const pct = (a, b) => (b > 0 ? (a / b) * 100 : 0);
const pctLabel = (p) => (p < 10 ? p.toFixed(1) : p.toFixed(0)) + "%";
const tokens = (n) => (n >= 1000 ? Math.round(n).toLocaleString("en-US") : n.toLocaleString("en-US", { maximumSignificantDigits: 4 }));

// ---------- feeds: mint is the key, because tickers collide ----------
// a feed's first observation is stored with status "initialised"; it is unpublished only with no price at all
const unpublished = (f) => !f.missing && !(f.spot > 0);
const usable = (f) => !f.missing && !unpublished(f);
let dupTickers = new Set();
function noteDups(feeds) {
  const seen = new Map();
  feeds.forEach((f) => seen.set(f.symbol.toLowerCase(), (seen.get(f.symbol.toLowerCase()) ?? 0) + 1));
  dupTickers = new Set([...seen].filter(([, n]) => n > 1).map(([s]) => s));
}
const isDup = (f) => dupTickers.has(f.symbol.toLowerCase());
// a ticker, plus the start of the mint when another feed shares it
const tick = (f) => esc(f.symbol) + (isDup(f) ? ` <span class="mintref">${f.mint.slice(0, 4)}…</span>` : "") +
  (f.replay ? ` <span class="badge" title="Replays a real past episode, not today's market">replay</span>` : "");
const tickText = (f) => f.symbol + (isDup(f) ? ` · ${f.mint.slice(0, 4)}…` : "");
const feedHref = (f) => `#/feed/${encodeURIComponent(isDup(f) ? f.mint : f.symbol)}`;
const findFeed = (feeds, key) => feeds.find((x) => x.mint === key) ?? feeds.find((x) => x.symbol.toLowerCase() === key.toLowerCase());
// a full-width message row; the inner block stays in view when the table is wider than the screen
const msgRow = (cols, cls, html) => `<tr><td colspan="${cols}" class="${cls}"><span class="cell-msg">${html}</span></td></tr>`;
async function getFeeds() {
  const { feeds } = await getJSON("/api/feeds");
  noteDups(feeds);
  return feeds;
}

function status(f) {
  if (f.missing) return `<span class="status stale">missing</span>`;
  if (unpublished(f)) return `<span class="status pending">not published</span>`;
  if (f.ageSec > MAX_FEED_AGE) return `<span class="status stale">stale</span>`;
  const label = { "confirmed-jump": "jump confirmed", held: `held ${f.pendingCount ?? ""}/3`, initialised: "first update" }[f.status] ?? f.status;
  return `<span class="status ${esc(f.status)}">${esc(label)}</span>`;
}

async function getJSON(url) {
  const r = await fetch(url);
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `request failed (${r.status})`);
  return j;
}

// ---------- router ----------
let cleanup = () => {};
async function route() {
  cleanup();
  cleanup = () => {};
  retheme = () => {};
  const [, page = "", arg] = location.hash.replace(/^#/, "").split("/");
  const nav = page === "feed" || page === "" ? "feeds" : page;
  document.querySelectorAll("[data-nav]").forEach((a) => {
    a.classList.toggle("on", a.dataset.nav === nav);
    a.toggleAttribute("aria-current", a.dataset.nav === nav);
  });
  window.scrollTo(0, 0);
  if (page === "feed" && arg) return feedPage(decodeURIComponent(arg));
  if (page === "borrow") return borrowPage(arg && decodeURIComponent(arg));
  if (page === "method" || page === "how") return methodPage();
  return homePage();
}
window.addEventListener("hashchange", route);

// ---------- home: liquidity vs exit depth, then the feed schedule ----------
function homePage() {
  view.innerHTML = `
    <h1>Liquidity is not what you can sell.</h1>
    <p class="lede">A token can show six figures of pool liquidity and still absorb only a few hundred dollars of selling
      before its price breaks. For Solana tokens no oracle covers, Tailfeed publishes what a lender needs onchain:
      a <b>collateral price</b> that resists manipulation, and the <b>exit depth</b>, the dollars that could be sold
      before the price falls 5%.</p>

    <div class="depth-fig" id="fig" aria-busy="true">
      <div class="depth-key"><span><i class="k-liq"></i>Pool liquidity</span><span><i class="k-exit"></i>Exit depth, on the same scale</span></div>
      ${Array.from({ length: 5 }, () => `<div class="depth-row"><span class="t"><span class="skel w-s"></span></span>
        <div class="bars"><div class="bar-liq"></div><div class="bar-exit" style="--r:0"></div></div>
        <span class="v"><span class="skel"></span><br><span class="skel w-s"></span></span></div>`).join("")}
    </div>

    <section>
      <div class="section-head"><h2>Feed schedule</h2><span class="quiet" id="asof">Live from Solana devnet</span></div>
      <div class="table-wrap"><table>
        <thead><tr>
          <th>Token</th><th>Spot</th><th>Collateral price<sup>1</sup></th><th>vs spot</th>
          <th>Pool liquidity</th><th>Exit depth<sup>2</sup></th><th>Lendable<sup>3</sup></th><th>Status<sup>4</sup></th><th>Updated</th>
        </tr></thead>
        <tbody id="rows">${Array.from({ length: 5 }, () => `<tr>${[1, 2, 2, 1, 2, 1, 1, 2, 1].map((w) =>
          `<td><span class="skel ${w === 1 ? "w-s" : ""}"></span></td>`).join("")}</tr>`).join("")}</tbody>
      </table></div>
      <p class="source">Source: Coingecko API pool data, aggregated by Tailfeed and read from each token's feed account on Solana devnet.</p>
      <ol class="notes">
        <li><sup>1</sup><span>The lowest of spot, its ~30-minute average and any fall the circuit breaker is still confirming. Lenders value collateral at this price.</span></li>
        <li><sup>2</sup><span>Dollars that could be sold across the token's pools before the price drops 5%. Concentrated-liquidity pools (Meteora DLMM, Orca, Raydium CLMM) are measured from their price bins or ticks on mainnet; for constant-product pools the formula is exact.</span></li>
        <li><sup>3</sup><span>Exit depth × 50% loan-to-value: the most the demo lending market lends against this token, across all borrowers.</span></li>
        <li><sup>4</sup><span>Moves over 50% are held until 3 updates in a row confirm them. Feeds older than 10 minutes are stale and lenders refuse them.</span></li>
      </ol>
    </section>`;

  const draw = async () => {
    const fig = document.getElementById("fig");
    try {
      const feeds = await getFeeds();
      const live = feeds.filter(usable);
      const newest = live.length ? Math.min(...live.map((f) => f.ageSec)) : null;
      document.getElementById("asof").textContent = `Live from Solana devnet · newest update ${newest == null ? "—" : ago(newest)}`;

      drawDepthFigure(fig, live);

      // every configured feed gets a row, including ones not yet published or missing on devnet
      document.getElementById("rows").innerHTML = feeds.length ? feeds.map((f) => {
        const link = `<td class="tok"><a href="${feedHref(f)}">${tick(f)}</a></td>`;
        if (!usable(f)) return `<tr class="link" data-href="${feedHref(f)}">${link}${`<td>${DASH}</td>`.repeat(6)}<td>${status(f)}</td><td>${DASH}</td></tr>`;
        const disc = pct(f.collateral - f.spot, f.spot);
        return `<tr class="link" data-href="${feedHref(f)}">
          ${link}
          <td class="quiet">${price(f.spot)}</td>
          <td>${price(f.collateral)}</td>
          <td class="${disc < -0.05 ? "cut" : "quiet"}">${disc < -0.05 ? "−" + Math.abs(disc).toFixed(1) + "%" : "at spot"}</td>
          <td class="quiet">${usd(f.liquidityUsd)}</td>
          <td>${usd(f.exitDepthUsd)}</td>
          <td>${usd(f.exitDepthUsd * LTV)}</td>
          <td>${status(f)}</td>
          <td class="quiet">${ago(f.ageSec)}</td>
        </tr>`;
      }).join("") : msgRow(9, "note", "No feeds are configured yet.");
      document.querySelectorAll("#rows tr[data-href]").forEach((tr) =>
        tr.addEventListener("click", (e) => { if (!e.target.closest("a")) location.hash = tr.dataset.href; }));
    } catch (e) {
      document.getElementById("rows").innerHTML = msgRow(9, "err", `Couldn't read the feeds: ${esc(e.message)}. Retrying in 20 seconds.`);
      // don't leave the figure loading forever; the next successful read redraws it
      if (fig.hasAttribute("aria-busy")) drawDepthFigure(fig, [], "Exit depth will appear here once the feeds load.");
    }
  };
  draw();
  const t = setInterval(draw, 20_000);
  cleanup = () => clearInterval(t);
}

// The one drawn moment: on first load each exit-depth bar draws out from the left, with short,
// uneven delays. Later refreshes update the same bars in place so changes glide instead of redrawing.
const DELAYS = [0, 60, 100, 170, 210, 260, 300];
const FIG_MAX = 8;
function drawDepthFigure(fig, all, emptyText = "No feeds have been published yet.") {
  // with many feeds, the figure keeps the largest by liquidity (in their usual order); the table has them all
  const keep = new Set([...all].sort((a, b) => b.liquidityUsd - a.liquidityUsd).slice(0, FIG_MAX));
  const feeds = all.filter((f) => keep.has(f));
  // a sliver marks "a little"; zero gets no bar at all
  const ratio = (f) => (f.exitDepthUsd > 0 ? Math.max(0.004, Math.min(1, f.exitDepthUsd / (f.liquidityUsd || 1))) : 0);
  const label = (f) => `<b>${usd(f.exitDepthUsd)}</b> of ${compact(f.liquidityUsd)}<br>${pctLabel(pct(f.exitDepthUsd, f.liquidityUsd))} sellable`;
  const rows = [...fig.querySelectorAll(".depth-row[data-mint]")];
  if (rows.length && rows.length === feeds.length && rows.every((r, i) => r.dataset.mint === feeds[i].mint)) {
    feeds.forEach((f, i) => {
      rows[i].querySelector(".bar-exit").style.setProperty("--r", ratio(f));
      rows[i].querySelector(".v").innerHTML = label(f);
    });
    return;
  }
  fig.removeAttribute("aria-busy");
  fig.classList.add("draw");
  const more = all.length > feeds.length ? `<p class="fig-note">The ${feeds.length} largest of ${all.length} feeds by pool liquidity. All of them are in the table below.</p>` : "";
  fig.innerHTML = `
    <div class="depth-key"><span><i class="k-liq"></i>Pool liquidity</span><span><i class="k-exit"></i>Exit depth, on the same scale</span></div>
    ${feeds.length ? "" : `<p class="fig-note">${esc(emptyText)}</p>`}
    ${feeds.map((f, i) => `<div class="depth-row" data-mint="${esc(f.mint)}">
      <span class="t">${tick(f)}</span>
      <div class="bars" aria-hidden="true"><div class="bar-liq"></div><div class="bar-exit" style="--r:${ratio(f)};--d:${DELAYS[i % DELAYS.length]}ms"></div></div>
      <span class="v">${label(f)}</span>
    </div>`).join("")}${more}`;
  // drop the entrance class once it has played, so refreshes use the transition only
  setTimeout(() => fig.classList.remove("draw"), 1300);
}

// ---------- one feed: its sheet, and charts rebuilt from onchain FeedUpdated events ----------
// ---------- breaker demo: a feed that replays a real episode ----------
const REPLAY_CANDLE_SEC = 300;
const replayToken = (f) => f.symbol.replace(/\s*replay$/i, "").replace(/^INF$/, "INFINITE");
function replayNote(f) {
  const r = f.replay;
  const total = (Date.parse(r.to) - Date.parse(r.from)) / 1000 / REPLAY_CANDLE_SEC + 1;
  const now = Math.floor(Date.now() / 1000);
  const n = Math.min(total, Math.floor((now - r.startedAt) / REPLAY_CANDLE_SEC) + 1);
  const hhmm = (iso) => iso.slice(11, 16);
  const candleTime = new Date(Date.parse(r.from) + (n - 1) * REPLAY_CANDLE_SEC * 1000).toISOString();
  const progress = n >= total
    ? `The episode has finished: the feed holds the last close (${hhmm(r.to)} UTC) and republishes it every 5 minutes.`
    : `Now playing candle ${n} of ${total}, the close at ${hhmm(candleTime)} UTC on the day.`;
  return `<div class="replay-note">
    <p><b>Breaker demo, replaying real data.</b> This feed republishes ${esc(replayToken(f))}'s real 5-minute closes from
      ${r.from.slice(8, 10)} Nov, ${hhmm(r.from)}–${hhmm(r.to)} UTC (Coingecko API), one every 5 minutes, through the same onchain
      circuit breaker as the live feeds. Only the timestamps are new. ${progress}</p>
    <p class="quiet">What to watch: at 14:10 the price fell 59% and the collateral price followed at once; a lender should never be slow to see a fall.
      At 14:15 it jumped 8.7×: the breaker held it for two candles and accepted it on the third, so a lender reading this feed would not
      have revalued the collateral 8.7× inside five minutes. That pump was real (the price held), and the breaker doesn't say otherwise; it just waits for confirmation.
      At 15:30 a one-candle +58% spike was held and then dropped. Liquidity and exit depth are modelled (a constant-product pool sized
      from a 1 Dec measurement of the same pool), not recorded.</p>
  </div>`;
}

async function feedPage(key) {
  view.innerHTML = `<div class="loading">Loading ${esc(key.length > 20 ? short(key) : key)}…</div>`;
  let feeds;
  try { feeds = await getFeeds(); } catch (e) { view.innerHTML = `<p class="err">Couldn't read the feeds: ${esc(e.message)}</p>`; return; }
  const f = findFeed(feeds, key);
  if (!f) { view.innerHTML = `<p class="err">There's no feed called ${esc(key)}. <a href="#/">See all feeds</a>.</p>`; return; }
  const sellable = pct(f.exitDepthUsd, f.liquidityUsd);
  const head = `
    <div class="crumb"><a href="#/">Feeds</a> / ${tick(f)}</div>
    <div class="sheet-title"><h1>${esc(f.symbol)}</h1>${status(f)}</div>
    <div class="ids">
      ${f.replay
        ? `<span>Replays ${esc(replayToken(f))} <a href="https://solscan.io/token/${esc(f.replay.sourceMint)}" target="_blank" rel="noopener">${esc(f.replay.sourceMint)}</a> (mainnet)</span>`
        : `<span>Token <a href="https://solscan.io/token/${esc(f.mint)}" target="_blank" rel="noopener">${esc(f.mint)}</a> (mainnet)</span>`}
      <span>Feed account <a href="${explorer("address", f.feed)}" target="_blank" rel="noopener">${esc(f.feed)}</a> (devnet)</span>
    </div>`;
  if (!usable(f)) {
    view.innerHTML = head + `<p class="note-block">${f.missing
      ? `This feed is configured, but its account isn't on Solana devnet, so there's nothing to read. Lenders can't use it.`
      : `This feed account exists, but the publisher hasn't written an observation to it yet. Lenders can't use it until it has a price.`}</p>`;
    return;
  }

  view.innerHTML = head + (f.replay ? replayNote(f) : "") + `
    <dl class="kv">
      ${[
        ["Spot", price(f.spot), f.replay ? "close of the replayed candle" : "liquidity-weighted median of pools"],
        ["Collateral price", price(f.collateral), "lowest of spot, ~30-min average, pending fall"],
        ["Exit depth", usd(f.exitDepthUsd), "sellable before the price drops 5%"],
        ["Pool liquidity", usd(f.liquidityUsd), f.replay ? "modelled from a 1 Dec measurement of the pool" : `${f.poolsUsed} pool${f.poolsUsed === 1 ? "" : "s"} used · ${pctLabel(sellable)} sellable`],
        ["Lendable", usd2(f.exitDepthUsd * LTV), "exit depth × 50% LTV, all borrowers"],
        ["Last update", ago(f.ageSec), `slot ${f.lastSlot.toLocaleString("en-US")}`],
      ].map(([k, v, s]) => `<div><dt>${k}</dt><dd>${v}<small>${s}</small></dd></div>`).join("")}
    </dl>

    <section>
      <div class="section-head"><h2>Spot and collateral price</h2><span class="quiet" id="range">Reading update events from devnet…</span></div>
      <div class="chart-sheet">
        <div class="legend">
          <span><i data-c="ink3" style="background:${C.ink3}"></i>Spot</span>
          <span><i data-c="ink" style="background:${C.ink};height:3px"></i>Collateral price</span>
          <span><i data-c="held" style="background:${C.held};height:8px;width:8px"></i>Held by the circuit breaker</span>
          <span><i class="k-jump"></i>Jump confirmed</span>
        </div>
        <div class="chart" id="price-chart" data-mint="${esc(f.mint)}"></div>
      </div>
    </section>

    <section>
      <div class="section-head"><h2>Exit depth</h2><span class="quiet">Dollars sellable before a 5% drop</span></div>
      <div class="chart-sheet"><div class="chart short" id="depth-chart"></div></div>
    </section>

    <section>
      <div class="section-head"><h2>Recent updates</h2><span class="quiet">Each row is one transaction on devnet</span></div>
      <div class="table-wrap"><table>
        <thead><tr><th>Observed (UTC)</th><th>Spot</th><th>Collateral price</th><th>Exit depth</th><th>Status</th><th>Transaction</th></tr></thead>
        <tbody id="updates"><tr><td colspan="6" class="loading">Loading…</td></tr></tbody>
      </table></div>
      <p class="source">Source: Coingecko API pool data, published by Tailfeed. Rebuilt from the program's FeedUpdated events.</p>
    </section>`;

  // Each update is one devnet transaction read back through a rate-limited RPC, so ask for the
  // last 40 first (a few seconds) and draw, then fill in the last 180 behind it.
  const here = () => document.getElementById("price-chart")?.dataset.mint === f.mint; // still on this feed's page
  const show = (events) => {
    drawCharts(events);
    if (!events.length) {
      document.getElementById("updates").innerHTML = msgRow(6, "note", "No updates found in the recent transaction history.");
      return;
    }
    document.getElementById("updates").innerHTML = events.slice(-15).reverse().map((e) => `
      <tr>
        <td>${new Date(e.observedAt * 1000).toISOString().slice(5, 19).replace("T", " ")}</td>
        <td class="quiet">${price(e.spot)}</td>
        <td>${price(e.collateral)}</td>
        <td>${usd(e.exitDepthUsd)}</td>
        <td>${status({ ...e, ageSec: 0 })}</td>
        <td><a href="${explorer("tx", e.signature)}" target="_blank" rel="noopener">${short(e.signature)}</a></td>
      </tr>`).join("");
  };
  try {
    const first = await getJSON(`/api/history?mint=${encodeURIComponent(f.mint)}&limit=40`);
    if (!here()) return;
    show(first.events);
    if (first.events.length < 40) return; // that was all of it
    document.getElementById("range").textContent += " · loading earlier updates…";
    try {
      const full = await getJSON(`/api/history?mint=${encodeURIComponent(f.mint)}&limit=180`);
      if (here()) show(full.events);
    } catch {
      if (here()) document.getElementById("range").textContent = document.getElementById("range").textContent.replace(" · loading earlier updates…", "");
    }
  } catch (e) {
    if (!here()) return;
    document.getElementById("price-chart").innerHTML = `<p class="err">Couldn't load the update history: ${esc(e.message)}</p>`;
    document.getElementById("range").textContent = "";
    document.getElementById("updates").innerHTML = "";
  }
}

function drawCharts(events) {
  cleanup(); // a redraw (the fuller history arriving) replaces the charts already there
  cleanup = () => {};
  const LC = window.LightweightCharts;
  const priceEl = document.getElementById("price-chart");
  const depthEl = document.getElementById("depth-chart");
  if (!LC || !priceEl) return;
  const pts = []; // unique, ascending times (the chart library requires it)
  for (const e of events) if (!pts.length || e.observedAt > pts[pts.length - 1].observedAt) pts.push(e);
  const range = document.getElementById("range");
  if (!pts.length) {
    range.textContent = "No recent onchain updates";
    for (const el of [priceEl, depthEl]) el.innerHTML = `<p class="chart-empty">No updates in the recent transaction history to chart.</p>`;
    return;
  }
  const span = pts[pts.length - 1].observedAt - pts[0].observedAt;
  const held = pts.filter((e) => e.status === "held").length;
  range.textContent = pts.length === 1 ? "1 onchain update so far"
    : `${pts.length} onchain updates over ${span < 5400 ? Math.round(span / 60) + " min" : (span / 3600).toFixed(1) + " h"} · ${held ? held + " held" : "no moves held"}`;
  // price step sized to the token, so sub-cent prices get a real axis instead of 0.01 steps
  const lo = Math.min(...pts.map((e) => e.collateral).filter((n) => n > 0), ...pts.map((e) => e.spot).filter((n) => n > 0));
  const minMove = Number.isFinite(lo) && lo < 1 ? 10 ** -priceDigits(lo) : 0.0001;
  const priceFormat = { type: "custom", formatter: price, minMove };
  const base = {
    ...chartColours(),
    layout: { ...chartColours().layout, fontFamily: "IBM Plex Mono, monospace", fontSize: 11 },
    rightPriceScale: { borderVisible: false },
    timeScale: { borderColor: C.ink, timeVisible: true, secondsVisible: false, rightOffset: 3 },
    handleScroll: { mouseWheel: false, pressedMouseMove: true },
    handleScale: { mouseWheel: false, pinch: true, axisPressedMouseMove: true },
    autoSize: true,
  };
  const pc = LC.createChart(priceEl, { ...base, localization: { priceFormatter: price } });
  const spot = pc.addLineSeries({ color: C.ink3, lineWidth: 1, priceLineVisible: false, lastValueVisible: false, priceFormat });
  const coll = pc.addLineSeries({ color: C.ink, lineWidth: 2, priceLineVisible: false, priceFormat });
  spot.setData(pts.map((e) => ({ time: e.observedAt, value: e.spot })));
  coll.setData(pts.map((e) => ({ time: e.observedAt, value: e.collateral })));
  // no marker text: consecutive held updates overlap and clip at the edge; the legend names the square
  const markers = () => spot.setMarkers(pts.filter((e) => e.status === "held" || e.status === "confirmed-jump").map((e) => ({
    time: e.observedAt, position: "aboveBar",
    shape: e.status === "held" ? "square" : "arrowDown",
    color: e.status === "held" ? C.held : C.ink,
  })));
  markers();
  pc.timeScale().fitContent();

  const dc = LC.createChart(depthEl, { ...base, localization: { priceFormatter: (n) => usd(n) } });
  const area = () => ({ lineColor: C.ink, topColor: fade(C.ink, 0.12), bottomColor: fade(C.ink, 0) });
  const depth = dc.addAreaSeries({ ...area(), lineWidth: 1, lineType: 1, priceLineVisible: false });
  depth.setData(pts.map((e) => ({ time: e.observedAt, value: e.exitDepthUsd })));
  dc.timeScale().fitContent();
  pc.timeScale().subscribeVisibleLogicalRangeChange((r) => r && dc.timeScale().setVisibleLogicalRange(r));
  cleanup = () => { pc.remove(); dc.remove(); };
  retheme = () => {
    for (const c of [pc, dc]) c.applyOptions({ ...chartColours(), timeScale: { borderColor: C.ink } });
    spot.applyOptions({ color: C.ink3 }); coll.applyOptions({ color: C.ink }); markers();
    depth.applyOptions(area());
    // the legend swatches are inline styles from C; repaint them too
    document.querySelectorAll(".legend [data-c]").forEach((i) => { i.style.background = C[i.dataset.c]; });
  };
}

// ---------- borrow: simulate the lend program's quote, shown as a haircut ledger ----------
// "50000", "$50,000", "50k", "1.5m": returns dollars, or NaN if it can't be read
function parseUsd(s) {
  const m = /^\$?\s*(\d+(?:\.\d+)?|\.\d+)\s*([kmb])?$/i.exec(String(s).replace(/[,\s]/g, ""));
  return m ? Number(m[1]) * ({ k: 1e3, m: 1e6, b: 1e9 }[(m[2] ?? "").toLowerCase()] ?? 1) : NaN;
}

// one row of the collateral picker: ticker and status, then what a lender cares about
function optionBody(f, isOpen) {
  return `<span class="opt-top"><span class="opt-sym">${tick(f)}</span><span class="opt-dep">${usd(f.exitDepthUsd)} <small>exit depth</small></span></span>
    <span class="opt-sub">${isOpen ? `${price(f.collateral)} · liquidity ${compact(f.liquidityUsd)} · ${ago(f.ageSec)}` : `<span class="cut">Feed stale (${ago(f.ageSec)}), market closed</span>`}</span>`;
}

// Listbox for the collateral token: a native <select> can only show one line of plain text per option.
function wirePicker(onPick) {
  const btn = document.getElementById("sym-btn"), list = document.getElementById("sym-list"), input = document.getElementById("sym");
  const opts = [...list.querySelectorAll("[role=option]")];
  const usableOpts = () => opts.filter((o) => o.getAttribute("aria-disabled") !== "true");
  let active = null;
  const show = () => {
    const cur = opts.find((o) => o.dataset.mint === input.value);
    btn.innerHTML = cur ? cur.innerHTML : `<span class="opt-sub">No token</span>`;
  };
  const setActive = (o) => {
    opts.forEach((x) => x.classList.toggle("active", x === o));
    active = o;
    if (!o) return;
    list.setAttribute("aria-activedescendant", o.id);
    // keep the active row in view by scrolling the list only, never the page
    if (o.offsetTop < list.scrollTop) list.scrollTop = o.offsetTop;
    else if (o.offsetTop + o.offsetHeight > list.scrollTop + list.clientHeight) list.scrollTop = o.offsetTop + o.offsetHeight - list.clientHeight;
  };
  const openList = () => {
    list.hidden = false; btn.setAttribute("aria-expanded", "true");
    setActive(opts.find((o) => o.dataset.mint === input.value) ?? usableOpts()[0]);
    list.focus({ preventScroll: true });
  };
  const close = (refocus = true) => { list.hidden = true; btn.setAttribute("aria-expanded", "false"); if (refocus) btn.focus(); };
  const choose = (o) => {
    if (!o || o.getAttribute("aria-disabled") === "true") return;
    opts.forEach((x) => x.setAttribute("aria-selected", String(x === o)));
    const changed = input.value !== o.dataset.mint;
    input.value = o.dataset.mint; show(); close();
    if (changed) onPick();
  };
  btn.addEventListener("click", () => (list.hidden ? openList() : close()));
  btn.addEventListener("keydown", (e) => { if (["ArrowDown", "ArrowUp"].includes(e.key)) { e.preventDefault(); openList(); } });
  list.addEventListener("click", (e) => choose(e.target.closest("[role=option]")));
  list.addEventListener("mousemove", (e) => { const o = e.target.closest("[role=option]"); if (o && o !== active && o.getAttribute("aria-disabled") !== "true") setActive(o); });
  list.addEventListener("keydown", (e) => {
    const u = usableOpts(), i = u.indexOf(active);
    const go = { ArrowDown: u[Math.min(u.length - 1, i + 1)], ArrowUp: u[Math.max(0, i - 1)], Home: u[0], End: u[u.length - 1] }[e.key];
    if (go) { e.preventDefault(); setActive(go); }
    else if (e.key === "Enter" || e.key === " ") { e.preventDefault(); choose(active); }
    else if (e.key === "Escape") { e.preventDefault(); close(); }
    else if (e.key === "Tab") close(false);
  });
  const outside = (e) => { if (!list.hidden && !e.target.closest("#picker")) close(false); };
  document.addEventListener("pointerdown", outside);
  show();
  return { disable() { btn.disabled = true; }, teardown() { document.removeEventListener("pointerdown", outside); } };
}

async function borrowPage(preset) {
  let feeds = [], loadErr = "";
  try { feeds = await getFeeds(); } catch (e) { loadErr = e.message; }
  const markets = feeds.filter(usable);
  const open = (f) => f.ageSec <= MAX_FEED_AGE;
  const pick = (preset && findFeed(markets, preset)) ?? markets.find(open) ?? markets[0];
  view.innerHTML = `
    <h1>What would you lend against it?</h1>
    <p class="lede">Deposit a long-tail token as collateral. A lender that trusts spot price lends half its spot value.
      Tailfeed Lend reads the onchain feed and lends only against what it could recover by selling.</p>
    <div class="borrow">
      <form class="terms" id="terms">
        <div class="field">
          <span class="field-label" id="sym-label">Collateral token</span>
          <input type="hidden" id="sym" value="${esc(pick?.mint ?? "")}" />
          <div class="picker" id="picker">
            <button type="button" class="picker-btn" id="sym-btn" aria-haspopup="listbox" aria-expanded="false" aria-labelledby="sym-label sym-btn"></button>
            <ul class="picker-list" id="sym-list" role="listbox" tabindex="-1" aria-labelledby="sym-label" hidden>${markets.map((f, i) => `
              <li role="option" id="opt-${i}" data-mint="${esc(f.mint)}" aria-selected="${f === pick}" ${open(f) ? "" : `aria-disabled="true"`}>${optionBody(f, open(f))}</li>`).join("")}
            </ul>
          </div>
        </div>
        <label for="amt">Deposit, valued at spot (USD)
          <input id="amt" inputmode="decimal" value="50000" autocomplete="off" />
        </label>
        <div class="presets" role="group" aria-label="Example amounts">${[1000, 10000, 50000, 250000].map((n) => `<button type="button" data-v="${n}" aria-pressed="${n === 50000}">${compact(n)}</button>`).join("")}</div>
        <p>This runs the lending program's read-only <code>quote</code> instruction against the live feed on devnet.
          Nothing is signed or sent, and you don't need a wallet.</p>
      </form>
      <div id="out" style="min-width:0"><p class="loading">Quoting…</p></div>
    </div>`;

  const sym = document.getElementById("sym");
  const amt = document.getElementById("amt");
  const picker = wirePicker(() => run());
  cleanup = () => picker.teardown();
  if (!markets.length) {
    picker.disable(); amt.disabled = true;
    document.querySelectorAll(".presets button").forEach((b) => (b.disabled = true));
    document.getElementById("out").innerHTML = loadErr
      ? `<p class="err">Couldn't read the feeds: ${esc(loadErr)}</p>`
      : `<p class="note-block">No lending markets are open: no feed has published a price yet.</p>`;
    return;
  }
  let seq = 0;
  const run = async () => {
    const n = parseUsd(amt.value);
    const out = document.getElementById("out");
    document.querySelectorAll(".presets button").forEach((b) => b.setAttribute("aria-pressed", String(Number(b.dataset.v) === n)));
    if (!amt.value.trim()) { out.innerHTML = `<p class="err">Enter a deposit amount, like 50000 or 50k.</p>`; return; }
    if (!Number.isFinite(n)) { out.innerHTML = `<p class="err">Couldn't read “${esc(amt.value)}” as a dollar amount. Try 50000 or 50k.</p>`; return; }
    if (!(n > 0)) { out.innerHTML = `<p class="err">The deposit has to be more than $0.</p>`; return; }
    if (n > 1e9) { out.innerHTML = `<p class="err">The demo quotes deposits up to $1B.</p>`; return; }
    const mine = ++seq;
    out.classList.add("busy");
    try {
      const q = await getJSON(`/api/quote?mint=${encodeURIComponent(sym.value)}&usd=${n}`);
      if (mine === seq) out.innerHTML = quoteView(q);
    } catch (e) {
      if (mine === seq) out.innerHTML = `<p class="err">Couldn't get a quote: ${esc(e.message)}</p>`;
    } finally { if (mine === seq) out.classList.remove("busy"); }
  };
  let t;
  amt.addEventListener("input", () => { clearTimeout(t); t = setTimeout(run, 350); });
  document.getElementById("terms").addEventListener("submit", (e) => { e.preventDefault(); run(); });
  document.querySelectorAll(".presets button").forEach((b) => b.addEventListener("click", () => { amt.value = b.dataset.v; run(); }));
  run();
}

function quoteView(q) {
  const ltv = q.ltvBps / 100;
  const allowed = Math.max(0, Math.min(q.positionMaxDebt, q.marketRoom));
  const priceCut = Math.max(0, q.usd - q.collateralValueUsd);
  const depthCut = Math.max(0, q.collateralValueUsd - q.cappedValueUsd);
  const unsecured = Math.max(0, q.naiveMaxDebt - q.cappedValueUsd);
  const used = q.marketDebtUsd ?? Math.max(0, q.marketMaxDebt - q.marketRoom);
  const recoverPct = pct(q.cappedValueUsd, q.usd);
  const limitedBy = q.marketRoom < q.positionMaxDebt ? "the market-wide cap" : depthCut > 0 ? "exit depth" : "the collateral price";
  return `
    <div class="verdict">
      <div class="naive"><div class="k">A spot-price lender lends</div><div class="v">${usd2(q.naiveMaxDebt)}</div>
        <div class="s">${ltv}% of ${usd(q.usd)} at spot</div></div>
      <div><div class="k">Tailfeed Lend lends</div><div class="v">${usd2(allowed)}</div>
        <div class="s">limited by ${limitedBy}</div></div>
    </div>

    <div class="recover" aria-hidden="true">
      <div class="bar-liq"></div>
      <div class="bar-exit" style="--r:${Math.max(0.004, Math.min(1, recoverPct / 100))}"></div>
      <div class="cap"><span>Recoverable by selling ${usd2(q.cappedValueUsd)} (${pctLabel(recoverPct)})</span><span>Deposit at spot ${usd(q.usd)}</span></div>
    </div>

    <table class="ledger">
      <tr><td><span class="op"></span>Deposit, valued at spot
        <span class="why">${tokens(q.tokens)} ${esc(q.symbol)} × ${price(q.spot)}</span></td><td class="num">${usd2(q.usd)}</td></tr>
      <tr><td><span class="op">−</span>Price haircut
        <span class="why">Valued at the collateral price, ${price(q.collateral)}: the lowest of spot, its ~30-minute average and any fall still being confirmed</span></td>
        <td class="num ${priceCut > 0.005 ? "cut" : ""}">${priceCut > 0.005 ? "−" + usd2(priceCut) : usd2(0)}</td></tr>
      <tr><td><span class="op">−</span>Liquidity haircut
        <span class="why">Only ${usd(q.exitDepthUsd)} can be sold before the price drops 5%, so value beyond that isn't counted</span></td>
        <td class="num ${depthCut > 0.005 ? "cut" : ""}">${depthCut > 0.005 ? "−" + usd2(depthCut) : usd2(0)}</td></tr>
      <tr class="sub"><td><span class="op">=</span>Recoverable value</td><td class="num">${usd2(q.cappedValueUsd)}</td></tr>
      <tr><td><span class="op">×</span>${ltv}% loan-to-value<span class="why">This position's borrow limit: ${usd2(q.positionMaxDebt)}</span></td><td class="num">${usd2(q.positionMaxDebt)}</td></tr>
      <tr><td><span class="op">≤</span>Room under the market cap
        <span class="why">All borrowers together are capped at exit depth × ${ltv}% = ${usd2(q.marketMaxDebt)}. ${usd2(used)} is already borrowed${used > q.marketMaxDebt ? "; exit depth has shrunk since, so the market is closed to new loans" : ""}.</span></td>
        <td class="num">${usd2(q.marketRoom)}</td></tr>
      <tr class="total"><td><span class="op"></span>You can borrow
        <span class="why" style="font-weight:400">Feed updated ${ago(q.feedAgeSec)} · market <a href="${explorer("address", q.market)}" target="_blank" rel="noopener">${short(q.market)}</a> · loans are refused if the feed is over 10 minutes old</span></td>
        <td class="num">${usd2(allowed)}</td></tr>
    </table>

    ${unsecured > 1 ? `<p class="exposure"><span class="tag">Unsecured</span>The spot-price lender would lend ${usd2(q.naiveMaxDebt)} against collateral that recovers about
      ${usd2(q.cappedValueUsd)} when sold. <b class="cut">${usd2(unsecured)}</b> of that loan is unsecured. That gap is how thin tokens become bad debt.</p>` : ""}`;
}

// ---------- method ----------
function methodPage() {
  const params = [
    ["Pool liquidity floor", "$5,000", "Pools with less liquidity are ignored"],
    ["Minimum 24h volume", "$100", "Pools that haven't traded are ignored"],
    ["Price band", "4 × MAD, at least 2%", "Only pools this close to the median set the price"],
    ["Depth band", "10%", "Pools this close count toward liquidity and exit depth; pools further off are ignored"],
    ["Exit-depth drop", "5%", "Exit depth is what could be sold before the price falls this much"],
    ["Pool shape refresh", "10 min", "Concentrated pools are re-read from mainnet this often; their depth scales with live liquidity in between"],
    ["Update interval", "60 s", "How often the publisher pushes an observation"],
    ["Circuit breaker", "50% move", "A bigger move is held, not accepted"],
    ["Confirmations", "3 updates", "Updates in a row needed to accept a held move"],
    ["Average window", "30 min", "Window of the EMA used in the collateral price"],
    ["Loan-to-value", "50%", "Demo lending markets lend this share of recoverable value"],
    ["Max feed age", "10 min", "Demo lending markets refuse older feeds"],
  ];
  view.innerHTML = `
    <h1>How a feed is made.</h1>
    <p class="lede">From every DEX pool Coingecko tracks to a price a lending program can check for itself.</p>
    <section class="method">
      <div class="section-head"><h2>Steps</h2></div>
      <ol>
        <li><b>Read every pool</b><span class="quiet">For each token, the publisher pulls every Solana pool Coingecko API tracks, with its price, liquidity and 24h volume.</span></li>
        <li><b>Filter and aggregate</b><span class="quiet">Pools below the liquidity floor or with too little volume are dropped. Pools close to the median give a liquidity-weighted median price and a confidence band. A busy pool a few percent off can't set the price, but it's still a market you could sell into, so it counts toward exit depth.</span></li>
        <li><b>Measure exit depth</b><span class="quiet">For constant-product pools, selling until the price is 5% lower always takes 1.3% of the pool, so the formula is exact. Concentrated-liquidity pools are read from mainnet: Meteora DLMM bins are summed, and Orca and Raydium CLMM liquidity is walked tick by tick down to a 5% lower price. Dead pump.fun bonding curves are left out.</span></li>
        <li><b>Publish onchain</b><span class="quiet">Every minute the observation goes to the Tailfeed program. The program applies the circuit breaker and computes the collateral price itself, so the publisher can't set it directly.</span></li>
        <li><b>Lend against it</b><span class="quiet">A lending program reads the feed account, refuses it if it's stale, and caps loans at exit depth × LTV, per position and across the market.</span></li>
      </ol>
    </section>
    <section>
      <div class="section-head"><h2>Parameters</h2><span class="quiet">As deployed on devnet</span></div>
      <div class="table-wrap"><table class="params">
        <thead><tr><th>Parameter</th><th>Value</th><th style="text-align:left">Effect</th></tr></thead>
        <tbody>${params.map(([a, b, c]) => `<tr><td>${a}</td><td>${b}</td><td>${c}</td></tr>`).join("")}</tbody>
      </table></div>
    </section>
    <section class="method">
      <div class="section-head"><h2>What lives onchain</h2></div>
      <p>The <a href="${explorer("address", ORACLE)}" target="_blank" rel="noopener">Tailfeed program</a> keeps one account per token
        with spot, the 30-minute average, the collateral price, exit depth, pool liquidity and the breaker state. Every update emits a
        <code>FeedUpdated</code> event, and this site's charts are rebuilt from those events rather than from a database.</p>
      <p>The <a href="${explorer("address", LEND)}" target="_blank" rel="noopener">Tailfeed Lend demo program</a> reads the feed account
        directly and enforces the limits on the borrow page. It has no interest or liquidations: it exists to show the borrow limit,
        not to be a money market.</p>
      <p>The tokens are real and priced from their mainnet pools. On devnet, each lending market uses a mock token that stands in for one
        real token and is valued by that token's live feed. Loans are paid in a mock dollar.</p>
      <p>Data by <a href="https://www.coingecko.com/en/api" target="_blank" rel="noopener">Coingecko API</a>.</p>
    </section>`;
}

route();
