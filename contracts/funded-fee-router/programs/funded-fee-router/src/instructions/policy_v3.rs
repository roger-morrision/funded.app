use anchor_lang::prelude::*;
use anchor_lang::solana_program::{program::{invoke, invoke_signed}, system_instruction};
use crate::{constants::*, error::ErrorCode, state::{MintClaimRecordV3, MintFeePolicyV3, MintWithdrawalV3, RewardVault}};
use super::{allocation_remainder::allocate_increment, initialize::create_router_account, rotate::assert_current_router_authority};

const CREATOR_UNITS: u32 = 8_000_000;
const TOTAL_UNITS: u32 = 10_000_000;
const VAULT_COUNT: usize = 7;

/// The first bucket is creator-directed. The remaining six are operations,
/// referral levels 1-3, community, and buyback, in that order. Cumulative
/// rounding makes the allocation exact across repeated small deposits.
pub fn category_targets(total: u64, protocol_units: [u32; 6]) -> Result<[u64; VAULT_COUNT]> {
    let mut cumulative = CREATOR_UNITS;
    let mut targets = [0u64; VAULT_COUNT];
    let creator_target = u128::from(total) * u128::from(cumulative) / u128::from(TOTAL_UNITS);
    targets[0] = u64::try_from(creator_target).map_err(|_| ErrorCode::AmountOverflow)?;
    let mut previous = targets[0];
    for (index, units) in protocol_units.iter().enumerate() {
        cumulative = cumulative.checked_add(*units).ok_or(ErrorCode::InvalidProtocolFeeRates)?;
        require!(cumulative <= TOTAL_UNITS, ErrorCode::InvalidProtocolFeeRates);
        let boundary = u64::try_from(u128::from(total) * u128::from(cumulative) / u128::from(TOTAL_UNITS))
            .map_err(|_| ErrorCode::AmountOverflow)?;
        targets[index + 1] = boundary.checked_sub(previous).ok_or(ErrorCode::AmountOverflow)?;
        previous = boundary;
    }
    require!(cumulative == TOTAL_UNITS, ErrorCode::InvalidProtocolFeeRates);
    Ok(targets)
}

#[derive(Accounts)]
pub struct InitializeMintV3<'info> {
    pub authority: UncheckedAccount<'info>,
    #[account(mut)]
    pub creator: Signer<'info>,
    pub mint: Signer<'info>,
    #[account(seeds = [SEED], bump)]
    pub legacy_router: UncheckedAccount<'info>,
    #[account(mut, seeds = [MINT_ROUTER_V3_SEED, mint.key().as_ref()], bump)]
    pub router: UncheckedAccount<'info>,
    #[account(init, payer = creator, space = 8 + MintFeePolicyV3::INIT_SPACE,
        seeds = [MINT_POLICY_V3_SEED, mint.key().as_ref()], bump)]
    pub policy: Account<'info, MintFeePolicyV3>,
    pub system_program: Program<'info, System>,
}

pub fn initialize_mint_v3_handler(ctx: Context<InitializeMintV3>, protocol_units: [u32; 6]) -> Result<()> {
    assert_current_router_authority(&ctx.accounts.legacy_router.to_account_info(), &ctx.accounts.authority.key(), ctx.program_id)?;
    // Validate rates before creating either account. The creator share is
    // fixed at 80%; config may only redistribute the remaining 20%.
    category_targets(10_000_000, protocol_units)?;
    let router = &ctx.accounts.router;
    let mint = ctx.accounts.mint.key();
    let bump = ctx.bumps.router;
    create_router_account(ctx.accounts.creator.to_account_info(), router.to_account_info(),
        ctx.accounts.system_program.to_account_info(), ctx.program_id, MINT_ROUTER_V3_DATA_LEN,
        &[MINT_ROUTER_V3_SEED, mint.as_ref(), &[bump]])?;
    let mut data = router.try_borrow_mut_data()?;
    data[0..8].copy_from_slice(MINT_ROUTER_V3_MAGIC);
    data[8] = MINT_ROUTER_V3_VERSION;
    data[9..41].copy_from_slice(&POLICY_HASH);
    data[41..73].copy_from_slice(ctx.accounts.authority.key.as_ref());
    data[73..105].copy_from_slice(mint.as_ref());
    data[105] = bump;
    let policy = &mut ctx.accounts.policy;
    policy.mint = mint;
    policy.creator = ctx.accounts.creator.key();
    policy.authority = ctx.accounts.authority.key();
    policy.protocol_units = protocol_units;
    policy.settled_lamports = 0;
    policy.paid_lamports = [0; VAULT_COUNT];
    policy.withdrawn_lamports = [0; VAULT_COUNT];
    policy.bump = ctx.bumps.policy;
    policy.remainder = [0; VAULT_COUNT];
    Ok(())
}

