use std::str::FromStr;

use anchor_lang::prelude::*;
use anchor_lang::solana_program::{
    instruction::{AccountMeta, Instruction},
    program::{invoke, invoke_signed},
    system_instruction,
};
use anchor_spl::associated_token::AssociatedToken;

use crate::{constants::*, error::ErrorCode,
    state::{MintAgencyPolicyV3, MintSolCreditV3, MintTokenConversionV3, MintTokenLedgerV3}};
use super::agency_policy_v3::AGENCY_POLICY_SEED;
use super::rotate::assert_current_router_authority;

// A coin paired with a token settles its fees in that token. Its Daily bonus
// (5), buyback (6), and AI-agency (7) budgets are spent by the SOL flows, so the router converts
// them to SOL through one pinned PumpSwap WSOL/<paired token> pool. The SOL
// lands in the same category's SOL vault and is credited to that category's
// SOL budget; the credit is recorded so later SOL settlements stay consistent.
const PUMP_SWAP: &str = "pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA";
const BUY_EXACT_QUOTE_IN: [u8; 8] = [198, 46, 21, 82, 180, 217, 232, 112];
const SELL_EXACT_BASE_IN: [u8; 8] = [51, 230, 133, 164, 1, 127, 131, 173];
const SELL_WRITABLE: [usize; 9] = [0, 1, 5, 6, 7, 8, 10, 17, 22];
const INIT_USER_VOLUME: [u8; 8] = [94, 6, 202, 115, 255, 96, 232, 183];
const BUY_ACCOUNTS: usize = 23;

// (paired token, WSOL-base / paired-token-quote PumpSwap pool). Devnet pins the
// QA USDC pool; Mainnet pools must pass review before they are added.
#[cfg(not(feature = "mainnet-v3-program"))]
const CONVERSION_POOLS: [(&str, &str); 1] = [
    ("4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU", "BT8wc5m9pkTQ1wwVYTzsqrBwSYWxuPEQ4t8ZwHcwd7SR"),
];
#[cfg(feature = "mainnet-v3-program")]
include!(concat!(env!("OUT_DIR"), "/mainnet_conversion.rs"));

#[derive(Accounts)]
#[instruction(conversion_id: [u8; 32], category: u8)]
pub struct ConvertTokenBudgetV3<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,
    pub mint: UncheckedAccount<'info>,
    pub quote_mint: UncheckedAccount<'info>,
    #[account(seeds = [SEED], bump)]
    pub legacy_router: UncheckedAccount<'info>,
    #[account(mut, seeds = [AGENCY_POLICY_SEED, mint.key().as_ref()], bump = policy.bump,
        constraint = policy.mint == mint.key() @ ErrorCode::InvalidAgencyPolicyV3)]
    pub policy: Account<'info, MintAgencyPolicyV3>,
    #[account(mut, seeds = [MINT_TOKEN_LEDGER_V3_SEED, mint.key().as_ref(), quote_mint.key().as_ref()], bump = ledger.bump,
        constraint = ledger.mint == mint.key() && ledger.quote_mint == quote_mint.key() @ ErrorCode::InvalidMintFeePolicyV3)]
    pub ledger: Account<'info, MintTokenLedgerV3>,
    /// CHECK: The category's SOL vault PDA; it is the PumpSwap swap user.
    #[account(mut, seeds = [MINT_VAULT_V3_SEED, mint.key().as_ref(), &[category]], bump)]
    pub vault: UncheckedAccount<'info>,
    /// CHECK: The vault's paired-token associated account (verified in the handler).
    #[account(mut)]
    pub vault_token: UncheckedAccount<'info>,
    /// CHECK: The vault's temporary WSOL associated account (verified in the handler).
    #[account(mut)]
    pub wsol_token: UncheckedAccount<'info>,
    #[account(init_if_needed, payer = authority, space = 8 + MintSolCreditV3::INIT_SPACE,
        seeds = [MINT_SOL_CREDIT_V3_SEED, mint.key().as_ref()], bump)]
    pub credit: Account<'info, MintSolCreditV3>,
    #[account(init, payer = authority, space = 8 + MintTokenConversionV3::INIT_SPACE,
        seeds = [MINT_TOKEN_CONVERSION_V3_SEED, mint.key().as_ref(), conversion_id.as_ref()], bump)]
    pub receipt: Account<'info, MintTokenConversionV3>,
    /// CHECK: SPL Token (WSOL's program).
    pub token_program: UncheckedAccount<'info>,
    /// CHECK: The paired token's program (SPL Token or Token-2022).
    pub quote_token_program: UncheckedAccount<'info>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    /// CHECK: Pinned PumpSwap program.
    pub pump_swap_program: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

