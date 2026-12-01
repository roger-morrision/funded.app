use std::str::FromStr;

use anchor_lang::prelude::*;
use anchor_lang::solana_program::{
    instruction::{AccountMeta, Instruction},
    program::{invoke, invoke_signed},
    system_instruction,
};
use anchor_spl::{associated_token::AssociatedToken, token::Token};

use crate::{constants::*, error::ErrorCode, state::{MintBuybackV3, MintFeePolicyV3}};
use super::rotate::assert_current_router_authority;

// Devnet pilot assets. The production program cannot inherit these addresses.
#[cfg(not(feature = "configurable-rich-assets"))] const FUNDED_MINT: &str = "C5JFX2W3YtLDmiZeUTcYjfLqXPWmW2GZZC5fbxv7ut64";
#[cfg(not(feature = "configurable-rich-assets"))] const FUNDED_POOL: &str = "EKKUWqwbZKeq4hdth8kdYuHZBtvxDCu3kZahHATbba32";
const PUMP_SWAP: &str = "pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA";
const BUY_EXACT_QUOTE_IN: [u8; 8] = [198, 46, 21, 82, 180, 217, 232, 112];
const INIT_USER_VOLUME: [u8; 8] = [94, 6, 202, 115, 255, 96, 232, 183];
const BUY_ACCOUNTS: usize = 23;
const BUYBACK_CATEGORY: u8 = 6;

#[derive(Accounts)]
#[instruction(buyback_id: [u8; 32])]
pub struct BuybackMintV3<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,
    /// CHECK: Bound to the immutable mint policy; cannot receive vault funds.
    pub creator: UncheckedAccount<'info>,
    pub mint: UncheckedAccount<'info>,
    #[account(seeds = [SEED], bump)]
    pub legacy_router: UncheckedAccount<'info>,
    #[account(mut, seeds = [MINT_POLICY_V3_SEED, mint.key().as_ref()], bump = policy.bump,
        constraint = policy.mint == mint.key() && policy.creator == creator.key()
            @ ErrorCode::InvalidMintFeePolicyV3)]
    pub policy: Account<'info, MintFeePolicyV3>,
    #[account(mut, seeds = [MINT_VAULT_V3_SEED, mint.key().as_ref(), &[BUYBACK_CATEGORY]], bump)]
    pub vault: UncheckedAccount<'info>,
    #[account(mut)]
    pub funded_mint: UncheckedAccount<'info>,
    #[account(mut)]
    pub funded_token_account: UncheckedAccount<'info>,
    #[account(mut)]
    pub quote_token_account: UncheckedAccount<'info>,
    #[account(mut)]
    pub pool: UncheckedAccount<'info>,
    #[account(init, payer = authority, space = 8 + MintBuybackV3::INIT_SPACE,
        seeds = [MINT_BUYBACK_V3_SEED, mint.key().as_ref(), buyback_id.as_ref()], bump)]
    pub receipt: Account<'info, MintBuybackV3>,
    pub base_token_program: UncheckedAccount<'info>,
    pub quote_token_program: Program<'info, Token>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub pump_swap_program: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
    #[account(seeds = [super::buyback_price::PRICE_SIGNER_SEED], bump, has_one = price_signer)]
    pub price_config: Account<'info, crate::instructions::buyback_price::BuybackPriceConfig>,
    #[account(constraint = price_signer.key() != authority.key() @ ErrorCode::InvalidRotationAuthority)]
    pub price_signer: Signer<'info>,
}

fn amount_at(account: &AccountInfo, offset: usize) -> Result<u64> {
    let data = account.try_borrow_data()?;
    let raw: [u8; 8] = data.get(offset..offset + 8)
        .ok_or(ErrorCode::InvalidMintBuybackV3)?.try_into()
        .map_err(|_| ErrorCode::InvalidMintBuybackV3)?;
    Ok(u64::from_le_bytes(raw))
}

fn expected_ata(mint: &Pubkey, owner: &Pubkey, token_program: &Pubkey) -> Pubkey {
    anchor_spl::associated_token::get_associated_token_address_with_program_id(
        owner, mint, token_program)
}