#[derive(Accounts)]
#[instruction(claim_id: [u8; 32])]
pub struct SettleMintV3<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,
    pub creator: Signer<'info>,
    pub mint: UncheckedAccount<'info>,
    #[account(seeds = [SEED], bump)]
    pub legacy_router: UncheckedAccount<'info>,
    #[account(mut, seeds = [MINT_ROUTER_V3_SEED, mint.key().as_ref()], bump)]
    pub router: UncheckedAccount<'info>,
    #[account(mut, seeds = [MINT_POLICY_V3_SEED, mint.key().as_ref()], bump = policy.bump,
        constraint = policy.mint == mint.key() && policy.creator == creator.key()
            @ ErrorCode::InvalidMintFeePolicyV3)]
    pub policy: Account<'info, MintFeePolicyV3>,
    #[account(init, payer = authority, space = 8 + MintClaimRecordV3::INIT_SPACE,
        seeds = [MINT_CLAIM_V3_SEED, mint.key().as_ref(), claim_id.as_ref()], bump)]
    pub claim: Account<'info, MintClaimRecordV3>,
    pub system_program: Program<'info, System>,
}

pub fn settle_mint_v3_handler<'info>(ctx: Context<'info, SettleMintV3<'info>>,
    claim_id: [u8; 32], expected_lamports: u64) -> Result<()> {
    settle_collection(ctx.program_id, &ctx.accounts.authority, &ctx.accounts.mint,
        &ctx.accounts.legacy_router, &ctx.accounts.router, &mut ctx.accounts.policy,
        &mut ctx.accounts.claim, &ctx.accounts.system_program, ctx.remaining_accounts,
        ctx.bumps.router, claim_id, expected_lamports)
}

// The allocation is fixed by the mint policy and the seven derived vaults.
// The authority pays for the claim and vault rent; the creator need not be online.
#[derive(Accounts)]
#[instruction(claim_id: [u8; 32])]
pub struct SettleMintV3Auto<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,
    /// CHECK: Matched against the immutable creator in the mint policy.
    pub creator: UncheckedAccount<'info>,
    pub mint: UncheckedAccount<'info>,
    #[account(seeds = [SEED], bump)]
    pub legacy_router: UncheckedAccount<'info>,
    #[account(mut, seeds = [MINT_ROUTER_V3_SEED, mint.key().as_ref()], bump)]
    pub router: UncheckedAccount<'info>,
    #[account(mut, seeds = [MINT_POLICY_V3_SEED, mint.key().as_ref()], bump = policy.bump,
        constraint = policy.mint == mint.key() && policy.creator == creator.key()
            @ ErrorCode::InvalidMintFeePolicyV3)]
    pub policy: Account<'info, MintFeePolicyV3>,
    #[account(init, payer = authority, space = 8 + MintClaimRecordV3::INIT_SPACE,
        seeds = [MINT_CLAIM_V3_SEED, mint.key().as_ref(), claim_id.as_ref()], bump)]
    pub claim: Account<'info, MintClaimRecordV3>,
    pub system_program: Program<'info, System>,
}

pub fn settle_mint_v3_auto_handler<'info>(ctx: Context<'info, SettleMintV3Auto<'info>>,
    claim_id: [u8; 32], expected_lamports: u64) -> Result<()> {
    settle_collection(ctx.program_id, &ctx.accounts.authority, &ctx.accounts.mint,
        &ctx.accounts.legacy_router, &ctx.accounts.router, &mut ctx.accounts.policy,
        &mut ctx.accounts.claim, &ctx.accounts.system_program, ctx.remaining_accounts,
        ctx.bumps.router, claim_id, expected_lamports)
}

