//! Tailfeed: a price oracle for Solana's long tail.
//!
//! Each `Feed` account (PDA ["feed", mint]) holds, for one token:
//!   - a collateral price: the lowest of spot, its ~30-minute EMA and any pending fall
//!   - exit depth: USD sellable across all Solana pools before a 5% price drop
//! Prices are computed offchain from Coingecko API pool data by an allowed publisher, and the
//! program enforces the circuit breaker and smoothing itself, so a publisher can't push a
//! single wild print through. Other programs read feeds with `Feed::collateral_price`.

use anchor_lang::prelude::*;

pub mod smoother;
use smoother::{Params, State};

declare_id!("4VknSN9bJYo7FZfCB3Cas9WWZLMQPwQZo6Myg3LZfEwv");

pub const MAX_PUBLISHERS: usize = 5;
/// How far a publisher's timestamp may sit ahead of the cluster clock.
pub const MAX_FUTURE_SEC: i64 = 30;
/// How old an observation may be when it lands.
pub const MAX_OBSERVATION_AGE_SEC: i64 = 300;

#[program]
pub mod tailfeed {
    use super::*;

    pub fn initialize(ctx: Context<Initialize>, params: ConfigParams) -> Result<()> {
        params.validate()?;
        let c = &mut ctx.accounts.config;
        c.admin = ctx.accounts.admin.key();
        c.publishers = vec![];
        c.max_jump_bps = params.max_jump_bps;
        c.confirmations = params.confirmations;
        c.ema_window_sec = params.ema_window_sec;
        c.bump = ctx.bumps.config;
        Ok(())
    }

    pub fn set_params(ctx: Context<AdminOnly>, params: ConfigParams) -> Result<()> {
        params.validate()?;
        let c = &mut ctx.accounts.config;
        c.max_jump_bps = params.max_jump_bps;
        c.confirmations = params.confirmations;
        c.ema_window_sec = params.ema_window_sec;
        Ok(())
    }

    pub fn set_publishers(ctx: Context<AdminOnly>, publishers: Vec<Pubkey>) -> Result<()> {
        require!(publishers.len() <= MAX_PUBLISHERS, TailfeedError::TooManyPublishers);
        ctx.accounts.config.publishers = publishers;
        Ok(())
    }

    pub fn create_feed(ctx: Context<CreateFeed>, mint: Pubkey) -> Result<()> {
        let f = &mut ctx.accounts.feed;
        f.mint = mint;
        f.bump = ctx.bumps.feed;
        Ok(())
    }

    pub fn update_feed(ctx: Context<UpdateFeed>, u: FeedUpdate) -> Result<()> {
        let config = &ctx.accounts.config;
        require!(
            config.publishers.contains(&ctx.accounts.publisher.key()),
            TailfeedError::NotAPublisher
        );
        let clock = Clock::get()?;
        require!(u.observed_at <= clock.unix_timestamp + MAX_FUTURE_SEC, TailfeedError::FromTheFuture);
        require!(u.observed_at >= clock.unix_timestamp - MAX_OBSERVATION_AGE_SEC, TailfeedError::ObservationTooOld);
        require!(u.pools_used > 0, TailfeedError::NoPools);

        let f = &mut ctx.accounts.feed;
        let mut s = f.state();
        let params = Params {
            max_jump_bps: config.max_jump_bps,
            confirmations: config.confirmations,
            ema_window_sec: config.ema_window_sec,
        };
        let status = smoother::step(&mut s, u.price_wad, u.observed_at, &params).map_err(|e| match e {
            smoother::SmootherError::ZeroPrice => TailfeedError::ZeroPrice,
            smoother::SmootherError::NotAfterLast => TailfeedError::NotAfterLast,
        })?;

        f.set_state(&s);
        f.conf_wad = u.conf_wad;
        f.liquidity_usd = u.liquidity_usd;
        f.exit_depth_usd = u.exit_depth_usd;
        f.pools_used = u.pools_used;
        f.last_status = status as u8;
        f.last_slot = clock.slot;
        f.publisher = ctx.accounts.publisher.key();

        emit!(FeedUpdated {
            mint: f.mint,
            spot_wad: f.spot_wad,
            ema_wad: f.ema_wad,
            collateral_wad: f.collateral_wad,
            exit_depth_usd: f.exit_depth_usd,
            status: f.last_status,
            observed_at: f.last_ts,
        });
        Ok(())
    }
}

// ---------- accounts ----------

#[account]
#[derive(InitSpace)]
pub struct Config {
    pub admin: Pubkey,
    #[max_len(5)]
    pub publishers: Vec<Pubkey>,
    pub max_jump_bps: u16,
    pub confirmations: u8,
    pub ema_window_sec: u32,
    pub bump: u8,
}

#[account]
#[derive(InitSpace)]
pub struct Feed {
    /// The token this feed prices (a mainnet mint address; used as the feed's identity).
    pub mint: Pubkey,
    pub spot_wad: u128,
    pub ema_wad: u128,
    pub collateral_wad: u128,
    pub conf_wad: u128,
    pub pending_wad: u128,
    pub pending_count: u8,
    pub pending_dir: i8,
    pub last_status: u8,
    pub liquidity_usd: u64,
    /// USD sellable across all Solana pools before a 5% price drop (constant-product estimate).
    pub exit_depth_usd: u64,
    pub pools_used: u8,
    pub last_ts: i64,
    pub last_slot: u64,
    pub publisher: Pubkey,
    pub bump: u8,
}

