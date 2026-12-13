# Build in public: Tailfeed

The track rules ask us to share progress on X and tag **@coingecko_api** and **@superteam**. Judges score "design and demo: a clear 3-minute story". These posts are where that story starts, and they become the script for the video.

**Account:** @gridrrr
**Rules for every post:**
- Real numbers only, from our scripts. Fabricated results get an entry disqualified.
- "Data by Coingecko API" is already on every visual.
- Never show the API key, `.env` or a terminal with the key in it.
- Tag @coingecko_api and @superteam on the first post of each thread, not every reply.
- Visuals are 1600×900, made by `node --env-file=.env content/build-visuals.ts`.

## Calendar

| Date | Post | Visual |
|---|---|---|
| **Wed 2 Dec** | Thread 1: what we're building and why | `01-the-gap.png`, `03-how-it-works.png` |
| **Thu 3 Dec** | Thread 2: the INFINITE 8.7× candle, and the bug it found in our breaker | `02-infinite-9x.png` |
| Fri 4 Dec | Short post: "16 tests, including a replay of real market data" (screenshot of passing tests) | test output |
| Fri 4 Dec | Onchain program deployed to devnet, with an explorer link | Solana Explorer screenshot |
| Sat 5 Dec | Live feeds updating on devnet (screen recording) | GIF |
| Mon 7 Dec | Lending demo: the borrow limit is set by exit depth, not price | GIF |
| Thu 10 Dec | Feed explorer web app | screenshot |
| Fri 11 Dec | Repo goes public, with a call for feedback | repo card |
| Sun 13 Dec | Submitted, with the demo video | video |

---

## Thread 1: Wed 2 Dec

