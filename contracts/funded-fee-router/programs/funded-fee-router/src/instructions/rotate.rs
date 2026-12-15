use anchor_lang::prelude::*;
use anchor_lang::solana_program::bpf_loader_upgradeable;
use crate::{constants::*, error::ErrorCode};

#[derive(Accounts)]
pub struct RotateAuthority<'info> {
    pub old_authority: Signer<'info>,
    pub new_authority: Signer<'info>,
    pub app_owner: Signer<'info>,
    #[account(mut, seeds = [SEED], bump)]
    pub legacy_router: UncheckedAccount<'info>,
    /// CHECK: Must be this executable program under the upgradeable loader.
    pub program: UncheckedAccount<'info>,
    /// CHECK: Must be the ProgramData account named by this program.
    pub program_data: UncheckedAccount<'info>,
}

pub(crate) fn assert_upgrade_owner(program: &AccountInfo, program_data: &AccountInfo, app_owner: &Pubkey, program_id: &Pubkey) -> Result<()> {
    let loader = bpf_loader_upgradeable::id();
    require!(program.key == program_id && program.owner == &loader && program.executable, ErrorCode::InvalidRotationAuthority);
    require!(program_data.owner == &loader, ErrorCode::InvalidRotationAuthority);
    let program_bytes = program.try_borrow_data()?;
    let data_bytes = program_data.try_borrow_data()?;
    require!(program_bytes.len() >= 36 && program_bytes[0..4] == 2u32.to_le_bytes()
        && program_bytes[4..36] == program_data.key.to_bytes(), ErrorCode::InvalidRotationAuthority);
    require!(data_bytes.len() >= 45 && data_bytes[0..4] == 3u32.to_le_bytes()
        && data_bytes[12] == 1 && data_bytes[13..45] == app_owner.to_bytes(), ErrorCode::InvalidRotationAuthority);
    Ok(())
}

pub fn assert_current_router_authority(router: &AccountInfo, authority: &Pubkey, program_id: &Pubkey) -> Result<()> {
    require!(router.owner == program_id, ErrorCode::InvalidRouterHeader);
    let data = router.try_borrow_data()?;
    require!(data.len() == ROUTER_DATA_LEN && &data[0..8] == MAGIC && data[8] == VERSION
        && data[9..41] == POLICY_HASH && data[41..73] == authority.to_bytes(), ErrorCode::InvalidRouterHeader);
    let (expected, bump) = Pubkey::find_program_address(&[SEED], program_id);
    require!(router.key() == expected && data[73] == bump, ErrorCode::InvalidRouterHeader);
    #[cfg(feature = "mainnet-v3-program")]
    super::guard::assert_not_paused(&data)?;
    Ok(())
}

pub fn handler(ctx: Context<RotateAuthority>) -> Result<()> {
    // Current V3 policies consult the global authority; archived routers must
    // never be rewritten or reactivated during an operator handoff.
    require!(ctx.remaining_accounts.is_empty(), ErrorCode::InvalidRotationAuthority);
    let old = ctx.accounts.old_authority.key();
    let new = ctx.accounts.new_authority.key();
    let owner = ctx.accounts.app_owner.key();
    require!(old != new && old != owner && new != owner && new != Pubkey::default(), ErrorCode::InvalidRotationAuthority);
    assert_upgrade_owner(&ctx.accounts.program.to_account_info(), &ctx.accounts.program_data.to_account_info(), &owner, ctx.program_id)?;

    let legacy = ctx.accounts.legacy_router.to_account_info();
    require!(legacy.owner == ctx.program_id, ErrorCode::InvalidRouterHeader);
    let mut legacy_data = legacy.try_borrow_mut_data()?;
    require!(legacy_data.len() == ROUTER_DATA_LEN && &legacy_data[0..8] == MAGIC && legacy_data[8] == VERSION
        && legacy_data[9..41] == POLICY_HASH, ErrorCode::InvalidRouterHeader);
    let current = &legacy_data[41..73];
    require!(current == old.as_ref() || current == new.as_ref(), ErrorCode::InvalidRotationAuthority);
    let (_, bump) = Pubkey::find_program_address(&[SEED], ctx.program_id);
    require!(legacy_data[73] == bump, ErrorCode::InvalidRouterHeader);
    // The hot authority must never also hold the guardian role.
    #[cfg(feature = "mainnet-v3-program")]
    require!(legacy_data[GUARD_GUARDIAN..GUARD_GUARDIAN + 32] != new.to_bytes(), super::guard::GuardError::InvalidGuardian);

    legacy_data[41..73].copy_from_slice(new.as_ref());
    emit!(RouterAuthorityRotated { old_authority: old, new_authority: new, mint_router_count: 0 });
    Ok(())
}