pub(super) fn require_pool_token_account(account: &AccountInfo, mint: Pubkey, owner: Pubkey,
    token_program: Pubkey, allow_uncreated: bool) -> Result<()> {
    require!(token_program == anchor_spl::token::ID || token_program == anchor_spl::token_2022::ID,
        ErrorCode::InvalidMintBuybackV3);
    require!(!account.executable, ErrorCode::InvalidMintBuybackV3);
    // The caller pins the user's canonical ATA before creation. Pool vaults
    // must already exist; only that user ATA can take this bootstrap path.
    if allow_uncreated && account.owner == &System::id() && account.data_is_empty() {
        return Ok(());
    }
    require!(account.owner == &token_program, ErrorCode::InvalidMintBuybackV3);
    let data = account.try_borrow_data()?;
    if token_program == anchor_spl::token::ID {
        require!(data.len() == 165, ErrorCode::InvalidMintBuybackV3);
    }
    let token = anchor_spl::token_interface::TokenAccount::try_deserialize(&mut &data[..])
        .map_err(|_| ErrorCode::InvalidMintBuybackV3)?;
    require!(token.mint == mint && token.owner == owner, ErrorCode::InvalidMintBuybackV3);
    Ok(())
}

// The buy IDL has 23 fixed accounts, including volume accounts at 19/20 and
// fee config/program at 21/22. Optional market accounts follow; the SDK always
// appends its buyback fee recipient and ATA last. Sell has a different layout.
// PumpSwap validates its own volume and fee-config accounts during the CPI.
pub(super) fn require_pump_pool_schema(accounts: &[AccountInfo], base: Pubkey, native: Pubkey, pump: Pubkey) -> Result<()> {
    require!((BUY_ACCOUNTS + 2..=BUY_ACCOUNTS + 4).contains(&accounts.len())
        && accounts[0].owner == &pump, ErrorCode::InvalidMintBuybackV3);
    let pool_data = accounts[0].try_borrow_data()?;
    require!(pool_data.len() >= 245 && pool_data[..8] == [241,154,109,4,17,177,109,188]
        && pool_data[43..75] == base.to_bytes() && pool_data[75..107] == native.to_bytes()
        && pool_data[139..171] == accounts[7].key.to_bytes() && pool_data[171..203] == accounts[8].key.to_bytes()
        && pool_data[243..245] == [0, 0], ErrorCode::InvalidMintBuybackV3);
    let coin_creator = Pubkey::new_from_array(pool_data[211..243].try_into()
        .map_err(|_| ErrorCode::InvalidMintBuybackV3)?);
    let creator_vault = Pubkey::find_program_address(&[b"creator_vault", coin_creator.as_ref()], &pump).0;
    require!(accounts[18].key() == creator_vault, ErrorCode::InvalidMintBuybackV3);
    drop(pool_data);
    let spl = anchor_spl::token::ID;
    let base_program = accounts[11].key();
    require_pool_token_account(&accounts[5], base, accounts[1].key(), base_program, true)?;
    require_pool_token_account(&accounts[7], base, accounts[0].key(), base_program, false)?;
    require_pool_token_account(&accounts[8], native, accounts[0].key(), spl, false)?;
    let pda = |seed: &[u8]| Pubkey::find_program_address(&[seed], &pump).0;
    require!(accounts[2].key() == pda(b"global_config") && accounts[15].key() == pda(b"__event_authority"),
        ErrorCode::InvalidMintBuybackV3);
    for (owner, account) in [(9,10), (18,17), (accounts.len()-2,accounts.len()-1)] {
        let ata = anchor_spl::associated_token::get_associated_token_address_with_program_id(accounts[owner].key, &native, &spl);
        require!(accounts[account].key() == ata && accounts[owner].key() != accounts[1].key(), ErrorCode::InvalidMintBuybackV3);
    }
    Ok(())
}

