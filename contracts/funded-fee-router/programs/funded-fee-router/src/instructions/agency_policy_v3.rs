use anchor_lang::prelude::*;
use anchor_lang::solana_program::{program::invoke, system_instruction};
use crate::{constants::*, error::ErrorCode, state::{AgencyConfigV3, MintAgencyPolicyV3, MintAgencyClaimV3}};
use super::{allocation_remainder::{advance_ceiling, allocate_increment}, initialize::create_router_account, rotate::assert_current_router_authority};

pub const AGENCY_CONFIG_SEED: &[u8] = b"agency-config-v3";
pub const AGENCY_POLICY_SEED: &[u8] = b"mint-agency-policy-v3";
use super::agency_rules_v3::{read_rules, write_rules, AgencyRules, RULES_LEN, CONFIG_BASE, POLICY_BASE};

// Creator, operations, three referral levels, Daily bonus, FUNDED buyback,
// agency. No saved seven-category policy is reinterpreted as this layout.
pub fn agency_category_targets(total: u64, units: [u32; 7]) -> Result<[u64; 8]> {
    let mut cumulative = 8_000_000u32;
    let mut prior = 0u64;
    let mut result = [0u64; 8];
    for index in 0..8 {
        if index > 0 { cumulative = cumulative.checked_add(units[index - 1])
            .ok_or(ErrorCode::InvalidProtocolFeeRates)?; }
        require!(cumulative <= 10_000_000, ErrorCode::InvalidProtocolFeeRates);
        let boundary = u64::try_from(u128::from(total) * u128::from(cumulative) / 10_000_000)
            .map_err(|_| ErrorCode::AmountOverflow)?;
        result[index] = boundary.checked_sub(prior).ok_or(ErrorCode::AmountOverflow)?;
        prior = boundary;
    }
    require!(cumulative == 10_000_000, ErrorCode::InvalidProtocolFeeRates);
    Ok(result)
}

/// Advances `policy.agent_ceiling` to reflect growth in `policy.paid_lamports[7]`
/// since the last call, split monotonically across the selected agents (bit
/// index = agent id). Unselected agents keep a permanent ceiling of zero.
pub fn advance_agent_ceiling(policy: &mut MintAgencyPolicyV3) -> Result<()> {
    let selected = policy.selected_agents;
    require!(selected & !7 == 0, ErrorCode::InvalidAgencyPolicyV3);
    let unit_total = u32::from(selected.count_ones());
    if unit_total == 0 { return Ok(()); } // No selection retains the full budget in the agency vault.
    let mut units = [0u32; 3];
    for (index, unit) in units.iter_mut().enumerate() {
        if selected & (1 << index) != 0 { *unit = 1; }
    }
    advance_ceiling(policy.paid_lamports[7], units, unit_total,
        &mut policy.agent_pool_base, &mut policy.agent_remainder, &mut policy.agent_ceiling)
}

#[derive(Accounts)]
pub struct InitializeAgencyConfigV3<'info> {
    #[account(mut)] pub authority: Signer<'info>,
    #[account(seeds = [SEED], bump)] pub legacy_router: UncheckedAccount<'info>,
    #[account(init, payer = authority, space = 8 + AgencyConfigV3::INIT_SPACE + RULES_LEN,
        seeds = [AGENCY_CONFIG_SEED], bump)]
    pub config: Account<'info, AgencyConfigV3>,
    pub system_program: Program<'info, System>,
}

pub fn initialize_config(ctx: Context<InitializeAgencyConfigV3>, units: [u32; 7], recipient: Pubkey) -> Result<()> {
    assert_current_router_authority(&ctx.accounts.legacy_router.to_account_info(), &ctx.accounts.authority.key(), ctx.program_id)?;
    agency_category_targets(10_000_000, units)?;
    require!(recipient != Pubkey::default(), ErrorCode::InvalidAgencyPolicyV3);
    let config = &mut ctx.accounts.config;
    config.protocol_units = units; config.promotion_recipient = recipient;
    config.revision = 1; config.bump = ctx.bumps.config;
    write_rules(&mut config.to_account_info().try_borrow_mut_data()?, CONFIG_BASE, AgencyRules::default())?;
    Ok(())
}

#[derive(Accounts)]
pub struct UpdateAgencyConfigV3<'info> {
    pub authority: Signer<'info>,
    #[account(seeds = [SEED], bump)] pub legacy_router: UncheckedAccount<'info>,
    #[account(mut, seeds = [AGENCY_CONFIG_SEED], bump = config.bump)]
    pub config: Account<'info, AgencyConfigV3>,
}

