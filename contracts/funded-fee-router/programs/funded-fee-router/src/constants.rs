pub const SEED: &[u8] = b"funded-fee-router-v1";
pub const CLAIM_SEED: &[u8] = b"claim";
pub const MINT_ROUTER_SEED: &[u8] = b"funded-mint-router-v2";
pub const MINT_LEDGER_SEED: &[u8] = b"mint-fee-ledger-v1";
pub const MINT_ROUTER_MAGIC: &[u8; 8] = b"FUNDMNT2";
pub const MINT_ROUTER_VERSION: u8 = 2;
pub const MINT_ROUTER_DATA_LEN: usize = 106;
pub const MINT_ROUTER_V3_SEED: &[u8] = b"funded-mint-router-v3";
pub const MINT_POLICY_V3_SEED: &[u8] = b"mint-fee-policy-v3";
pub const MINT_VAULT_V3_SEED: &[u8] = b"mint-fee-vault-v3";
pub const MINT_CLAIM_V3_SEED: &[u8] = b"mint-fee-claim-v3";
pub const MINT_WITHDRAWAL_V3_SEED: &[u8] = b"mint-withdraw-v3";
pub const MINT_APPROVAL_V3_SEED: &[u8] = b"mint-approval-v3";
pub const MINT_BUYBACK_V3_SEED: &[u8] = b"mint-buyback-v3";
// Creator fees paid in a token (coins paired with USDC, xStocks, ...).
pub const MINT_TOKEN_LEDGER_V3_SEED: &[u8] = b"mint-token-ledger-v3";
pub const MINT_TOKEN_CLAIM_V3_SEED: &[u8] = b"mint-token-claim-v3";
pub const MINT_TOKEN_APPROVAL_V3_SEED: &[u8] = b"mint-token-approval-v3";
pub const MINT_TOKEN_WITHDRAWAL_V3_SEED: &[u8] = b"mint-token-withdraw-v3";
pub const MINT_SOL_CREDIT_V3_SEED: &[u8] = b"mint-sol-credit-v3";
pub const MINT_TOKEN_CONVERSION_V3_SEED: &[u8] = b"mint-token-convert-v3";
pub const MINT_ROUTER_V3_MAGIC: &[u8; 8] = b"FUNDMNT3";
pub const MINT_ROUTER_V3_VERSION: u8 = 3;
pub const MAGIC: &[u8; 8] = b"FUNDFEE1";
pub const VERSION: u8 = 1;
pub const POLICY_HASH: [u8; 32] = [
    0x0e, 0x05, 0x7c, 0x44, 0xe5, 0xe3, 0xe3, 0x37,
    0x72, 0xe5, 0x39, 0xc9, 0x94, 0xcf, 0x73, 0xed,
    0x44, 0xc6, 0x9b, 0xa7, 0xa8, 0xf5, 0x7b, 0xa2,
    0x3f, 0xff, 0xa1, 0xc1, 0x0b, 0x89, 0x0e, 0x8b,
];
pub const ROUTER_HEADER_LEN: usize = 41;
// Mainnet appends the protocol guard (see instructions/guard.rs) to the global
// router header. Devnet and legacy builds keep the original 74-byte layout.
pub const ROUTER_BASE_LEN: usize = 74;
#[cfg(not(feature = "mainnet-v3-program"))]
pub const ROUTER_DATA_LEN: usize = ROUTER_BASE_LEN;
#[cfg(feature = "mainnet-v3-program")]
pub const ROUTER_DATA_LEN: usize = ROUTER_BASE_LEN + GUARD_LEN;
// guardian (32) | paused (1) | daily cap lamports (8) | window day (8) | window spent (8)
pub const GUARD_LEN: usize = 57;
pub const GUARD_GUARDIAN: usize = ROUTER_BASE_LEN;
pub const GUARD_PAUSED: usize = GUARD_GUARDIAN + 32;
pub const GUARD_DAILY_CAP: usize = GUARD_PAUSED + 1;
pub const GUARD_WINDOW_DAY: usize = GUARD_DAILY_CAP + 8;
pub const GUARD_WINDOW_SPENT: usize = GUARD_WINDOW_DAY + 8;
// A new Mainnet reward cycle cannot pay out sooner than this after creation,
// leaving the guardian time to cancel a wrong or malicious Merkle root.
pub const REWARD_CYCLE_MIN_DELAY_SECONDS: i64 = 60 * 60;
// A protected-policy category-1 (operations) withdrawal approved through the
// automation-record bypass (no live creator signature) cannot be disbursed
// sooner than this after its approval, giving the guardian time to pause the
// protocol if the automation operator key is compromised. Withdrawals the
// creator actually signs are unaffected.
pub const AUTOMATION_WITHDRAWAL_REVIEW_DELAY_SECONDS: i64 = 60 * 60;
pub const REWARD_VAULT_SEED: &[u8] = b"reward-vault-v1";
pub const REWARD_RESERVE_SEED: &[u8] = b"reward-reserve-v1";
pub const REWARD_CYCLE_SEED: &[u8] = b"reward-cycle-v1";
pub const REWARD_PAYMENT_SEED: &[u8] = b"reward-payment-v1";
pub const REWARD_LEAF_DOMAIN: &[u8] = b"funded-reward-leaf-v1";
pub const COMMUNITY_DROP_SEED: &[u8] = b"community-drop-v1";
pub const SNAPSHOT_APPROVAL_SEED: &[u8] = b"snapshot-approval-v1";
pub const COMMUNITY_PAYMENT_SEED: &[u8] = b"community-pay-v1";
pub const COMMUNITY_LEAF_DOMAIN: &[u8] = b"funded-community-leaf-v1";
// An unpaid reward cycle can release its commitment back to the vault only
// after this grace period past payout_at. Devnet-only builds use ten minutes.
pub const REWARD_CYCLE_EXPIRY_GRACE_SECONDS: i64 =
    if cfg!(all(feature = "devnet-v3-program", not(feature = "mainnet-v3-program"))) { 600 } else { 30 * 24 * 60 * 60 };
pub const COMMUNITY_WINDOW_SECONDS: i64 = 90 * 24 * 60 * 60;
