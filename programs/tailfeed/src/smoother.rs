//! Onchain twin of `aggregator/src/smoother.ts`. Keep the two in step: the publisher
//! previews what the program will accept, and tests on both sides replay the same data.
//!
//! Prices are fixed-point with 18 decimals ("wad"), so a $0.000002 token is 2_000_000_000_000.

pub const WAD: u128 = 1_000_000_000_000_000_000;
const BPS: u128 = 10_000;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Status {
    Initialised = 0,
    Accepted = 1,
    Held = 2,
    ConfirmedJump = 3,
}

#[derive(Clone, Copy, Debug)]
pub struct Params {
    pub max_jump_bps: u16,
    pub confirmations: u8,
    pub ema_window_sec: u32,
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct State {
    pub spot: u128,
    pub ema: u128,
    pub collateral: u128,
    pub pending: u128,
    pub pending_count: u8,
    /// +1 for a pending rise, -1 for a pending fall, 0 for none.
    pub pending_dir: i8,
    pub last_ts: i64,
}

#[derive(Debug, PartialEq, Eq)]
pub enum SmootherError {
    ZeroPrice,
    NotAfterLast,
}

/// Apply one new aggregate price. Mirrors `step()` in smoother.ts.
pub fn step(s: &mut State, price: u128, ts: i64, p: &Params) -> Result<Status, SmootherError> {
    if price == 0 {
        return Err(SmootherError::ZeroPrice);
    }
    if s.last_ts == 0 {
        *s = State { spot: price, ema: price, collateral: price, last_ts: ts, ..State::default() };
        return Ok(Status::Initialised);
    }
    if ts <= s.last_ts {
        return Err(SmootherError::NotAfterLast);
    }

    let jump_bps = price.abs_diff(s.spot) * BPS / s.spot;
    let status = if jump_bps <= p.max_jump_bps as u128 {
        s.spot = price;
        s.pending = 0;
        s.pending_count = 0;
        s.pending_dir = 0;
        Status::Accepted
    } else {
        // Same move = still beyond the threshold in the same direction (see FINDINGS / INFINITE replay).
        let dir: i8 = if price > s.spot { 1 } else { -1 };
        let count = if s.pending_count > 0 && s.pending_dir == dir { s.pending_count + 1 } else { 1 };
        if count >= p.confirmations {
            s.spot = price;
            s.pending = 0;
            s.pending_count = 0;
            s.pending_dir = 0;
            Status::ConfirmedJump
        } else {
            s.pending = price;
            s.pending_count = count;
            s.pending_dir = dir;
            Status::Held
        }
    };

    // EMA with alpha = dt / (dt + window): integer-friendly, moves only with accepted prices.
    let dt = (ts - s.last_ts) as u128;
    let w = p.ema_window_sec as u128;
    if s.spot >= s.ema {
        s.ema += (s.spot - s.ema) * dt / (dt + w);
    } else {
        s.ema -= (s.ema - s.spot) * dt / (dt + w);
    }

    // Collateral: the lowest of spot, EMA and any pending fall. Slow to trust a pump, fast to respect a crash.
    let mut c = s.spot.min(s.ema);
    if s.pending_count > 0 {
        c = c.min(s.pending);
    }
    s.collateral = c;
    s.last_ts = ts;
    Ok(status)
}

#[cfg(test)]
mod tests {
    use super::*;

    const P: Params = Params { max_jump_bps: 5_000, confirmations: 3, ema_window_sec: 1_800 };
    fn wad(x: f64) -> u128 { (x * 1e18) as u128 }

    #[test]
    fn single_wild_print_is_held() {
        let mut s = State::default();
        step(&mut s, wad(1.0), 100, &P).unwrap();
        assert_eq!(step(&mut s, wad(10.0), 160, &P).unwrap(), Status::Held);
        assert_eq!(s.spot, wad(1.0));
        assert_eq!(s.collateral, wad(1.0));
    }

    #[test]
    fn move_that_holds_three_updates_is_accepted() {
        let mut s = State::default();
        step(&mut s, wad(1.0), 100, &P).unwrap();
        step(&mut s, wad(3.0), 160, &P).unwrap();
        step(&mut s, wad(2.5), 220, &P).unwrap();
        assert_eq!(step(&mut s, wad(3.2), 280, &P).unwrap(), Status::ConfirmedJump);
        assert_eq!(s.spot, wad(3.2));
        assert!(s.collateral < s.spot, "EMA lags, collateral stays conservative");
    }

    #[test]
    fn spike_that_reverts_is_never_accepted() {
        let mut s = State::default();
        step(&mut s, wad(1.0), 100, &P).unwrap();
        step(&mut s, wad(5.0), 160, &P).unwrap();
        assert_eq!(step(&mut s, wad(1.02), 220, &P).unwrap(), Status::Accepted);
        assert_eq!(s.pending_count, 0);
    }

    #[test]
    fn big_fall_lowers_collateral_immediately() {
        let mut s = State::default();
        step(&mut s, wad(1.0), 100, &P).unwrap();
        assert_eq!(step(&mut s, wad(0.3), 160, &P).unwrap(), Status::Held);
        assert_eq!(s.spot, wad(1.0));
        assert_eq!(s.collateral, wad(0.3));
    }

    #[test]
    fn rejects_stale_or_zero() {
        let mut s = State::default();
        step(&mut s, wad(1.0), 100, &P).unwrap();
        assert_eq!(step(&mut s, wad(1.0), 100, &P), Err(SmootherError::NotAfterLast));
        assert_eq!(step(&mut s, 0, 200, &P), Err(SmootherError::ZeroPrice));
    }

    #[test]
    fn infinite_replay_confirms_on_third_candle() {
        // Real 5-minute closes, INFINITE main pool, 30 Nov 2026 from 14:00 UTC (Coingecko API).
        let closes = [0.0000408, 0.0000444, 0.000018, 0.000156, 0.000167, 0.000131, 0.000185];
        let mut s = State::default();
        let statuses: Vec<Status> = closes.iter().enumerate()
            .map(|(i, c)| step(&mut s, wad(*c), 1_796_046_000 + i as i64 * 300, &P).unwrap())
            .collect();
        assert_eq!(statuses[3], Status::Held, "the 8.7x candle is held");
        assert_eq!(statuses[5], Status::ConfirmedJump, "accepted two candles later");
    }

    #[test]
    fn tiny_long_tail_prices_keep_precision() {
        let mut s = State::default();
        step(&mut s, wad(0.000002183), 100, &P).unwrap();
        step(&mut s, wad(0.000002190), 400, &P).unwrap();
        assert!(s.spot > 0 && s.ema > wad(0.000002183) && s.ema < wad(0.000002190));
    }
}
