use anchor_lang::prelude::*;
use crate::{constants::*, error::ErrorCode, state::{AgencyConfigV3, MintAgencyPolicyV3}};
use super::{agency_policy_v3::{agency_category_targets, AGENCY_CONFIG_SEED}, rotate::assert_current_router_authority};

// Append-only extensions preserve all existing account offsets and policies.
// CONFIG_BASE and POLICY_BASE are derived from the exact account sizes they
// follow, not hand-counted: a struct growing (as MintAgencyPolicyV3 did when
// the carried-remainder/ceiling fields were added) must shift where this
// trailing extension starts, and a stale literal here would silently read
// and write past the wrong offset instead of failing loudly.
pub const RULES_LEN: usize = 40;
const MAGIC: &[u8; 8] = b"FUNDRUL1";
pub const CONFIG_BASE: usize = 8 + AgencyConfigV3::INIT_SPACE;
pub const POLICY_BASE: usize = 8 + MintAgencyPolicyV3::INIT_SPACE;

// Devnet test builds allow 5-minute promotion billing; Mainnet keeps one day.
#[cfg(all(feature = "devnet-v3-program", not(feature = "mainnet-v3-program")))]
const MIN_PROMOTION_INTERVAL_SECONDS: i64 = 300;
#[cfg(not(all(feature = "devnet-v3-program", not(feature = "mainnet-v3-program"))))]
const MIN_PROMOTION_INTERVAL_SECONDS: i64 = 86_400;

#[derive(Clone, Copy, Debug, PartialEq)]
pub struct AgencyRules {
    pub market_caps: [u64; 2], // USD micros, authority-attested; not a USD oracle.
    pub community_window_seconds: i64,
    pub promotion_interval_seconds: i64,
}
impl Default for AgencyRules {
    fn default() -> Self { Self { market_caps: [100_000_000_000, 300_000_000_000],
        community_window_seconds: COMMUNITY_WINDOW_SECONDS, promotion_interval_seconds: 86_400 } }
}
impl AgencyRules {
    pub fn validate(&self) -> Result<()> {
        require!(self.market_caps[0] >= 1_000_000 && self.market_caps[1] > self.market_caps[0]
            && self.market_caps[1] <= 1_000_000_000_000_000
            && self.market_caps.iter().all(|n| n % 1_000_000 == 0)
            && (300..=31_536_000).contains(&self.community_window_seconds)
            && (MIN_PROMOTION_INTERVAL_SECONDS..=2_592_000).contains(&self.promotion_interval_seconds), ErrorCode::InvalidAgencyPolicyV3);
        Ok(())
    }
}
pub fn read_rules(data: &[u8], base: usize) -> Result<AgencyRules> {
    if data.len() == base { return Ok(AgencyRules::default()); }
    require!(data.len() == base + RULES_LEN && &data[base..base+8] == MAGIC, ErrorCode::InvalidAgencyPolicyV3);
    let rule = AgencyRules {
        market_caps: [u64::from_le_bytes(data[base+8..base+16].try_into().unwrap()),
            u64::from_le_bytes(data[base+16..base+24].try_into().unwrap())],
        community_window_seconds: i64::from_le_bytes(data[base+24..base+32].try_into().unwrap()),
        promotion_interval_seconds: i64::from_le_bytes(data[base+32..base+40].try_into().unwrap()),
    };
    rule.validate()?; Ok(rule)
}
pub fn write_rules(data: &mut [u8], base: usize, rules: AgencyRules) -> Result<()> {
    rules.validate()?;
    require!(data.len() == base + RULES_LEN, ErrorCode::InvalidAgencyPolicyV3);
    data[base..base+8].copy_from_slice(MAGIC);
    data[base+8..base+16].copy_from_slice(&rules.market_caps[0].to_le_bytes());
    data[base+16..base+24].copy_from_slice(&rules.market_caps[1].to_le_bytes());
    data[base+24..base+32].copy_from_slice(&rules.community_window_seconds.to_le_bytes());
    data[base+32..base+40].copy_from_slice(&rules.promotion_interval_seconds.to_le_bytes());
    Ok(())
}

#[derive(Accounts)]
pub struct ConfigureAgencyRulesV3<'info> {
    #[account(mut)] pub authority: Signer<'info>,
    /// CHECK: Current authority is verified against the router.
    #[account(seeds = [SEED], bump)] pub legacy_router: UncheckedAccount<'info>,
    #[account(mut, seeds = [AGENCY_CONFIG_SEED], bump = config.bump,
        realloc = CONFIG_BASE + RULES_LEN, realloc::payer = authority, realloc::zero = true)]
    pub config: Account<'info, AgencyConfigV3>,
    pub system_program: Program<'info, System>,
}
pub fn configure(ctx: Context<ConfigureAgencyRulesV3>, units: [u32; 7], recipient: Pubkey,
    expected_revision: u64, market_caps: [u64; 2], community_window_seconds: i64,
    promotion_interval_seconds: i64) -> Result<()> {
    assert_current_router_authority(&ctx.accounts.legacy_router.to_account_info(), &ctx.accounts.authority.key(), ctx.program_id)?;
    agency_category_targets(10_000_000, units)?;
    require!(recipient != Pubkey::default() && ctx.accounts.config.revision == expected_revision, ErrorCode::InvalidAgencyPolicyV3);
    let rules = AgencyRules { market_caps, community_window_seconds, promotion_interval_seconds };
    rules.validate()?;
    let config = &mut ctx.accounts.config;
    config.protocol_units = units; config.promotion_recipient = recipient;
    config.revision = config.revision.checked_add(1).ok_or(ErrorCode::AmountOverflow)?;
    write_rules(&mut config.to_account_info().try_borrow_mut_data()?, CONFIG_BASE, rules)
}

pub fn community_window(program: &Pubkey, mint: &Pubkey, accounts: &[AccountInfo]) -> Result<i64> {
    let account = accounts.first().ok_or(ErrorCode::InvalidAgencyPolicyV3)?;
    let expected = Pubkey::find_program_address(&[b"mint-agency-policy-v3", mint.as_ref()], program).0;
    require!(account.key() == expected, ErrorCode::InvalidAgencyPolicyV3);
    if account.owner == program {
        use crate::state::MintAgencyPolicyV3;
        let data = account.try_borrow_data()?;
        let policy = MintAgencyPolicyV3::try_deserialize(&mut &data[..])?;
        require!(policy.mint == *mint, ErrorCode::InvalidAgencyPolicyV3);
        return Ok(read_rules(&data, POLICY_BASE)?.community_window_seconds);
    }
    require!(account.owner == &System::id() && account.data_is_empty(), ErrorCode::InvalidAgencyPolicyV3);
    Ok(COMMUNITY_WINDOW_SECONDS)
}