fn amount_at(account: &AccountInfo, offset: usize) -> Result<u64> {
    let data = account.try_borrow_data()?;
    let raw: [u8; 8] = data.get(offset..offset + 8).ok_or(ErrorCode::InvalidMintBuybackV3)?
        .try_into().map_err(|_| ErrorCode::InvalidMintBuybackV3)?;
    Ok(u64::from_le_bytes(raw))
}

fn pinned_pool(quote: &Pubkey) -> Result<Pubkey> {
    for (mint, pool) in CONVERSION_POOLS.iter() {
        if Pubkey::from_str(mint).map_err(|_| ErrorCode::InvalidMintBuybackV3)? == *quote {
            return Pubkey::from_str(pool).map_err(|_| ErrorCode::InvalidMintBuybackV3.into());
        }
    }
    err!(ErrorCode::InvalidMintBuybackV3)
}

// This reviewed pair uses classic SPL USDC as base and WSOL as quote.
#[cfg(feature = "mainnet-v3-program")]
fn is_reviewed_sell(quote: Pubkey, pool: Pubkey) -> Result<bool> {
    Ok(quote == Pubkey::from_str("EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v").map_err(|_| ErrorCode::InvalidMintBuybackV3)?
        && pool == Pubkey::from_str("Gf7sXMoP8iRw4iiXmJ1nq4vxcRycbGXy5RL8a8LnTd3v").map_err(|_| ErrorCode::InvalidMintBuybackV3)?)
}

fn validate_swap_token_account(account: &AccountInfo, mint: Pubkey, authority: Pubkey,
    token_program: Pubkey, allow_absent_native: bool) -> Result<()> {
    require!(!account.executable, ErrorCode::InvalidMintBuybackV3);
    let native = anchor_spl::token::spl_token::native_mint::id();
    if allow_absent_native && mint == native && token_program == anchor_spl::token::ID
        && account.owner == &System::id() && account.data_is_empty() {
        // The handler creates this exact temporary WSOL ATA before the swap.
        // A prefunded System account is valid; a different address is not.
        let expected = anchor_spl::associated_token::get_associated_token_address_with_program_id(
            &authority, &mint, &token_program);
        require!(account.key() == expected, ErrorCode::InvalidMintBuybackV3);
        return Ok(());
    }
    require!(account.owner == &token_program
        && (token_program == anchor_spl::token::ID || token_program == anchor_spl::token_2022::ID),
        ErrorCode::InvalidMintBuybackV3);
    let data = account.try_borrow_data()?;
    // Classic SPL accounts have no extension area. The interface decoder
    // validates initialized base/extended Token-2022 accounts as appropriate.
    if token_program == anchor_spl::token::ID {
        require!(data.len() == 165, ErrorCode::InvalidMintBuybackV3);
    }
    let token = anchor_spl::token_interface::TokenAccount::try_deserialize(&mut &data[..])
        .map_err(|_| ErrorCode::InvalidMintBuybackV3)?;
    require!(token.mint == mint && token.owner == authority, ErrorCode::InvalidMintBuybackV3);
    Ok(())
}

