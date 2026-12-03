// Time-smoothing and circuit breaker for Tailfeed.
//
// Research (research/FINDINGS.md) showed most long-tail tokens trade in a single pool and can
// move 2-10x inside five minutes, so a cross-pool median alone can't protect a lender.
// The smoother keeps per-feed state and publishes three numbers:
//   - spot:       the latest accepted aggregate price
//   - ema:        a time-decayed moving average (default half-life of ~30 minutes)
//   - collateral: min(spot, ema, any pending fall), the conservative price a lender should use
// A jump larger than `maxJumpPct` is held back until it repeats `confirmations` times in a row,
// so one wild print can't move the feed. The onchain program enforces the same rule.

export type SmootherConfig = {
  emaWindowSec: number; // time constant of the EMA
  maxJumpPct: number; // e.g. 0.5 = a 50% move needs confirming
  confirmations: number; // consecutive updates a big move must hold for, in the same direction
};

export const DEFAULT_SMOOTHER: SmootherConfig = {
  emaWindowSec: 30 * 60,
  maxJumpPct: 0.5,
  confirmations: 3,
};

export type SmootherState = {
  spot: number;
  ema: number;
  lastTs: number;
  pending?: { price: number; count: number };
};

export type SmootherOutput = SmootherState & {
  collateral: number;
  status: "accepted" | "held" | "confirmed-jump" | "initialised";
};

export function step(
  state: SmootherState | undefined,
  price: number,
  ts: number,
  cfg: SmootherConfig = DEFAULT_SMOOTHER,
): SmootherOutput {
  if (!(price > 0) || !Number.isFinite(price)) throw new Error(`invalid price ${price}`);
  if (!state) {
    return { spot: price, ema: price, lastTs: ts, collateral: price, status: "initialised" };
  }
  if (ts <= state.lastTs) throw new Error(`timestamp ${ts} is not after ${state.lastTs}`);

  let spot = state.spot;
  let pending = state.pending;
  let status: SmootherOutput["status"] = "accepted";

  const jump = Math.abs(price / state.spot - 1);
  if (jump <= cfg.maxJumpPct) {
    spot = price;
    pending = undefined;
  } else {
    // A move is "the same move" if it is still beyond the threshold in the same direction.
    // (Requiring repeated prints to match each other held INFINITE's real pump for 40 minutes.)
    const sameDirection = pending && Math.sign(pending.price - state.spot) === Math.sign(price - state.spot);
    const count = sameDirection ? pending!.count + 1 : 1;
    if (count >= cfg.confirmations) {
      spot = price;
      pending = undefined;
      status = "confirmed-jump";
    } else {
      pending = { price, count };
      status = "held";
    }
  }

  // EMA only moves with accepted prices, so a held spike can't drag it either.
  // alpha = dt / (dt + window): the same integer-friendly form the onchain program uses.
  const dt = ts - state.lastTs;
  const alpha = dt / (dt + cfg.emaWindowSec);
  const ema = state.ema + alpha * (spot - state.ema);

  // A big fall that is still being confirmed already lowers the collateral value: lenders
  // should be cautious immediately, even though the published spot waits for confirmation.
  const collateral = Math.min(spot, ema, pending?.price ?? Infinity);
  return { spot, ema, lastTs: ts, pending, collateral, status };
}

// Seed the smoother from historical closes (oldest first), e.g. the last few hours of
// 5-minute candles, so a fresh feed starts with a meaningful EMA.
export function seed(closes: { ts: number; price: number }[], cfg: SmootherConfig = DEFAULT_SMOOTHER) {
  let s: SmootherOutput | undefined;
  for (const c of closes) s = step(s, c.price, c.ts, cfg);
  return s;
}
