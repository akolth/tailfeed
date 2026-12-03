//! Tailfeed Lend: a minimal lending market that shows why long-tail collateral needs Tailfeed.
//!
//! Deposit a long-tail token, borrow a USD stablecoin. The borrow limit is:
//!   min(amount x Tailfeed collateral price, exit depth) x LTV
//! and the whole market may never lend more than exit depth x LTV against one token, because
//! a liquidator has to be able to sell the collateral without crashing the price.
//!
//! Demo only: no interest and no liquidation instruction. On devnet the collateral is a mock
//! token standing in for the real mainnet token whose Tailfeed feed prices it.

use anchor_lang::prelude::*;
use anchor_spl::token::{self, Mint, Token, TokenAccount, Transfer};
use tailfeed::Feed;

pub mod math;
use math::{FeedView, Limits};

declare_id!("4MUprZtrMJFYjZkLXjJfuDrJiK6HK5iofNJFet6hcQwS");

#[program]
pub mod tailfeed_lend {
    use super::*;

    pub fn create_market(ctx: Context<CreateMarket>, ltv_bps: u16, max_feed_age_sec: u32) -> Result<()> {
        require!(ltv_bps > 0 && ltv_bps <= 9_000, LendError::BadParams);
        require!(max_feed_age_sec >= 60, LendError::BadParams);
        let m = &mut ctx.accounts.market;
        m.admin = ctx.accounts.admin.key();
        m.collateral_mint = ctx.accounts.collateral_mint.key();
        m.borrow_mint = ctx.accounts.borrow_mint.key();
        m.feed = ctx.accounts.feed.key();
        m.collateral_vault = ctx.accounts.collateral_vault.key();
        m.borrow_vault = ctx.accounts.borrow_vault.key();
        m.ltv_bps = ltv_bps;
        m.max_feed_age_sec = max_feed_age_sec;
        m.total_collateral = 0;
        m.total_debt = 0;
        m.bump = ctx.bumps.market;
        Ok(())
    }

    pub fn deposit(ctx: Context<Deposit>, amount: u64) -> Result<()> {
        require!(amount > 0, LendError::ZeroAmount);
        token::transfer(
            CpiContext::new(
                ctx.accounts.token_program.key(),
                Transfer {
                    from: ctx.accounts.user_collateral.to_account_info(),
                    to: ctx.accounts.collateral_vault.to_account_info(),
                    authority: ctx.accounts.owner.to_account_info(),
                },
            ),
            amount,
        )?;
        let p = &mut ctx.accounts.position;
        if p.owner == Pubkey::default() {
            p.owner = ctx.accounts.owner.key();
            p.market = ctx.accounts.market.key();
            p.bump = ctx.bumps.position;
        }
        p.collateral = p.collateral.checked_add(amount).ok_or(LendError::MathOverflow)?;
        let m = &mut ctx.accounts.market;
        m.total_collateral = m.total_collateral.checked_add(amount).ok_or(LendError::MathOverflow)?;
        Ok(())
    }

