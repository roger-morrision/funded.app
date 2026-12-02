pub mod reward_bitmap_state;
pub mod developer_escrow;
pub use developer_escrow::*;
pub mod constants;
pub mod error;
pub mod instructions;
pub mod state;

use anchor_lang::prelude::*;

pub use constants::*;
pub use instructions::*;
pub use state::*;

#[cfg(not(any(feature = "devnet-v3-program", feature = "mainnet-v3-program")))]
declare_id!("61EQ3onuS2jKzjUDhXdkwKNGiG8Djss3an5vPN3vwYYa");
#[cfg(all(feature = "devnet-v3-program", not(feature = "configurable-rich-assets")))]
declare_id!("9H1r2nTZs6gQaheYTMaBWpH12JX6dCFj2Rvxg7Lno2Sm");
#[cfg(all(feature = "devnet-v3-program", feature = "configurable-rich-assets"))]
include!(concat!(env!("OUT_DIR"), "/devnet_id.rs"));

#[cfg(all(feature = "devnet-v3-program", feature = "configurable-rich-assets"))]
#[derive(Accounts)]
pub struct ProgramRevision {}

#[program]
pub mod funded_fee_router {
    // Read-only upgrade probe: adds no accounts or authority and does not
    // change financial instructions or existing account layouts.
    #[cfg(all(feature = "devnet-v3-program", feature = "configurable-rich-assets"))]
    pub fn program_revision(_ctx: Context<ProgramRevision>) -> Result<()> {
        msg!("funded-configurable-abi-v1:20261125.1");
        Ok(())
    }
    #[cfg(feature = "configurable-rich-assets")]
    pub fn propose_rich_authority(ctx: Context<ManageRichAuthority>, successor: Pubkey) -> Result<()> {
        instructions::rich_assets::propose_authority(ctx, successor)
    }
    #[cfg(feature = "configurable-rich-assets")]
    pub fn accept_rich_authority(ctx: Context<ManageRichAuthority>) -> Result<()> {
        instructions::rich_assets::accept_authority(ctx)
    }
    #[cfg(feature = "configurable-rich-assets")]
    pub fn configure_rich_assets(ctx: Context<ConfigureRichAssets>, revision: u64, venue: u8) -> Result<()> {
        instructions::rich_assets::configure(ctx, revision, venue)
    }

    use super::*;

    pub fn initialize_and_lock(ctx: Context<InitializeAndLock>, amount: u64) -> Result<()> {
        developer_escrow::initialize_and_lock_handler(ctx, amount)
    }

    pub fn initialize_and_lock_for(ctx: Context<InitializeAndLock>, amount: u64, lock_seconds: u32) -> Result<()> {
        developer_escrow::initialize_and_lock_for_handler(ctx, amount, lock_seconds)
    }
    pub fn release(ctx: Context<Release>) -> Result<()> {
        developer_escrow::release_handler(ctx)
    }

    pub fn initialize(ctx: Context<Initialize>) -> Result<()> {
        initialize::handler(ctx)
    }

    pub fn initialize_mint_automation_v3(ctx: Context<InitializeMintAutomationV3>, recipients: [Pubkey; 4]) -> Result<()> {
        automation_v3::initialize(ctx, recipients)
    }

    #[cfg(any(feature = "devnet-v3-program", feature = "mainnet-v3-program"))]
    pub fn configure_agency_rules_v3(ctx: Context<ConfigureAgencyRulesV3>, units: [u32; 7], recipient: Pubkey,
        expected_revision: u64, market_caps: [u64; 2], community_window_seconds: i64, promotion_interval_seconds: i64) -> Result<()> {
        instructions::agency_rules_v3::configure(ctx, units, recipient, expected_revision, market_caps, community_window_seconds, promotion_interval_seconds)
    }