fn validate_pump_pool_schema(accounts: &[AccountInfo], base: Pubkey, quote: Pubkey,
    base_program: Pubkey, quote_program: Pubkey, pump: Pubkey) -> Result<()> {
    let native = anchor_spl::token::spl_token::native_mint::id();
    let valid_count = if base == native && quote != native {
        (BUY_ACCOUNTS + 2..=BUY_ACCOUNTS + 4).contains(&accounts.len())
    } else if quote == native && base != native {
        accounts.len() == 23
    } else { false };
    require!(valid_count && accounts[0].owner == &pump,
        ErrorCode::InvalidMintBuybackV3);
    let pool = accounts[0].try_borrow_data()?;
    require!(pool.len() >= 245 && pool[..8] == [241,154,109,4,17,177,109,188]
        && pool[43..75] == base.to_bytes() && pool[75..107] == quote.to_bytes()
        && pool[139..171] == accounts[7].key.to_bytes() && pool[171..203] == accounts[8].key.to_bytes()
        && pool[243..245] == [0, 0], ErrorCode::InvalidMintBuybackV3);
    let coin_creator = Pubkey::new_from_array(pool[211..243].try_into()
        .map_err(|_| ErrorCode::InvalidMintBuybackV3)?);
    drop(pool);
    let creator_authority = Pubkey::find_program_address(
        &[b"creator_vault", coin_creator.as_ref()], &pump).0;
    require!(accounts[18].key() == creator_authority, ErrorCode::InvalidMintBuybackV3);
    require!(accounts[11].key() == base_program && accounts[12].key() == quote_program,
        ErrorCode::InvalidMintBuybackV3);
    for (index, mint, owner, program, user_account) in [
        (5, base, accounts[1].key(), base_program, true),
        (6, quote, accounts[1].key(), quote_program, true),
        (7, base, accounts[0].key(), base_program, false),
        (8, quote, accounts[0].key(), quote_program, false),
    ] {
        validate_swap_token_account(&accounts[index], mint, owner, program, user_account)?;
    }
    let pda = |seed: &[u8]| Pubkey::find_program_address(&[seed], &pump).0;
    require!(accounts[2].key() == pda(b"global_config") && accounts[15].key() == pda(b"__event_authority"),
        ErrorCode::InvalidMintBuybackV3);
    // Buy has 23 fixed metas (including fee config/program at 21/22),
    // followed by optional market accounts and the final buyback recipient
    // pair. Sell's fixed prefix is shorter, so that same pair is at 21/22.
    // PumpSwap checks recipient membership in its current fee configuration.
    let buyback_owner = accounts.len() - 2;
    for (owner, account) in [(9,10), (18,17), (buyback_owner,buyback_owner + 1)] {
        let ata = anchor_spl::associated_token::get_associated_token_address_with_program_id(accounts[owner].key, &quote, &quote_program);
        require!(accounts[account].key() == ata && accounts[owner].key() != accounts[1].key(), ErrorCode::InvalidMintBuybackV3);
    }
    Ok(())
}

/// SOL credited to each category by token conversions; zero when the coin has
/// none. Settlements of a coin with conversions pass its credit record as the
/// ninth remaining account.
pub fn read_credit(program_id: &Pubkey, mint: &Pubkey, account: Option<&AccountInfo>) -> Result<[u64; 8]> {
    let Some(info) = account else { return Ok([0; 8]); };
    let (expected, bump) = Pubkey::find_program_address(&[MINT_SOL_CREDIT_V3_SEED, mint.as_ref()], program_id);
    require!(info.key() == expected && info.owner == program_id, ErrorCode::InvalidAgencyPolicyV3);
    let record = MintSolCreditV3::try_deserialize(&mut &info.try_borrow_data()?[..])?;
    require!(record.mint == *mint && record.bump == bump, ErrorCode::InvalidAgencyPolicyV3);
    Ok(record.credited)
}

fn assert_credit_folded(policy: &MintAgencyPolicyV3, credit: &MintSolCreditV3, mint: Pubkey) -> Result<()> {
    require!((credit.mint == Pubkey::default() || credit.mint == mint)
        && policy.credit_base == credit.credited
        && policy.paid_lamports.iter().zip(policy.credit_base).all(|(paid, base)| *paid >= base),
        ErrorCode::InvalidAgencyPolicyV3);
    Ok(())
}

