// Tailfeed explorer. Plain JS, hash routes: #/ (feeds), #/feed/SYMBOL, #/borrow, #/method.
// All chain reads go through /api/* so the RPC key stays on the server.

const ORACLE = "4VknSN9bJYo7FZfCB3Cas9WWZLMQPwQZo6Myg3LZfEwv";
const LEND = "4MUprZtrMJFYjZkLXjJfuDrJiK6HK5iofNJFet6hcQwS";
const MAX_FEED_AGE = 600; // the lend markets refuse feeds older than this
const LTV = 0.5;
const C = { ink: "#14213d", ink2: "#55607a", ink3: "#8a93a8", rule: "#eceff4", held: "#a8670b" };
const view = document.getElementById("view");

const explorer = (kind, id) => `https://explorer.solana.com/${kind}/${id}?cluster=devnet`;
document.getElementById("prog-oracle").href = explorer("address", ORACLE);
document.getElementById("prog-lend").href = explorer("address", LEND);

// ---------- formatting ----------
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
function price(n) {
  if (!Number.isFinite(n) || n === 0) return "$0";
  if (n >= 1) return "$" + n.toLocaleString("en-US", { minimumFractionDigits: 4, maximumFractionDigits: 4 });
  const digits = Math.min(12, Math.max(4, 3 - Math.floor(Math.log10(n)) + 1));
  return "$" + n.toFixed(digits);
}
const usd = (n, d = 0) => "$" + Number(n).toLocaleString("en-US", { minimumFractionDigits: d, maximumFractionDigits: d });
const usd2 = (n) => usd(n, Math.abs(n) < 1000 ? 2 : 0);
const compact = (n) => "$" + Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 }).format(n);
const ago = (s) => (s < 90 ? `${s}s ago` : s < 5400 ? `${Math.round(s / 60)} min ago` : `${Math.round(s / 3600)} h ago`);
const short = (a) => `${a.slice(0, 4)}…${a.slice(-4)}`;
const pct = (a, b) => (b > 0 ? (a / b) * 100 : 0);
const pctLabel = (p) => (p < 10 ? p.toFixed(1) : p.toFixed(0)) + "%";
function status(f) {
  if (f.ageSec > MAX_FEED_AGE) return `<span class="status stale">stale</span>`;
  const label = { "confirmed-jump": "jump confirmed", held: `held ${f.pendingCount ?? ""}/3` }[f.status] ?? f.status;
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

    <div class="depth-fig" id="fig">
      <div class="depth-key"><span><i class="k-liq"></i>Pool liquidity</span><span><i class="k-exit"></i>Exit depth, on the same scale</span></div>
      <div class="loading">Reading feeds from devnet…</div>
    </div>

    <section>
      <div class="section-head"><h2>Feed schedule</h2><span class="quiet" id="asof">Live from Solana devnet</span></div>
      <div class="table-wrap"><table>
        <thead><tr>
          <th>Token</th><th>Spot</th><th>Collateral price<sup>1</sup></th><th>vs spot</th>
          <th>Pool liquidity</th><th>Exit depth<sup>2</sup></th><th>Lendable<sup>3</sup></th><th>Status<sup>4</sup></th><th>Updated</th>
        </tr></thead>
        <tbody id="rows"><tr><td colspan="9" class="loading">Reading feeds from devnet…</td></tr></tbody>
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
    try {
      const { feeds } = await getJSON("/api/feeds");
      const live = feeds.filter((f) => !f.missing);
      const newest = live.length ? Math.min(...live.map((f) => f.ageSec)) : null;
      document.getElementById("asof").textContent = `Live from Solana devnet · newest update ${newest == null ? "—" : ago(newest)}`;

      document.getElementById("fig").innerHTML = `
        <div class="depth-key"><span><i class="k-liq"></i>Pool liquidity</span><span><i class="k-exit"></i>Exit depth, on the same scale</span></div>
        ${live.map((f) => {
          const p = pct(f.exitDepthUsd, f.liquidityUsd);
          return `<div class="depth-row">
            <span class="t">${esc(f.symbol)}</span>
            <div class="bars" aria-hidden="true"><div class="bar-liq"></div><div class="bar-exit" style="width:${Math.min(100, p)}%"></div></div>
            <span class="v"><b>${usd(f.exitDepthUsd)}</b> of ${compact(f.liquidityUsd)}<br>${pctLabel(p)} sellable</span>
          </div>`;
        }).join("")}`;

      document.getElementById("rows").innerHTML = live.map((f) => {
        const disc = pct(f.collateral - f.spot, f.spot);
        return `<tr class="link" data-sym="${esc(f.symbol)}">
          <td class="tok"><a href="#/feed/${encodeURIComponent(f.symbol)}">${esc(f.symbol)}</a></td>
          <td class="quiet">${price(f.spot)}</td>
          <td>${price(f.collateral)}</td>
          <td class="${disc < -0.05 ? "cut" : "quiet"}">${disc < -0.05 ? "−" + Math.abs(disc).toFixed(1) + "%" : "at spot"}</td>
          <td class="quiet">${usd(f.liquidityUsd)}</td>
          <td>${usd(f.exitDepthUsd)}</td>
          <td>${usd(f.exitDepthUsd * LTV)}</td>
          <td>${status(f)}</td>
          <td class="quiet">${ago(f.ageSec)}</td>
        </tr>`;
      }).join("");
      document.querySelectorAll("#rows tr[data-sym]").forEach((tr) =>
        tr.addEventListener("click", (e) => { if (!e.target.closest("a")) location.hash = `#/feed/${encodeURIComponent(tr.dataset.sym)}`; }));
    } catch (e) {
      document.getElementById("rows").innerHTML = `<tr><td colspan="9" class="err">Couldn't read the feeds: ${esc(e.message)}. Retrying in 20 seconds.</td></tr>`;
    }
  };
  draw();
  const t = setInterval(draw, 20_000);
  cleanup = () => clearInterval(t);
}