fn require_pump_accounts(accounts: &[AccountInfo], ctx: &BuybackMintV3) -> Result<()> {
    // PumpSwap's SDK appends two fee accounts and up to two market-specific
    // accounts after the 23 IDL accounts.
    require!(accounts.len() >= BUY_ACCOUNTS + 2
        && accounts.len() <= BUY_ACCOUNTS + 4,
        ErrorCode::InvalidMintBuybackV3);
    let expected = [
        (0, ctx.pool.key()),
        (1, ctx.vault.key()),
        (3, ctx.funded_mint.key()),
        (4, anchor_spl::token::spl_token::native_mint::id()),
        (5, ctx.funded_token_account.key()),
        (6, ctx.quote_token_account.key()),
        (11, ctx.base_token_program.key()),
        (12, ctx.quote_token_program.key()),
        (13, ctx.system_program.key()),
        (14, ctx.associated_token_program.key()),
        (16, ctx.pump_swap_program.key()),
    ];
    for (index, key) in expected {
        require!(accounts[index].key() == key, ErrorCode::InvalidMintBuybackV3);
    }
    require!(accounts[1].is_writable && accounts[5].is_writable
        && accounts[6].is_writable && accounts[20].is_writable,
        ErrorCode::InvalidMintBuybackV3);
    require_pump_pool_schema(accounts, ctx.funded_mint.key(),
        anchor_spl::token::spl_token::native_mint::id(), ctx.pump_swap_program.key())?;
    Ok(())
}