pub fn update_config(ctx: Context<UpdateAgencyConfigV3>, units: [u32; 7], recipient: Pubkey, expected_revision: u64) -> Result<()> {
    assert_current_router_authority(&ctx.accounts.legacy_router.to_account_info(), &ctx.accounts.authority.key(), ctx.program_id)?;
    agency_category_targets(10_000_000, units)?;
    require!(recipient != Pubkey::default() && expected_revision == ctx.accounts.config.revision, ErrorCode::InvalidAgencyPolicyV3);
    let config = &mut ctx.accounts.config;
    config.protocol_units = units; config.promotion_recipient = recipient;
    config.revision = config.revision.checked_add(1).ok_or(ErrorCode::AmountOverflow)?;
    Ok(()) // Existing mints retain their copied immutable configuration.
}

#[derive(Accounts)]
pub struct InitializeAgencyMintV3<'info> {
    pub authority: UncheckedAccount<'info>,
    #[account(mut)] pub creator: Signer<'info>,
    pub mint: Signer<'info>,
    #[account(seeds = [SEED], bump)] pub legacy_router: UncheckedAccount<'info>,
    #[account(seeds = [AGENCY_CONFIG_SEED], bump = config.bump)] pub config: Account<'info, AgencyConfigV3>,
    #[account(mut, seeds = [MINT_ROUTER_V3_SEED, mint.key().as_ref()], bump)] pub router: UncheckedAccount<'info>,
    #[account(init, payer = creator, space = 8 + MintAgencyPolicyV3::INIT_SPACE + RULES_LEN,
        seeds = [AGENCY_POLICY_SEED, mint.key().as_ref()], bump)] pub policy: Account<'info, MintAgencyPolicyV3>,
    pub system_program: Program<'info, System>,
}

pub fn initialize_mint(ctx: Context<InitializeAgencyMintV3>, directed_units: [u32; 3], selected_agents: u8, config_revision: u64) -> Result<()> {
    assert_current_router_authority(&ctx.accounts.legacy_router.to_account_info(), &ctx.accounts.authority.key(), ctx.program_id)?;
    agency_category_targets(10_000_000, ctx.accounts.config.protocol_units)?;
    require!(directed_units.iter().map(|n| u64::from(*n)).sum::<u64>() == 8_000_000
        && selected_agents & !7 == 0 && config_revision == ctx.accounts.config.revision,
        ErrorCode::InvalidAgencyPolicyV3);
    let mint = ctx.accounts.mint.key(); let bump = ctx.bumps.router;
    // The same router PDA prevents a second initialization using old policy routes.
    create_router_account(ctx.accounts.creator.to_account_info(), ctx.accounts.router.to_account_info(),
        ctx.accounts.system_program.to_account_info(), ctx.program_id, MINT_ROUTER_V3_DATA_LEN,
        &[MINT_ROUTER_V3_SEED, mint.as_ref(), &[bump]])?;
    let mut data = ctx.accounts.router.try_borrow_mut_data()?;
    data[..8].copy_from_slice(MINT_ROUTER_V3_MAGIC); data[8] = MINT_ROUTER_V3_VERSION;
    data[9..41].copy_from_slice(&POLICY_HASH); data[41..73].copy_from_slice(ctx.accounts.authority.key.as_ref());
    data[73..105].copy_from_slice(mint.as_ref()); data[105] = bump; drop(data);
    let policy = &mut ctx.accounts.policy;
    policy.mint = mint; policy.creator = ctx.accounts.creator.key(); policy.authority = ctx.accounts.authority.key();
    policy.protocol_units = ctx.accounts.config.protocol_units; policy.settled_lamports = 0;
    policy.paid_lamports = [0; 8]; policy.withdrawn_lamports = [0; 8];
    policy.directed_units = directed_units; policy.directed_released = [0; 3];
    policy.selected_agents = selected_agents; policy.agent_spent = [0; 3]; policy.completed_agents = 0;
    policy.last_promotion_at = 0; policy.promotion_sequence = 0;
    policy.promotion_recipient = ctx.accounts.config.promotion_recipient;
    policy.config_revision = config_revision; policy.bump = ctx.bumps.policy;
    policy.remainder = [0; 8]; policy.credit_base = [0; 8];
    policy.directed_ceiling = [0; 3]; policy.directed_remainder = [0; 3]; policy.directed_pool_base = 0;
    policy.agent_ceiling = [0; 3]; policy.agent_remainder = [0; 3]; policy.agent_pool_base = 0;
    let rules = read_rules(&ctx.accounts.config.to_account_info().try_borrow_data()?, CONFIG_BASE)?;
    write_rules(&mut policy.to_account_info().try_borrow_mut_data()?, POLICY_BASE, rules)?;
    Ok(())
}