// ---------- one feed: its sheet, and charts rebuilt from onchain FeedUpdated events ----------
async function feedPage(symbol) {
  view.innerHTML = `<div class="loading">Loading ${esc(symbol)}…</div>`;
  let feeds;
  try { ({ feeds } = await getJSON("/api/feeds")); } catch (e) { view.innerHTML = `<p class="err">Couldn't read the feeds: ${esc(e.message)}</p>`; return; }
  const f = feeds.find((x) => x.symbol.toLowerCase() === symbol.toLowerCase());
  if (!f || f.missing) { view.innerHTML = `<p class="err">There's no feed called ${esc(symbol)}. <a href="#/">See all feeds</a>.</p>`; return; }
  const sellable = pct(f.exitDepthUsd, f.liquidityUsd);

  view.innerHTML = `
    <div class="crumb"><a href="#/">Feeds</a> / ${esc(f.symbol)}</div>
    <div class="sheet-title"><h1>${esc(f.symbol)}</h1>${status(f)}</div>
    <div class="ids">
      <span>Token <a href="https://solscan.io/token/${f.mint}" target="_blank" rel="noopener">${f.mint}</a> (mainnet)</span>
      <span>Feed account <a href="${explorer("address", f.feed)}" target="_blank" rel="noopener">${f.feed}</a> (devnet)</span>
    </div>
    <dl class="kv">
      ${[
        ["Spot", price(f.spot), "liquidity-weighted median of pools"],
        ["Collateral price", price(f.collateral), "lowest of spot, ~30-min average, pending fall"],
        ["Exit depth", usd(f.exitDepthUsd), "sellable before the price drops 5%"],
        ["Pool liquidity", usd(f.liquidityUsd), `${f.poolsUsed} pool${f.poolsUsed === 1 ? "" : "s"} used · ${pctLabel(sellable)} sellable`],
        ["Lendable", usd2(f.exitDepthUsd * LTV), "exit depth × 50% LTV, all borrowers"],
        ["Last update", ago(f.ageSec), `slot ${f.lastSlot.toLocaleString("en-US")}`],
      ].map(([k, v, s]) => `<div><dt>${k}</dt><dd>${v}<small>${s}</small></dd></div>`).join("")}
    </dl>

    <section>
      <div class="section-head"><h2>Spot and collateral price</h2><span class="quiet" id="range">Reading update events from devnet…</span></div>
      <div class="chart-sheet">
        <div class="legend">
          <span><i style="background:${C.ink3}"></i>Spot</span>
          <span><i style="background:${C.ink};height:3px"></i>Collateral price</span>
          <span><i style="background:${C.held};height:8px;width:8px"></i>Held by the circuit breaker</span>
        </div>
        <div class="chart" id="price-chart"></div>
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

  try {
    const { events } = await getJSON(`/api/history?symbol=${encodeURIComponent(f.symbol)}&limit=180`);
    if (!document.getElementById("updates")) return; // the reader has moved to another page
    drawCharts(events);
    document.getElementById("updates").innerHTML = events.slice(-15).reverse().map((e) => `
      <tr>
        <td>${new Date(e.observedAt * 1000).toISOString().slice(5, 19).replace("T", " ")}</td>
        <td class="quiet">${price(e.spot)}</td>
        <td>${price(e.collateral)}</td>
        <td>${usd(e.exitDepthUsd)}</td>
        <td>${status({ ...e, ageSec: 0 })}</td>
        <td><a href="${explorer("tx", e.signature)}" target="_blank" rel="noopener">${short(e.signature)}</a></td>
      </tr>`).join("");
  } catch (e) {
    if (!document.getElementById("price-chart")) return;
    document.getElementById("price-chart").innerHTML = `<p class="err">Couldn't load the update history: ${esc(e.message)}</p>`;
    document.getElementById("range").textContent = "";
    document.getElementById("updates").innerHTML = "";
  }
}