impl Feed {
    fn state(&self) -> State {
        State {
            spot: self.spot_wad,
            ema: self.ema_wad,
            collateral: self.collateral_wad,
            pending: self.pending_wad,
            pending_count: self.pending_count,
            pending_dir: self.pending_dir,
            last_ts: self.last_ts,
        }
    }

    fn set_state(&mut self, s: &State) {
        self.spot_wad = s.spot;
        self.ema_wad = s.ema;
        self.collateral_wad = s.collateral;
        self.pending_wad = s.pending;
        self.pending_count = s.pending_count;
        self.pending_dir = s.pending_dir;
        self.last_ts = s.last_ts;
    }

    /// The price other programs should value collateral at. Fails if the feed is empty or stale.
    pub fn collateral_price(&self, now: i64, max_age_sec: i64) -> Result<u128> {
        require!(self.last_ts > 0, TailfeedError::FeedEmpty);
        require!(now - self.last_ts <= max_age_sec, TailfeedError::FeedStale);
        Ok(self.collateral_wad)
    }

    /// Value of `amount` base units of the token in USD wad, capped by exit depth.
    /// This is the number a lender should lend against: never more than the market can absorb.
    pub fn liquidatable_value_wad(&self, amount: u64, decimals: u8, now: i64, max_age_sec: i64) -> Result<u128> {
        let price = self.collateral_price(now, max_age_sec)?;
        let value = (amount as u128)
            .checked_mul(price)
            .ok_or(TailfeedError::MathOverflow)?
            / 10u128.pow(decimals as u32);
        let cap = (self.exit_depth_usd as u128) * smoother::WAD;
        Ok(value.min(cap))
    }
}

// ---------- instruction contexts ----------

#[derive(Accounts)]
pub struct Initialize<'info> {
    #[account(init, payer = admin, space = 8 + Config::INIT_SPACE, seeds = [b"config"], bump)]
    pub config: Account<'info, Config>,
    #[account(mut)]
    pub admin: Signer<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct AdminOnly<'info> {
    #[account(mut, seeds = [b"config"], bump = config.bump, has_one = admin)]
    pub config: Account<'info, Config>,
    pub admin: Signer<'info>,
}

#[derive(Accounts)]
#[instruction(mint: Pubkey)]
pub struct CreateFeed<'info> {
    #[account(seeds = [b"config"], bump = config.bump, has_one = admin)]
    pub config: Account<'info, Config>,
    #[account(init, payer = admin, space = 8 + Feed::INIT_SPACE, seeds = [b"feed", mint.as_ref()], bump)]
    pub feed: Account<'info, Feed>,
    #[account(mut)]
    pub admin: Signer<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct UpdateFeed<'info> {
    #[account(seeds = [b"config"], bump = config.bump)]
    pub config: Account<'info, Config>,
    #[account(mut, seeds = [b"feed", feed.mint.as_ref()], bump = feed.bump)]
    pub feed: Account<'info, Feed>,
    pub publisher: Signer<'info>,
}

// ---------- args, events, errors ----------

#[derive(AnchorSerialize, AnchorDeserialize, Clone)]
pub struct ConfigParams {
    pub max_jump_bps: u16,
    pub confirmations: u8,
    pub ema_window_sec: u32,
}

impl ConfigParams {
    fn validate(&self) -> Result<()> {
        require!(self.max_jump_bps > 0, TailfeedError::BadParams);
        require!(self.confirmations >= 1, TailfeedError::BadParams);
        require!(self.ema_window_sec >= 60, TailfeedError::BadParams);
        Ok(())
    }
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone)]
pub struct FeedUpdate {
    pub price_wad: u128,
    pub conf_wad: u128,
    pub liquidity_usd: u64,
    pub exit_depth_usd: u64,
    pub pools_used: u8,
    pub observed_at: i64,
}

#[event]
pub struct FeedUpdated {
    pub mint: Pubkey,
    pub spot_wad: u128,
    pub ema_wad: u128,
    pub collateral_wad: u128,
    pub exit_depth_usd: u64,
    pub status: u8,
    pub observed_at: i64,
}

#[error_code]
pub enum TailfeedError {
    #[msg("Signer is not an allowed publisher")]
    NotAPublisher,
    #[msg("Too many publishers")]
    TooManyPublishers,
    #[msg("Observation timestamp is in the future")]
    FromTheFuture,
    #[msg("Observation is too old to publish")]
    ObservationTooOld,
    #[msg("Observation must be newer than the last update")]
    NotAfterLast,
    #[msg("Price must be above zero")]
    ZeroPrice,
    #[msg("At least one pool is required")]
    NoPools,
    #[msg("Feed has never been updated")]
    FeedEmpty,
    #[msg("Feed is older than the allowed age")]
    FeedStale,
    #[msg("Invalid config parameters")]
    BadParams,
    #[msg("Math overflow")]
    MathOverflow,
}

/// Re-exported so consumers can decode `Feed::last_status`.
pub use smoother::Status as FeedStatus;