    pub fn borrow(ctx: Context<Borrow>, amount: u64) -> Result<()> {
        require!(amount > 0, LendError::ZeroAmount);
        let m = &ctx.accounts.market;
        let p = &ctx.accounts.position;
        let l = limits_for(&ctx.accounts.feed, &ctx.accounts.collateral_mint, m, p.collateral)?;
        let room = math::available(&l, p.debt, m.total_debt);
        emit!(BorrowChecked {
            market: m.key(),
            owner: p.owner,
            requested: amount,
            available: room,
            naive_max_debt: l.naive_max_debt,
            collateral_value_usd6: l.collateral_value_usd6,
            capped_value_usd6: l.capped_value_usd6,
            position_max_debt: l.position_max_debt,
            market_max_debt: l.market_max_debt,
        });
        require!(amount <= room, LendError::OverBorrowLimit);

        let collateral_mint = m.collateral_mint;
        let seeds: &[&[u8]] = &[b"market", collateral_mint.as_ref(), &[m.bump]];
        token::transfer(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.key(),
                Transfer {
                    from: ctx.accounts.borrow_vault.to_account_info(),
                    to: ctx.accounts.user_borrow.to_account_info(),
                    authority: ctx.accounts.market.to_account_info(),
                },
                &[seeds],
            ),
            amount,
        )?;
        ctx.accounts.position.debt += amount;
        ctx.accounts.market.total_debt += amount;
        Ok(())
    }

    pub fn repay(ctx: Context<Repay>, amount: u64) -> Result<()> {
        let amount = amount.min(ctx.accounts.position.debt);
        require!(amount > 0, LendError::ZeroAmount);
        token::transfer(
            CpiContext::new(
                ctx.accounts.token_program.key(),
                Transfer {
                    from: ctx.accounts.user_borrow.to_account_info(),
                    to: ctx.accounts.borrow_vault.to_account_info(),
                    authority: ctx.accounts.owner.to_account_info(),
                },
            ),
            amount,
        )?;
        ctx.accounts.position.debt -= amount;
        ctx.accounts.market.total_debt -= amount;
        Ok(())
    }

    pub fn withdraw(ctx: Context<Withdraw>, amount: u64) -> Result<()> {
        require!(amount > 0, LendError::ZeroAmount);
        let p = &ctx.accounts.position;
        require!(amount <= p.collateral, LendError::NotEnoughCollateral);
        let remaining = p.collateral - amount;
        if p.debt > 0 {
            // Only checked when there is debt, so a stale feed can never trap collateral that owes nothing.
            let l = limits_for(&ctx.accounts.feed, &ctx.accounts.collateral_mint, &ctx.accounts.market, remaining)?;
            require!(p.debt <= l.position_max_debt, LendError::WouldBeUnderwater);
        }
        let m = &ctx.accounts.market;
        let collateral_mint = m.collateral_mint;
        let seeds: &[&[u8]] = &[b"market", collateral_mint.as_ref(), &[m.bump]];
        token::transfer(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.key(),
                Transfer {
                    from: ctx.accounts.collateral_vault.to_account_info(),
                    to: ctx.accounts.user_collateral.to_account_info(),
                    authority: ctx.accounts.market.to_account_info(),
                },
                &[seeds],
            ),
            amount,
        )?;
        ctx.accounts.position.collateral = remaining;
        ctx.accounts.market.total_collateral -= amount;
        Ok(())
    }

    /// Read-only: what could `amount` of collateral borrow right now? Emits the full breakdown and
    /// returns it, so a UI can simulate this instruction without signing anything.
    pub fn quote(ctx: Context<Quote>, amount: u64) -> Result<QuoteResult> {
        let m = &ctx.accounts.market;
        let l = limits_for(&ctx.accounts.feed, &ctx.accounts.collateral_mint, m, amount)?;
        let r = QuoteResult {
            naive_max_debt: l.naive_max_debt,
            collateral_value_usd6: l.collateral_value_usd6,
            capped_value_usd6: l.capped_value_usd6,
            position_max_debt: l.position_max_debt,
            market_max_debt: l.market_max_debt,
            market_room: l.market_max_debt.saturating_sub(m.total_debt),
        };
        emit!(r.clone());
        Ok(r)
    }
}

fn limits_for(feed: &Account<Feed>, mint: &Account<Mint>, m: &Market, amount: u64) -> Result<Limits> {
    let now = Clock::get()?.unix_timestamp;
    // Checks the feed has data and is fresh; fails the instruction otherwise.
    let collateral_wad = feed.collateral_price(now, m.max_feed_age_sec as i64)?;
    let view = FeedView { spot_wad: feed.spot_wad, collateral_wad, exit_depth_usd: feed.exit_depth_usd };
    math::limits(amount, mint.decimals, view, m.ltv_bps).map_err(|_| error!(LendError::MathOverflow))
}

// ---------- accounts ----------

#[account]
#[derive(InitSpace)]
pub struct Market {
    pub admin: Pubkey,
    pub collateral_mint: Pubkey,
    pub borrow_mint: Pubkey,
    /// The Tailfeed `Feed` account that prices the collateral.
    pub feed: Pubkey,
    pub collateral_vault: Pubkey,
    pub borrow_vault: Pubkey,
    pub ltv_bps: u16,
    pub max_feed_age_sec: u32,
    pub total_collateral: u64,
    pub total_debt: u64,
    pub bump: u8,
}

#[account]
#[derive(InitSpace)]
pub struct Position {
    pub owner: Pubkey,
    pub market: Pubkey,
    pub collateral: u64,
    pub debt: u64,
    pub bump: u8,
}

// ---------- instruction contexts ----------