function drawCharts(events) {
  const LC = window.LightweightCharts;
  const priceEl = document.getElementById("price-chart");
  const depthEl = document.getElementById("depth-chart");
  if (!LC || !priceEl) return;
  const pts = []; // unique, ascending times (the chart library requires it)
  for (const e of events) if (!pts.length || e.observedAt > pts[pts.length - 1].observedAt) pts.push(e);
  if (pts.length > 1) {
    const span = pts[pts.length - 1].observedAt - pts[0].observedAt;
    const held = pts.filter((e) => e.status === "held").length;
    document.getElementById("range").textContent =
      `${pts.length} onchain updates over ${span < 5400 ? Math.round(span / 60) + " min" : (span / 3600).toFixed(1) + " h"} · ${held ? held + " held" : "no moves held"}`;
  }
  const base = {
    layout: { background: { color: "#ffffff" }, textColor: C.ink2, fontFamily: "IBM Plex Mono, monospace", fontSize: 11 },
    grid: { vertLines: { visible: false }, horzLines: { color: C.rule } },
    rightPriceScale: { borderVisible: false },
    timeScale: { borderColor: C.ink, timeVisible: true, secondsVisible: false },
    crosshair: { mode: 0, vertLine: { color: C.ink3, labelBackgroundColor: C.ink }, horzLine: { color: C.ink3, labelBackgroundColor: C.ink } },
    handleScroll: { mouseWheel: false, pressedMouseMove: true },
    handleScale: { mouseWheel: false, pinch: true, axisPressedMouseMove: true },
    autoSize: true,
  };
  const pc = LC.createChart(priceEl, { ...base, localization: { priceFormatter: price } });
  const spot = pc.addLineSeries({ color: C.ink3, lineWidth: 1, priceLineVisible: false, lastValueVisible: false });
  const coll = pc.addLineSeries({ color: C.ink, lineWidth: 2, priceLineVisible: false });
  spot.setData(pts.map((e) => ({ time: e.observedAt, value: e.spot })));
  coll.setData(pts.map((e) => ({ time: e.observedAt, value: e.collateral })));
  spot.setMarkers(pts.filter((e) => e.status === "held" || e.status === "confirmed-jump").map((e) => ({
    time: e.observedAt, position: "aboveBar",
    shape: e.status === "held" ? "square" : "arrowDown",
    color: e.status === "held" ? C.held : C.ink,
    text: e.status === "held" ? "held" : "confirmed",
  })));
  pc.timeScale().fitContent();

  const dc = LC.createChart(depthEl, { ...base, localization: { priceFormatter: (n) => usd(n) } });
  const depth = dc.addAreaSeries({ lineColor: C.ink, topColor: "rgba(20,33,61,.12)", bottomColor: "rgba(20,33,61,0)", lineWidth: 1, lineType: 1, priceLineVisible: false });
  depth.setData(pts.map((e) => ({ time: e.observedAt, value: e.exitDepthUsd })));
  dc.timeScale().fitContent();
  pc.timeScale().subscribeVisibleLogicalRangeChange((r) => r && dc.timeScale().setVisibleLogicalRange(r));
  cleanup = () => { pc.remove(); dc.remove(); };
}