**1/**
A $14.3M token on Solana.
$7.3k of it can be sold before the price drops 5%.

That gap is invisible to the price oracles that DeFi runs on. We're fixing it for the #LongTail hackathon by @coingecko_api and @superteam.

Meet Tailfeed 🧵
[image: 01-the-gap.png]

**2/**
Oracles like Pyth cover a few hundred tokens. Coingecko tracks 52M+.

Lending, options and payments apps can only support tokens that have a trusted onchain price. So the long tail of Solana gets locked out.

**3/**
But a price alone isn't enough for the long tail.

We measured 16 Solana tokens. For the onchain-only ones, the valuation was typically 500–2,000× what you could sell before moving the price 5%.

A price tells you what a token is worth. It doesn't tell you if anyone will pay it.

**4/**
Tailfeed publishes two things onchain for any Solana token:

• a collateral price: liquidity-weighted across every pool, smoothed, with a jump breaker
• exit depth: how many dollars you could actually sell before a 5% drop

[image: 03-how-it-works.png]

**5/**
Every number comes from the Coingecko API: every pool for the token, its liquidity, 24h volume and 5-minute candles.

Then we filter out thin pools, idle pools and pools priced far from the market.

**6/**
The demo: a small lending market on Solana devnet that caps borrowing by exit depth.

You can't borrow more than the market can absorb if you get liquidated.

**7/**
Building in public until 15 Dec. Next up: the 5-minute candle that broke our first circuit breaker.

Follow along 👀

---

## Thread 2: Thu 3 Dec

**1/**
On 30 Nov at 14:15 UTC, a Solana token went 8.7× in one five-minute candle.

$227k traded through a pool holding about $60k.

Here's what a lending app would have seen, and the bug it found in our oracle 🧵
[image: 02-infinite-9x.png]

**2/**
First, honesty: this wasn't manipulation. The pump held, and the token is higher today.

But any lender reading the spot price would have revalued this collateral ~9× in five minutes. Borrow against it at the top, and the lender is left holding the bag.

**3/**
Our first circuit breaker held any jump over 50% until three prints in a row agreed within 10%.

Sounds safe. In practice, the price bounced around so much that it held a real, lasting move for 40 minutes.

**4/**
The fix: a move is confirmed if it stays beyond the threshold *in the same direction* for 3 updates. No need for the prints to agree with each other.

Now it confirms at 14:25, two candles after the jump. There's a test that replays these exact candles.

**5/**
And collateral is always valued at the lower of the live price and its 30-minute average. If a big drop is still being confirmed, collateral takes the drop straight away.

Slow to trust a pump, fast to respect a crash.

**6/**
Most of the long tail trades in a single pool. Cross-pool averaging can't save you there. Time-smoothing and exit depth can.

All data via @coingecko_api. Building for #LongTail with @superteam.

---

## Notes
- **Naming tokens:** decided 1 Dec: keep the real names. If a community pushes back, point to the method (exit depth from Coingecko pool data, Solana pools only) and the script that reproduces it.
- **Best time to post:** most crypto Twitter is active 13:00–17:00 UTC (2–6pm in Lagos).
- Reply to people who engage. Judges notice builders with real conversations around their project.

## Post 3: live on devnet (replaces the 4 Dec and 5 Dec posts; we're ahead of schedule)

Refresh the numbers before posting: `npm run status`, or the last lines of `publisher/out/publisher.log`.

**Tweet 1** (matches the square cut: the SI quote is the live Tailfeed Lend quote from 3 Dec)

> Tailfeed is live on Solana devnet.
>
> Borrow against $50,000 of SI:
> a spot-price lender gives you $25,000.
> Only $20,145 of SI can be sold before a 5% drop.
>
> Tailfeed Lend gives $10,072: 50% of what could actually be sold.
>
> Prices from @coingecko_api pool data, every 60s.

**Tweet 2** (reply)

> Overnight, two copies of our publisher ran at once and raced each other.
>
> Every update is checked twice: the publisher predicts what the program will do, then reads the result back from chain. That check flagged it. One fix later, every update matches again.
>
> @superteam

**Visual:** the square cut, `tailfeed-motion/out/tailfeed-square.mp4`.

## Post 4: the explorer (Sat 5 Dec; numbers from tailfeed.xyz at 19:55 UTC)

**Tweet 1**

> Fartcoin has $4M in pool liquidity.
>
> Only $59.8k of it can be sold before the price drops 5%. That's 1.5%.
>
> Every token we track sits between 1.3% and 1.5%.
>
> The Tailfeed explorer is live: onchain feeds, refreshed every 60s from @coingecko_api pool data.
>
> tailfeed.xyz

**Tweet 2** (reply)

> Exit depth sets the lending limit: the demo market lends at most 50% of what could actually be sold.
>
> INFINITE: $27.6k of liquidity, $358 sellable, $179 lendable.
>
> Every number on the page is read straight from each token's feed account on Solana devnet. @superteam

**Visual:** `content/visuals/post4-explorer.jpg` and `post4-explorer-2.jpg`, or a short screen recording scrolling tailfeed.xyz.

## Post 5: the lending demo (Mon 7 Dec; numbers from tailfeed.xyz/#/borrow at 20:12 UTC, 7 Dec)

**Tweet 1**

> Deposit $50,000 of INFINITE as collateral.
>
> A lender that trusts spot price lends you $25,000.
>
> Tailfeed Lend lends $81.50.
>
> Only $163 of INFINITE can be sold before the price drops 5%. The other $24,837 would be unsecured: that's how thin tokens become bad debt.

**Tweet 2** (reply)

> The quote is the lending program's own read-only instruction, run against the live feed on Solana devnet. No wallet needed.
>
> Recoverable value = what could actually be sold, × 50% LTV. Loans are refused if the feed is over 10 minutes old.
>
> Try it: tailfeed.xyz/#/borrow
>
> Data by @coingecko_api, built for #LongTail with @superteam

**Visual:** `content/visuals/post5-borrow.jpg`, or a screen recording switching between the $1K and $250K deposits.

## Post 6: the vibe-coded app hacker checklist (Wed 9 Dec; attacks simulated on devnet at 08:20 UTC, 9 Dec)

**Tweet 1**

> There's a checklist going round: what a hacker tries on your vibe-coded app.
>
> We ran it against Tailfeed.
>
> "Edit the price": a random wallet tried to set INFINITE's price 850× higher. The program refused: NotAPublisher.
>
> Then it tried to add itself as a publisher. Refused again: only the admin wallet can.

**Tweet 2** (reply)

> The rest:
>
> Borrow −1: amounts can't go negative, and zero is rejected.
> Borrow 100 times: every borrow checks what's left under the position and market caps.
> API key in the browser: keys stay on the server.
> /admin: a 404. Admin actions need the admin wallet's signature, onchain.
> Login, signup, prompt injection: there's no login and no AI.

**Tweet 3** (reply)

> The checks live in the program, not the page. Change the frontend all you like; the chain still says no.
>
> tailfeed.xyz
>
> Data by @coingecko_api, built for #LongTail with @superteam

**Visual:** `content/visuals/post6-hacker-checklist.jpg` (the two refusals, from simulated transactions against the live devnet program).

## Post 7: the breaker, replayed onchain (Thu 10 Dec; numbers from the 3 Dec devnet replay, publisher/out/updates.jsonl)

**Tweet 1**

> Last week: INFINITE went 8.7× in one five-minute candle.
>
> So we replayed those exact candles through our live Solana devnet program, one every 5 minutes, to watch the breaker work. 🧵

**Tweet 2** (reply)

> 14:10: price drops 59%. Collateral takes the drop at once.
> 14:15: prints $0.000156, 8.7× higher. Breaker holds; collateral stays at $0.000042.
> 14:20: still holding.
> 14:25: third update in the same direction. Confirmed.

**Tweet 3** (reply)

> Even after confirming, collateral climbs only as fast as its 30-minute average. At 14:25 the price was $0.000131; Tailfeed valued the collateral at $0.000055.
>
> Slow to trust a pump, fast to respect a crash.

**Tweet 4** (reply)

> Every point in the chart is an onchain update. The one that confirmed the jump:
> explorer.solana.com/tx/5quiK5525uuSNFXV8ZwqZAqgLqoYCyuSf12YAdJ1Tf9DZHeRk62QHSAncExJ2FFHEUdqUPPTG9dNeZxHsejJeQVQ?cluster=devnet
>
> tailfeed.xyz
>
> Data by @coingecko_api, built for #LongTail with @superteam

**Visual:** `content/visuals/post7-replay-breaker.jpg` on Tweet 1 (chart of the replay's first 14 onchain updates).

## Post 8: the repo goes public (Fri 11 Dec)

**Tweet 1** (253 characters)

> Tailfeed is now open source.
>
> A price and exit-depth oracle for Solana's long tail: the onchain program, a lender that uses it, the publisher and the explorer.
>
> Every number we've posted came from this code. Tell us what breaks.
>
> github.com/akolth/tailfeed

**Tweet 2** (reply, 226 characters)

> Good places to start:
>
> programs/tailfeed: the feed and its circuit breaker
> programs/tailfeed-lend: borrow limits set by exit depth
> aggregator: how @coingecko_api pool data becomes one price
>
> Built for #LongTail with @superteam

## Post 9: the demo video (Sun 13 Dec, posted; linked as the Tweet Link in the Superteam Earn submission)

**Tweet** (275 characters; the YouTube link shows as a video card)

> Tailfeed demo, in under 3 minutes.
>
> Deposit $50K of INFINITE. A spot-price lender lends $25,000. Tailfeed Lend lends under $100: all you could get back by selling.
>
> Price and exit depth, onchain on Solana. Data by @coingecko_api
>
> https://youtu.be/0lHch3y1StU
>
> #LongTail @superteam

The "under $100" is the live Borrow quote at recording time: $88.50 on 13 Dec.