pub fn handler<'info>(ctx: Context<'info, ConvertTokenBudgetV3<'info>>, conversion_id: [u8; 32], category: u8,
    amount_in: u64, min_sol_out: u64) -> Result<()> {
    assert_current_router_authority(&ctx.accounts.legacy_router.to_account_info(), &ctx.accounts.authority.key(), ctx.program_id)?;
    require!((5..=7).contains(&category), ErrorCode::InvalidMintWithdrawalV3);
    require!(amount_in > 0 && min_sol_out > 0, ErrorCode::InvalidAmount);
    let mint = ctx.accounts.mint.key();
    let quote = ctx.accounts.quote_mint.key();
    let pump = Pubkey::from_str(PUMP_SWAP).map_err(|_| ErrorCode::InvalidMintBuybackV3)?;
    let pool = pinned_pool(&quote)?;
    let native = anchor_spl::token::spl_token::native_mint::id();
    let token_program = ctx.accounts.token_program.key();
    let quote_program = ctx.accounts.quote_token_program.key();
    let vault = &ctx.accounts.vault;
    require!(token_program == anchor_spl::token::ID
        && (quote_program == anchor_spl::token::ID || quote_program == anchor_spl::token_2022::ID)
        && ctx.accounts.quote_mint.owner == &quote_program
        && ctx.accounts.pump_swap_program.key() == pump && ctx.accounts.pump_swap_program.executable
        && vault.owner == &System::id() && vault.data_is_empty(), ErrorCode::InvalidMintBuybackV3);
    let ata = |owner: &Pubkey, mint: &Pubkey, program: &Pubkey|
        anchor_spl::associated_token::get_associated_token_address_with_program_id(owner, mint, program);
    require!(ctx.accounts.vault_token.key() == ata(&vault.key(), &quote, &quote_program)
        && ctx.accounts.wsol_token.key() == ata(&vault.key(), &native, &token_program), ErrorCode::InvalidMintBuybackV3);
    #[cfg(feature = "mainnet-v3-program")] let remaining = super::guard::split_price_signer(ctx.program_id, ctx.remaining_accounts, &ctx.accounts.authority.key())?; #[cfg(not(feature = "mainnet-v3-program"))] let remaining = ctx.remaining_accounts;
    #[cfg(feature = "mainnet-v3-program")]
    let sell = is_reviewed_sell(quote, pool)?;
    #[cfg(not(feature = "mainnet-v3-program"))]
    let sell = false;
    let (base, dex_quote, user_base, user_quote, base_program, dex_quote_program) = if sell {
        require!(remaining.len() == 23 && quote_program == token_program, ErrorCode::InvalidMintBuybackV3);
        (quote, native, ctx.accounts.vault_token.key(), ctx.accounts.wsol_token.key(), quote_program, token_program)
    } else {
        require!((BUY_ACCOUNTS + 2..=BUY_ACCOUNTS + 4).contains(&remaining.len()), ErrorCode::InvalidMintBuybackV3);
        (native, quote, ctx.accounts.wsol_token.key(), ctx.accounts.vault_token.key(), token_program, quote_program)
    };
    for (index, key) in [(0, pool), (1, vault.key()), (3, base), (4, dex_quote), (5, user_base),
        (6, user_quote), (11, base_program), (12, dex_quote_program), (13, ctx.accounts.system_program.key()),
        (14, ctx.accounts.associated_token_program.key()), (16, pump)] {
        require!(remaining[index].key() == key, ErrorCode::InvalidMintBuybackV3);
    }
    require!(remaining[0].owner == &pump && remaining[1].is_writable && remaining[5].is_writable
        && remaining[6].is_writable, ErrorCode::InvalidMintBuybackV3);
    // Sell pools have paired-token base / WSOL quote; buy pools have WSOL
    // base / paired-token quote. Validate the same fixed schema using the
    // actual orientation and token programs already bound to the metas.
    validate_pump_pool_schema(remaining, base, dex_quote, base_program, dex_quote_program, pump)?;
    if !sell {
        require!(remaining[20].is_writable, ErrorCode::InvalidMintBuybackV3);
    }

    // Budget: the category's settled paired-token fees not yet spent.
    // Reject an already inconsistent credit history before rent, ATA or venue
    // CPIs; repeat the same check before committing the new credit below.
    assert_credit_folded(&ctx.accounts.policy, &ctx.accounts.credit, mint)?;
    let index = usize::from(category);
    let budget = ctx.accounts.ledger.paid[index].checked_sub(ctx.accounts.ledger.withdrawn[index]).ok_or(ErrorCode::AmountOverflow)?;
    let token_before = amount_at(&ctx.accounts.vault_token, 64)?;
    require!(amount_in <= budget && amount_in <= token_before, ErrorCode::MintWithdrawalBudgetExceededV3);

    let system = ctx.accounts.system_program.to_account_info();
    let authority = ctx.accounts.authority.to_account_info();
    // The SOL vault keeps its rent reserve outside the spendable budget, as
    // SOL settlements do; the authority funds it if the vault is new.
    let reserve = Rent::get()?.minimum_balance(0);
    if vault.lamports() < reserve {
        invoke(&system_instruction::transfer(&authority.key(), &vault.key(), reserve - vault.lamports()),
            &[authority.clone(), vault.to_account_info(), system.clone()])?;
    }
    let category_seed = [category];
    let bump = [ctx.bumps.vault];
    let signer: &[&[u8]] = &[MINT_VAULT_V3_SEED, mint.as_ref(), &category_seed, &bump];
    let signers: &[&[&[u8]]] = &[signer];

    // PumpSwap's per-user volume record is paid by the authority, never the budget.
    if !sell {
        let volume = remaining[20].clone();
        let (expected_volume, _) = Pubkey::find_program_address(&[b"user_volume_accumulator", vault.key().as_ref()], &pump);
        require!(volume.key() == expected_volume, ErrorCode::InvalidMintBuybackV3);
        if volume.data_is_empty() && volume.owner == &System::id() {
            let event = remaining[15].clone();
            invoke(&Instruction { program_id:pump, accounts:vec![
                AccountMeta::new(authority.key(), true), AccountMeta::new_readonly(vault.key(), false),
                AccountMeta::new(volume.key(), false), AccountMeta::new_readonly(system.key(), false),
                AccountMeta::new_readonly(event.key(), false), AccountMeta::new_readonly(pump, false),
            ], data:INIT_USER_VOLUME.to_vec() }, &[authority.clone(), vault.to_account_info(), volume.clone(), system.clone(), event,
                ctx.accounts.pump_swap_program.to_account_info()])?;
        }
        require!(volume.owner == &pump && !volume.data_is_empty(), ErrorCode::InvalidMintBuybackV3);
    }

    // Temporary WSOL account controlled by the vault; the authority fronts its
    // rent and receives exactly that rent back after the close.
    let wsol = ctx.accounts.wsol_token.to_account_info();
    let quote_prefund = wsol.lamports();
    let payer_before_quote = authority.lamports();
    invoke(&anchor_spl::associated_token::spl_associated_token_account::instruction::create_associated_token_account_idempotent(
        &authority.key(), &vault.key(), &native, &token_program), &[authority.clone(), wsol.clone(), vault.to_account_info(),
        remaining[if sell { 4 } else { 3 }].clone(), system.clone(), ctx.accounts.token_program.to_account_info(),
        ctx.accounts.associated_token_program.to_account_info()])?;
    let wsol_rent = payer_before_quote.checked_sub(authority.lamports())
        .ok_or(ErrorCode::InvalidMintBuybackV3)?;
    validate_swap_token_account(&wsol, native, vault.key(), token_program, false)?;
    let wsol_before = amount_at(&wsol, 64)?;
    let lamports_before = vault.lamports();

    let mut data = Vec::with_capacity(25);
    data.extend_from_slice(if sell { &SELL_EXACT_BASE_IN } else { &BUY_EXACT_QUOTE_IN });
    data.extend_from_slice(&amount_in.to_le_bytes());
    data.extend_from_slice(&min_sol_out.to_le_bytes());
    if !sell { data.push(0); } // OptionBool(false): no volume tracking.
    let metas = remaining.iter().enumerate().map(|(i, account)| {
        let writable = if sell { SELL_WRITABLE.contains(&i) } else { account.is_writable };
        let signer = i == 1 || (!sell && account.is_signer);
        if writable { AccountMeta::new(account.key(), signer) } else { AccountMeta::new_readonly(account.key(), signer) }
    }).collect();
    invoke_signed(&Instruction { program_id:pump, accounts:metas, data }, remaining, signers)?;
    let bought = amount_at(&wsol, 64)?.checked_sub(wsol_before)
        .ok_or(ErrorCode::InvalidMintBuybackV3)?;
    require!(bought >= min_sol_out, ErrorCode::MintBuybackBurnFailedV3);
    invoke_signed(&anchor_spl::token::spl_token::instruction::close_account(&token_program, &wsol.key(), &vault.key(), &vault.key(), &[])?,
        &[wsol, vault.to_account_info(), vault.to_account_info(), ctx.accounts.token_program.to_account_info()], signers)?;
    invoke_signed(&system_instruction::transfer(&vault.key(), &authority.key(), wsol_rent),
        &[vault.to_account_info(), authority, system], signers)?;

    let spent = token_before.checked_sub(amount_at(&ctx.accounts.vault_token, 64)?).ok_or(ErrorCode::InvalidMintBuybackV3)?;
    let received = vault.lamports().checked_sub(lamports_before)
        .and_then(|delta| delta.checked_sub(quote_prefund))
        .ok_or(ErrorCode::InvalidMintBuybackV3)?;
    require!(spent > 0 && spent <= amount_in && received == bought, ErrorCode::InvalidMintBuybackV3);

    if sell { require!(spent == amount_in, ErrorCode::InvalidMintBuybackV3); }

    let ledger = &mut ctx.accounts.ledger;
    ledger.withdrawn[index] = ledger.withdrawn[index].checked_add(spent).ok_or(ErrorCode::AmountOverflow)?;
    require!(ledger.withdrawn[index] <= ledger.paid[index], ErrorCode::MintWithdrawalBudgetExceededV3);
    let policy = &mut ctx.accounts.policy;
    let credit = &mut ctx.accounts.credit;
    // Conversions have already deposited this SOL in the category vault. Paid
    // budget and its folded-credit base must advance together, so a later
    // native SOL collection cannot transfer or count the same credit again.
    // An older inconsistent history needs explicit reconciliation, not rebasing.
    assert_credit_folded(policy, credit, mint)?;
    let credited = credit.credited[index].checked_add(received).ok_or(ErrorCode::AmountOverflow)?;
    policy.paid_lamports[index] = policy.paid_lamports[index].checked_add(received).ok_or(ErrorCode::AmountOverflow)?;
    policy.credit_base[index] = credited;
    credit.mint = mint; credit.bump = ctx.bumps.credit;
    credit.credited[index] = credited;
    let receipt = &mut ctx.accounts.receipt;
    receipt.conversion_id = conversion_id; receipt.mint = mint; receipt.quote_mint = quote; receipt.pool = pool;
    receipt.category = category; receipt.spent_quote = spent; receipt.received_lamports = received;
    receipt.created_at = Clock::get()?.unix_timestamp;
    emit!(MintTokenConversionV3Event { mint, quote_mint:quote, conversion_id, category, spent_quote:spent, received_lamports:received });
    Ok(())
}