    #[cfg(any(feature = "devnet-v3-program", feature = "mainnet-v3-program"))]
    pub fn initialize_agency_config_v3(ctx: Context<InitializeAgencyConfigV3>, units: [u32; 7], recipient: Pubkey) -> Result<()> {
        agency_policy_v3::initialize_config(ctx, units, recipient)
    }
    #[cfg(any(feature = "devnet-v3-program", feature = "mainnet-v3-program"))]
    pub fn update_agency_config_v3(ctx: Context<UpdateAgencyConfigV3>, units: [u32; 7], recipient: Pubkey, expected_revision: u64) -> Result<()> {
        agency_policy_v3::update_config(ctx, units, recipient, expected_revision)
    }
    #[cfg(any(feature = "devnet-v3-program", feature = "mainnet-v3-program"))]
    pub fn initialize_agency_mint_v3(ctx: Context<InitializeAgencyMintV3>, directed_units: [u32; 3], selected_agents: u8, config_revision: u64) -> Result<()> {
        agency_policy_v3::initialize_mint(ctx, directed_units, selected_agents, config_revision)
    }

    #[cfg(feature = "devnet-v3-program")]
    pub fn launch_atomic_v1<'info>(ctx: Context<'info, InitializeAgencyMintV3<'info>>, payload: Vec<u8>) -> Result<()> {
        instructions::atomic_launch_v1::handler(ctx, payload)
    }
    #[cfg(any(feature = "devnet-v3-program", feature = "mainnet-v3-program"))]
    pub fn settle_agency_mint_v3<'info>(ctx: Context<'info, SettleAgencyMintV3<'info>>, claim_id: [u8; 32], expected_lamports: u64) -> Result<()> {
        agency_policy_v3::settle(ctx, claim_id, expected_lamports)
    }
    #[cfg(any(feature = "devnet-v3-program", feature = "mainnet-v3-program"))]
    pub fn settle_agency_mint_v3_auto<'info>(ctx: Context<'info, SettleAgencyMintV3Auto<'info>>, claim_id: [u8; 32], expected_lamports: u64) -> Result<()> {
        agency_policy_v3::settle_auto(ctx, claim_id, expected_lamports)
    }
    #[cfg(any(feature = "devnet-v3-program", feature = "mainnet-v3-program"))]
    pub fn approve_agency_withdrawal_v3(ctx: Context<ApproveAgencyWithdrawalV3>, withdrawal_id: [u8; 32], category: u8, beneficiary: u8, amount: u64) -> Result<()> {
        agency_disburse_v3::approve(ctx, withdrawal_id, category, beneficiary, amount)
    }
    #[cfg(any(feature = "devnet-v3-program", feature = "mainnet-v3-program"))]
    pub fn disburse_agency_mint_v3(ctx: Context<DisburseAgencyMintV3>, withdrawal_id: [u8; 32], category: u8, beneficiary: u8, amount: u64, holder_amount: u64) -> Result<()> {
        agency_disburse_v3::disburse(ctx, withdrawal_id, category, beneficiary, amount, holder_amount)
    }
    #[cfg(any(feature = "devnet-v3-program", feature = "mainnet-v3-program"))]
    pub fn bill_agency_promotion_v3(ctx: Context<BillAgencyPromotionV3>, post_id: u64, delivery_hash: [u8; 32], sequence: u32, amount: u64, posted_at: i64) -> Result<()> {
        agency_disburse_v3::bill_promotion(ctx, post_id, delivery_hash, sequence, amount, posted_at)
    }
    #[cfg(all(feature = "devnet-v3-program", not(feature = "configurable-rich-assets")))]
    pub fn buyback_agency_mint_v3<'info>(ctx: Context<'info, BuybackAgencyMintV3<'info>>,
        buyback_id: [u8; 32], category: u8, agent: u8, observation_slot: u64, observed_at: i64,
        market_cap_usd_micros: u64, observation_hash: [u8; 32], spendable_quote_in: u64,
        min_base_amount_out: u64, max_total_debit: u64) -> Result<()> {
        agency_buyback_v3::handler(ctx, buyback_id, category, agent, observation_slot, observed_at,
            market_cap_usd_micros, observation_hash, spendable_quote_in, min_base_amount_out, max_total_debit, 0)
    }

    #[cfg(feature = "configurable-rich-assets")]
    pub fn buyback_configured_agency_mint_v3<'info>(ctx: Context<'info, BuybackAgencyMintV3<'info>>,
        buyback_id: [u8; 32], category: u8, agent: u8, observation_slot: u64, observed_at: i64,
        market_cap_usd_micros: u64, observation_hash: [u8; 32], spendable_quote_in: u64,
        min_base_amount_out: u64, max_total_debit: u64, assets_revision: u64) -> Result<()> {
        agency_buyback_v3::handler(ctx, buyback_id, category, agent, observation_slot, observed_at,
            market_cap_usd_micros, observation_hash, spendable_quote_in, min_base_amount_out, max_total_debit, assets_revision)
    }

    #[cfg(not(any(feature = "devnet-v3-program", feature = "mainnet-v3-program")))]
    pub fn initialize_mint(ctx: Context<InitializeMint>) -> Result<()> {
        initialize::mint_handler(ctx)
    }

    // The unprotected route lets the authority alone pay categories 1-4; Mainnet uses protected policies only.
    #[cfg(not(feature = "mainnet-v3-program"))]
    pub fn initialize_mint_v3(ctx: Context<InitializeMintV3>, protocol_units: [u32; 6]) -> Result<()> {
        policy_v3::initialize_mint_v3_handler(ctx, protocol_units)
    }

    pub fn initialize_protected_mint_v3(ctx: Context<InitializeProtectedMintV3>,
        protocol_units: [u32; 6], directed_units: [u32; 3]) -> Result<()> {
        protected_v3::initialize_protected_mint_v3_handler(ctx, protocol_units, directed_units)
    }

    pub fn settle_mint_v3<'info>(ctx: Context<'info, SettleMintV3<'info>>,
        claim_id: [u8; 32], expected_lamports: u64) -> Result<()> {
        policy_v3::settle_mint_v3_handler(ctx, claim_id, expected_lamports)
    }

    pub fn settle_mint_v3_auto<'info>(ctx: Context<'info, SettleMintV3Auto<'info>>,
        claim_id: [u8; 32], expected_lamports: u64) -> Result<()> {
        policy_v3::settle_mint_v3_auto_handler(ctx, claim_id, expected_lamports)
    }

    #[cfg(any(feature = "devnet-v3-program", feature = "mainnet-v3-program"))]
    pub fn configure_buyback_price_signer(ctx: Context<ConfigureBuybackPriceSigner>) -> Result<()> {
        buyback_price::configure(ctx)
    }

    #[cfg(feature = "historical-qa-recovery")]
    pub fn recover_qa_settlement_v3<'info>(ctx: Context<'info, RecoverQaSettlementV3<'info>>,
        claim_id: [u8; 32], expected_lamports: u64) -> Result<()> {
        recover_qa_v3::handler(ctx, claim_id, expected_lamports)
    }

    // The unprotected route lets the authority alone pay categories 1-4; Mainnet uses protected policies only.
    #[cfg(not(feature = "mainnet-v3-program"))]
    pub fn disburse_mint_v3(ctx: Context<DisburseMintV3>, withdrawal_id: [u8; 32], category: u8, amount: u64) -> Result<()> {
        policy_v3::disburse_mint_v3_handler(ctx, withdrawal_id, category, amount)
    }

    pub fn approve_protected_withdrawal_v3(ctx: Context<ApproveProtectedWithdrawalV3>,
        withdrawal_id: [u8; 32], category: u8, beneficiary: u8, amount: u64) -> Result<()> {
        protected_v3::approve_protected_withdrawal_v3_handler(ctx, withdrawal_id, category, beneficiary, amount)
    }

    pub fn disburse_protected_mint_v3(ctx: Context<DisburseProtectedMintV3>,
        withdrawal_id: [u8; 32], category: u8, beneficiary: u8, amount: u64,
        holder_amount: u64) -> Result<()> {
        protected_v3::disburse_protected_mint_v3_handler(ctx, withdrawal_id, category,
            beneficiary, amount, holder_amount)
    }

    #[cfg(any(feature = "devnet-v3-program", feature = "mainnet-v3-program"))]
    pub fn convert_token_budget_v3<'info>(ctx: Context<'info, ConvertTokenBudgetV3<'info>>,
        conversion_id: [u8; 32], category: u8, amount_in: u64, min_sol_out: u64) -> Result<()> {
        token_convert_v3::handler(ctx, conversion_id, category, amount_in, min_sol_out)
    }

    #[cfg(any(feature = "devnet-v3-program", feature = "mainnet-v3-program"))]
    pub fn initialize_token_ledger_v3(ctx: Context<InitializeTokenLedgerV3>) -> Result<()> {
        token_fees_v3::initialize_token_ledger_v3_handler(ctx)
    }

    #[cfg(any(feature = "devnet-v3-program", feature = "mainnet-v3-program"))]
    pub fn settle_mint_token_v3<'info>(ctx: Context<'info, SettleMintTokenV3<'info>>,
        claim_id: [u8; 32], expected_amount: u64) -> Result<()> {
        token_fees_v3::settle_mint_token_v3_handler(ctx, claim_id, expected_amount)
    }

    #[cfg(any(feature = "devnet-v3-program", feature = "mainnet-v3-program"))]
    pub fn approve_protected_token_withdrawal_v3(ctx: Context<ApproveProtectedTokenWithdrawalV3>,
        withdrawal_id: [u8; 32], category: u8, beneficiary: u8, amount: u64) -> Result<()> {
        token_fees_v3::approve_protected_token_withdrawal_v3_handler(ctx, withdrawal_id, category, beneficiary, amount)
    }

    #[cfg(any(feature = "devnet-v3-program", feature = "mainnet-v3-program"))]
    pub fn disburse_protected_mint_token_v3(ctx: Context<DisburseProtectedMintTokenV3>,
        withdrawal_id: [u8; 32], category: u8, beneficiary: u8, amount: u64,
        holder_amount: u64) -> Result<()> {
        token_fees_v3::disburse_protected_mint_token_v3_handler(ctx, withdrawal_id, category,
            beneficiary, amount, holder_amount)
    }

    #[cfg(all(feature = "devnet-v3-program", not(feature = "configurable-rich-assets")))]
    pub fn buyback_mint_v3<'info>(ctx: Context<'info, BuybackMintV3<'info>>,
        buyback_id: [u8; 32], spendable_quote_in: u64,
        min_base_amount_out: u64, max_total_debit: u64) -> Result<()> {
        buyback_v3::handler(ctx, buyback_id, spendable_quote_in,
            min_base_amount_out, max_total_debit, 0)
    }

    #[cfg(feature = "configurable-rich-assets")]
    pub fn buyback_configured_mint_v3<'info>(ctx: Context<'info, BuybackMintV3<'info>>,
        buyback_id: [u8; 32], spendable_quote_in: u64,
        min_base_amount_out: u64, max_total_debit: u64, assets_revision: u64) -> Result<()> {
        buyback_v3::handler(ctx, buyback_id, spendable_quote_in,
            min_base_amount_out, max_total_debit, assets_revision)
    }

    #[cfg(not(any(feature = "devnet-v3-program", feature = "mainnet-v3-program")))]
    pub fn migrate_mint_fee_ledger(ctx: Context<MigrateMintFeeLedger>, historical_creator_spent: u64,
        historical_protocol_spent: u64, expected_available_lamports: u64) -> Result<()> {
        initialize::migrate_mint_fee_ledger_handler(ctx, historical_creator_spent,
            historical_protocol_spent, expected_available_lamports)
    }

    #[cfg(not(any(feature = "devnet-v3-program", feature = "mainnet-v3-program")))]
    pub fn settle(ctx: Context<Settle>, claim_id: [u8; 32], amounts: Vec<u64>) -> Result<()> {
        settle::handler(ctx, claim_id, amounts)
    }

    #[cfg(not(any(feature = "devnet-v3-program", feature = "mainnet-v3-program")))]
    pub fn settle_mint(ctx: Context<SettleMint>, claim_id: [u8; 32], amounts: Vec<u64>, share: u8) -> Result<()> {
        settle::mint_handler(ctx, claim_id, amounts, share)
    }

    #[cfg(not(any(feature = "devnet-v3-program", feature = "mainnet-v3-program")))]
    pub fn recover_mint_wrapped_sol(ctx: Context<RecoverMintWrappedSol>) -> Result<()> {
        recover_wrapped_sol::handler(ctx)
    }

    #[cfg(not(any(feature = "devnet-v3-program", feature = "mainnet-v3-program")))]
    pub fn repair_header(ctx: Context<RepairHeader>) -> Result<()> {
        repair::handler(ctx)
    }

    #[cfg(feature = "mainnet-v3-program")]
    pub fn configure_protocol_guard(ctx: Context<ConfigureGuard>, daily_cap_lamports: u64) -> Result<()> {
        guard::configure(ctx, daily_cap_lamports)
    }

    #[cfg(feature = "mainnet-v3-program")]
    pub fn set_protocol_pause(ctx: Context<SetProtocolPause>, paused: bool) -> Result<()> {
        guard::set_pause(ctx, paused)
    }

    #[cfg(feature = "mainnet-v3-program")]
    pub fn cancel_reward_cycle(ctx: Context<CancelRewardCycle>) -> Result<()> {
        guard::cancel_reward_cycle(ctx)
    }

    #[cfg(feature = "mainnet-v3-program")]
    pub fn configure_operations_automation_cap(
        ctx: Context<ConfigureOperationsAutomationCap>,
        cap_lamports: u64,
    ) -> Result<()> {
        protected_v3::configure_operations_automation_cap(ctx, cap_lamports)
    }

    pub fn rotate_authority(ctx: Context<RotateAuthority>) -> Result<()> {
        rotate::handler(ctx)
    }

    pub fn initialize_reward_vault(ctx: Context<InitializeRewardVault>) -> Result<()> {
        reward::initialize_vault(ctx)
    }

    pub fn initialize_reward_reserve(ctx: Context<InitializeRewardReserve>, asset_mint: Pubkey) -> Result<()> {
        reward::initialize_reserve(ctx, asset_mint)
    }

    #[cfg(not(any(feature = "devnet-v3-program", feature = "mainnet-v3-program")))]
    pub fn migrate_reward_cycle_sol(ctx: Context<MigrateRewardCycleSol>, cycle_id: [u8; 32]) -> Result<()> {
        reward::migrate_cycle_sol(ctx, cycle_id)
    }

    #[cfg(not(any(feature = "devnet-v3-program", feature = "mainnet-v3-program")))]
    pub fn migrate_reward_cycle_token(ctx: Context<MigrateRewardCycleToken>, cycle_id: [u8; 32]) -> Result<()> {
        reward::migrate_cycle_token(ctx, cycle_id)
    }

    pub fn create_reward_cycle(
        ctx: Context<CreateRewardCycle>,
        cycle_id: [u8; 32],
        merkle_root: [u8; 32],
        asset_mint: Pubkey,
        total_amount: u64,
        cutoff_at: i64,
        payout_at: i64,
        leaf_count: u32,
    ) -> Result<()> {
        reward::create_cycle(ctx, cycle_id, merkle_root, asset_mint, total_amount, cutoff_at, payout_at, leaf_count)
    }

    pub fn create_reward_cycle_token(
        ctx: Context<CreateRewardCycleToken>,
        cycle_id: [u8; 32],
        merkle_root: [u8; 32],
        asset_mint: Pubkey,
        total_amount: u64,
        cutoff_at: i64,
        payout_at: i64,
        leaf_count: u32,
    ) -> Result<()> {
        reward::create_cycle_token(ctx, cycle_id, merkle_root, asset_mint, total_amount, cutoff_at, payout_at, leaf_count)
    }

    #[cfg(all(feature="devnet-v3-program", not(feature="mainnet-v3-program")))]
    pub fn complete_reward_cycle(ctx: Context<CompleteRewardCycle>) -> Result<()> { reward_cleanup::complete(ctx) }
    #[cfg(all(feature="devnet-v3-program", not(feature="mainnet-v3-program")))]
    pub fn close_reward_payment(ctx: Context<CloseRewardPayment>) -> Result<()> { reward_cleanup::close_payment(ctx) }
    #[cfg(all(feature="devnet-v3-program", not(feature="mainnet-v3-program")))]
    pub fn create_bitmap_cycle(ctx: Context<CreateBitmapCycle>, cycle_id: [u8;32], merkle_root: [u8;32], asset_mint: Pubkey,
        total_amount:u64, cutoff_at:i64, payout_at:i64, leaf_count:u32) -> Result<()> {
        reward_bitmap::create_cycle(ctx, cycle_id, merkle_root, asset_mint, total_amount, cutoff_at, payout_at, leaf_count)
    }
    #[cfg(all(feature="devnet-v3-program", not(feature="mainnet-v3-program")))]
    pub fn create_bitmap_cycle_token(ctx: Context<CreateBitmapCycleToken>, cycle_id: [u8;32], merkle_root: [u8;32], asset_mint: Pubkey,
        total_amount:u64, cutoff_at:i64, payout_at:i64, leaf_count:u32) -> Result<()> {
        reward_bitmap::create_cycle_token(ctx, cycle_id, merkle_root, asset_mint, total_amount, cutoff_at, payout_at, leaf_count)
    }
    #[cfg(all(feature="devnet-v3-program", not(feature="mainnet-v3-program")))]
    pub fn payout_bitmap_sol(ctx: Context<PayoutBitmapSol>, amount:u64, leaf_index:u32, proof:Vec<[u8;32]>) -> Result<()> {
        reward_bitmap::payout_sol(ctx, amount, leaf_index, proof)
    }
    #[cfg(all(feature="devnet-v3-program", not(feature="mainnet-v3-program")))]
    pub fn payout_bitmap_token(ctx: Context<PayoutBitmapToken>, amount:u64, leaf_index:u32, proof:Vec<[u8;32]>) -> Result<()> {
        reward_bitmap::payout_token(ctx, amount, leaf_index, proof)
    }
    #[cfg(all(feature="devnet-v3-program", not(feature="mainnet-v3-program")))]
    pub fn expire_bitmap_cycle(ctx: Context<ExpireBitmapCycle>) -> Result<()> { reward_bitmap::expire_cycle(ctx) }

    pub fn expire_reward_cycle(ctx: Context<ExpireRewardCycle>) -> Result<()> {
        reward::expire_cycle(ctx)
    }

    pub fn payout_reward_sol(
        ctx: Context<PayoutRewardSol>,
        amount: u64,
        leaf_index: u32,
        proof: Vec<[u8; 32]>,
    ) -> Result<()> {
        reward::payout_sol(ctx, amount, leaf_index, proof)
    }

    pub fn payout_reward_token(
        ctx: Context<PayoutRewardToken>,
        amount: u64,
        leaf_index: u32,
        proof: Vec<[u8; 32]>,
    ) -> Result<()> {
        reward::payout_token(ctx, amount, leaf_index, proof)
    }

    pub fn initialize_community_drop(
        ctx: Context<InitializeCommunityDrop>,
        merkle_root: [u8; 32],
        snapshot_hash: [u8; 32],
        migration_signature: [u8; 64],
        migration_slot: u64,
        snapshot_slot: u64,
        migration_at: i64,
        total_amount: u64,
        leaf_count: u32,
    ) -> Result<()> {
        community::initialize_drop(ctx, merkle_root, snapshot_hash, migration_signature, migration_slot, snapshot_slot, migration_at, total_amount, leaf_count)
    }

    pub fn approve_community_snapshot(
        ctx: Context<ApproveCommunitySnapshot>, merkle_root: [u8; 32], snapshot_hash: [u8; 32],
        migration_signature: [u8; 64], migration_slot: u64, migration_at: i64,
        total_amount: u64, leaf_count: u32,
    ) -> Result<()> {
        community::approve_snapshot(ctx, merkle_root, snapshot_hash, migration_signature,
            migration_slot, migration_at, total_amount, leaf_count)
    }

    pub fn revoke_community_snapshot(ctx: Context<RevokeCommunitySnapshot>) -> Result<()> {
        snapshot_revoke::revoke(ctx)
    }

    pub fn initialize_community_drop_from_reward_vault(
        ctx: Context<InitializeCommunityDropFromRewardVault>,
        merkle_root: [u8; 32],
        snapshot_hash: [u8; 32],
        migration_signature: [u8; 64],
        migration_slot: u64,
        snapshot_slot: u64,
        migration_at: i64,
        total_amount: u64,
        leaf_count: u32,
    ) -> Result<()> {
        community::initialize_drop_from_reward_vault(ctx, merkle_root, snapshot_hash, migration_signature,
            migration_slot, snapshot_slot, migration_at, total_amount, leaf_count)
    }

    pub fn claim_community_drop(ctx: Context<ClaimCommunityDrop>, amount: u64, leaf_index: u32, proof: Vec<[u8; 32]>) -> Result<()> {
        community::claim(ctx, amount, leaf_index, proof)
    }

    pub fn close_community_drop(ctx: Context<CloseCommunityDrop>) -> Result<()> {
        community::close(ctx)
    }
}

#[cfg(feature = "mainnet-v3-program")]
include!(concat!(env!("OUT_DIR"), "/mainnet_id.rs"));
