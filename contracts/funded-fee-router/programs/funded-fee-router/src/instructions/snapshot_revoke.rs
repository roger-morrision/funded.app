use super::rotate::assert_upgrade_owner;
use crate::{constants::*, error::ErrorCode, state::CommunitySnapshotApproval};
use anchor_lang::prelude::*;

#[derive(Accounts)]
pub struct RevokeCommunitySnapshot<'info> {
    #[account(mut)]
    pub app_owner: Signer<'info>,
    #[account(mut, close = app_owner,
        seeds = [SNAPSHOT_APPROVAL_SEED, approval.protocol_authority.as_ref(), approval.mint.as_ref()],
        bump = approval.bump)]
    pub approval: Account<'info, CommunitySnapshotApproval>,
    /// CHECK: Only the canonical, never-opened drop permits revocation.
    #[account(seeds = [COMMUNITY_DROP_SEED, approval.protocol_authority.as_ref(), approval.mint.as_ref()], bump)]
    pub drop: UncheckedAccount<'info>,
    /// CHECK: Checked as this executable program by the upgrade-owner guard.
    pub program: UncheckedAccount<'info>,
    /// CHECK: Checked as this program's ProgramData and upgrade owner.
    pub program_data: UncheckedAccount<'info>,
}

pub fn revoke(ctx: Context<RevokeCommunitySnapshot>) -> Result<()> {
    assert_upgrade_owner(
        &ctx.accounts.program.to_account_info(),
        &ctx.accounts.program_data.to_account_info(),
        &ctx.accounts.app_owner.key(),
        ctx.program_id,
    )?;
    // A drop retains its account after close. Never revoke/change the approval
    // underlying an opened drop, including an expired or closed one.
    require!(
        ctx.accounts.drop.owner == &System::id() && ctx.accounts.drop.data_is_empty(),
        ErrorCode::InvalidCommunitySnapshot
    );
    emit!(CommunitySnapshotRevoked {
        approval: ctx.accounts.approval.key(),
        protocol_authority: ctx.accounts.approval.protocol_authority,
        mint: ctx.accounts.approval.mint
    });
    Ok(())
}

#[event]
pub struct CommunitySnapshotRevoked {
    pub approval: Pubkey,
    pub protocol_authority: Pubkey,
    pub mint: Pubkey,
}
