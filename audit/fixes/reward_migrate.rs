// DRAFT fix for F-03. Not compiled, not tested, not applied to the crate.
// Copy to programs/funded-fee-router/src/instructions/reward_migrate.rs and wire it up
// as described in README.md.
//
// Purpose: after `rotate_authority`, move the uncommitted surplus of a reward vault owned by a
// previous authority into the vault of the current authority for the same coin.
// Authorisation: upgrade owner signs (same gate as rotation); the router must not be paused.
// Safety: only the surplus above the old reserve's `outstanding` leaves, so every committed
// cycle on the old vault stays fully backed and payable.
use anchor_lang::prelude::*;
use anchor_spl::associated_token::get_associated_token_address_with_program_id;
use anchor_spl::token_interface::{self, Mint, TokenAccount, TokenInterface, TransferChecked};
use crate::{constants::*, error::ErrorCode, state::{RewardReserve, RewardVault}};
use super::rotate::{assert_current_router_authority, assert_upgrade_owner};

fn current_authority(router: &AccountInfo, program_id: &Pubkey) -> Result<Pubkey> {
    require!(router.owner == program_id, ErrorCode::InvalidRouterHeader);
    let data = router.try_borrow_data()?;
    require!(data.len() == ROUTER_DATA_LEN, ErrorCode::InvalidRouterHeader);
    let raw: [u8; 32] = data[41..73].try_into().map_err(|_| error!(ErrorCode::InvalidRouterHeader))?;
    Ok(Pubkey::new_from_array(raw))
}

// Validates header, pause state and that both vaults belong to the same coin, old != current.
fn check_pair(router: &AccountInfo, old: &RewardVault, new: &RewardVault, program_id: &Pubkey) -> Result<()> {
    let current = current_authority(router, program_id)?;
    assert_current_router_authority(router, &current, program_id)?;
    require!(new.authority == current && old.authority != current && old.mint == new.mint,
        ErrorCode::InvalidRotationAuthority);
    Ok(())
}

#[derive(Accounts)]
pub struct MigrateRewardVaultSol<'info> {
    pub app_owner: Signer<'info>,
    #[account(mut, seeds = [REWARD_VAULT_SEED, old_vault.authority.as_ref(), old_vault.mint.as_ref()], bump = old_vault.bump)]
    pub old_vault: Account<'info, RewardVault>,
    #[account(seeds = [REWARD_RESERVE_SEED, old_vault.key().as_ref(), Pubkey::default().as_ref()], bump = old_reserve.bump,
        constraint = old_reserve.vault == old_vault.key() && old_reserve.asset_mint == Pubkey::default() @ ErrorCode::InvalidRewardAsset)]
    pub old_reserve: Account<'info, RewardReserve>,
    #[account(mut, seeds = [REWARD_VAULT_SEED, new_vault.authority.as_ref(), new_vault.mint.as_ref()], bump = new_vault.bump)]
    pub new_vault: Account<'info, RewardVault>,
    /// CHECK: header validated in the handler.
    #[account(seeds = [SEED], bump)]
    pub legacy_router: UncheckedAccount<'info>,
    /// CHECK: bound to this program by assert_upgrade_owner.
    pub program: UncheckedAccount<'info>,
    /// CHECK: the upgrade owner must match the loader's current authority.
    pub program_data: UncheckedAccount<'info>,
}

pub fn migrate_sol(ctx: Context<MigrateRewardVaultSol>) -> Result<()> {
    assert_upgrade_owner(&ctx.accounts.program.to_account_info(), &ctx.accounts.program_data.to_account_info(),
        &ctx.accounts.app_owner.key(), ctx.program_id)?;
    check_pair(&ctx.accounts.legacy_router.to_account_info(), &ctx.accounts.old_vault, &ctx.accounts.new_vault, ctx.program_id)?;
    let rent = Rent::get()?.minimum_balance(8 + RewardVault::INIT_SPACE);
    let old_info = ctx.accounts.old_vault.to_account_info();
    let surplus = old_info.lamports().saturating_sub(rent)
        .checked_sub(ctx.accounts.old_reserve.outstanding).ok_or(ErrorCode::RewardReserveExceeded)?;
    require!(surplus > 0, ErrorCode::InvalidAmount);
    let new_info = ctx.accounts.new_vault.to_account_info();
    let new_balance = new_info.lamports().checked_add(surplus).ok_or(ErrorCode::AmountOverflow)?;
    **old_info.try_borrow_mut_lamports()? -= surplus;
    **new_info.try_borrow_mut_lamports()? = new_balance;
    emit!(RewardVaultMigrated { old_vault: old_info.key(), new_vault: new_info.key(), asset_mint: Pubkey::default(), amount: surplus });
    Ok(())
}