#[derive(Accounts)]
pub struct CreateMarket<'info> {
    #[account(init, payer = admin, space = 8 + Market::INIT_SPACE, seeds = [b"market", collateral_mint.key().as_ref()], bump)]
    pub market: Account<'info, Market>,
    pub collateral_mint: Account<'info, Mint>,
    pub borrow_mint: Account<'info, Mint>,
    /// Owner is checked by `Account<Feed>`: it must belong to the Tailfeed program.
    pub feed: Account<'info, Feed>,
    #[account(init, payer = admin, seeds = [b"collateral_vault", market.key().as_ref()], bump,
        token::mint = collateral_mint, token::authority = market)]
    pub collateral_vault: Account<'info, TokenAccount>,
    #[account(init, payer = admin, seeds = [b"borrow_vault", market.key().as_ref()], bump,
        token::mint = borrow_mint, token::authority = market)]
    pub borrow_vault: Account<'info, TokenAccount>,
    #[account(mut)]
    pub admin: Signer<'info>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct Deposit<'info> {
    #[account(mut, has_one = collateral_vault)]
    pub market: Account<'info, Market>,
    #[account(init_if_needed, payer = owner, space = 8 + Position::INIT_SPACE,
        seeds = [b"position", market.key().as_ref(), owner.key().as_ref()], bump)]
    pub position: Account<'info, Position>,
    #[account(mut)]
    pub collateral_vault: Account<'info, TokenAccount>,
    #[account(mut, token::mint = market.collateral_mint, token::authority = owner)]
    pub user_collateral: Account<'info, TokenAccount>,
    #[account(mut)]
    pub owner: Signer<'info>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct Borrow<'info> {
    #[account(mut, has_one = feed, has_one = collateral_mint, has_one = borrow_vault)]
    pub market: Account<'info, Market>,
    #[account(mut, seeds = [b"position", market.key().as_ref(), owner.key().as_ref()], bump = position.bump, has_one = owner)]
    pub position: Account<'info, Position>,
    pub feed: Account<'info, Feed>,
    pub collateral_mint: Account<'info, Mint>,
    #[account(mut)]
    pub borrow_vault: Account<'info, TokenAccount>,
    #[account(mut, token::mint = market.borrow_mint)]
    pub user_borrow: Account<'info, TokenAccount>,
    pub owner: Signer<'info>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
pub struct Repay<'info> {
    #[account(mut, has_one = borrow_vault)]
    pub market: Account<'info, Market>,
    #[account(mut, seeds = [b"position", market.key().as_ref(), owner.key().as_ref()], bump = position.bump, has_one = owner)]
    pub position: Account<'info, Position>,
    #[account(mut)]
    pub borrow_vault: Account<'info, TokenAccount>,
    #[account(mut, token::mint = market.borrow_mint, token::authority = owner)]
    pub user_borrow: Account<'info, TokenAccount>,
    pub owner: Signer<'info>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
pub struct Withdraw<'info> {
    #[account(mut, has_one = feed, has_one = collateral_mint, has_one = collateral_vault)]
    pub market: Account<'info, Market>,
    #[account(mut, seeds = [b"position", market.key().as_ref(), owner.key().as_ref()], bump = position.bump, has_one = owner)]
    pub position: Account<'info, Position>,
    pub feed: Account<'info, Feed>,
    pub collateral_mint: Account<'info, Mint>,
    #[account(mut)]
    pub collateral_vault: Account<'info, TokenAccount>,
    #[account(mut, token::mint = market.collateral_mint)]
    pub user_collateral: Account<'info, TokenAccount>,
    pub owner: Signer<'info>,
    pub token_program: Program<'info, Token>,
}

#[derive(Accounts)]
pub struct Quote<'info> {
    #[account(has_one = feed, has_one = collateral_mint)]
    pub market: Account<'info, Market>,
    pub feed: Account<'info, Feed>,
    pub collateral_mint: Account<'info, Mint>,
}

// ---------- events, return types, errors ----------

#[event]
pub struct BorrowChecked {
    pub market: Pubkey,
    pub owner: Pubkey,
    pub requested: u64,
    pub available: u64,
    pub naive_max_debt: u64,
    pub collateral_value_usd6: u64,
    pub capped_value_usd6: u64,
    pub position_max_debt: u64,
    pub market_max_debt: u64,
}

#[event]
#[derive(Clone)]
pub struct QuoteResult {
    pub naive_max_debt: u64,
    pub collateral_value_usd6: u64,
    pub capped_value_usd6: u64,
    pub position_max_debt: u64,
    pub market_max_debt: u64,
    pub market_room: u64,
}

#[error_code]
pub enum LendError {
    #[msg("Invalid market parameters")]
    BadParams,
    #[msg("Amount must be above zero")]
    ZeroAmount,
    #[msg("Borrow exceeds the limit set by Tailfeed collateral price and exit depth")]
    OverBorrowLimit,
    #[msg("Not enough collateral in the position")]
    NotEnoughCollateral,
    #[msg("Withdrawal would leave the position over its borrow limit")]
    WouldBeUnderwater,
    #[msg("Math overflow")]
    MathOverflow,
}