// Shared accounting only. Each entry point enforces its own authorization.
#[allow(clippy::too_many_arguments)]
pub(crate) fn settle_collection<'info>(program_id: &Pubkey, authority: &Signer<'info>,
    mint: &UncheckedAccount<'info>, legacy_router: &UncheckedAccount<'info>,
    router: &UncheckedAccount<'info>, policy: &mut Account<'info, MintFeePolicyV3>,
    claim: &mut Account<'info, MintClaimRecordV3>, system_program: &Program<'info, System>,
    vaults: &[AccountInfo<'info>], router_bump: u8, claim_id: [u8; 32],
    expected_lamports: u64) -> Result<()> {
    assert_current_router_authority(&legacy_router.to_account_info(), &authority.key(), program_id)?;
    require!(router.owner == program_id, ErrorCode::InvalidMintRouter);
    let data = router.try_borrow_data()?;
    require!(data.len() == MINT_ROUTER_V3_DATA_LEN && &data[0..8] == MINT_ROUTER_V3_MAGIC
        && data[8] == MINT_ROUTER_V3_VERSION && data[9..41] == POLICY_HASH
        && data[41..73] == policy.authority.to_bytes()
        && data[73..105] == mint.key().to_bytes()
        && data[105] == router_bump, ErrorCode::InvalidMintRouter);
    drop(data);

    require!(vaults.len() == VAULT_COUNT, ErrorCode::InvalidMintFeeVaultV3);
    for (index, vault) in vaults.iter().enumerate() {
        let category = [index as u8];
        let (expected, _) = Pubkey::find_program_address(
            &[MINT_VAULT_V3_SEED, mint.key.as_ref(), &category], program_id);
        require!(vault.key() == expected && vault.is_writable && vault.owner == &System::id()
            && vault.data_is_empty(), ErrorCode::InvalidMintFeeVaultV3);
    }

    let minimum = Rent::get()?.minimum_balance(MINT_ROUTER_V3_DATA_LEN);
    let available = router.lamports().checked_sub(minimum).ok_or(ErrorCode::InsufficientRouterBalance)?;
    let allocated = policy.paid_lamports.iter().try_fold(0u64, |sum, value|
        sum.checked_add(*value).ok_or(ErrorCode::AmountOverflow))?;
    let prior_dust = policy.settled_lamports.checked_sub(allocated).ok_or(ErrorCode::AmountOverflow)?;
    // Fractional carry is already collected money backing future allocations,
    // not a fresh collection merely because it remains in the router.
    let fresh_available = available.checked_sub(prior_dust).ok_or(ErrorCode::InsufficientRouterBalance)?;
    require!(expected_lamports > 0, ErrorCode::InvalidAmount);
    // Both signers approve this collection's exact amount. Other collections
    // and unsolicited transfers must not block it or become part of its fees.
    require!(expected_lamports <= fresh_available, ErrorCode::MintClaimAmountMismatchV3);
    let amount = expected_lamports;
    let new_total = policy.settled_lamports.checked_add(amount).ok_or(ErrorCode::AmountOverflow)?;
    // Allocate only this settlement's own amount, carrying each category's
    // fractional leftover forward in policy.remainder. Recomputing a boundary
    // difference fresh from the ever-growing lifetime total (the previous
    // approach) is not individually monotonic per category even though the
    // categories always sum to the total exactly, which could make a later
    // settlement's target smaller than what is already stored and make the
    // subtraction below fail forever after. Accumulating a non-negative
    // increment every time cannot regress.
    let mut units = [0u32; VAULT_COUNT];
    units[0] = CREATOR_UNITS;
    units[1..].copy_from_slice(&policy.protocol_units);
    let increments = allocate_increment(amount, units, TOTAL_UNITS, &mut policy.remainder)?;
    let increment_total = increments.iter().try_fold(0u64, |sum, value|
        sum.checked_add(*value).ok_or(ErrorCode::AmountOverflow))?;
    let new_dust = prior_dust.checked_add(amount).and_then(|value| value.checked_sub(increment_total))
        .ok_or(ErrorCode::AmountOverflow)?;
    let mut paid = [0u64; VAULT_COUNT];
    let vault_reserve = Rent::get()?.minimum_balance(0);
    for (index, vault) in vaults.iter().enumerate() {
        let allocation = increments[index];
        if allocation > 0 {
            // A new system-owned PDA with a small allocation can fail the
            // transaction-wide rent check. Keep rent separate from fee funds.
            if vault.lamports() < vault_reserve {
                invoke(&system_instruction::transfer(&authority.key(), &vault.key(),
                    vault_reserve - vault.lamports()),
                    &[authority.to_account_info(), vault.to_account_info(),
                        system_program.to_account_info()])?;
            }
            let router_balance = router.lamports().checked_sub(allocation).ok_or(ErrorCode::AmountOverflow)?;
            let vault_balance = vault.lamports().checked_add(allocation).ok_or(ErrorCode::AmountOverflow)?;
            **router.try_borrow_mut_lamports()? = router_balance;
            **vault.try_borrow_mut_lamports()? = vault_balance;
        }
        policy.paid_lamports[index] = policy.paid_lamports[index].checked_add(allocation).ok_or(ErrorCode::AmountOverflow)?;
        paid[index] = allocation;
    }
    require!(router.lamports().checked_sub(minimum).ok_or(ErrorCode::InsufficientRouterBalance)? >= new_dust,
        ErrorCode::InsufficientRouterBalance);
    policy.settled_lamports = new_total;
    claim.claim_id = claim_id;
    claim.mint = mint.key();
    claim.total_lamports = amount;
    claim.category_lamports = paid;
    claim.created_at = Clock::get()?.unix_timestamp;
    emit!(SettlementV3Event { mint: claim.mint, claim_id, total_lamports: amount, category_lamports: paid });
    Ok(())
}