// ---------- borrow: simulate the lend program's quote, shown as a haircut ledger ----------
async function borrowPage(preset) {
  let feeds = [];
  try { ({ feeds } = await getJSON("/api/feeds")); } catch {}
  const symbols = feeds.filter((f) => !f.missing).map((f) => f.symbol);
  const pick = symbols.find((s) => s.toLowerCase() === (preset ?? "").toLowerCase()) ?? symbols[0] ?? "INFINITE";
  view.innerHTML = `
    <h1>What would you lend against it?</h1>
    <p class="lede">Deposit a long-tail token as collateral. A lender that trusts spot price lends half its spot value.
      Tailfeed Lend reads the onchain feed and lends only against what it could recover by selling.</p>
    <div class="borrow">
      <form class="terms" id="terms">
        <label for="sym">Collateral token
          <select id="sym">${symbols.map((s) => `<option ${s === pick ? "selected" : ""}>${esc(s)}</option>`).join("")}</select>
        </label>
        <label for="amt">Deposit, valued at spot (USD)
          <input id="amt" inputmode="decimal" value="50000" autocomplete="off" />
        </label>
        <div class="presets" role="group" aria-label="Example amounts">${[1000, 10000, 50000, 250000].map((n) => `<button type="button" data-v="${n}">${compact(n)}</button>`).join("")}</div>
        <p>This runs the lending program's read-only <code>quote</code> instruction against the live feed on devnet.
          Nothing is signed or sent, and you don't need a wallet.</p>
      </form>
      <div id="out" style="min-width:0"><p class="loading">Quoting…</p></div>
    </div>`;

  const sym = document.getElementById("sym");
  const amt = document.getElementById("amt");
  let seq = 0;
  const run = async () => {
    const n = Number(String(amt.value).replace(/[$,\s]/g, ""));
    const out = document.getElementById("out");
    if (!(n > 0)) { out.innerHTML = `<p class="err">Enter a dollar amount above zero.</p>`; return; }
    const mine = ++seq;
    out.style.opacity = ".5";
    try {
      const q = await getJSON(`/api/quote?symbol=${encodeURIComponent(sym.value)}&usd=${n}`);
      if (mine === seq) out.innerHTML = quoteView(q);
    } catch (e) {
      if (mine === seq) out.innerHTML = `<p class="err">Couldn't get a quote: ${esc(e.message)}</p>`;
    } finally { if (mine === seq) out.style.opacity = "1"; }
  };
  let t;
  amt.addEventListener("input", () => { clearTimeout(t); t = setTimeout(run, 350); });
  sym.addEventListener("change", run);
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
      <div class="bar-exit" style="width:${Math.min(100, recoverPct)}%;margin-top:3px"></div>
      <div class="cap"><span>Recoverable by selling ${usd2(q.cappedValueUsd)} (${pctLabel(recoverPct)})</span><span>Deposit at spot ${usd(q.usd)}</span></div>
    </div>

    <table class="ledger">
      <tr><td><span class="op"></span>Deposit, valued at spot
        <span class="why">${Math.round(q.tokens).toLocaleString("en-US")} ${esc(q.symbol)} × ${price(q.spot)}</span></td><td class="num">${usd2(q.usd)}</td></tr>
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

    ${unsecured > 1 ? `<p class="exposure">The spot-price lender would lend ${usd2(q.naiveMaxDebt)} against collateral that recovers about
      ${usd2(q.cappedValueUsd)} when sold. <b class="cut">${usd2(unsecured)}</b> of that loan is unsecured. That gap is how thin tokens become bad debt.</p>` : ""}`;
}

// ---------- method ----------
function methodPage() {
  const params = [
    ["Pool liquidity floor", "$5,000", "Pools with less liquidity are ignored"],
    ["Minimum 24h volume", "$100", "Pools that haven't traded are ignored"],
    ["Outlier band", "4 × MAD, at least 2%", "Pools further than this from the median price are dropped"],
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
        <li><b>Filter and aggregate</b><span class="quiet">Pools below the liquidity floor or with too little volume are dropped, then pools far from the median. The rest give a liquidity-weighted median price and a confidence band.</span></li>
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