#[derive(Accounts)]
#[instruction(claim_id: [u8; 32])]
pub struct SettleAgencyMintV3<'info> {
    #[account(mut)] pub authority: Signer<'info>,
    pub creator: Signer<'info>,
    pub mint: UncheckedAccount<'info>,
    #[account(seeds = [SEED], bump)] pub legacy_router: UncheckedAccount<'info>,
    #[account(mut, seeds = [MINT_ROUTER_V3_SEED, mint.key().as_ref()], bump)] pub router: UncheckedAccount<'info>,
    #[account(mut, seeds = [AGENCY_POLICY_SEED, mint.key().as_ref()], bump = policy.bump,
        constraint = policy.mint == mint.key() && policy.creator == creator.key() @ ErrorCode::InvalidAgencyPolicyV3)]
    pub policy: Account<'info, MintAgencyPolicyV3>,
    #[account(init, payer = authority, space = 8 + MintAgencyClaimV3::INIT_SPACE,
        seeds = [MINT_CLAIM_V3_SEED, mint.key().as_ref(), claim_id.as_ref()], bump)] pub claim: Account<'info, MintAgencyClaimV3>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
#[instruction(claim_id: [u8; 32])]
pub struct SettleAgencyMintV3Auto<'info> {
    #[account(mut)] pub authority: Signer<'info>,
    /// CHECK: Matched against the immutable agency policy creator.
    pub creator: UncheckedAccount<'info>,
    pub mint: UncheckedAccount<'info>,
    #[account(seeds = [SEED], bump)] pub legacy_router: UncheckedAccount<'info>,
    #[account(mut, seeds = [MINT_ROUTER_V3_SEED, mint.key().as_ref()], bump)] pub router: UncheckedAccount<'info>,
    #[account(mut, seeds = [AGENCY_POLICY_SEED, mint.key().as_ref()], bump = policy.bump,
        constraint = policy.mint == mint.key() && policy.creator == creator.key() @ ErrorCode::InvalidAgencyPolicyV3)]
    pub policy: Account<'info, MintAgencyPolicyV3>,
    #[account(init, payer = authority, space = 8 + MintAgencyClaimV3::INIT_SPACE,
        seeds = [MINT_CLAIM_V3_SEED, mint.key().as_ref(), claim_id.as_ref()], bump)] pub claim: Account<'info, MintAgencyClaimV3>,
    pub system_program: Program<'info, System>,
}

pub fn settle<'info>(ctx: Context<'info, SettleAgencyMintV3<'info>>, claim_id: [u8; 32], expected_lamports: u64) -> Result<()> {
    settle_collection(ctx.program_id, &ctx.accounts.authority, &ctx.accounts.mint,
        &ctx.accounts.legacy_router, &ctx.accounts.router, &mut ctx.accounts.policy,
        &mut ctx.accounts.claim, &ctx.accounts.system_program, ctx.remaining_accounts,
        ctx.bumps.router, claim_id, expected_lamports)
}

pub fn settle_auto<'info>(ctx: Context<'info, SettleAgencyMintV3Auto<'info>>, claim_id: [u8; 32], expected_lamports: u64) -> Result<()> {
    settle_collection(ctx.program_id, &ctx.accounts.authority, &ctx.accounts.mint,
        &ctx.accounts.legacy_router, &ctx.accounts.router, &mut ctx.accounts.policy,
        &mut ctx.accounts.claim, &ctx.accounts.system_program, ctx.remaining_accounts,
        ctx.bumps.router, claim_id, expected_lamports)
}