#[event]
pub struct SettlementV3Event {
    pub mint: Pubkey,
    pub claim_id: [u8; 32],
    pub total_lamports: u64,
    pub category_lamports: [u64; VAULT_COUNT],
}

/// Releases one category budget. Creator-directed funds can reach the creator
/// or this program's proof-gated reward vault for holder and X claims.
/// Community funds can only enter that vault. Operations and referral
/// recipients require both signers. Buyback remains locked until an atomic
/// purchase and burn path is implemented and verified.
#[derive(Accounts)]
#[instruction(withdrawal_id: [u8; 32], category: u8)]
pub struct DisburseMintV3<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,
    pub creator: Signer<'info>,
    pub mint: UncheckedAccount<'info>,
    #[account(seeds = [SEED], bump)]
    pub legacy_router: UncheckedAccount<'info>,
    #[account(mut, seeds = [MINT_POLICY_V3_SEED, mint.key().as_ref()], bump = policy.bump,
        constraint = policy.mint == mint.key() && policy.creator == creator.key()
            @ ErrorCode::InvalidMintFeePolicyV3)]
    pub policy: Account<'info, MintFeePolicyV3>,
    #[account(mut, seeds = [MINT_VAULT_V3_SEED, mint.key().as_ref(), &[category]], bump)]
    pub vault: UncheckedAccount<'info>,
    #[account(mut)]
    pub recipient: UncheckedAccount<'info>,
    #[account(init, payer = authority, space = 8 + MintWithdrawalV3::INIT_SPACE,
        seeds = [MINT_WITHDRAWAL_V3_SEED, mint.key().as_ref(), withdrawal_id.as_ref()], bump)]
    pub withdrawal: Account<'info, MintWithdrawalV3>,
    pub system_program: Program<'info, System>,
}