#[derive(Accounts)]
pub struct MigrateRewardVaultToken<'info> {
    pub app_owner: Signer<'info>,
    #[account(seeds = [REWARD_VAULT_SEED, old_vault.authority.as_ref(), old_vault.mint.as_ref()], bump = old_vault.bump)]
    pub old_vault: Account<'info, RewardVault>,
    #[account(seeds = [REWARD_RESERVE_SEED, old_vault.key().as_ref(), token_mint.key().as_ref()], bump = old_reserve.bump,
        constraint = old_reserve.vault == old_vault.key() && old_reserve.asset_mint == token_mint.key() @ ErrorCode::InvalidRewardAsset)]
    pub old_reserve: Account<'info, RewardReserve>,
    #[account(seeds = [REWARD_VAULT_SEED, new_vault.authority.as_ref(), new_vault.mint.as_ref()], bump = new_vault.bump)]
    pub new_vault: Account<'info, RewardVault>,
    pub token_mint: InterfaceAccount<'info, Mint>,
    #[account(mut, constraint = old_vault_token.owner == old_vault.key() && old_vault_token.mint == token_mint.key()
        && old_vault_token.key() == get_associated_token_address_with_program_id(&old_vault.key(), &token_mint.key(), token_mint.to_account_info().owner)
        @ ErrorCode::InvalidRewardTokenAccount)]
    pub old_vault_token: InterfaceAccount<'info, TokenAccount>,
    #[account(mut, constraint = new_vault_token.owner == new_vault.key() && new_vault_token.mint == token_mint.key()
        && new_vault_token.key() == get_associated_token_address_with_program_id(&new_vault.key(), &token_mint.key(), token_mint.to_account_info().owner)
        @ ErrorCode::InvalidRewardTokenAccount)]
    pub new_vault_token: InterfaceAccount<'info, TokenAccount>,
    pub token_program: Interface<'info, TokenInterface>,
    /// CHECK: header validated in the handler.
    #[account(seeds = [SEED], bump)]
    pub legacy_router: UncheckedAccount<'info>,
    /// CHECK: bound to this program by assert_upgrade_owner.
    pub program: UncheckedAccount<'info>,
    /// CHECK: the upgrade owner must match the loader's current authority.
    pub program_data: UncheckedAccount<'info>,
}

pub fn migrate_token(ctx: Context<MigrateRewardVaultToken>) -> Result<()> {
    assert_upgrade_owner(&ctx.accounts.program.to_account_info(), &ctx.accounts.program_data.to_account_info(),
        &ctx.accounts.app_owner.key(), ctx.program_id)?;
    check_pair(&ctx.accounts.legacy_router.to_account_info(), &ctx.accounts.old_vault, &ctx.accounts.new_vault, ctx.program_id)?;
    let surplus = ctx.accounts.old_vault_token.amount
        .checked_sub(ctx.accounts.old_reserve.outstanding).ok_or(ErrorCode::RewardReserveExceeded)?;
    require!(surplus > 0, ErrorCode::InvalidAmount);
    let (src_before, dst_before) = (ctx.accounts.old_vault_token.amount, ctx.accounts.new_vault_token.amount);
    let authority = ctx.accounts.old_vault.authority;
    let mint = ctx.accounts.old_vault.mint;
    let bump = [ctx.accounts.old_vault.bump];
    let signer: &[&[u8]] = &[REWARD_VAULT_SEED, authority.as_ref(), mint.as_ref(), &bump];
    token_interface::transfer_checked(CpiContext::new_with_signer(ctx.accounts.token_program.key(),
        TransferChecked { from: ctx.accounts.old_vault_token.to_account_info(), mint: ctx.accounts.token_mint.to_account_info(),
            to: ctx.accounts.new_vault_token.to_account_info(), authority: ctx.accounts.old_vault.to_account_info() },
        &[signer]), surplus, ctx.accounts.token_mint.decimals)?;
    ctx.accounts.old_vault_token.reload()?;
    ctx.accounts.new_vault_token.reload()?;
    require!(src_before.checked_sub(ctx.accounts.old_vault_token.amount) == Some(surplus)
        && ctx.accounts.new_vault_token.amount.checked_sub(dst_before) == Some(surplus), ErrorCode::InvalidAmount);
    emit!(RewardVaultMigrated { old_vault: ctx.accounts.old_vault.key(), new_vault: ctx.accounts.new_vault.key(),
        asset_mint: ctx.accounts.token_mint.key(), amount: surplus });
    Ok(())
}

#[event]
pub struct RewardVaultMigrated {
    pub old_vault: Pubkey,
    pub new_vault: Pubkey,
    pub asset_mint: Pubkey,
    pub amount: u64,
}
