use super::*;
use anchor_lang::solana_program::{instruction::AccountMeta, program_option::COption, program_pack::Pack};
use anchor_lang::AccountDeserialize;
use anchor_spl::token::spl_token;
use funded_fee_router::{accounts, instruction, CommunitySnapshotApproval};
use solana_account::Account;

#[test]
fn owner_can_correct_snapshot_only_before_drop_exists() {
    let mut f = fixture();
    let owner = f.owner.insecure_clone();
    let op = f.operator.insecure_clone();
    let coin = Pubkey::new_unique();
    let mut data = vec![0; spl_token::state::Mint::LEN];
    spl_token::state::Mint::pack(
        spl_token::state::Mint {
            mint_authority: COption::None,
            supply: 1_000,
            decimals: 6,
            is_initialized: true,
            freeze_authority: COption::None,
        },
        &mut data,
    )
    .unwrap();
    f.svm
        .set_account(
            coin,
            Account { lamports: 10_000_000, data, owner: spl_token::ID, executable: false, rent_epoch: 0 },
        )
        .unwrap();
    let pda = |seeds: &[&[u8]]| Pubkey::find_program_address(seeds, &f.program_id).0;
    let approval = pda(&[funded_fee_router::SNAPSHOT_APPROVAL_SEED, op.pubkey().as_ref(), coin.as_ref()]);
    let drop = pda(&[funded_fee_router::COMMUNITY_DROP_SEED, op.pubkey().as_ref(), coin.as_ref()]);
    let approve = |tag: u8| {
        let mut action = Instruction::new_with_bytes(
            f.program_id,
            &instruction::ApproveCommunitySnapshot {
                merkle_root: [tag; 32],
                snapshot_hash: [tag; 32],
                migration_signature: [tag; 64],
                migration_slot: 1,
                migration_at: START,
                total_amount: 500,
                leaf_count: 1,
            }
            .data(),
            accounts::ApproveCommunitySnapshot {
                app_owner: owner.pubkey(),
                protocol_authority: op.pubkey(),
                creator: op.pubkey(),
                mint: coin,
                eligibility_mint: coin,
                approval,
                program: f.program_id,
                program_data: f.program_data,
                system_program: anchor_lang::system_program::ID,
            }
            .to_account_metas(None),
        );
        action.accounts.push(AccountMeta::new_readonly(pda(&[b"mint-agency-policy-v3", coin.as_ref()]), false));
        action
    };
    assert!(send(&mut f.svm, &owner, &[&owner], &[approve(10)]));
    let before = f.svm.get_account(&approval).unwrap();
    let revoke = Instruction::new_with_bytes(
        f.program_id,
        &hashv(&[b"global:revoke_community_snapshot"]).to_bytes()[..8],
        vec![
            AccountMeta::new(owner.pubkey(), true),
            AccountMeta::new(approval, false),
            AccountMeta::new_readonly(drop, false),
            AccountMeta::new_readonly(f.program_id, false),
            AccountMeta::new_readonly(f.program_data, false),
        ],
    );
    let mut hostile = revoke.clone();
    hostile.accounts[0].pubkey = op.pubkey();
    assert!(!send(&mut f.svm, &op, &[&op], &[hostile]));
    assert_eq!(f.svm.get_account(&approval).unwrap(), before);
    let mut wrong_drop = revoke.clone();
    wrong_drop.accounts[2].pubkey = Pubkey::new_unique();
    assert!(!send(&mut f.svm, &owner, &[&owner], &[wrong_drop]));
    assert_eq!(f.svm.get_account(&approval).unwrap(), before);
    assert!(send(&mut f.svm, &owner, &[&owner], &[revoke.clone()]), "owner must be able to revoke an unused snapshot");
    assert!(f.svm.get_account(&approval).is_none());
    assert!(send(&mut f.svm, &owner, &[&owner], &[approve(11)]));
    let saved = f.svm.get_account(&approval).unwrap();
    assert_eq!(CommunitySnapshotApproval::try_deserialize(&mut saved.data.as_slice()).unwrap().merkle_root, [11; 32]);
    // An opened drop, including a closed tombstone, permanently locks approval.
    f.svm
        .set_account(
            drop,
            Account { lamports: 10_000_000, data: vec![1], owner: f.program_id, executable: false, rent_epoch: 0 },
        )
        .unwrap();
    assert!(!send(&mut f.svm, &owner, &[&owner], &[revoke]));
    assert_eq!(f.svm.get_account(&approval).unwrap(), saved);
}
