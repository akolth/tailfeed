//! Borrow-limit math, kept free of Solana types so it can be unit-tested directly.
//!
//! Prices and values are USD wads (18 decimals). Debt is in the borrow token's base units
//! (a 6-decimal USD stablecoin), so 1 USD = 1_000_000 units.

pub const WAD: u128 = 1_000_000_000_000_000_000;
pub const BPS: u128 = 10_000;
/// USD wad -> 6-decimal stablecoin units.
pub const WAD_PER_USD6: u128 = 1_000_000_000_000;

#[derive(Debug, PartialEq, Eq)]
pub enum MathError {
    Overflow,
}

/// What the oracle says about the collateral token right now.
#[derive(Clone, Copy, Debug)]
pub struct FeedView {
    pub spot_wad: u128,
    pub collateral_wad: u128,
    pub exit_depth_usd: u64,
}

/// Every number a borrower (or a judge) needs to see why the limit is what it is.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Limits {
    /// What a naive lender would allow: spot price x amount x LTV, no cap.
    pub naive_max_debt: u64,
    /// Collateral valued at Tailfeed's collateral price (min of spot, EMA, pending fall).
    pub collateral_value_usd6: u64,
    /// That value capped by exit depth: never more than the market can absorb.
    pub capped_value_usd6: u64,
    /// capped value x LTV: the most this position may owe.
    pub position_max_debt: u64,
    /// exit depth x LTV: the most the whole market may lend against this token.
    pub market_max_debt: u64,
}

fn value_usd6(amount: u64, decimals: u8, price_wad: u128) -> Result<u128, MathError> {
    let v = (amount as u128).checked_mul(price_wad).ok_or(MathError::Overflow)?;
    Ok(v / 10u128.pow(decimals as u32) / WAD_PER_USD6)
}

fn sat_u64(x: u128) -> u64 {
    x.min(u64::MAX as u128) as u64
}

pub fn limits(amount: u64, decimals: u8, feed: FeedView, ltv_bps: u16) -> Result<Limits, MathError> {
    let ltv = ltv_bps as u128;
    let naive_value = value_usd6(amount, decimals, feed.spot_wad)?;
    let value = value_usd6(amount, decimals, feed.collateral_wad)?;
    let exit_cap = (feed.exit_depth_usd as u128) * 1_000_000;
    let capped = value.min(exit_cap);
    Ok(Limits {
        naive_max_debt: sat_u64(naive_value * ltv / BPS),
        collateral_value_usd6: sat_u64(value),
        capped_value_usd6: sat_u64(capped),
        position_max_debt: sat_u64(capped * ltv / BPS),
        market_max_debt: sat_u64(exit_cap * ltv / BPS),
    })
}

/// How much more a position may borrow, given its debt and the market's total debt.
pub fn available(l: &Limits, position_debt: u64, market_debt: u64) -> u64 {
    l.position_max_debt
        .saturating_sub(position_debt)
        .min(l.market_max_debt.saturating_sub(market_debt))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Exact wad for num/den USD, so tests don't depend on float rounding.
    fn wad(num: u128, den: u128) -> u128 {
        num * WAD / den
    }

    #[test]
    fn exit_depth_caps_a_big_bag() {
        // INFINITE-like: 400M tokens at $0.000125 = $50,000 on paper, but only ~$400 of exit depth.
        let feed = FeedView { spot_wad: wad(137, 1_000_000), collateral_wad: wad(125, 1_000_000), exit_depth_usd: 400 };
        let l = limits(400_000_000_000_000, 6, feed, 5_000).unwrap();
        assert_eq!(l.collateral_value_usd6, 50_000_000_000);
        assert_eq!(l.capped_value_usd6, 400_000_000);
        assert_eq!(l.position_max_debt, 200_000_000, "$200 at 50% LTV");
        assert_eq!(l.naive_max_debt, 27_400_000_000, "a naive lender would hand out $27,400");
    }

    #[test]
    fn small_position_is_limited_by_value_not_depth() {
        let feed = FeedView { spot_wad: wad(8, 100), collateral_wad: wad(8, 100), exit_depth_usd: 70_000 };
        let l = limits(1_000_000_000, 6, feed, 5_000).unwrap(); // 1,000 tokens = $80
        assert_eq!(l.capped_value_usd6, 80_000_000);
        assert_eq!(l.position_max_debt, 40_000_000);
    }

    #[test]
    fn collateral_price_not_spot_is_used() {
        // A pump the EMA doesn't trust yet: spot $2, collateral $1.
        let feed = FeedView { spot_wad: wad(2, 1), collateral_wad: wad(1, 1), exit_depth_usd: 1_000_000 };
        let l = limits(100_000_000, 6, feed, 5_000).unwrap(); // 100 tokens
        assert_eq!(l.position_max_debt, 50_000_000, "$50, not $100");
        assert_eq!(l.naive_max_debt, 100_000_000);
    }

    #[test]
    fn market_wide_cap_limits_the_next_borrower() {
        let feed = FeedView { spot_wad: wad(1, 1), collateral_wad: wad(1, 1), exit_depth_usd: 1_000 };
        let l = limits(1_000_000_000, 6, feed, 5_000).unwrap(); // $1,000 of collateral
        assert_eq!(l.market_max_debt, 500_000_000);
        // Someone else already borrowed $450 against this token: only $50 of room left.
        assert_eq!(available(&l, 0, 450_000_000), 50_000_000);
        // This position already owes $480 of its $500.
        assert_eq!(available(&l, 480_000_000, 480_000_000), 20_000_000);
    }

    #[test]
    fn overflow_is_an_error_not_a_wrap() {
        let feed = FeedView { spot_wad: u128::MAX / 2, collateral_wad: 1, exit_depth_usd: 1 };
        assert_eq!(limits(u64::MAX, 6, feed, 5_000), Err(MathError::Overflow));
    }
}