pub fn handler<'info>(ctx: Context<'info, BuybackMintV3<'info>>,
    buyback_id: [u8; 32], spendable_quote_in: u64,
    min_base_amount_out: u64, max_total_debit: u64, _assets_revision: u64) -> Result<()> {
    assert_current_router_authority(&ctx.accounts.legacy_router.to_account_info(),
        &ctx.accounts.authority.key(), ctx.program_id)?;
    require!(spendable_quote_in > 0 && min_base_amount_out > 0
        && max_total_debit >= spendable_quote_in,
        ErrorCode::InvalidAmount);
    #[cfg(feature = "configurable-rich-assets")]
    let (assets, swap_accounts) = super::rich_assets::resolve(ctx.program_id, ctx.remaining_accounts, _assets_revision,
        &ctx.accounts.funded_mint.key(), &ctx.accounts.pool.to_account_info(), &ctx.accounts.base_token_program.key(),
        &ctx.accounts.pump_swap_program.key(), false)?;
    #[cfg(feature = "configurable-rich-assets")]
    let (funded_mint, pool) = (assets.mint, assets.market);
    #[cfg(not(feature = "configurable-rich-assets"))]
    let (funded_mint, pool, swap_accounts) = (
        Pubkey::from_str(FUNDED_MINT).map_err(|_| ErrorCode::InvalidMintBuybackV3)?,
        Pubkey::from_str(FUNDED_POOL).map_err(|_| ErrorCode::InvalidMintBuybackV3)?, ctx.remaining_accounts);
    if ctx.accounts.pump_swap_program.key() == super::buyback_curve_v3::PUMP {
        require!(ctx.accounts.funded_mint.key() == funded_mint, ErrorCode::InvalidMintBuybackV3);
        let source = ctx.accounts.mint.key();
        let category_seed = [6u8]; let bump = [ctx.bumps.vault];
        let signer: &[&[u8]] = &[MINT_VAULT_V3_SEED, source.as_ref(), &category_seed, &bump];
        let remaining = ctx.accounts.policy.paid_lamports[6].checked_sub(ctx.accounts.policy.withdrawn_lamports[6])
            .ok_or(ErrorCode::AmountOverflow)?;
        let (spent, bought) = super::buyback_curve_v3::execute(super::buyback_curve_v3::CurveAccounts {
            authority:ctx.accounts.authority.to_account_info(), vault:ctx.accounts.vault.to_account_info(),
            mint:ctx.accounts.funded_mint.to_account_info(), ata:ctx.accounts.funded_token_account.to_account_info(),
            curve:ctx.accounts.pool.to_account_info(), base:ctx.accounts.base_token_program.to_account_info(),
            associated:ctx.accounts.associated_token_program.to_account_info(), system:ctx.accounts.system_program.to_account_info(),
            pump:ctx.accounts.pump_swap_program.to_account_info(),
        }, swap_accounts, signer, remaining, spendable_quote_in, min_base_amount_out, max_total_debit)?;
        #[cfg(feature = "mainnet-v3-program")]
        super::guard::record_outflow(&ctx.accounts.legacy_router.to_account_info(), spent)?;
        ctx.accounts.policy.withdrawn_lamports[6] = ctx.accounts.policy.withdrawn_lamports[6]
            .checked_add(spent).ok_or(ErrorCode::AmountOverflow)?;
        let receipt = &mut ctx.accounts.receipt;
        receipt.buyback_id = buyback_id; receipt.source_mint = source; receipt.funded_mint = funded_mint;
        receipt.pool = ctx.accounts.pool.key(); receipt.spent_lamports = spent;
        receipt.burned_base_units = bought; receipt.created_at = Clock::get()?.unix_timestamp;

        emit!(MintBuybackV3Event { source_mint:source, buyback_id, spent_lamports:spent, burned_base_units:bought });
        return Ok(());
    }
    let pump = Pubkey::from_str(PUMP_SWAP).map_err(|_| ErrorCode::InvalidMintBuybackV3)?;
    let vault = &ctx.accounts.vault;
    let mint = ctx.accounts.mint.key();
    let base_program = ctx.accounts.base_token_program.key();
    let quote_program = ctx.accounts.quote_token_program.key();
    let native_mint = anchor_spl::token::spl_token::native_mint::id();
    require!(ctx.accounts.funded_mint.key() == funded_mint
        && ctx.accounts.pool.key() == pool && ctx.accounts.pool.owner == &pump
        && ctx.accounts.pump_swap_program.key() == pump
        && ctx.accounts.pump_swap_program.executable
        && (base_program == anchor_spl::token::ID
            || base_program == anchor_spl::token_2022::ID)
        && ctx.accounts.funded_mint.owner == &base_program
        && vault.owner == &System::id() && vault.data_is_empty(),
        ErrorCode::InvalidMintBuybackV3);
    require!(ctx.accounts.funded_token_account.key()
        == expected_ata(&funded_mint, &vault.key(), &base_program)
        && ctx.accounts.quote_token_account.key()
            == expected_ata(&native_mint, &vault.key(), &quote_program),
        ErrorCode::InvalidMintBuybackV3);
    require_pump_accounts(swap_accounts, &ctx.accounts)?;
    let policy = &ctx.accounts.policy;
    let remaining = policy.paid_lamports[6]
        .checked_sub(policy.withdrawn_lamports[6])
        .ok_or(ErrorCode::AmountOverflow)?;
    let reserve = Rent::get()?.minimum_balance(0);
    let before_lamports = vault.lamports();
    require!(remaining >= max_total_debit
        && before_lamports.saturating_sub(reserve) >= max_total_debit,
        ErrorCode::MintWithdrawalBudgetExceededV3);

    let category = [BUYBACK_CATEGORY];
    let bump = [ctx.bumps.vault];
    let signer: &[&[u8]] = &[MINT_VAULT_V3_SEED, mint.as_ref(), &category, &bump];
    let signers: &[&[&[u8]]] = &[signer];
    let ata_program = ctx.accounts.associated_token_program.to_account_info();
    let system = ctx.accounts.system_program.to_account_info();
    let base = ctx.accounts.base_token_program.to_account_info();
    let quote = ctx.accounts.quote_token_program.to_account_info();
    let funded_ata = ctx.accounts.funded_token_account.to_account_info();
    let wsol_ata = ctx.accounts.quote_token_account.to_account_info();
    let funded_mint_info = ctx.accounts.funded_mint.to_account_info();
    let native_mint_info = swap_accounts[4].clone();

    // PumpSwap creates this user-volume PDA with the swap user as payer even
    // when track_volume is false. Create it first with the authority as payer
    // so its persistent rent never consumes category-6 fee funds.
    let volume = swap_accounts[20].clone();
    let (expected_volume, _) = Pubkey::find_program_address(
        &[b"user_volume_accumulator", vault.key().as_ref()], &pump);
    require!(volume.key() == expected_volume, ErrorCode::InvalidMintBuybackV3);
    if volume.data_is_empty() && volume.owner == &System::id() {
        let event = swap_accounts[15].clone();
        let init_volume = Instruction { program_id:pump,
            accounts:vec![
                AccountMeta::new(ctx.accounts.authority.key(), true),
                AccountMeta::new_readonly(vault.key(), false),
                AccountMeta::new(volume.key(), false),
                AccountMeta::new_readonly(system.key(), false),
                AccountMeta::new_readonly(event.key(), false),
                AccountMeta::new_readonly(pump, false),
            ], data:INIT_USER_VOLUME.to_vec() };
        invoke(&init_volume, &[
            ctx.accounts.authority.to_account_info(), vault.to_account_info(),
            volume.clone(), system.clone(), event,
            ctx.accounts.pump_swap_program.to_account_info(),
        ])?;
    }
    require!(volume.owner == &pump && !volume.data_is_empty(),
        ErrorCode::InvalidMintBuybackV3);

    // Both ATAs are controlled by the category vault PDA. The authority fronts
    // temporary WSOL rent, then receives exactly that rent back after close.
    // Unspent quote returns to the vault and never escapes its fee budget.
    let create_base = anchor_spl::associated_token::spl_associated_token_account::instruction::create_associated_token_account_idempotent(
        &ctx.accounts.authority.key(), &vault.key(), &funded_mint, &base_program);
    invoke(&create_base, &[
        ctx.accounts.authority.to_account_info(), funded_ata.clone(), vault.to_account_info(),
        funded_mint_info.clone(), system.clone(), base.clone(), ata_program.clone(),
    ])?;
    require_pool_token_account(&funded_ata, funded_mint, vault.key(), base_program, false)?;
    // Anyone can pre-create/fund this ATA. Preserve donations in the vault and
    // reimburse only the lamports this operator actually supplies for creation.
    let quote_prefund = wsol_ata.lamports();
    let payer_before_quote = ctx.accounts.authority.lamports();
    let create_quote = anchor_spl::associated_token::spl_associated_token_account::instruction::create_associated_token_account_idempotent(
        &ctx.accounts.authority.key(), &vault.key(), &native_mint, &quote_program);
    invoke(&create_quote, &[
        ctx.accounts.authority.to_account_info(), wsol_ata.clone(), vault.to_account_info(),
        native_mint_info, system.clone(), quote.clone(), ata_program,
    ])?;
    require_pool_token_account(&wsol_ata, native_mint, vault.key(), quote_program, false)?;
    let quote_rent = payer_before_quote.checked_sub(ctx.accounts.authority.lamports())
        .ok_or(ErrorCode::InvalidMintBuybackV3)?;
    let base_before = amount_at(&funded_ata, 64)?;
    let supply_before = amount_at(&funded_mint_info, 36)?;
    invoke_signed(&system_instruction::transfer(&vault.key(), &wsol_ata.key(), spendable_quote_in),
        &[vault.to_account_info(), wsol_ata.clone(), system], signers)?;
    let sync = anchor_spl::token::spl_token::instruction::sync_native(&quote_program,
        &wsol_ata.key())?;
    invoke(&sync, &[wsol_ata.clone(), quote.clone()])?;

    let mut data = Vec::with_capacity(25);
    data.extend_from_slice(&BUY_EXACT_QUOTE_IN);
    data.extend_from_slice(&spendable_quote_in.to_le_bytes());
    data.extend_from_slice(&min_base_amount_out.to_le_bytes());
    data.push(0); // PumpSwap OptionBool(false): no vault-funded volume accumulator.
    let metas = swap_accounts.iter().enumerate().map(|(index, account)| {
        if account.is_writable { AccountMeta::new(account.key(), index == 1 || account.is_signer) }
        else { AccountMeta::new_readonly(account.key(), index == 1 || account.is_signer) }
    }).collect();
    invoke_signed(&Instruction { program_id:pump, accounts:metas, data },
        swap_accounts, signers)?;
    let bought = amount_at(&funded_ata, 64)?.checked_sub(base_before)
        .ok_or(ErrorCode::MintBuybackBurnFailedV3)?;
    require!(bought >= min_base_amount_out, ErrorCode::MintBuybackBurnFailedV3);
    let decimals = funded_mint_info.try_borrow_data()?
        .get(44).copied().ok_or(ErrorCode::InvalidMintBuybackV3)?;
    let burn = anchor_spl::token_2022::spl_token_2022::instruction::burn_checked(
        &base_program, &funded_ata.key(), &funded_mint, &vault.key(), &[], bought, decimals)?;
    invoke_signed(&burn, &[
        funded_ata.clone(), funded_mint_info.clone(), vault.to_account_info(), base,
    ], signers)?;
    require!(amount_at(&funded_ata, 64)? == base_before
        && supply_before.checked_sub(amount_at(&funded_mint_info, 36)?) == Some(bought),
        ErrorCode::MintBuybackBurnFailedV3);
    let close = anchor_spl::token::spl_token::instruction::close_account(
        &quote_program, &wsol_ata.key(), &vault.key(), &vault.key(), &[])?;
    invoke_signed(&close, &[
        wsol_ata, vault.to_account_info(), vault.to_account_info(), quote,
    ], signers)?;
    invoke_signed(&system_instruction::transfer(&vault.key(),
        &ctx.accounts.authority.key(), quote_rent), &[
        vault.to_account_info(), ctx.accounts.authority.to_account_info(),
        ctx.accounts.system_program.to_account_info(),
    ], signers)?;
    let spent = before_lamports.checked_add(quote_prefund).and_then(|before| before.checked_sub(vault.lamports()))
        .ok_or(ErrorCode::InvalidMintBuybackV3)?;
    require!(spent > 0 && spent <= max_total_debit,
        ErrorCode::InvalidMintBuybackV3);
    #[cfg(feature = "mainnet-v3-program")]
    super::guard::record_outflow(&ctx.accounts.legacy_router.to_account_info(), spent)?;
    let policy = &mut ctx.accounts.policy;
    policy.withdrawn_lamports[6] = policy.withdrawn_lamports[6]
        .checked_add(spent).ok_or(ErrorCode::AmountOverflow)?;
    require!(policy.withdrawn_lamports[6] <= policy.paid_lamports[6],
        ErrorCode::MintWithdrawalBudgetExceededV3);
    let receipt = &mut ctx.accounts.receipt;
    receipt.buyback_id = buyback_id;
    receipt.source_mint = mint;
    receipt.funded_mint = funded_mint;
    receipt.pool = pool;
    receipt.spent_lamports = spent;
    receipt.burned_base_units = bought;
    receipt.created_at = Clock::get()?.unix_timestamp;
    emit!(MintBuybackV3Event { source_mint:mint, buyback_id,
        spent_lamports:spent, burned_base_units:bought });
    Ok(())
}