#[event]
pub struct MintTokenConversionV3Event {
    pub mint: Pubkey,
    pub quote_mint: Pubkey,
    pub conversion_id: [u8; 32],
    pub category: u8,
    pub spent_quote: u64,
    pub received_lamports: u64,
}

#[cfg(test)]
mod pool_schema_tests {
    use super::*;

    fn info(key: Pubkey, owner: Pubkey, data: Vec<u8>) -> AccountInfo<'static> {
        AccountInfo::new(Box::leak(Box::new(key)), false, true,
            Box::leak(Box::new(700_000)), Box::leak(data.into_boxed_slice()),
            Box::leak(Box::new(owner)), false)
    }

    fn token_data(mint: Pubkey, authority: Pubkey, extended: bool) -> Vec<u8> {
        let mut data = vec![0u8; if extended { 170 } else { 165 }];
        data[..32].copy_from_slice(&mint.to_bytes());
        data[32..64].copy_from_slice(&authority.to_bytes());
        data[108] = 1; // Initialized token account.
        if extended {
            data[165] = 2; // Token-2022 Account type.
            data[166..168].copy_from_slice(&7u16.to_le_bytes()); // ImmutableOwner, zero payload.
        }
        data
    }

    struct Fixture {
        accounts: Vec<AccountInfo<'static>>,
        base: Pubkey,
        quote: Pubkey,
        base_program: Pubkey,
        quote_program: Pubkey,
        pump: Pubkey,
    }
    impl Fixture {
        fn validate(&self) -> Result<()> {
            validate_pump_pool_schema(&self.accounts, self.base, self.quote,
                self.base_program, self.quote_program, self.pump)
        }
        fn wsol_index(&self) -> usize {
            if self.base == anchor_spl::token::spl_token::native_mint::id() { 5 } else { 6 }
        }
    }

    fn fixture(sell: bool, paired_program: Pubkey) -> Fixture {
        let spl = anchor_spl::token::ID;
        let native = anchor_spl::token::spl_token::native_mint::id();
        let paired = Pubkey::new_unique();
        let (base, quote, base_program, quote_program) = if sell {
            (paired, native, paired_program, spl)
        } else {
            (native, paired, spl, paired_program)
        };
        let pump = Pubkey::new_unique();
        let pool_key = Pubkey::new_unique();
        let user = Pubkey::new_unique();
        let ata = |authority: &Pubkey, mint: &Pubkey, program: &Pubkey|
            anchor_spl::associated_token::get_associated_token_address_with_program_id(authority, mint, program);
        let user_base = ata(&user, &base, &base_program);
        let user_quote = ata(&user, &quote, &quote_program);
        let pool_base = Pubkey::new_unique();
        let pool_quote = Pubkey::new_unique();
        let mut bytes = vec![0u8; 245];
        bytes[..8].copy_from_slice(&[241,154,109,4,17,177,109,188]);
        bytes[43..75].copy_from_slice(&base.to_bytes());
        bytes[75..107].copy_from_slice(&quote.to_bytes());
        bytes[139..171].copy_from_slice(&pool_base.to_bytes());
        bytes[171..203].copy_from_slice(&pool_quote.to_bytes());
        let count = if sell { 23 } else { BUY_ACCOUNTS + 2 };
        let mut accounts: Vec<_> = (0..count)
            .map(|_| info(Pubkey::new_unique(), System::id(), vec![])).collect();
        accounts[0] = info(pool_key, pump, bytes);
        accounts[1] = info(user, System::id(), vec![]);
        accounts[2] = info(Pubkey::find_program_address(&[b"global_config"], &pump).0, pump, vec![]);
        accounts[5] = info(user_base, base_program, token_data(base, user, base_program != spl));
        accounts[6] = info(user_quote, quote_program, token_data(quote, user, quote_program != spl));
        accounts[7] = info(pool_base, base_program, token_data(base, pool_key, base_program != spl));
        accounts[8] = info(pool_quote, quote_program, token_data(quote, pool_key, quote_program != spl));
        accounts[11] = info(base_program, System::id(), vec![]);
        accounts[12] = info(quote_program, System::id(), vec![]);
        accounts[15] = info(Pubkey::find_program_address(&[b"__event_authority"], &pump).0, pump, vec![]);
        for (owner, account) in [(9,10), (18,17), (count - 2,count - 1)] {
            let recipient = if owner == 18 {
                Pubkey::find_program_address(&[b"creator_vault", Pubkey::default().as_ref()], &pump).0
            } else { Pubkey::new_unique() };
            accounts[owner] = info(recipient, System::id(), vec![]);
            accounts[account] = info(ata(&recipient, &quote, &quote_program), quote_program, vec![]);
        }
        Fixture { accounts, base, quote, base_program, quote_program, pump }
    }

    fn set_coin_creator(f: &mut Fixture, coin_creator: Pubkey) {
        f.accounts[0].try_borrow_mut_data().unwrap()[211..243]
            .copy_from_slice(&coin_creator.to_bytes());
        let authority = Pubkey::find_program_address(&[b"creator_vault", coin_creator.as_ref()], &f.pump).0;
        let ata = anchor_spl::associated_token::get_associated_token_address_with_program_id(
            &authority, &f.quote, &f.quote_program);
        f.accounts[18] = info(authority, System::id(), vec![]);
        f.accounts[17] = info(ata, f.quote_program, vec![]);
    }

    #[test]
    fn both_actual_pool_orientations_validate() {
        for sell in [false, true] {
            fixture(sell, anchor_spl::token::ID).validate().unwrap();
        }
    }

    #[test]
    fn buy_fee_tail_follows_fixed_fee_accounts_and_optional_pool_v2() {
        let mut f = fixture(false, anchor_spl::token::ID);
        assert_eq!(f.accounts.len(), 25);
        f.validate().unwrap(); // Fixed 21/22 are not recipient/ATA metas.
        set_coin_creator(&mut f, Pubkey::new_unique());
        let pool_v2 = Pubkey::find_program_address(&[b"pool-v2", f.base.as_ref()], &f.pump).0;
        let mut extra = info(pool_v2, f.pump, vec![]);
        extra.is_writable = false;
        f.accounts.insert(BUY_ACCOUNTS, extra);
        assert_eq!(f.accounts.len(), 26);
        f.validate().unwrap();
    }

    #[test]
    fn buyback_tail_and_direction_specific_account_counts_cannot_be_substituted() {
        for sell in [false, true] {
            let mut f = fixture(sell, anchor_spl::token::ID);
            let last = f.accounts.len() - 1;
            f.accounts[last] = info(Pubkey::new_unique(), f.quote_program, vec![]);
            assert!(f.validate().is_err());
        }
        let mut buy = fixture(false, anchor_spl::token::ID);
        buy.accounts.truncate(23); // Sell's count cannot stand in for buy.
        assert!(buy.validate().is_err());
        let mut buy = fixture(false, anchor_spl::token::ID);
        for _ in 0..3 { buy.accounts.insert(BUY_ACCOUNTS, info(Pubkey::new_unique(), System::id(), vec![])); }
        assert_eq!(buy.accounts.len(), 28);
        assert!(buy.validate().is_err());
        let mut sell = fixture(true, anchor_spl::token::ID);
        sell.accounts.push(info(Pubkey::new_unique(), System::id(), vec![]));
        assert!(sell.validate().is_err());
    }

    #[test]
    fn nonzero_pool_creator_uses_its_canonical_vault_authority_in_both_orientations() {
        for sell in [false, true] {
            let mut f = fixture(sell, anchor_spl::token::ID);
            set_coin_creator(&mut f, Pubkey::new_unique());
            f.validate().unwrap();
        }
    }

    #[test]
    fn creator_vault_authority_cannot_be_redirected_even_with_a_matching_quote_ata() {
        for sell in [false, true] {
            let mut f = fixture(sell, anchor_spl::token::ID);
            set_coin_creator(&mut f, Pubkey::new_unique());
            let wrong_authority = Pubkey::new_unique();
            let wrong_ata = anchor_spl::associated_token::get_associated_token_address_with_program_id(
                &wrong_authority, &f.quote, &f.quote_program);
            f.accounts[18] = info(wrong_authority, System::id(), vec![]);
            f.accounts[17] = info(wrong_ata, f.quote_program, vec![]);
            assert!(f.validate().is_err());
        }
    }

    #[test]
    fn buy_orientation_retains_token_2022_paired_accounts() {
        fixture(false, anchor_spl::token_2022::ID).validate().unwrap();
    }

    #[test]
    fn malformed_token_2022_account_type_is_rejected() {
        let mut f = fixture(false, anchor_spl::token_2022::ID);
        let key = f.accounts[6].key();
        let mut data = f.accounts[6].try_borrow_data().unwrap().to_vec();
        data[165] = 1; // Mint type cannot be supplied as a token account.
        f.accounts[6] = info(key, anchor_spl::token_2022::ID, data);
        assert!(f.validate().is_err());
    }

    #[test]
    fn absent_or_prefunded_temporary_wsol_is_allowed_only_at_its_canonical_user_ata() {
        for sell in [false, true] {
            let mut f = fixture(sell, anchor_spl::token::ID);
            let index = f.wsol_index();
            let key = f.accounts[index].key();
            f.accounts[index] = info(key, System::id(), vec![]);
            f.validate().unwrap();
            f.accounts[index] = info(Pubkey::new_unique(), System::id(), vec![]);
            assert!(f.validate().is_err());
        }
    }

    #[test]
    fn absent_paired_input_or_pool_vault_cannot_use_the_temporary_wsol_exception() {
        for sell in [false, true] {
            let mut f = fixture(sell, anchor_spl::token::ID);
            let paired_index = if sell { 5 } else { 6 };
            let key = f.accounts[paired_index].key();
            f.accounts[paired_index] = info(key, System::id(), vec![]);
            assert!(f.validate().is_err());
            let mut f = fixture(sell, anchor_spl::token::ID);
            let pool_index = if sell { 8 } else { 7 };
            let key = f.accounts[pool_index].key();
            f.accounts[pool_index] = info(key, System::id(), vec![]);
            assert!(f.validate().is_err());
        }
    }

    #[test]
    fn token_owner_mint_authority_and_layout_are_still_bound() {
        for index in [5,6,7,8] {
            for corruption in 0..5 {
                let mut f = fixture(false, anchor_spl::token::ID);
                let account = &f.accounts[index];
                let key = account.key();
                let mut owner = *account.owner;
                let mut data = account.try_borrow_data().unwrap().to_vec();
                match corruption {
                    0 => owner = System::id(),
                    1 => data[..32].copy_from_slice(&Pubkey::new_unique().to_bytes()),
                    2 => data[32..64].copy_from_slice(&Pubkey::new_unique().to_bytes()),
                    3 => data.push(0),
                    _ => data[108] = 0,
                }
                f.accounts[index] = info(key, owner, data);
                assert!(f.validate().is_err());
            }
        }
    }

    #[test]
    fn pool_orientation_vault_address_and_fee_quote_ata_cannot_be_substituted() {
        let mut f = fixture(false, anchor_spl::token::ID);
        f.base = f.quote;
        assert!(f.validate().is_err());
        let mut f = fixture(false, anchor_spl::token::ID);
        f.accounts[7] = info(Pubkey::new_unique(), f.base_program,
            token_data(f.base, f.accounts[0].key(), false));
        assert!(f.validate().is_err());
        let mut f = fixture(false, anchor_spl::token::ID);
        let wrong = anchor_spl::associated_token::get_associated_token_address_with_program_id(
            f.accounts[9].key, &anchor_spl::token::spl_token::native_mint::id(), &anchor_spl::token::ID);
        f.accounts[10] = info(wrong, anchor_spl::token::ID, vec![]);
        assert!(f.validate().is_err());
    }
}