pub fn disburse_mint_v3_handler(ctx: Context<DisburseMintV3>, withdrawal_id: [u8; 32],
    category: u8, amount: u64) -> Result<()> {
    // A protected mint has a larger policy account. Never let it use the
    // legacy route, which has no beneficiary share or approval checks.
    require!(ctx.accounts.policy.to_account_info().data_len() == 8 + MintFeePolicyV3::INIT_SPACE,
        ErrorCode::ProtectedMintRouteRequiredV3);
    assert_current_router_authority(&ctx.accounts.legacy_router.to_account_info(), &ctx.accounts.authority.key(), ctx.program_id)?;
    require!(category < 6, ErrorCode::InvalidMintWithdrawalV3);
    require!(amount > 0, ErrorCode::InvalidAmount);
    let vault = &ctx.accounts.vault;
    require!(vault.owner == &System::id() && vault.data_is_empty(), ErrorCode::InvalidMintFeeVaultV3);
    let policy = &mut ctx.accounts.policy;
    let category_index = usize::from(category);
    let new_withdrawn = policy.withdrawn_lamports[category_index]
        .checked_add(amount).ok_or(ErrorCode::AmountOverflow)?;
    require!(new_withdrawn <= policy.paid_lamports[category_index], ErrorCode::MintWithdrawalBudgetExceededV3);
    let vault_reserve = Rent::get()?.minimum_balance(0);
    require!(vault.lamports().saturating_sub(vault_reserve) >= amount, ErrorCode::InsufficientMintVaultV3);
    let recipient = &ctx.accounts.recipient;
    let mint = ctx.accounts.mint.key();
    let recipient_key = recipient.key();
    if category == 0 && recipient_key == ctx.accounts.creator.key() {
        require!(recipient.owner == &System::id() && recipient.data_is_empty(),
            ErrorCode::InvalidMintWithdrawalV3);
    } else if category == 0 || category == 5 {
        let (expected, bump) = Pubkey::find_program_address(
            &[REWARD_VAULT_SEED, ctx.accounts.authority.key.as_ref(), mint.as_ref()], ctx.program_id);
        require!(recipient_key == expected && recipient.owner == ctx.program_id,
            ErrorCode::InvalidMintWithdrawalV3);
        let reward = RewardVault::try_deserialize(&mut &recipient.try_borrow_data()?[..])?;
        require!(reward.authority == ctx.accounts.authority.key() && reward.mint == mint && reward.bump == bump,
            ErrorCode::InvalidMintWithdrawalV3);
    }
    if (1..5).contains(&category) {
        require!(recipient.owner == &System::id() && recipient.data_is_empty(),
            ErrorCode::InvalidMintWithdrawalV3);
    }
    // No category may be used as the destination of another category. Also
    // prohibit returning funds to the v3 router to reclassify on settlement.
    let (router, _) = Pubkey::find_program_address(&[MINT_ROUTER_V3_SEED, mint.as_ref()], ctx.program_id);
    require!(recipient_key != router, ErrorCode::InvalidMintWithdrawalV3);
    for index in 0..VAULT_COUNT {
        let (other_vault, _) = Pubkey::find_program_address(
            &[MINT_VAULT_V3_SEED, mint.as_ref(), &[index as u8]], ctx.program_id);
        require!(recipient_key != other_vault, ErrorCode::InvalidMintWithdrawalV3);
    }
    let category_seed = [category];
    let bump_seed = [ctx.bumps.vault];
    let signer: &[&[u8]] = &[MINT_VAULT_V3_SEED, mint.as_ref(), &category_seed, &bump_seed];
    invoke_signed(&system_instruction::transfer(&vault.key(), &recipient_key, amount),
        &[vault.to_account_info(), recipient.to_account_info(), ctx.accounts.system_program.to_account_info()],
        &[signer])?;
    policy.withdrawn_lamports[category_index] = new_withdrawn;
    let receipt = &mut ctx.accounts.withdrawal;
    receipt.withdrawal_id = withdrawal_id;
    receipt.mint = mint;
    receipt.category = category;
    receipt.recipient = recipient_key;
    receipt.amount = amount;
    receipt.created_at = Clock::get()?.unix_timestamp;
    emit!(DisbursementV3Event { mint, withdrawal_id, category, recipient: recipient_key, amount });
    Ok(())
}

#[event]
pub struct DisbursementV3Event {
    pub mint: Pubkey,
    pub withdrawal_id: [u8; 32],
    pub category: u8,
    pub recipient: Pubkey,
    pub amount: u64,
}