#[event]
pub struct MintBuybackV3Event {
    pub source_mint: Pubkey,
    pub buyback_id: [u8; 32],
    pub spent_lamports: u64,
    pub burned_base_units: u64,
}

#[cfg(test)]
mod pump_pool_schema_tests {
    use super::*;

    fn info(key: Pubkey, owner: Pubkey, data: Vec<u8>) -> AccountInfo<'static> {
        AccountInfo::new(Box::leak(Box::new(key)), false, true,
            Box::leak(Box::new(10_000_000)), Box::leak(data.into_boxed_slice()),
            Box::leak(Box::new(owner)), false)
    }

    // Builds a minimal, otherwise-valid 25-account PumpSwap buy account
    // list so a single index can be corrupted per test, isolating exactly
    // which check catches it.
    fn valid_accounts(base: Pubkey, native: Pubkey, pump: Pubkey) -> Vec<AccountInfo<'static>> {
        let spl = anchor_spl::token::ID;
        let pool_key = Pubkey::new_unique();
        let vault_key = Pubkey::new_unique();
        let base_token_account = Pubkey::new_unique();
        let pool_base_account = Pubkey::new_unique();
        let pool_quote_account = Pubkey::new_unique();
        let fee_1 = Pubkey::new_unique();
        let fee_2 = Pubkey::find_program_address(&[b"creator_vault", Pubkey::default().as_ref()], &pump).0;
        let fee_3 = Pubkey::new_unique();
        let ata = |owner: &Pubkey| anchor_spl::associated_token::get_associated_token_address_with_program_id(owner, &native, &spl);
        let mut pool_data = vec![0u8; 245];
        pool_data[..8].copy_from_slice(&[241,154,109,4,17,177,109,188]);
        pool_data[43..75].copy_from_slice(&base.to_bytes());
        pool_data[75..107].copy_from_slice(&native.to_bytes());
        pool_data[139..171].copy_from_slice(&pool_base_account.to_bytes());
        pool_data[171..203].copy_from_slice(&pool_quote_account.to_bytes());
        let spl_account = |mint: Pubkey, owner: Pubkey| { let mut data = vec![0u8; 165]; data[..32].copy_from_slice(&mint.to_bytes()); data[32..64].copy_from_slice(&owner.to_bytes()); data[108] = 1; data };
        let global_config = Pubkey::find_program_address(&[b"global_config"], &pump).0;
        let event_authority = Pubkey::find_program_address(&[b"__event_authority"], &pump).0;
        let mut accounts: Vec<_> = (0..25).map(|_| info(Pubkey::new_unique(), System::id(), vec![])).collect();
        accounts[0] = info(pool_key, pump, pool_data);
        accounts[1] = info(vault_key, System::id(), vec![]);
        accounts[2] = info(global_config, pump, vec![]);
        accounts[5] = info(base_token_account, spl, spl_account(base, vault_key));
        accounts[7] = info(pool_base_account, spl, spl_account(base, pool_key));
        accounts[8] = info(pool_quote_account, spl, spl_account(native, pool_key));
        accounts[9] = info(fee_1, System::id(), vec![]);
        accounts[10] = info(ata(&fee_1), spl, vec![]);
        accounts[11] = info(spl, System::id(), vec![]);
        accounts[15] = info(event_authority, pump, vec![]);
        accounts[18] = info(fee_2, System::id(), vec![]);
        accounts[17] = info(ata(&fee_2), spl, vec![]);
        accounts[23] = info(fee_3, System::id(), vec![]);
        accounts[24] = info(ata(&fee_3), spl, vec![]);
        accounts
    }

    #[test]
    fn a_correctly_constructed_account_list_passes() {
        let base = Pubkey::new_unique(); let native = Pubkey::new_unique(); let pump = Pubkey::new_unique();
        let accounts = valid_accounts(base, native, pump);
        require_pump_pool_schema(&accounts, base, native, pump).expect("valid schema should pass");
    }

    #[test]
    fn buyback_fee_pair_stays_last_after_optional_market_accounts() {
        let base = Pubkey::new_unique(); let native = Pubkey::new_unique(); let pump = Pubkey::new_unique();
        let mut accounts = valid_accounts(base, native, pump);
        for _ in 0..2 {
            accounts.insert(23, info(Pubkey::new_unique(), System::id(), vec![]));
            require_pump_pool_schema(&accounts, base, native, pump).expect("optional market meta precedes fee pair");
        }
        let last = accounts.len()-1;
        accounts[last] = info(Pubkey::new_unique(), anchor_spl::token::ID, vec![]);
        require_pump_pool_schema(&accounts, base, native, pump).expect_err("last fee ATA must be canonical");
        require_pump_pool_schema(&accounts[..23], base, native, pump).expect_err("buy cannot use sell-sized tail");
    }

    #[test]
    fn nonzero_pool_creator_uses_its_exact_pump_creator_vault() {
        let base = Pubkey::new_unique(); let native = Pubkey::new_unique(); let pump = Pubkey::new_unique();
        let mut accounts = valid_accounts(base, native, pump);
        let creator = Pubkey::new_unique();
        accounts[0].try_borrow_mut_data().unwrap()[211..243].copy_from_slice(creator.as_ref());
        let creator_vault = Pubkey::find_program_address(&[b"creator_vault", creator.as_ref()], &pump).0;
        accounts[18] = info(creator_vault, System::id(), vec![]);
        let ata = expected_ata(&native, &creator_vault, &anchor_spl::token::ID);
        accounts[17] = info(ata, anchor_spl::token::ID, vec![]);
        require_pump_pool_schema(&accounts, base, native, pump).expect("configured creator-fee pool is supported");
        accounts[18] = info(Pubkey::new_unique(), System::id(), vec![]);
        require_pump_pool_schema(&accounts, base, native, pump).expect_err("creator vault cannot be substituted");
    }

    #[test]
    fn token_2022_base_vaults_keep_their_owner_and_extension_layout() {
        let base = Pubkey::new_unique(); let native = Pubkey::new_unique(); let pump = Pubkey::new_unique();
        let mut accounts = valid_accounts(base, native, pump);
        let token_program = anchor_spl::token_2022::ID;
        accounts[11] = info(token_program, System::id(), vec![]);
        for index in [5, 7] {
            let mut data = accounts[index].try_borrow_data().unwrap().to_vec();
            data.resize(170, 0); data[165] = 2;
            let extension = anchor_spl::token_2022::spl_token_2022::extension::ExtensionType::ImmutableOwner as u16;
            data[166..168].copy_from_slice(&extension.to_le_bytes());
            accounts[index] = info(accounts[index].key(), token_program, data);
        }
        require_pump_pool_schema(&accounts, base, native, pump).expect("Token-2022 base accounts are supported");
        accounts[7].owner = Box::leak(Box::new(anchor_spl::token::ID));
        require_pump_pool_schema(&accounts, base, native, pump).expect_err("base owner must match its token program");
    }

    #[test]
    fn absent_user_base_ata_can_be_created_but_pool_vault_cannot_be_missing() {
        let base = Pubkey::new_unique(); let native = Pubkey::new_unique(); let pump = Pubkey::new_unique();
        let mut accounts = valid_accounts(base, native, pump);
        accounts[5] = info(accounts[5].key(), System::id(), vec![]);
        require_pump_pool_schema(&accounts, base, native, pump).expect("canonical user ATA is created after validation");
        accounts[7] = info(accounts[7].key(), System::id(), vec![]);
        require_pump_pool_schema(&accounts, base, native, pump).expect_err("pool vault must already exist");
    }

    #[test]
    fn existing_user_accounts_must_have_valid_layout_mint_owner_and_token_program() {
        let base = Pubkey::new_unique(); let owner = Pubkey::new_unique(); let spl = anchor_spl::token::ID;
        let mut data = vec![0u8; 165]; data[..32].copy_from_slice(&base.to_bytes());
        data[32..64].copy_from_slice(&owner.to_bytes()); data[108] = 1;
        require_pool_token_account(&info(Pubkey::new_unique(), spl, data.clone()), base, owner, spl, false).unwrap();
        require_pool_token_account(&info(Pubkey::new_unique(), spl, data.clone()), Pubkey::new_unique(), owner, spl, false).expect_err("wrong mint");
        require_pool_token_account(&info(Pubkey::new_unique(), spl, data.clone()), base, Pubkey::new_unique(), spl, false).expect_err("wrong custody");
        data.push(0);
        require_pool_token_account(&info(Pubkey::new_unique(), spl, data), base, owner, spl, false).expect_err("malformed classic layout");
        require_pool_token_account(&info(Pubkey::new_unique(), System::id(), vec![]), base, owner, spl, false).expect_err("postcreation account cannot be absent");
    }

    #[test]
    fn a_substituted_global_config_at_index_2_is_rejected() {
        let base = Pubkey::new_unique(); let native = Pubkey::new_unique(); let pump = Pubkey::new_unique();
        let mut accounts = valid_accounts(base, native, pump);
        accounts[2] = info(Pubkey::new_unique(), pump, vec![]);
        require_pump_pool_schema(&accounts, base, native, pump).expect_err("substituted global_config must be rejected");
    }

    #[test]
    fn a_substituted_pool_base_token_account_at_index_7_is_rejected() {
        let base = Pubkey::new_unique(); let native = Pubkey::new_unique(); let pump = Pubkey::new_unique();
        let mut accounts = valid_accounts(base, native, pump);
        accounts[7] = info(Pubkey::new_unique(), anchor_spl::token::ID, vec![0u8; 165]);
        require_pump_pool_schema(&accounts, base, native, pump).expect_err("substituted pool base token account must be rejected");
    }

    #[test]
    fn a_substituted_fee_recipient_ata_at_index_10_is_rejected() {
        let base = Pubkey::new_unique(); let native = Pubkey::new_unique(); let pump = Pubkey::new_unique();
        let mut accounts = valid_accounts(base, native, pump);
        accounts[10] = info(Pubkey::new_unique(), anchor_spl::token::ID, vec![]);
        require_pump_pool_schema(&accounts, base, native, pump).expect_err("substituted fee-recipient ATA must be rejected");
    }

    #[test]
    fn a_substituted_event_authority_at_index_15_is_rejected() {
        let base = Pubkey::new_unique(); let native = Pubkey::new_unique(); let pump = Pubkey::new_unique();
        let mut accounts = valid_accounts(base, native, pump);
        accounts[15] = info(Pubkey::new_unique(), pump, vec![]);
        require_pump_pool_schema(&accounts, base, native, pump).expect_err("substituted event authority must be rejected");
    }

    // The global volume accumulator is validated by PumpSwap's buy CPI;
    // this pool/custody schema must not confuse it with a fee recipient.
    #[test]
    fn global_volume_account_is_left_to_pump_swap_cpi_validation() {
        let base = Pubkey::new_unique(); let native = Pubkey::new_unique(); let pump = Pubkey::new_unique();
        let mut accounts = valid_accounts(base, native, pump);
        accounts[19] = info(Pubkey::new_unique(), System::id(), vec![]);
        require_pump_pool_schema(&accounts, base, native, pump).expect("index 19 is not pinned by this check");
    }
}