#[allow(clippy::too_many_arguments)]
fn settle_collection<'info>(program_id: &Pubkey, authority: &Signer<'info>, mint_account: &UncheckedAccount<'info>,
    legacy_router: &UncheckedAccount<'info>, router: &UncheckedAccount<'info>, policy: &mut Account<'info, MintAgencyPolicyV3>,
    claim: &mut Account<'info, MintAgencyClaimV3>, system_program: &Program<'info, System>,
    vaults: &[AccountInfo<'info>], router_bump: u8, claim_id: [u8; 32], expected_lamports: u64) -> Result<()> {
    assert_current_router_authority(&legacy_router.to_account_info(), &authority.key(), program_id)?;
    let mint = mint_account.key();
    require!(router.owner == program_id && router.data_len() == MINT_ROUTER_V3_DATA_LEN, ErrorCode::InvalidMintRouter);
    let data = router.try_borrow_data()?;
    require!(&data[..8] == MINT_ROUTER_V3_MAGIC && data[8] == MINT_ROUTER_V3_VERSION
        && data[9..41] == POLICY_HASH && data[41..73] == policy.authority.to_bytes()
        && data[73..105] == mint.to_bytes() && data[105] == router_bump, ErrorCode::InvalidMintRouter); drop(data);
    let mut allocated_native = 0u64;
    for (paid, base) in policy.paid_lamports.iter().zip(policy.credit_base) {
        allocated_native = allocated_native.checked_add(paid.checked_sub(base)
            .ok_or(ErrorCode::InvalidAgencyPolicyV3)?).ok_or(ErrorCode::AmountOverflow)?;
    }
    let prior_dust = policy.settled_lamports.checked_sub(allocated_native)
        .ok_or(ErrorCode::InvalidAgencyPolicyV3)?;
    // Carried dust was already included in settled_lamports. It stays in the
    // router until allocation catches up, and cannot back a second collection.
    let minimum = Rent::get()?.minimum_balance(MINT_ROUTER_V3_DATA_LEN);
    let available = router.lamports().checked_sub(minimum).ok_or(ErrorCode::MintClaimAmountMismatchV3)?;
    require!(expected_lamports > 0 && available.checked_sub(prior_dust)
        .map_or(false, |unsettled| unsettled >= expected_lamports),
        ErrorCode::MintClaimAmountMismatchV3);
    // A ninth account is the coin's SOL credit from paired-token conversions:
    // credited SOL stays part of each category's budget across settlements.
    require!(vaults.len() == 8 || vaults.len() == 9, ErrorCode::InvalidAgencyPolicyV3);
    let credit = super::token_convert_v3::read_credit(program_id, &mint, vaults.get(8))?;
    // The conversion instruction deposits SOL into the category vault and
    // advances paid/base/credit atomically. There is no authorized producer of
    // pending credit for this native collection to fund. Refuse inconsistent
    // historical state rather than transfer or count that money a second time.
    require!(credit == policy.credit_base
        && policy.paid_lamports.iter().zip(policy.credit_base).all(|(paid, base)| *paid >= base),
        ErrorCode::InvalidAgencyPolicyV3);
    let vaults = &vaults[..8];
    let total = policy.settled_lamports.checked_add(expected_lamports).ok_or(ErrorCode::AmountOverflow)?;
    // Allocate only this native settlement's own amount. Conversion credit is
    // already present in paid_lamports and its category's custody.
    let mut units = [0u32; 8];
    units[0] = 8_000_000;
    units[1..].copy_from_slice(&policy.protocol_units);
    let increments = allocate_increment(expected_lamports, units, 10_000_000, &mut policy.remainder)?;
    let increment_total = increments.iter().try_fold(0u64, |sum, value|
        sum.checked_add(*value).ok_or(ErrorCode::AmountOverflow))?;
    let new_dust = prior_dust.checked_add(expected_lamports).and_then(|value| value.checked_sub(increment_total))
        .ok_or(ErrorCode::InvalidAgencyPolicyV3)?;
    let mut delta = [0u64; 8]; let reserve = Rent::get()?.minimum_balance(0);
    for (index, vault) in vaults.iter().enumerate() {
        let (expected, _) = Pubkey::find_program_address(&[MINT_VAULT_V3_SEED, mint.as_ref(), &[index as u8]], program_id);
        require!(vault.key() == expected && vault.is_writable && vault.owner == &System::id() && vault.data_is_empty(), ErrorCode::InvalidMintFeeVaultV3);
        delta[index] = increments[index];
        if delta[index] > 0 {
            if vault.lamports() < reserve { invoke(&system_instruction::transfer(&authority.key(), &vault.key(), reserve - vault.lamports()),
                &[authority.to_account_info(), vault.clone(), system_program.to_account_info()])?; }
            let router_balance = router.lamports().checked_sub(delta[index]).ok_or(ErrorCode::AmountOverflow)?;
            let vault_balance = vault.lamports().checked_add(delta[index]).ok_or(ErrorCode::AmountOverflow)?;
            **router.try_borrow_mut_lamports()? = router_balance;
            **vault.try_borrow_mut_lamports()? = vault_balance;
        }
        policy.paid_lamports[index] = policy.paid_lamports[index].checked_add(delta[index]).ok_or(ErrorCode::AmountOverflow)?;
    }
    require!(router.lamports().checked_sub(minimum).ok_or(ErrorCode::MintClaimAmountMismatchV3)? >= new_dust,
        ErrorCode::MintClaimAmountMismatchV3);
    policy.credit_base = credit;
    policy.settled_lamports = total;
    claim.claim_id = claim_id; claim.mint = mint;
    claim.total_lamports = expected_lamports; claim.category_lamports = delta; claim.created_at = Clock::get()?.unix_timestamp;
    Ok(())
}