#[event]
pub struct RouterAuthorityRotated {
    pub old_authority: Pubkey,
    pub new_authority: Pubkey,
    pub mint_router_count: u32,
}

#[cfg(test)]
mod tests {
    use super::*;

    fn account(key: Pubkey, owner: Pubkey, signer: bool, executable: bool, data: Vec<u8>) -> &'static AccountInfo<'static> {
        Box::leak(Box::new(AccountInfo::new(
            Box::leak(Box::new(key)), signer, true,
            Box::leak(Box::new(1_000_000)), Box::leak(data.into_boxed_slice()),
            Box::leak(Box::new(owner)), executable,
        )))
    }

    #[test]
    fn authority_handoff_refuses_archived_router_without_mutating_either_header() {
        let program_id = crate::id();
        let loader = bpf_loader_upgradeable::id();
        let system = anchor_lang::system_program::ID;
        let old = account(Pubkey::new_unique(), system, true, false, vec![]);
        let new = account(Pubkey::new_unique(), system, true, false, vec![]);
        let owner = account(Pubkey::new_unique(), system, true, false, vec![]);
        let program_data_key = Pubkey::new_unique();
        let program = account(program_id, loader, false, true,
            [2u32.to_le_bytes().as_slice(), program_data_key.as_ref()].concat());
        let mut program_data_bytes = vec![0; 45];
        program_data_bytes[..4].copy_from_slice(&3u32.to_le_bytes());
        program_data_bytes[12] = 1;
        program_data_bytes[13..45].copy_from_slice(owner.key.as_ref());
        let program_data = account(program_data_key, loader, false, false, program_data_bytes);
        let (router_key, router_bump) = Pubkey::find_program_address(&[SEED], &program_id);
        let mut header = vec![0; ROUTER_DATA_LEN];
        header[..8].copy_from_slice(MAGIC);
        header[8] = VERSION;
        header[9..41].copy_from_slice(&POLICY_HASH);
        header[41..73].copy_from_slice(old.key.as_ref());
        header[73] = router_bump;
        let router = account(router_key, program_id, false, false, header.clone());
        let mint = Pubkey::new_unique();
        let (archived_key, bump) = Pubkey::find_program_address(&[b"funded-mint-router-v2", mint.as_ref()], &program_id);
        let mut archived_header = vec![0; 106];
        archived_header[..8].copy_from_slice(b"FUNDMNT2");
        archived_header[8] = 2;
        archived_header[9..41].copy_from_slice(&POLICY_HASH);
        archived_header[41..73].copy_from_slice(old.key.as_ref());
        archived_header[73..105].copy_from_slice(mint.as_ref());
        archived_header[105] = bump;
        let archived = account(archived_key, program_id, false, false, archived_header.clone());
        let accounts = || Box::leak(Box::new(RotateAuthority {
            old_authority: Signer::try_from(old).unwrap(), new_authority: Signer::try_from(new).unwrap(),
            app_owner: Signer::try_from(owner).unwrap(), legacy_router: UncheckedAccount::try_from(router),
            program: UncheckedAccount::try_from(program), program_data: UncheckedAccount::try_from(program_data),
        }));
        let remaining = Box::leak(Box::new([archived.clone()]));
        let context_program_id = Box::leak(Box::new(program_id));
        assert!(handler(Context::new(context_program_id, accounts(), remaining,
            RotateAuthorityBumps { legacy_router: router_bump })).is_err(), "rotation must not rewrite archived routers");
        assert_eq!(&**router.try_borrow_data().unwrap(), header.as_slice());
        assert_eq!(&**archived.try_borrow_data().unwrap(), archived_header.as_slice());
        handler(Context::new(context_program_id, accounts(), &[],
            RotateAuthorityBumps { legacy_router: router_bump })).unwrap();
        header[41..73].copy_from_slice(new.key.as_ref());
        assert_eq!(&**router.try_borrow_data().unwrap(), header.as_slice());
        assert_eq!(&**archived.try_borrow_data().unwrap(), archived_header.as_slice());
    }
}
